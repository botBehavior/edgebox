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
        "quote" => render_quote(embed),
        _ => String::new(),
    }
}

fn render_quote(embed: &Embed) -> String {
    let uri = embed.uri.as_deref().unwrap_or("");
    let quoted_text = embed.quoted_text.as_deref().unwrap_or("");
    // Link-only fallback when the AppView couldn't hydrate the quoted post.
    if quoted_text.is_empty() {
        if uri.is_empty() {
            return String::new();
        }
        return format!(
            "<blockquote class=\"lb-embed lb-embed-quote\"><a href=\"{}\">{}</a></blockquote>",
            sanitize_url(uri), escape_html(uri),
        );
    }
    let mut out = String::from("<div class=\"lb-embed lb-embed-quote lb-quote-hydrated\">");
    if let Some(author) = &embed.quoted_author {
        out.push_str("<header class=\"lb-quote-author\">");
        if let Some(avatar) = author.avatar_url.as_deref() {
            if !avatar.is_empty() {
                out.push_str(&format!(
                    "<img class=\"lb-avatar lb-avatar-sm\" src=\"{}\" alt=\"\">",
                    sanitize_url(avatar),
                ));
            }
        }
        let display = author.display_name.as_deref().unwrap_or_else(|| author.handle.as_deref().unwrap_or(""));
        if !display.is_empty() {
            out.push_str(&format!("<span class=\"lb-name\">{}</span>", escape_html(display)));
        }
        if let Some(handle) = author.handle.as_deref() {
            if !handle.is_empty() {
                out.push_str(&format!(" <span class=\"lb-handle\">@{}</span>", escape_html(handle)));
            }
        }
        out.push_str("</header>");
    }
    out.push_str("<div class=\"lb-quote-text\">");
    out.push_str(&escape_html(quoted_text));
    out.push_str("</div>");
    out.push_str("</div>");
    out
}

// Full <article class="lb-post"> body: repost banner (if any), author chip,
// title (if any), content with facet spans, embeds, time, interaction bar.
// Mirrors the inline rendering the posts view used to do, so the posts view
// and the feed view (tabs) emit identical post markup.
pub fn render_post_article(post: &super::sdk::Post) -> String {
    let mut html = String::with_capacity(512);
    html.push_str("<article class=\"lb-post\">");
    html.push_str(&render_repost_banner(post));
    if let Some(author) = &post.author {
        html.push_str("<header class=\"lb-post-author\">");
        if let Some(avatar) = author.avatar_url.as_deref() {
            if !avatar.is_empty() {
                html.push_str(&format!(
                    "<img class=\"lb-avatar\" src=\"{}\" alt=\"\">",
                    sanitize_url(avatar),
                ));
            }
        }
        let display = author.display_name.as_deref().unwrap_or_else(|| author.handle.as_deref().unwrap_or(""));
        if !display.is_empty() {
            html.push_str(&format!("<span class=\"lb-name\">{}</span>", escape_html(display)));
        }
        if let Some(handle) = author.handle.as_deref() {
            if !handle.is_empty() {
                html.push_str(&format!(
                    " <span class=\"lb-handle\">@{}</span>",
                    escape_html(handle),
                ));
            }
        }
        html.push_str("</header>");
    }
    if !post.title.is_empty() {
        html.push_str(&format!(
            "<h2 class=\"lb-post-title\">{}</h2>",
            escape_html(&post.title),
        ));
    }
    if !post.content.is_empty() {
        html.push_str("<p class=\"lb-post-content\">");
        html.push_str(&render_post_content(&post.content, &post.facets));
        html.push_str("</p>");
    }
    for embed in &post.embeds {
        html.push_str(&render_embed(embed));
    }
    if !post.created_at.is_empty() {
        html.push_str(&format!(
            "<time class=\"lb-post-time\">{}</time>",
            escape_html(&post.created_at),
        ));
    }
    html.push_str(&render_interaction_bar(post));
    html.push_str("</article>");
    html
}

// Returns true if a post has at least one image embed. Used by the feed
// view's Media tab to filter posts+replies by "has media".
pub fn post_has_image_embed(post: &super::sdk::Post) -> bool {
    post.embeds.iter().any(|e| e.embed_type == "image")
}

// Interaction bar: like / repost / reply buttons with hydrated counts and
// viewer-state reflecting the user's existing likes/reposts. Clicks are
// handled by client-side JS that POSTs to /api/interact/*.
pub fn render_interaction_bar(post: &super::sdk::Post) -> String {
    let uri = match post.uri.as_deref() {
        Some(u) if !u.is_empty() => u,
        _ => return String::new(),
    };
    render_interaction_bar_raw(
        uri,
        post.cid.as_deref().unwrap_or(""),
        post.like_count,
        post.repost_count,
        post.reply_count,
        post.viewer_like_uri.as_deref(),
        post.viewer_repost_uri.as_deref(),
    )
}

// Primitive-arg version used by FeedBox (which carries post metadata in its
// own struct, not sdk::Post). Same HTML output as render_interaction_bar.
pub fn render_interaction_bar_raw(
    uri: &str,
    cid: &str,
    like_count: u32,
    repost_count: u32,
    reply_count: u32,
    viewer_like_uri: Option<&str>,
    viewer_repost_uri: Option<&str>,
) -> String {
    if uri.is_empty() {
        return String::new();
    }
    let liked = viewer_like_uri.map(|s| !s.is_empty()).unwrap_or(false);
    let reposted = viewer_repost_uri.map(|s| !s.is_empty()).unwrap_or(false);
    let like_rkey = viewer_like_uri.map(rkey_from_uri).unwrap_or_default();
    let repost_rkey = viewer_repost_uri.map(rkey_from_uri).unwrap_or_default();

    let mut out = String::from("<div class=\"lb-actions\" data-lb-post-uri=\"");
    out.push_str(&escape_html(uri));
    out.push_str("\" data-lb-post-cid=\"");
    out.push_str(&escape_html(cid));
    out.push_str("\">");
    out.push_str(&format!(
        "<button type=\"button\" class=\"lb-action lb-action-reply\" data-lb-act=\"reply\" aria-label=\"Reply\">&#128172; <span class=\"lb-action-count\">{}</span></button>",
        reply_count,
    ));
    out.push_str(&format!(
        "<button type=\"button\" class=\"lb-action lb-action-repost{}\" data-lb-act=\"{}\" data-lb-rkey=\"{}\" aria-label=\"Repost\">&#128257; <span class=\"lb-action-count\">{}</span></button>",
        if reposted { " is-active" } else { "" },
        if reposted { "unrepost" } else { "repost" },
        escape_html(&repost_rkey),
        repost_count,
    ));
    // Quote (compose a new post that embeds the target). No viewer state —
    // any number of quote-reposts can exist; we don't track the viewer's own.
    out.push_str(
        "<button type=\"button\" class=\"lb-action lb-action-quote\" data-lb-act=\"quote\" aria-label=\"Quote\">&#128221;</button>",
    );
    out.push_str(&format!(
        "<button type=\"button\" class=\"lb-action lb-action-like{}\" data-lb-act=\"{}\" data-lb-rkey=\"{}\" aria-label=\"Like\">{} <span class=\"lb-action-count\">{}</span></button>",
        if liked { " is-active" } else { "" },
        if liked { "unlike" } else { "like" },
        escape_html(&like_rkey),
        if liked { "&#10084;" } else { "&#9825;" },
        like_count,
    ));
    out.push_str("</div>");
    out
}

fn rkey_from_uri(uri: &str) -> String {
    uri.rsplit('/').next().unwrap_or("").to_string()
}

// "Reposted by X" banner. Rendered as a separate row above a repost's body.
pub fn render_repost_banner(post: &super::sdk::Post) -> String {
    let author = match post.reposted_by.as_ref() {
        Some(a) => a,
        None => return String::new(),
    };
    render_repost_banner_raw(
        author.display_name.as_deref().unwrap_or(""),
        author.handle.as_deref().unwrap_or(""),
    )
}

// Compact thousands/millions formatting for social counts. Integer math only
// — wasm-opt -Os rejects f64-to-int conversions (i32.trunc_sat_f64_u) without
// the non-trapping-float-to-int feature flag.
// 1234 -> "1.2K", 1_500_000 -> "1.5M".
pub fn format_count(n: u32) -> String {
    if n < 1000 {
        return n.to_string();
    }
    if n < 1_000_000 {
        let tenths = n / 100;
        if tenths >= 1000 {
            return format!("{}K", n / 1000);
        }
        return format!("{}.{}K", tenths / 10, tenths % 10);
    }
    let tenths = n / 100_000;
    if tenths >= 1000 {
        return format!("{}M", n / 1_000_000);
    }
    format!("{}.{}M", tenths / 10, tenths % 10)
}

pub fn render_repost_banner_raw(display_name: &str, handle: &str) -> String {
    let display = if !display_name.is_empty() { display_name } else { handle };
    if display.is_empty() {
        return String::new();
    }
    if handle.is_empty() {
        format!(
            "<div class=\"lb-reposted-by\">&#128257; <strong>{}</strong> reposted</div>",
            escape_html(display),
        )
    } else {
        format!(
            "<div class=\"lb-reposted-by\">&#128257; <a href=\"/@{}\"><strong>{}</strong></a> reposted</div>",
            escape_html(handle), escape_html(display),
        )
    }
}
