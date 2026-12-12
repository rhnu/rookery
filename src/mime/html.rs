use std::{
    borrow::Cow,
    cell::OnceCell,
    collections::{BTreeSet, HashMap},
    fmt::Write,
    sync::LazyLock,
};

use ammonia::{Builder, UrlRelative, clean_text};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use dom_query::{Document, NodeRef};
use mail_parser::{Message, MessagePart, PartKind};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use url::Url;

use super::{MAX_EMAIL_BYTES, css};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ResourceKind {
    Image,
    Stylesheet,
    Font,
}

#[derive(Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
pub(crate) struct ExternalResource {
    pub kind: ResourceKind,
    pub url: String,
}

pub(crate) struct HtmlBody {
    pub document: String,
    pub resources: BTreeSet<ExternalResource>,
}

// Keep defaults low-specificity so a newsletter's own layout and media queries win.
const DOCUMENT_HEAD: &str = r#"<head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:where(body) { margin: 10px; font: 15px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
:where(img, table) { max-width: 100%; }
:where(pre) { white-space: pre-wrap; }
</style>"#;

/// Prepare a standalone document for the sandboxed reader. Only the response policy
/// decides whether the browser may load HTTPS resources. No URL is fetched here.
pub(super) fn render(message: &Message<'_>) -> Option<HtmlBody> {
    if !message
        .html_body()
        .any(|part| matches!(part.kind(), PartKind::Html))
    {
        return None;
    }

    let mut resources = Resources::new(message);
    let mut document = String::from("<!doctype html><html");
    let mut content = String::new();
    let mut body_attributes = String::new();
    for (index, part) in message.html_bodies().enumerate() {
        let dom = Document::from(part.as_ref());
        dom.select("script, title, template, iframe, object, svg, math, noscript")
            .remove();
        resources.rewrite_document(&dom);

        // Ammonia sanitizes fragments. Keep the body attributes outside the fragment
        // so rules such as body.newsletter and body > table continue to match.
        let body = dom.select_single("body");
        if index == 0 {
            let html = dom.select_single("html");
            let common = ["dir", "lang", "class", "id", "style"];
            for name in common {
                if let Some(value) = html.attr(name) {
                    write!(document, " {name}=\"{}\"", clean_text(&value))
                        .expect("writing to a string");
                }
            }
            document.push('>');
            document.push_str(DOCUMENT_HEAD);
            for name in common.into_iter().chain(["bgcolor", "text", "background"]) {
                if let Some(value) = body.attr(name) {
                    write!(body_attributes, " {name}=\"{}\"", clean_text(&value))
                        .expect("writing to a string");
                }
            }
        }
        let head = dom.select_single("head").inner_html();
        if !head.is_empty() {
            document.push_str(&SANITIZER.clean(&head).to_string());
        }
        content.push_str(&SANITIZER.clean(&body.inner_html()).to_string());
        content.push('\n');
    }
    write!(
        document,
        "</head><body{body_attributes}>{content}</body></html>"
    )
    .expect("writing to a string");
    Some(HtmlBody {
        document,
        resources: resources.external,
    })
}

/// Allow formatting and passive media. Links always open separately, with no opener.
static SANITIZER: LazyLock<Builder<'static>> = LazyLock::new(|| {
    let mut builder = Builder::default();
    builder
        .rm_clean_content_tags(&["style"])
        .add_clean_content_tags(&[
            "template", "iframe", "object", "svg", "math", "noscript", "title",
        ])
        .add_tags(&[
            "style", "link", "picture", "source", "font", "section", "main",
        ])
        .add_generic_attributes(&[
            "class", "id", "style", "dir", "align", "valign", "width", "height", "bgcolor",
        ])
        .add_tag_attributes("style", &["media"])
        .add_tag_attributes("link", &["href", "media"])
        .add_tag_attribute_values("link", "rel", &["stylesheet"])
        .add_tag_attributes("font", &["color", "face", "size"])
        .add_tag_attributes("img", &["srcset", "sizes", "border", "hspace", "vspace"])
        .add_tag_attributes("source", &["srcset", "sizes", "media", "type"])
        .add_tag_attributes(
            "table",
            &["background", "border", "cellpadding", "cellspacing"],
        )
        .add_tag_attributes("td", &["background", "nowrap"])
        .add_tag_attributes("th", &["background", "nowrap"])
        .add_tag_attributes("tr", &["background"])
        .url_schemes(["https", "http", "data"].into_iter().collect())
        .url_relative(UrlRelative::Deny)
        .attribute_filter(|tag, name, value| {
            if name == "href" {
                let (scheme, _) = value.split_once("://")?;
                if !scheme.eq_ignore_ascii_case("https")
                    && !(tag == "a" && scheme.eq_ignore_ascii_case("http"))
                {
                    return None;
                }
            }
            Some(Cow::Borrowed(value))
        })
        .set_tag_attribute_value("a", "target", "_blank")
        .link_rel(Some("noopener noreferrer"));
    builder
});

struct Resources<'m> {
    external: BTreeSet<ExternalResource>,
    images: HashMap<&'m str, InlineImage<'m>>,
    remaining_inline_bytes: usize,
}

struct InlineImage<'m> {
    part: MessagePart<'m>,
    subtype: &'m str,
    url: OnceCell<String>,
}

impl InlineImage<'_> {
    // Decode at most once even if many references exceed the remaining size budget.
    fn data_url(&self) -> &str {
        self.url.get_or_init(|| {
            let mut url = format!("data:image/{};base64,", self.subtype);
            BASE64_STANDARD.encode_string(self.part.decoded(), &mut url);
            url
        })
    }
}

impl<'m> Resources<'m> {
    fn new(message: &'m Message<'_>) -> Self {
        let images = message
            .root()
            .parts()
            .filter_map(|part| {
                let content_type = part.content_type()?;
                let subtype = content_type.subtype()?;
                if !content_type.ctype().eq_ignore_ascii_case("image") || !raster_type(subtype) {
                    return None;
                }
                Some((
                    part.content_id()?,
                    InlineImage {
                        part,
                        subtype,
                        url: OnceCell::new(),
                    },
                ))
            })
            .collect();
        // Repeated references to a single large part must not multiply the delivery
        // size without bound when embedding it in an opaque-origin document.
        Self {
            external: BTreeSet::new(),
            images,
            remaining_inline_bytes: MAX_EMAIL_BYTES.div_ceil(3) * 4,
        }
    }

    fn rewrite_document(&mut self, dom: &Document) {
        for node in dom
            .select("link, style, [style], img, source, [background]")
            .nodes()
        {
            match node.node_name().as_deref() {
                Some("link") => {
                    if !node
                        .attr("rel")
                        .is_some_and(|rel| rel.trim().eq_ignore_ascii_case("stylesheet"))
                    {
                        node.remove_from_parent();
                        continue;
                    }
                    node.set_attr("rel", "stylesheet");
                    self.rewrite_attr(node, "href", ResourceKind::Stylesheet);
                }
                Some("style") => {
                    let sheet = css::rewrite(&node.text(), |kind, url| self.resolve(kind, url));
                    node.set_text(sheet);
                }
                Some("img" | "source") => {
                    if node.node_name().as_deref() == Some("img") {
                        self.rewrite_attr(node, "src", ResourceKind::Image);
                    }
                    if let Some(srcset) = node.attr("srcset") {
                        self.rewrite_srcset(node, &srcset);
                    }
                }
                Some("table" | "tr" | "td" | "th" | "body") => {
                    self.rewrite_attr(node, "background", ResourceKind::Image);
                }
                _ => {}
            }
            if let Some(style) = node.attr("style") {
                node.set_attr(
                    "style",
                    &css::rewrite(&style, |kind, url| self.resolve(kind, url)),
                );
            }
        }
    }

    fn rewrite_attr(&mut self, node: &NodeRef<'_>, name: &str, kind: ResourceKind) {
        if let Some(value) = node.attr(name) {
            match self.resolve(kind, &value) {
                Some(url) => node.set_attr(name, &url),
                None => node.remove_attr(name),
            }
        }
    }

    fn rewrite_srcset(&mut self, node: &NodeRef<'_>, value: &str) {
        let mut output = String::new();
        for source in parse_srcset::parse_srcset(value) {
            let Some(url) = self.resolve(ResourceKind::Image, &source.url) else {
                continue;
            };
            if !output.is_empty() {
                output.push_str(", ");
            }
            output.push_str(&url);
            if let Some(width) = source.width {
                write!(output, " {width}w").expect("writing to a string");
            } else if let Some(density) = source.density {
                write!(output, " {density}x").expect("writing to a string");
            }
        }
        if output.is_empty() {
            node.remove_attr("srcset");
        } else {
            node.set_attr("srcset", &output);
        }
    }

    /// Apply the same URL policy to HTML and CSS and collect direct references only.
    fn resolve(&mut self, kind: ResourceKind, value: &str) -> Option<String> {
        let value = value.trim();
        if let Some((scheme, rest)) = value.split_once(':') {
            if scheme.eq_ignore_ascii_case("cid") && kind == ResourceKind::Image {
                let id = percent_decode_str(rest).decode_utf8().ok()?;
                let url = self.images.get(id.as_ref())?.data_url();
                self.remaining_inline_bytes = self.remaining_inline_bytes.checked_sub(url.len())?;
                return Some(url.to_owned());
            }
            if scheme.eq_ignore_ascii_case("data") {
                let (mime, _) = rest.split_once(',')?;
                let (name, params) = mime.split_once(';')?;
                let (ty, subtype) = name.split_once('/')?;
                let allowed = match kind {
                    ResourceKind::Image => ty.eq_ignore_ascii_case("image") && raster_type(subtype),
                    ResourceKind::Font => {
                        ty.eq_ignore_ascii_case("font")
                            && (subtype.eq_ignore_ascii_case("woff")
                                || subtype.eq_ignore_ascii_case("woff2"))
                    }
                    ResourceKind::Stylesheet => false,
                };
                return (allowed && params.eq_ignore_ascii_case("base64"))
                    .then(|| value.to_owned());
            }
        }
        let absolute = if value.starts_with("//") {
            Cow::Owned(format!("https:{value}"))
        } else {
            Cow::Borrowed(value)
        };
        let (scheme, _) = absolute.split_once("://")?;
        if !scheme.eq_ignore_ascii_case("https") && !scheme.eq_ignore_ascii_case("http") {
            return None;
        }
        let url = Url::parse(&absolute).ok()?;
        if !url.username().is_empty() || url.password().is_some() {
            return None;
        }
        self.external.insert(ExternalResource {
            kind,
            url: url.to_string(),
        });
        (url.scheme() == "https").then(|| url.into())
    }
}

fn raster_type(subtype: &str) -> bool {
    ["png", "jpeg", "jpg", "gif", "webp", "avif", "bmp"]
        .iter()
        .any(|s| s.eq_ignore_ascii_case(subtype))
}
