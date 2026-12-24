//! Optional paired desktop publisher, shared by GPUI and Tauri. It receives no mail bodies.
//! A gateway credential grants publish-only access to one pairing. Never follow redirects.
use std::time::Duration;
use url::Url;
use zeroize::Zeroizing;

struct Publisher {
    url: Url,
    key: Zeroizing<String>,
}

impl Publisher {
    fn configured(email: &str) -> Option<Self> {
        let accounts = std::env::var("WAFT_PUSH_ACCOUNTS").ok()?;
        if !accounts
            .split(',')
            .any(|s| !s.trim().is_empty() && s.trim().eq_ignore_ascii_case(email))
        {
            return None;
        }
        Self::new(
            &std::env::var("WAFT_PUSH_URL").ok()?,
            Zeroizing::new(std::env::var("WAFT_PUSH_PUBLISHER").ok()?),
        )
    }

    fn new(origin: &str, key: Zeroizing<String>) -> Option<Self> {
        let mut url = Url::parse(origin).ok()?;
        if url.scheme() != "https"
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
            || key.len() != 43
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return None;
        }
        url.set_path("/v1/events");
        Some(Self { url, key })
    }

    async fn send(self) -> Result<(), ()> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| ())?;
        let body = serde_json::json!({ "eventId": uuid::Uuid::new_v4().to_string() });
        for attempt in 0..3 {
            if attempt != 0 {
                tokio::time::sleep(Duration::from_secs(2_u64.pow(attempt))).await;
            }
            let response = client
                .post(self.url.clone())
                .bearer_auth(self.key.as_str())
                .json(&body)
                .send()
                .await;
            if let Ok(response) = response {
                if response.status().is_success() {
                    return Ok(());
                }
                if !response.status().is_server_error() {
                    break;
                }
            }
        }
        Err(())
    }
}

/// Called once for an eligible round, independently of desktop focus or banner preferences.
pub(super) fn notify(email: &str) {
    if let Some(publisher) = Publisher::configured(email) {
        tokio::spawn(async move {
            if publisher.send().await.is_err() {
                tracing::warn!("could not deliver a paired-device notification");
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paired_gateway_requires_a_bare_https_origin_and_a_scoped_token() {
        let key = Zeroizing::new("z".repeat(43));
        let valid = Publisher::new("https://push.example.test:8443", key.clone()).unwrap();
        assert_eq!(
            valid.url.as_str(),
            "https://push.example.test:8443/v1/events"
        );
        for origin in [
            "http://example.test",
            "https://u:p@example.test",
            "https://example.test/api",
            "https://example.test?a=b",
            "https://example.test#fragment",
            "file:///tmp",
        ] {
            assert!(Publisher::new(origin, key.clone()).is_none());
        }
        assert!(Publisher::new("https://example.test", Zeroizing::new("abc".into())).is_none());
        assert!(Publisher::new("https://example.test", Zeroizing::new(" ".repeat(43))).is_none());
    }
}
