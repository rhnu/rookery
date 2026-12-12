use super::{ResourceKind, parse, restore_html};

#[test]
fn decodes_headers_body_and_attachment_independently() {
    let raw = concat!(
        "From: =?UTF-8?Q?Jos=C3=A9?= <jose@example.test>\r\n",
        "Subject: =?UTF-8?B?5rWL6K+V?=\r\n",
        "Content-Type: multipart/mixed; boundary=boundary\r\n\r\n",
        "--boundary\r\nContent-Type: text/plain; charset=big5\r\n",
        "Content-Transfer-Encoding: quoted-printable\r\n\r\n=A4=A4=A4=E5\r\n",
        "--boundary\r\nContent-Type: application/octet-stream\r\n",
        "Content-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.bin\r\n",
        "Content-Transfer-Encoding: base64\r\n\r\nAP9/\r\n--boundary--\r\n",
    );
    let message = parse(raw.as_bytes(), true).unwrap();
    assert_eq!(message.sender.as_deref(), Some("José <jose@example.test>"));
    assert_eq!(message.subject, "测试");
    assert_eq!(message.text.as_deref(), Some("中文"));
    assert_eq!(message.preview.as_deref(), Some("中文"));
    assert!(message.html.is_none());
    assert_eq!(message.attachments.len(), 1);
    assert_eq!(message.attachments[0].name, "报告.bin");
    assert_eq!(message.attachments[0].data, [0, 255, 127]);
}

#[test]
fn keeps_formatting_and_lists_only_passive_resources() {
    let raw = concat!(
        "Content-Type: multipart/alternative; boundary=alt\r\n\r\n",
        "--alt\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlain alternative\r\n",
        "--alt\r\nContent-Type: text/html; charset=utf-8\r\n\r\n",
        "<style>body { background: url(https://example.test/bg) }</style>",
        "<script>blocked marker</script><iframe src='https://example.test/embed'></iframe>",
        "<p style='color:red' onclick='void(0)'>检查 <b>formatting</b></p>",
        "<img src='https://example.test/image' srcset='https://example.test/set'>",
        "<a href='https://example.test/manual' target='_top' rel='opener' ",
        "ping='https://example.test/track-click'>Manual</a>",
        "<a href='/local'>Local</a><a href='//example.test/relative'>Relative</a>",
        "<a href='https:example.test/incomplete'>Incomplete</a>",
        "<a href='ftp://example.test/file'>Unsupported</a>\r\n",
        "--alt--\r\n",
    );
    let message = parse(raw.as_bytes(), true).unwrap();
    let body = message.html.as_ref().unwrap();
    let html = &body.document;
    assert!(html.contains("style=\"color:red\""));
    assert!(html.contains("background: url("));
    assert_eq!(body.resources.len(), 3);
    for path in ["bg", "image", "set"] {
        let url = format!("https://example.test/{path}");
        assert!(html.contains(&url));
        assert!(
            body.resources
                .iter()
                .any(|r| r.kind == ResourceKind::Image && r.url == url)
        );
    }
    assert!(html.contains("检查 <b>formatting</b>"));
    assert!(html.contains("href=\"https://example.test/manual\""));
    assert!(html.contains("target=\"_blank\""));
    assert!(html.contains("rel=\"noopener noreferrer\""));
    for removed in [
        "/embed",
        "/track-click",
        "/local",
        "/relative",
        "/incomplete",
        "/file",
        "blocked marker",
        "onclick=",
        "_top",
        "rel=\"opener\"",
    ] {
        assert!(
            !html.contains(removed),
            "unexpected text {removed} in {html}"
        );
    }
    let search = message.search_body();
    assert!(search.contains("检查"));
    assert!(search.contains("plain alternative"));
    assert!(!search.contains("background:"));
    assert_eq!(message.preview.as_deref(), Some("Plain alternative"));
}

#[test]
fn restores_newsletter_layout_and_distinct_direct_resources_from_original_mail() {
    let raw = concat!(
        "Content-Type: text/html; charset=utf-8\r\n\r\n",
        "<html><head><link rel=stylesheet href='https://cdn.test/theme.css'>",
        "<link rel=preconnect href='https://unwanted.test'>",
        "<style>@media screen { .cta { padding:12px } }",
        "@font-face{font-family:B;src:url(https://cdn.test/body.woff2)}</style>",
        "</head><body class='newsletter' onload='run()' style='margin:0'>",
        "<table width='600' cellpadding='8' bgcolor='#fff'><tr><td background='//cdn.test/bg.png'>",
        "<a class='cta' href='https://shop.test/view'>Open</a>",
        "<img src='https://cdn.test/bg.png' srcset='http://old.test/small 1x, https://cdn.test/large 2x'>",
        "</td></tr></table></body></html>"
    );
    let body = restore_html(raw.as_bytes()).unwrap().unwrap();
    let doc = &body.document;
    for value in [
        "class=\"newsletter\"",
        "style=\"margin:0\"",
        "cellpadding=\"8\"",
        "bgcolor=\"#fff\"",
        "@media screen",
        "rel=\"stylesheet\"",
        "class=\"cta\"",
        "https://cdn.test/theme.css",
        "https://cdn.test/large 2x",
        "https://cdn.test/body.woff2",
    ] {
        assert!(doc.contains(value), "missing {value} in {doc}");
    }
    assert!(!doc.contains("old.test"));
    assert!(!doc.contains("unwanted.test"));
    assert!(!doc.contains("onload"));
    assert_eq!(body.resources.len(), 5);
    for (kind, url) in [
        (ResourceKind::Image, "https://cdn.test/bg.png"),
        (ResourceKind::Image, "http://old.test/small"),
        (ResourceKind::Image, "https://cdn.test/large"),
        (ResourceKind::Stylesheet, "https://cdn.test/theme.css"),
        (ResourceKind::Font, "https://cdn.test/body.woff2"),
    ] {
        assert!(
            body.resources
                .iter()
                .any(|r| r.kind == kind && r.url == url)
        );
    }
}

#[test]
fn embeds_cid_images_without_requesting_or_changing_attachments() {
    let raw = concat!(
        "Content-Type: multipart/related; boundary=mime\r\n\r\n",
        "--mime\r\nContent-Type: text/html\r\n\r\n",
        "<img src='cid:logo%40example.test'><img src='cid:not-an-image'>",
        "<style>.icon {background:url(cid:logo@example.test)}</style>\r\n",
        "--mime\r\nContent-Type: image/png\r\nContent-ID: <logo@example.test>\r\n",
        "Content-Disposition: inline; filename=logo.png\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw==\r\n",
        "--mime\r\nContent-Type: text/html\r\nContent-ID: <not-an-image>\r\n",
        "Content-Disposition: attachment\r\n\r\nother\r\n--mime--\r\n"
    );
    let message = parse(raw.as_bytes(), true).unwrap();
    let body = message.html.as_ref().unwrap();
    assert_eq!(
        body.document
            .matches("data:image/png;base64,iVBORw==")
            .count(),
        2
    );
    assert!(!body.document.contains("cid:"));
    assert!(body.resources.is_empty());
    assert!(
        message
            .attachments
            .iter()
            .any(|a| a.name == "logo.png" && a.data == [137, 80, 78, 71])
    );
}

#[test]
fn drops_active_content_and_disallows_local_or_unsafe_resource_urls() {
    let raw = concat!(
        "Content-Type: text/html\r\n\r\n",
        "<base href='https://other.test/'><meta http-equiv=refresh content='0;url=https://other.test/'>",
        "<body><form action='/login'><input type=password></form><object>unsafe</object>",
        "<link rel='preload stylesheet' href='https://other.test/preload'>",
        "<img src='/api/session'><img src='data:image/svg+xml;base64,QQ=='>",
        "<img src='data:image/gif;base64,R0lGODlh'><a href='data:text/html,unsafe'>link</a>",
        "<div style='background:url(/api/logout);color:blue'>Welcome</div>"
    );
    let body = restore_html(raw.as_bytes()).unwrap().unwrap();
    assert!(body.resources.is_empty());
    assert!(body.document.contains("data:image/gif;base64,R0lGODlh"));
    assert!(body.document.contains("color:blue"));
    for forbidden in [
        "<base",
        "http-equiv",
        "other.test",
        "<form",
        "<input",
        "<object",
        "unsafe",
        "/api/",
        "svg+xml",
    ] {
        assert!(
            !body.document.contains(forbidden),
            "found {forbidden} in {}",
            body.document
        );
    }
}

#[test]
fn cannot_parse_bytes_without_mime_structure() {
    assert!(parse(b"not a header or a MIME body", false).is_err());
}

#[test]
fn html_only_notification_preview_uses_sanitized_text_and_preserves_unicode() {
    let raw = format!(
        "Content-Type: text/html; charset=utf-8\r\n\r\n<svg><text>hidden</text></svg><p>检查 &amp; {}</p>",
        "🦉".repeat(100)
    );
    let preview = parse(raw.as_bytes(), true).unwrap().preview.unwrap();
    assert!(preview.starts_with("检查 & 🦉"));
    assert!(!preview.contains('\u{fffd}'));
    assert!(
        preview
            .chars()
            .filter(|character| *character == '🦉')
            .count()
            < 100
    );
    assert!(parse(raw.as_bytes(), false).unwrap().preview.is_none());
}
