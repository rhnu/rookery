use super::parse;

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
fn retains_searchable_html_text_without_embedded_resources() {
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
    let html = message.html.as_deref().unwrap();
    assert!(html.contains("检查 <b>formatting</b>"));
    assert!(html.contains("href=\"https://example.test/manual\""));
    assert!(html.contains("target=\"_blank\""));
    assert!(html.contains("rel=\"noopener noreferrer\""));
    for removed in [
        "/bg",
        "/embed",
        "/image",
        "/set",
        "/track-click",
        "/local",
        "/relative",
        "/incomplete",
        "/file",
        "blocked marker",
        "style=",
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
    assert_eq!(message.preview.as_deref(), Some("Plain alternative"));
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
