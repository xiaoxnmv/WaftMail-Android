//! RFC 6068 `mailto:` URI parser for opening a prefilled compose window from external links.

use super::{ComposeMode, ComposePartial};

/// Maximum accepted byte length for an external `mailto:` URL.
pub const MAX_MAILTO_LEN: usize = 64 * 1024;

/// Returns true when `raw` (trimmed) starts with the `mailto:` scheme (case-insensitive).
pub fn is_mailto_url(raw: &str) -> bool {
    raw.trim().get(..7).is_some_and(|prefix| prefix.eq_ignore_ascii_case("mailto:"))
}

/// Returns true when `raw` (trimmed) starts with `mailto:` and fits within [`MAX_MAILTO_LEN`].
pub fn is_valid_mailto_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.len() <= MAX_MAILTO_LEN && is_mailto_url(trimmed)
}

/// Parses an RFC 6068 `mailto:` URL into a [`ComposePartial`] for a new compose window.
///
/// Literal `+` characters are preserved (RFC 6068 does not treat `+` as a space), control
/// characters are stripped from header fields, and unsupported/unsafe headers such as `from`
/// or `attach` are ignored.
pub fn parse_mailto(raw: &str) -> Option<ComposePartial> {
    let trimmed = raw.trim();
    if !is_valid_mailto_url(trimmed) {
        return None;
    }
    let rest = &trimmed[7..];
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));

    let mut to = Vec::new();
    let mut cc = Vec::new();
    let mut bcc = Vec::new();
    let mut subject = None;
    let mut html_body = None;

    push_addresses(&mut to, path);

    if !query.is_empty() {
        for pair in query.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (raw_key, raw_val) = pair.split_once('=').unwrap_or((pair, ""));
            let key = percent_decode(raw_key);
            match key.trim().to_ascii_lowercase().as_str() {
                "to" => push_addresses(&mut to, raw_val),
                "cc" => push_addresses(&mut cc, raw_val),
                "bcc" => push_addresses(&mut bcc, raw_val),
                "subject" => {
                    let cleaned = strip_controls(&percent_decode(raw_val));
                    if !cleaned.is_empty() {
                        subject = Some(cleaned);
                    }
                }
                "body" => {
                    let decoded = strip_body_controls(&percent_decode(raw_val));
                    let html = super::reply::plain_text_to_quote_html(&decoded);
                    if !html.is_empty() {
                        html_body = Some(html);
                    }
                }
                _ => {}
            }
        }
    }

    Some(ComposePartial {
        mode: Some(ComposeMode::New),
        to: (!to.is_empty()).then_some(to),
        cc: (!cc.is_empty()).then_some(cc),
        bcc: (!bcc.is_empty()).then_some(bcc),
        subject,
        html_body,
        ..ComposePartial::default()
    })
}

fn push_addresses(target: &mut Vec<String>, raw_list: &str) {
    let decoded = percent_decode(raw_list);
    for part in decoded.split(',') {
        let addr = strip_controls(part.trim());
        let addr = addr.trim();
        if addr.is_empty() {
            continue;
        }
        if !target.iter().any(|existing| existing.eq_ignore_ascii_case(addr)) {
            target.push(addr.to_owned());
        }
    }
}

fn strip_controls(value: &str) -> String {
    value.chars().filter(|&c| !c.is_control()).collect()
}

fn strip_body_controls(value: &str) -> String {
    value.chars().filter(|&c| matches!(c, '\r' | '\n' | '\t') || !c.is_control()).collect()
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_mailto_scheme_case_insensitively() {
        assert!(is_mailto_url("mailto:alice@example.com"));
        assert!(is_mailto_url("  MAILTO:alice@example.com  "));
        assert!(is_mailto_url("MailTo:"));
        assert!(!is_mailto_url("https://example.com"));
        assert!(!is_mailto_url("--minimized"));
        assert!(!is_mailto_url(""));
    }

    #[test]
    fn parses_bare_mailto_as_empty_new_compose() {
        let partial = parse_mailto("mailto:").expect("bare mailto should parse");
        assert_eq!(partial.mode, Some(ComposeMode::New));
        assert_eq!(partial.to, None);
        assert_eq!(partial.cc, None);
        assert_eq!(partial.bcc, None);
        assert_eq!(partial.subject, None);
        assert_eq!(partial.html_body, None);
    }

    #[test]
    fn parses_recipients_merges_and_deduplicates() {
        let partial = parse_mailto(
            "mailto:alice%2Btag@example.com,bob@example.com?to=ALICE%2BTAG@example.com,carol@example.com&cc=dave@example.com&bcc=eve@example.com,DAVE@example.com",
        )
        .unwrap();
        assert_eq!(
            partial.to,
            Some(vec![
                "alice+tag@example.com".to_owned(),
                "bob@example.com".to_owned(),
                "carol@example.com".to_owned(),
            ])
        );
        assert_eq!(partial.cc, Some(vec!["dave@example.com".to_owned()]));
        assert_eq!(partial.bcc, Some(vec!["eve@example.com".to_owned(), "DAVE@example.com".to_owned()]));
    }

    #[test]
    fn decodes_utf8_subject_and_body_preserving_literal_plus() {
        let partial = parse_mailto(
            "mailto:user+1@example.com?SUBJECT=C%2B%2B%20%E6%B5%8B%E8%AF%95&Body=Line%201%0D%0ALine%202%0A%0APara%202%20%2B%20more",
        )
        .unwrap();
        assert_eq!(partial.to, Some(vec!["user+1@example.com".to_owned()]));
        assert_eq!(partial.subject.as_deref(), Some("C++ 测试"));
        assert_eq!(
            partial.html_body.as_deref(),
            Some("<p>Line 1<br>Line 2</p><p>Para 2 + more</p>")
        );
    }

    #[test]
    fn escapes_html_in_body_and_strips_header_controls() {
        let partial = parse_mailto(
            "mailto:alice@example.com%0D%0ABcc:evil@example.com?subject=Hi%0D%0AX-Evil:1&body=%3Cscript%3Ealert('x')%3C/script%3E",
        )
        .unwrap();
        assert_eq!(partial.to, Some(vec!["alice@example.comBcc:evil@example.com".to_owned()]));
        assert_eq!(partial.subject.as_deref(), Some("HiX-Evil:1"));
        assert_eq!(
            partial.html_body.as_deref(),
            Some("<p>&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;</p>")
        );
    }

    #[test]
    fn ignores_unsafe_headers_and_preserves_invalid_percent() {
        let partial = parse_mailto(
            "mailto:alice@example.com?from=spoof@example.com&attach=/etc/passwd&subject=100%25%ZZ",
        )
        .unwrap();
        assert_eq!(partial.to, Some(vec!["alice@example.com".to_owned()]));
        assert_eq!(partial.account_id, None);
        assert!(partial.attachments.is_none());
        assert_eq!(partial.subject.as_deref(), Some("100%%ZZ"));
    }

    #[test]
    fn enforces_max_mailto_length() {
        let prefix = "mailto:a@b.test?subject=";
        let exact = format!("{prefix}{}", "x".repeat(MAX_MAILTO_LEN - prefix.len()));
        assert!(is_valid_mailto_url(&exact));
        let parsed = parse_mailto(&exact).expect("exact limit should parse");
        assert_eq!(parsed.subject.as_deref().map(str::len), Some(MAX_MAILTO_LEN - prefix.len()));

        let over = format!("{exact}x");
        assert!(is_mailto_url(&over));
        assert!(!is_valid_mailto_url(&over));
        assert!(parse_mailto(&over).is_none());
    }

    #[test]
    fn handles_truncated_invalid_utf8_and_double_encoded_percent() {
        let partial = parse_mailto("mailto:a@b.test?subject=%2520%FF%FE%E6%B5&body=end%2").unwrap();
        assert_eq!(partial.subject.as_deref(), Some("%20\u{FFFD}\u{FFFD}\u{FFFD}"));
        assert_eq!(partial.html_body.as_deref(), Some("<p>end%2</p>"));

        let trailing = parse_mailto("mailto:a@b.test?subject=abc%").unwrap();
        assert_eq!(trailing.subject.as_deref(), Some("abc%"));
    }

    #[test]
    fn respects_encoded_delimiters_and_ignores_encoded_unsafe_headers() {
        let partial = parse_mailto(
            "mailto:alice@example.com%3Fsubject=evil?&%66rom=spoof@example.com&reply-to=evil@example.com&attachment=/tmp/a&%74o=bob@example.com&cc&subject=Why?A%26B%3DC&subject=&body=x%3Dy&body=",
        )
        .unwrap();
        assert_eq!(
            partial.to,
            Some(vec!["alice@example.com?subject=evil".to_owned(), "bob@example.com".to_owned()])
        );
        assert_eq!(partial.cc, None);
        assert_eq!(partial.account_id, None);
        assert!(partial.attachments.is_none());
        assert_eq!(partial.subject.as_deref(), Some("Why?A&B=C"));
        assert_eq!(partial.html_body.as_deref(), Some("<p>x=y</p>"));
    }

    #[test]
    fn strips_body_controls_while_preserving_newlines_and_tabs() {
        let partial = parse_mailto("mailto:a@b.test?subject=%0D%0A%1B&body=A%00B%07C%1BD%7FE%09F%0A%20").unwrap();
        assert_eq!(partial.subject, None);
        assert_eq!(partial.html_body.as_deref(), Some("<p>ABCDE\tF</p>"));

        let empty_body = parse_mailto("mailto:a@b.test?body=%00%07%0A%20").unwrap();
        assert_eq!(empty_body.html_body, None);
    }

    #[test]
    fn mailto_open_compose_draft_handles_multiple_and_empty_accounts() {
        use crate::compose::{open_compose_draft, ComposeAccount};

        let accounts = vec![
            ComposeAccount { id: "recv".into(), email: "recv@example.com".into(), receive_only: true, signature: "Recv".into(), ..Default::default() },
            ComposeAccount { id: "send".into(), email: "send@example.com".into(), signature: "Best".into(), ..Default::default() },
        ];
        // Active receive-only account is skipped in favor of the sending account; bare mailto keeps signature.
        let bare = open_compose_draft(parse_mailto("mailto:").unwrap(), &accounts, Some("recv"));
        assert_eq!(bare.account_id, "send");
        assert!(bare.html_body.contains("Best"), "expected signature in bare mailto: {}", bare.html_body);

        // No accounts at all must not panic and leaves account_id empty.
        let no_acc = open_compose_draft(parse_mailto("mailto:alice@example.com").unwrap(), &[], None);
        assert_eq!(no_acc.account_id, "");
        assert_eq!(no_acc.to, vec!["alice@example.com".to_owned()]);
    }
}
