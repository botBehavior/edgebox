//! Rich post-content rendering: content-with-facets (links/mentions/tags),
//! embeds (images, external cards, quotes). All output is HTML-escaped;
//! URLs are sanitized via `sanitize_url`. Input structure matches
//! box_sdk::{Facet, Embed}.

use super::escape::{escape_html, sanitize_url};
use super::sdk::{Embed, Facet};

/// Render a content string interleaved with facet spans. Facet byte ranges
/// refer to UTF-8 bytes in `content`. Unknown facet types are rendered as
/// plain escaped text (no injection risk — escape_html covers it).
pub fn render_post_content(content: &str, facets: &[Facet]) -> String {
    if facets.is_empty() {
        return escape_html(content);
    }

    // Sort by byte_start; non-overlapping assumption matches atproto's spec.
    let mut sorted: Vec<Facet> = facets.iter().cloned().collect();
    sorted.sort_by_key(|f| f.byte_start);

    let bytes = content.as_bytes();
    let mut out = String::with_capacity(content.len() + 64);
    let mut cursor = 0usize;

    for facet in sorted.iter() {
        let start = facet.byte_start.min(bytes.len());
        let end = facet.byte_end.min(bytes.len());
        if end <= cursor || start < cursor {
            continue; // skip overlapping or malformed
        }
        // Plain text before this facet.
        if start > cursor {
            if let Ok(slice) = std::str::from_utf8(&bytes[cursor..start]) {
                out.push_str(&escape_html(slice));
            }
        }
        // Facet body.
        let span_text = std::str::from_utf8(&bytes[start..end])
            .unwrap_or("")
            .to_string();
        out.push_str(&render_facet_span(facet, &span_text));
        cursor = end;
    }

    // Trailing plain text after the last facet.
    if cursor < bytes.len() {
        if let Ok(slice) = std::str::from_utf8(&bytes[cursor..]) {
            out.push_str(&escape_html(slice));
        }
    }

    out
}

fn render_facet_span(facet: &Facet, body: &str) -> String {
    let escaped = escape_html(body);
    match facet.facet_type.as_str() {
        "link" => {
            let href = facet.uri.as_deref().unwrap_or("");
            format!(
                "<a class=\"lb-facet-link\" href=\"{}\" rel=\"noopener noreferrer\" target=\"_blank\">{}</a>",
                sanitize_url(href), escaped,
            )
        }
        "mention" => {
            // Prefer a resolved handle if present, else DID, else span as plain.
            if let Some(handle) = facet.handle.as_deref() {
                if !handle.is_empty() {
                    return format!(
                        "<a class=\"lb-facet-mention\" href=\"/@{}\">{}</a>",
                        escape_html(handle), escaped,
                    );
                }
            }
            format!("<span class=\"lb-facet-mention\">{}</span>", escaped)
        }
        "tag" => {
            let tag = facet.tag.as_deref().unwrap_or("");
            if tag.is_empty() {
                escaped
            } else {
                format!(
                    "<a class=\"lb-facet-tag\" href=\"/tag/{}\">{}</a>",
                    escape_html(tag), escaped,
                )
            }
        }
        _ => escaped,
    }
}

pub fn render_embed(embed: &Embed) -> String {
    match embed.embed_type.as_str() {
        "image" => {
            let url = embed.url.as_deref().unwrap_or("");
            let alt = embed.alt.as_deref().unwrap_or("");
            if url.is_empty() {
                String::new()
            } else {
                format!(
                    "<figure class=\"lb-embed lb-embed-image\"><img src=\"{}\" alt=\"{}\" loading=\"lazy\"></figure>",
                    sanitize_url(url), escape_html(alt),
                )
            }
        }
        "external" => {
            let url = embed.url.as_deref().unwrap_or("");
            let title = embed.title.as_deref().unwrap_or("");
            let desc = embed.description.as_deref().unwrap_or("");
            if url.is_empty() {
                return String::new();
            }
            let mut out = String::from("<a class=\"lb-embed lb-embed-external\" href=\"");
            out.push_str(&sanitize_url(url));
            out.push_str("\" rel=\"noopener noreferrer\" target=\"_blank\">");
            if !title.is_empty() {
                out.push_str("<strong class=\"lb-embed-title\">");
                out.push_str(&escape_html(title));
                out.push_str("</strong>");
            }
            if !desc.is_empty() {
                out.push_str("<span class=\"lb-embed-desc\">");
                out.push_str(&escape_html(desc));
                out.push_str("</span>");
            }
            out.push_str("</a>");
            out
        }
        "quote" => {
            let uri = embed.uri.as_deref().unwrap_or("");
            if uri.is_empty() {
                String::new()
            } else {
                format!(
                    "<blockquote class=\"lb-embed lb-embed-quote\"><a href=\"{}\">{}</a></blockquote>",
                    sanitize_url(uri), escape_html(uri),
                )
            }
        }
        _ => String::new(),
    }
}
