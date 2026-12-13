/// HTML-escape a user-provided string. Covers the five characters that can
/// break out of text content or attribute values: & < > " '
/// Ampersand is replaced first to avoid double-escaping.
pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(c),
        }
    }
    out
}

/// Validate and sanitize a URL for direct use inside a double- or
/// single-quoted HTML attribute (href, src, data-*).
/// Rejects dangerous schemes (javascript:, data:, vbscript:, unknown schemes)
/// and returns "#" for any rejected URL. Allowed URLs (http:, https:, mailto:,
/// tel:, ftp: and relative URLs) are returned HTML-escaped, so a quote or
/// angle bracket in the URL cannot end the attribute. Do not escape_html()
/// the result again.
pub fn sanitize_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return "#".to_string();
    }

    // Extract scheme portion (everything before the first colon)
    if let Some(colon_pos) = trimmed.find(':') {
        let scheme = trimmed[..colon_pos]
            .trim()
            .to_ascii_lowercase();

        // Strip any whitespace/control chars that might be used to bypass checks
        let scheme_clean: String = scheme.chars().filter(|c| !c.is_whitespace() && !c.is_control()).collect();

        match scheme_clean.as_str() {
            "javascript" | "data" | "vbscript" => return "#".to_string(),
            "http" | "https" | "mailto" | "tel" | "ftp" => {}
            _ => {
                // Unknown scheme — reject if it looks like a scheme (all alpha before colon)
                if scheme_clean.chars().all(|c| c.is_ascii_alphabetic()) {
                    return "#".to_string();
                }
            }
        }
    }

    escape_html(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_html_covers_attribute_breakers() {
        assert_eq!(escape_html(r#"<a href="x">'&'"#), "&lt;a href=&quot;x&quot;&gt;&#x27;&amp;&#x27;");
    }

    #[test]
    fn sanitize_url_rejects_dangerous_schemes() {
        for bad in [
            "javascript:alert(1)",
            "JaVaScRiPt:alert(1)",
            " java\tscript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "evil:payload",
        ] {
            assert_eq!(sanitize_url(bad), "#", "{bad}");
        }
        assert_eq!(sanitize_url(""), "#");
        assert_eq!(sanitize_url("   "), "#");
    }

    #[test]
    fn sanitize_url_output_cannot_break_out_of_an_attribute() {
        let out = sanitize_url(r#"https://x.example/a.png" onerror="alert(1)"#);
        assert!(!out.contains('"'), "{out}");
        assert_eq!(out, "https://x.example/a.png&quot; onerror=&quot;alert(1)");
        let out = sanitize_url("https://x.example/'><script>");
        assert!(!out.contains('\'') && !out.contains('<') && !out.contains('>'), "{out}");
    }

    #[test]
    fn sanitize_url_neutralises_entity_encoded_schemes() {
        // A browser would decode &#58; to ':' inside an attribute.
        assert_eq!(sanitize_url("javascript&#58;alert(1)"), "javascript&amp;#58;alert(1)");
    }

    #[test]
    fn sanitize_url_keeps_ordinary_urls_working() {
        assert_eq!(sanitize_url("https://a.example/p?x=1&y=2"), "https://a.example/p?x=1&amp;y=2");
        assert_eq!(sanitize_url("mailto:me@example.com"), "mailto:me@example.com");
        assert_eq!(sanitize_url("assets/cover.jpg"), "assets/cover.jpg");
    }
}
