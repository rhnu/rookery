use axum::http::{HeaderMap, HeaderValue};

use super::RemoteContent;

#[test]
fn only_allow_remote_resources_for_an_authorized_reader() {
    let mut headers = HeaderMap::new();
    headers.insert("sec-fetch-dest", HeaderValue::from_static("iframe"));
    headers.insert("sec-fetch-site", HeaderValue::from_static("same-origin"));

    for (mode, saved, allow) in [
        (RemoteContent::default(), false, false),
        (RemoteContent::default(), true, false),
        (RemoteContent::Auto, false, false),
        (RemoteContent::Auto, true, true),
        (RemoteContent::Once, false, true),
    ] {
        let policy = mode.policy(saved, &headers);
        let sources = |directive: &str| {
            policy
                .split(';')
                .map(str::trim)
                .find_map(|entry| entry.strip_prefix(directive))
                .unwrap()
        };
        for directive in ["img-src ", "style-src ", "font-src "] {
            let has = |scheme| sources(directive).split_whitespace().any(|s| s == scheme);
            assert_eq!(has("https:"), allow);
            assert!(!has("http:"));
        }
        assert!(sources("img-src ").contains("data:"));
        assert!(sources("style-src ").contains("'unsafe-inline'"));
        assert_eq!(sources("default-src "), "'none'");
        assert_eq!(sources("form-action "), "'none'");
        assert!(!sources("sandbox ").contains("allow-scripts"));
        assert!(!sources("sandbox ").contains("allow-same-origin"));
    }
    headers.insert("sec-fetch-dest", HeaderValue::from_static("document"));
    assert!(
        !RemoteContent::Once
            .policy(true, &headers)
            .contains("https:")
    );
    headers.insert("sec-fetch-dest", HeaderValue::from_static("iframe"));
    headers.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
    assert!(
        !RemoteContent::Once
            .policy(false, &headers)
            .contains("https:")
    );
}
