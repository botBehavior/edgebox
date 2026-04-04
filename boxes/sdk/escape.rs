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

/// Validate and sanitize a URL for use in href attributes.
/// Rejects dangerous schemes (javascript:, data:, vbscript:) and returns "#"
/// for any rejected URL. Passes through http:, https:, mailto:, and relative URLs.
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

    trimmed.to_string()
}
