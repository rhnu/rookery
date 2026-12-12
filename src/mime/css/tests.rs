use super::rewrite;
use crate::mime::ResourceKind;

#[test]
fn rewrites_url_tokens_without_touching_comments_or_text() {
    let input = r#"
        /* url(https://example.test/comment) */
        color: red; content: 'url(https://example.test/text)';
        background: u\72l(https://example.test/w\69 de.png);
        mask-image: URL("cid:mask");
    "#;
    let mut urls = Vec::new();
    let result = rewrite(input, |kind, url| {
        urls.push((kind, url.to_owned()));
        (url == "cid:mask").then(|| "data:image/png;base64,AA==".to_owned())
    });

    assert_eq!(
        urls,
        [
            (ResourceKind::Image, "https://example.test/wide.png".into()),
            (ResourceKind::Image, "cid:mask".into()),
        ]
    );
    assert!(result.contains(r#"background: url("data:,")"#));
    assert!(result.contains(r#"mask-image: URL("data:image/png;base64,AA==")"#));
    assert!(result.contains("/* url(https://example.test/comment) */"));
    assert!(result.contains("color: red; content: 'url(https://example.test/text)';"));
}

#[test]
fn classifies_imports_fonts_and_nested_image_sources() {
    let input = r#"
        @IMPORT "https://example.test/one.css" screen;
        @import url('https://example.test/two.css') layer(theme);
        @namespace url(https://example.test/namespace);
        @media (width < 640px) {
            @font-face {
                font-family: Custom;
                src: local('Custom'), url(https://example.test/font.woff2) format('woff2');
            }
            @supports (background: url(https://example.test/condition)) {
                .cover {
                    background-image: image-set(
                        'https://example.test/normal.png' 1x type('image/png'),
                        url(https://example.test/retina.png) 2x
                    );
                    border-image-source: -webkit-image-set("https://example.test/border.png" 1x);
                }
            }
        }
    "#;
    let mut urls = Vec::new();
    let result = rewrite(input, |kind, url| {
        urls.push((kind, url.to_owned()));
        None
    });

    assert_eq!(
        urls,
        [
            (
                ResourceKind::Stylesheet,
                "https://example.test/one.css".into()
            ),
            (
                ResourceKind::Stylesheet,
                "https://example.test/two.css".into()
            ),
            (ResourceKind::Font, "https://example.test/font.woff2".into()),
            (
                ResourceKind::Image,
                "https://example.test/normal.png".into()
            ),
            (
                ResourceKind::Image,
                "https://example.test/retina.png".into()
            ),
            (
                ResourceKind::Image,
                "https://example.test/border.png".into()
            ),
        ]
    );
    assert!(result.contains(r#"@IMPORT "data:," screen;"#));
    assert!(result.contains(r#"url("data:,") 2x"#));
    assert!(result.contains(r#""data:," 1x type('image/png')"#));
    assert!(result.contains("@media (width < 640px)"));
    assert!(result.contains("@supports (background: url(https://example.test/condition))"));
    assert!(result.contains("@namespace url(https://example.test/namespace);"));
}

#[test]
fn escapes_the_style_end_tag_in_css_strings() {
    let replacement = r#"https://example.test/</StYlE>/"\suffix"#;
    let input = r#"content: '</STYLE>'; background-image: url(cid:image);"#;
    let result = rewrite(input, |_, _| Some(replacement.to_owned()));
    assert!(!result.to_ascii_lowercase().contains("</style"));

    let mut urls = Vec::new();
    rewrite(&result, |_, url| {
        urls.push(url.to_owned());
        None
    });
    assert_eq!(urls, [replacement]);
}

#[test]
fn omits_css_that_exceeds_the_parser_nesting_limit() {
    let input = format!(
        ".deep {{ --image: {}url(https://example.test/image){} }}",
        "(".repeat(512),
        ")".repeat(512)
    );
    let result = rewrite(&input, |_, _| unreachable!());
    assert!(result.is_empty());
}
