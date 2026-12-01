use std::time::UNIX_EPOCH;

use serde_json::{Value, json};

use super::*;

fn bark(origin: &str) -> Bark {
    Bark::new(
        origin,
        "https://bark.example.test/notifications/",
        "test-device-key".to_owned(),
        "Rookery".to_owned(),
        None,
        None,
    )
    .expect("valid Bark configuration")
}

fn mail() -> NewMail {
    NewMail {
        id: 42,
        subject: "Résumé 📎".to_owned(),
        sender: "Pat <pat@example.test>".to_owned(),
        recipient: "alias@example.test".to_owned(),
        preview: Some("Hello, mail recipient!".to_owned()),
    }
}

fn encoded(bark: &Bark, message: &NewMail) -> Value {
    serde_json::from_str(&bark.encode_push(message).expect("encodable push")).expect("JSON payload")
}

#[test]
fn uses_the_configured_base_url_without_putting_the_key_in_it() {
    for (server, endpoint) in [
        ("https://api.example.test", "https://api.example.test/push"),
        (
            "https://api.example.test/bark",
            "https://api.example.test/bark/push",
        ),
        ("http://bark:8080/bark/", "http://bark:8080/bark/push"),
    ] {
        assert_eq!(
            push_endpoint(server, "test-device-key").unwrap().as_str(),
            endpoint
        );
    }

    for server in [
        "ftp://bark.example.test",
        "https://test-device-key@bark.example.test",
        "https://bark.example.test/path/%74est-device-key",
        "https://bark.example.test/?device_key=test-device-key",
        "https://bark.example.test/#test-device-key",
    ] {
        let error = push_endpoint(server, "test-device-key").unwrap_err();
        assert!(!format!("{error:#}").contains("test-device-key"));
    }
}

#[test]
fn encodes_mail_metadata_and_defaults() {
    let bark = bark("https://mail.example.test");
    let mut message = mail();
    let push = encoded(&bark, &message);

    assert_eq!(push["device_key"], json!("test-device-key"));
    assert_eq!(push["title"], json!("Résumé 📎"));
    assert_eq!(push["subtitle"], json!("Pat <pat@example.test>"));
    assert_eq!(
        push["body"],
        json!("To: alias@example.test\nHello, mail recipient!")
    );
    assert_eq!(push["url"], json!("https://mail.example.test/#/inbox/42"));
    assert_eq!(
        push["icon"],
        json!("https://mail.example.test/icons/rookery-192.png")
    );
    assert_eq!(push["group"], json!("Rookery"));
    assert!(push.get("sound").is_none());
    assert!(push.get("level").is_none());

    message.subject = " ".to_owned();
    message.sender.clear();
    message.preview = Some("\n\t".to_owned());
    let push = encoded(&bark, &message);
    assert_eq!(push["title"], json!("No subject"));
    assert_eq!(push["subtitle"], json!("Unknown sender"));
    assert_eq!(push["body"], json!("To: alias@example.test"));
}

#[test]
fn sends_ordinary_bark_options_and_rejects_critical_level() {
    let configured = |level: &str| {
        Bark::new(
            "https://mail.example.test",
            "https://bark.example.test",
            "test-device-key".to_owned(),
            "Inbox".to_owned(),
            Some("minuet".to_owned()),
            Some(level.to_owned()),
        )
    };
    for level in ["active", "timeSensitive", "passive"] {
        let payload = encoded(&configured(level).unwrap(), &mail());
        assert_eq!(payload["group"], json!("Inbox"));
        assert_eq!(payload["sound"], json!("minuet"));
        assert_eq!(payload["level"], json!(level));
    }
    assert!(configured("critical").is_err());
}

#[test]
fn collapse_id_is_stable_for_one_message_on_one_instance() {
    let first = bark("https://mail.example.test");
    let second = bark("https://other.example.test");
    let mut message = mail();
    message.id = i64::MAX;

    let push = encoded(&first, &message);
    let id = push["id"].as_str().unwrap();
    assert!(id.is_ascii() && id.len() <= 64);
    assert_eq!(encoded(&first, &message)["id"], id);
    assert_ne!(encoded(&second, &message)["id"], id);
    message.id -= 1;
    assert_ne!(encoded(&first, &message)["id"], id);
}

#[test]
fn very_long_escaped_unicode_text_stays_visible_and_bounded() {
    let bark = bark("https://mail.example.test");
    let mut message = mail();
    message.subject = "📎\"&".repeat(4_000);
    message.sender = "<📧>".repeat(4_000);
    message.preview = Some("郵件📬\u{2028}".repeat(4_000));
    let push = encoded(&bark, &message);

    let title = push["title"].as_str().unwrap();
    assert!(title.starts_with("📎\"&") && title.ends_with('…'));
    let subtitle = push["subtitle"].as_str().unwrap();
    assert!(subtitle.starts_with("<📧>") && subtitle.ends_with('…'));
    let body = push["body"].as_str().unwrap();
    assert!(body.starts_with("To: alias@example.test\n郵件📬") && body.ends_with('…'));
}

#[test]
fn preserves_a_long_recipient_with_characters_bark_escapes() {
    let bark = bark("https://mail.example.test");
    let mut message = mail();
    message.recipient = format!(
        "{}@{}.{}.test",
        "&".repeat(64),
        "a".repeat(63),
        "b".repeat(63)
    );
    message.preview = None;

    assert_eq!(
        encoded(&bark, &message)["body"],
        format!("To: {}", message.recipient)
    );
}

#[test]
fn classifies_provider_replies_and_redacts_the_device_key() {
    let check = |body: &[u8], delay| {
        check_push_response(reqwest::StatusCode::OK, body, "test-device-key", delay)
    };
    assert!(check(br#"{"code":200,"message":"success"}"#, None).is_ok());
    let malformed = check(br#"{"code":"test-device-key"}"#, None).unwrap_err();
    let SendFailure::Permanent(cause) = malformed else {
        panic!("invalid Bark response must be a permanent failure");
    };
    assert!(!format!("{cause:#}").contains("test-device-key"));

    let retry_delay = Duration::from_secs(17);
    for code in [408, 429, 500, 503] {
        let body = format!(r#"{{"code":{code}}}"#);
        let failure = check(body.as_bytes(), Some(retry_delay)).unwrap_err();
        assert!(matches!(
            failure,
            SendFailure::Temporary { retry_after: Some(delay), .. } if delay == retry_delay
        ));
    }
    for code in [201, 400, 401, 403, 404, 413] {
        let body = format!(r#"{{"code":{code}}}"#);
        let failure = check(body.as_bytes(), Some(retry_delay)).unwrap_err();
        assert!(matches!(failure, SendFailure::Permanent(_)));
    }
    let rejected = check_push_response(
        reqwest::StatusCode::BAD_REQUEST,
        br#"{"code":400,"message":"unregistered device test-device-key"}"#,
        "test-device-key",
        None,
    );
    let Err(SendFailure::Permanent(error)) = rejected else {
        panic!("expected a rejected device")
    };
    assert!(error.to_string().contains("unregistered device [REDACTED]"));
    assert!(!error.to_string().contains("test-device-key"));
    let unavailable = check_push_response(
        reqwest::StatusCode::SERVICE_UNAVAILABLE,
        b"Service offline",
        "test-device-key",
        Some(retry_delay),
    );
    assert!(
        matches!(unavailable, Err(SendFailure::Temporary { retry_after: Some(delay), .. }) if delay == retry_delay)
    );
}

#[test]
fn accepts_both_retry_after_formats() {
    let time = "Wed, 21 Oct 2015 07:28:00 GMT";
    let now = httpdate::parse_http_date(time).unwrap();
    assert_eq!(
        parse_retry_after("  17 ", now),
        Some(Duration::from_secs(17))
    );
    assert_eq!(
        parse_retry_after("Wed, 21 Oct 2015 07:28:17 GMT", now),
        Some(Duration::from_secs(17))
    );
    assert_eq!(
        parse_retry_after(time, UNIX_EPOCH),
        Some(now.duration_since(UNIX_EPOCH).unwrap())
    );
    assert_eq!(
        parse_retry_after("Wed, 21 Oct 2015 07:27:00 GMT", now),
        Some(Duration::ZERO)
    );
    assert_eq!(parse_retry_after("later", now), None);
}
