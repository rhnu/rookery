use axum::http::HeaderValue;

use super::*;

#[test]
fn normalizes_browser_origins() {
    for (input, expected, https) in [
        ("HTTPS://Example.test:443/", "https://example.test", true),
        (
            "https://example.test:8443",
            "https://example.test:8443",
            true,
        ),
        ("http://LOCALHOST:5173/", "http://localhost:5173", false),
        ("http://127.0.0.1:8080", "http://127.0.0.1:8080", false),
        ("http://[0:0:0:0:0:0:0:1]:80/", "http://[::1]", false),
    ] {
        let origin = SiteOrigin::parse(input).unwrap();
        assert_eq!(origin.as_str(), expected);
        assert_eq!(origin.is_https(), https);
    }
}

#[test]
fn rejects_non_origins_and_non_loopback_http() {
    for input in [
        "",
        "https:example.test",
        "https:///example.test",
        "https://example.test/..",
        "https://example.test//",
        "https://example.test/path",
        "https://example.test/?",
        "https://example.test/#",
        "https://@example.test",
        "https://user:password@example.test",
        "https://example.test\\",
        "https://example.test\t",
        "https://example.test:65536",
        "ftp://localhost",
        "http://example.test",
        "http://localhost.example.test",
        "http://192.168.0.1",
        "http://[::]",
    ] {
        assert!(SiteOrigin::parse(input).is_err(), "accepted {input:?}");
    }
}

#[test]
fn matches_only_one_exact_origin_header() {
    let origin = SiteOrigin::parse("https://example.test/").unwrap();
    let mut headers = HeaderMap::new();
    assert!(!origin.matches(&headers));

    for value in [
        "null",
        "https://other.test",
        "https://example.test:8443",
        "https://example.test/",
        "https://example.test, https://other.test",
        "https://example.test https://other.test",
    ] {
        headers.insert(header::ORIGIN, HeaderValue::from_static(value));
        assert!(!origin.matches(&headers), "accepted {value:?}");
    }

    let valid = HeaderValue::from_static("https://example.test");
    headers.insert(header::ORIGIN, valid.clone());
    assert!(origin.matches(&headers));
    headers.append(header::ORIGIN, valid);
    assert!(!origin.matches(&headers));
}
