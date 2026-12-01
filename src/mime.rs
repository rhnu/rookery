use std::{borrow::Cow, collections::HashMap};

use ammonia::{Builder, UrlRelative};
use mail_parser::{Message, MessageParser, PartKind, html_to_text, preview_html, preview_text};
use thiserror::Error;

#[cfg(test)]
mod tests;

const NOTIFICATION_PREVIEW_BYTES: usize = 200;

pub(crate) struct ParsedMessage {
    pub sender: Option<String>,
    pub subject: String,
    pub text: Option<String>,
    pub html: Option<String>,
    pub preview: Option<String>,
    pub attachments: Vec<ParsedAttachment>,
}

pub(crate) struct ParsedAttachment {
    pub part: i64,
    pub name: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Error)]
#[error("Message has no recognizable MIME headers or body separator")]
pub(crate) struct ParseError;

impl ParsedMessage {
    pub fn search_body(&self) -> String {
        let text = self.text.as_deref().unwrap_or_default();
        let mut search_body = text.to_lowercase();
        if let Some(html) = &self.html {
            let html_text = html_to_text(html);
            if html_text != text {
                search_body.push('\n');
                search_body.push_str(&html_text.to_lowercase());
            }
        }
        search_body
    }
}

/// Decodes a message and permits inert formatting and explicit web links in its preview.
pub(crate) fn parse(raw: &[u8], include_preview: bool) -> Result<ParsedMessage, ParseError> {
    let message = MessageParser::new().parse(raw).ok_or(ParseError)?;
    let mut text_parts = Vec::new();
    let mut preview = None;
    for (index, part) in message.text_body().enumerate() {
        let Some(text) = message.body_text(index) else {
            continue;
        };
        // The parser's text view can contain conversions of unsanitized HTML.
        if include_preview && preview.is_none() && matches!(part.kind(), PartKind::Text) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                preview = Some(preview_text(trimmed, NOTIFICATION_PREVIEW_BYTES).into_owned());
            }
        }
        text_parts.push(text);
    }
    let text = (!text_parts.is_empty()).then(|| text_parts.join("\n"));
    let has_html = message
        .html_body()
        .any(|part| matches!(part.kind(), PartKind::Html));
    let html = has_html.then(|| {
        let sanitizer = html_sanitizer();
        message
            .html_bodies()
            .map(|part| sanitizer.clean(&part).to_string())
            .collect::<Vec<_>>()
            .join("\n")
    });
    if include_preview
        && preview.is_none()
        && let Some(html) = &html
    {
        let text = preview_html(html, NOTIFICATION_PREVIEW_BYTES);
        if !text.is_empty() {
            preview = Some(text);
        }
    }

    let attachments = message
        .attachments()
        .map(|part| {
            let id = i64::from(part.id());
            let name = part
                .attachment_name()
                .and_then(attachment_basename)
                .unwrap_or_else(|| {
                    if part.is_message() {
                        format!("message-{id}.eml")
                    } else {
                        format!("attachment-{id}")
                    }
                });
            ParsedAttachment {
                part: id,
                name,
                data: part.decoded().into_owned(),
            }
        })
        .collect();

    Ok(ParsedMessage {
        sender: display_sender(&message),
        subject: message.subject().unwrap_or_default().to_owned(),
        text,
        html,
        preview,
        attachments,
    })
}

fn display_sender(message: &Message<'_>) -> Option<String> {
    let from = message.from()?;
    let senders = from
        .mailboxes()
        .filter_map(|mailbox| {
            let name = mailbox.name().filter(|name| !name.is_empty());
            let address = mailbox.address().filter(|address| !address.is_empty());
            match (name, address) {
                (Some(name), Some(address)) => Some(format!("{name} <{address}>")),
                (Some(sender), None) | (None, Some(sender)) => Some(sender.to_owned()),
                (None, None) => None,
            }
        })
        .collect::<Vec<_>>();
    (!senders.is_empty()).then(|| senders.join(", "))
}

fn attachment_basename(name: &str) -> Option<String> {
    let basename = name.rsplit(['/', '\\']).next()?;
    let stripped: String = basename
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    match stripped.trim() {
        "" | "." | ".." => None,
        safe => Some(safe.into()),
    }
}

fn html_sanitizer() -> Builder<'static> {
    let mut sanitizer = Builder::default();
    sanitizer
        .tags(
            [
                "a",
                "abbr",
                "b",
                "bdi",
                "bdo",
                "blockquote",
                "br",
                "caption",
                "cite",
                "code",
                "dd",
                "del",
                "div",
                "dl",
                "dt",
                "em",
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6",
                "hr",
                "i",
                "ins",
                "kbd",
                "li",
                "mark",
                "ol",
                "p",
                "pre",
                "q",
                "s",
                "small",
                "span",
                "strong",
                "sub",
                "sup",
                "table",
                "tbody",
                "td",
                "tfoot",
                "th",
                "thead",
                "tr",
                "u",
                "ul",
            ]
            .into_iter()
            .collect(),
        )
        .generic_attributes(["dir", "lang", "title"].into_iter().collect())
        .tag_attributes(HashMap::from([
            ("a", ["href"].into_iter().collect()),
            ("td", ["colspan", "rowspan"].into_iter().collect()),
            ("th", ["colspan", "rowspan"].into_iter().collect()),
        ]))
        .clean_content_tags(
            [
                "script", "style", "template", "iframe", "object", "svg", "math",
            ]
            .into_iter()
            .collect(),
        )
        .url_schemes(["https", "http"].into_iter().collect())
        .url_relative(UrlRelative::Deny)
        .attribute_filter(|_, attribute, value| {
            if attribute == "href" {
                let (scheme, _) = value.split_once("://")?;
                if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
                    return None;
                }
            }
            Some(Cow::Borrowed(value))
        })
        .set_tag_attribute_value("a", "target", "_blank")
        .link_rel(Some("noopener noreferrer"));
    sanitizer
}
