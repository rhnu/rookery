use super::*;

#[test]
fn temporary_failures_wait_at_least_the_providers_retry_interval() {
    let first = retry_delay(1, None).unwrap();
    assert!(!first.is_zero());
    assert!(retry_delay(2, None).unwrap() > first);
    let requested = Duration::from_secs(900);
    assert_eq!(retry_delay(1, Some(requested)), Some(requested));
    assert_eq!(retry_delay(1, Some(Duration::ZERO)), Some(first));
}

#[test]
fn stale_and_exhausted_notifications_stop_retrying() {
    assert_eq!(retry_delay(MAX_NOTIFICATION_ATTEMPTS, None), None);
    assert_eq!(retry_delay(1, Some(Duration::MAX)), None);
}
