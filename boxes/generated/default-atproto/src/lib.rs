// default-atproto — the fallback Box for handles that resolve to an atproto
// identity but haven't been customized via /edit. Renders a richer view
// leaning on Bluesky-sourced data: banner, avatar, handle chip, social
// counts, join date, pinned post, recent posts.
//
// No custom actors, no Matter writes — read-only presentation derived
// entirely from the Host API input.

#[path = "../../../sdk/box_sdk.rs"]
mod sdk;
#[path = "../../../sdk/escape.rs"]
mod escape;
#[path = "../../../sdk/rich.rs"]
mod rich;

use escape::{escape_html, sanitize_url};
use rich::{render_post_content, render_embed, render_interaction_bar, render_repost_banner};
use sdk::Input;

fn render_page(input: Input) -> String {
    let mut html = String::with_capacity(8192);

    html.push_str("<!DOCTYPE html><html><head>");
    html.push_str("<meta charset=\"utf-8\">");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
    html.push_str(&format!(
        "<title>@{}</title>",
        escape_html(&input.profile.username),
    ));
    html.push_str("</head><body>");

    // Inline styles scoped to this Box — the platform CSS (.lb-*) still cascades in.
    html.push_str("<style>");
    html.push_str(r#"
.lb-box{max-width:640px;margin:0 auto;padding:0 1rem 2rem 1rem;font-family:system-ui,sans-serif;color:var(--lb-text,#1f2937)}
.lb-hero{position:relative;margin:0 -1rem 3rem -1rem}
.lb-hero-banner{display:block;width:100%;height:180px;object-fit:cover;background:linear-gradient(135deg,#667eea,#764ba2)}
.lb-hero-banner.empty{height:120px}
.lb-hero-avatar-wrap{position:absolute;left:1.25rem;bottom:-2.25rem;width:88px;height:88px;border-radius:50%;background:var(--lb-bg,#fff);padding:4px;box-shadow:0 2px 8px rgba(0,0,0,0.1)}
.lb-hero-avatar{width:100%;height:100%;border-radius:50%;object-fit:cover;background:var(--lb-bg-muted,#fafafa)}
.lb-identity{padding:0 0.25rem;margin-bottom:1.25rem}
.lb-identity h1{margin:0;font-size:1.4rem;font-weight:700;line-height:1.2}
.lb-identity .lb-handle{color:var(--lb-text-secondary,#6b7280);font-size:0.95rem;display:block;margin-top:2px}
.lb-identity .lb-bio{margin-top:0.5rem;line-height:1.5;white-space:pre-wrap;word-wrap:break-word}
.lb-stats{display:flex;gap:1.25rem;margin:0.75rem 0.25rem 1.5rem 0.25rem;font-size:0.88rem}
.lb-stat{color:var(--lb-text-secondary,#6b7280)}
.lb-stat strong{color:var(--lb-text,#1f2937);font-weight:600}
.lb-joined{font-size:0.8rem;color:var(--lb-text-tertiary,#9ca3af);margin-bottom:1rem;padding:0 0.25rem}
.lb-section-label{font-size:0.72rem;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:var(--lb-text-tertiary,#9ca3af);margin:1.25rem 0 0.5rem 0.25rem}
.lb-pinned{position:relative}
.lb-pinned::before{content:"📌 Pinned";display:block;font-size:0.72rem;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:var(--lb-text-tertiary,#9ca3af);margin-bottom:0.35rem}
.lb-footer-cta{margin-top:2rem;padding:0.9rem 1rem;border:1px dashed var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);font-size:0.85rem;color:var(--lb-text-secondary,#6b7280);text-align:center}
.lb-footer-cta a{color:var(--lb-primary,#2563eb);text-decoration:none;font-weight:500}
.lb-footer-cta a:hover{text-decoration:underline}
"#);
    html.push_str("</style>");

    html.push_str("<div class=\"lb-box\">");

    // Hero: banner + overlaid avatar.
    html.push_str("<div class=\"lb-hero\">");
    if let Some(banner) = input.profile.banner_url.as_deref() {
        if !banner.is_empty() {
            html.push_str(&format!(
                "<img class=\"lb-hero-banner\" src=\"{}\" alt=\"\" loading=\"lazy\">",
                sanitize_url(banner),
            ));
        } else {
            html.push_str("<div class=\"lb-hero-banner empty\"></div>");
        }
    } else {
        html.push_str("<div class=\"lb-hero-banner empty\"></div>");
    }
    html.push_str("<div class=\"lb-hero-avatar-wrap\">");
    if let Some(avatar) = input.profile.avatar_url.as_deref() {
        if !avatar.is_empty() {
            html.push_str(&format!(
                "<img class=\"lb-hero-avatar\" src=\"{}\" alt=\"\" loading=\"lazy\">",
                sanitize_url(avatar),
            ));
        } else {
            html.push_str("<div class=\"lb-hero-avatar\"></div>");
        }
    } else {
        html.push_str("<div class=\"lb-hero-avatar\"></div>");
    }
    html.push_str("</div>");
    html.push_str("</div>");

    // Identity: display name + handle + bio.
    html.push_str("<div class=\"lb-identity\">");
    html.push_str(&format!(
        "<h1>{}</h1>",
        escape_html(if input.profile.display_name.is_empty() {
            &input.profile.username
        } else {
            &input.profile.display_name
        }),
    ));
    html.push_str(&format!(
        "<span class=\"lb-handle\">@{}</span>",
        escape_html(&input.profile.username),
    ));
    if !input.profile.bio.is_empty() {
        html.push_str(&format!(
            "<div class=\"lb-bio\">{}</div>",
            escape_html(&input.profile.bio),
        ));
    }
    html.push_str("</div>");

    // Stats row (only shown when counts exist).
    if input.profile.followers_count
        | input.profile.follows_count
        | input.profile.posts_count
        != 0
    {
        html.push_str("<div class=\"lb-stats\">");
        html.push_str(&format!(
            "<span class=\"lb-stat\"><strong>{}</strong> posts</span>",
            format_count(input.profile.posts_count),
        ));
        html.push_str(&format!(
            "<span class=\"lb-stat\"><strong>{}</strong> following</span>",
            format_count(input.profile.follows_count),
        ));
        html.push_str(&format!(
            "<span class=\"lb-stat\"><strong>{}</strong> followers</span>",
            format_count(input.profile.followers_count),
        ));
        html.push_str("</div>");
    }

    // "on atproto since YYYY-MM-DD"
    if let Some(joined) = input.profile.joined_at.as_deref() {
        if joined.len() >= 10 {
            html.push_str(&format!(
                "<div class=\"lb-joined\">on atproto since {}</div>",
                escape_html(&joined[..10]),
            ));
        }
    }

    // Pinned post.
    if let Some(pinned) = input.profile.pinned_post.as_ref() {
        html.push_str("<section class=\"lb-posts\">");
        html.push_str("<article class=\"lb-post lb-pinned\">");
        html.push_str(&render_repost_banner(pinned));
        if let Some(author) = &pinned.author {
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
        if !pinned.content.is_empty() {
            html.push_str("<p class=\"lb-post-content\">");
            html.push_str(&render_post_content(&pinned.content, &pinned.facets));
            html.push_str("</p>");
        }
        for embed in &pinned.embeds {
            html.push_str(&render_embed(embed));
        }
        html.push_str(&render_interaction_bar(pinned));
        html.push_str("</article>");
        html.push_str("</section>");
    }

    // Recent posts (first 10).
    if !input.posts.is_empty() {
        html.push_str("<div class=\"lb-section-label\">Recent posts</div>");
        html.push_str("<section class=\"lb-posts\">");
        for post in input.posts.iter().take(10) {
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
        }
        html.push_str("</section>");
    }

    // Links list (if the user has any on com.linkbox.profile).
    if !input.links.is_empty() {
        html.push_str("<div class=\"lb-section-label\">Links</div>");
        html.push_str("<nav class=\"lb-links\">");
        for link in &input.links {
            html.push_str(&format!(
                "<a href=\"{}\" rel=\"noopener noreferrer\" target=\"_blank\">{}</a><br>",
                sanitize_url(&link.url),
                escape_html(&link.label),
            ));
        }
        html.push_str("</nav>");
    }

    // Soft CTA: hint that the page is derived; owner can claim and customize.
    if !input.viewer.is_owner {
        html.push_str(&format!(
            "<div class=\"lb-footer-cta\">This page is auto-derived from @{}'s atproto profile. <a href=\"/login\">Claim and customize</a> on linkBox.</div>",
            escape_html(&input.profile.username),
        ));
    } else {
        html.push_str("<div class=\"lb-footer-cta\">This is the default view — <a href=\"/@");
        html.push_str(&escape_html(&input.profile.username));
        html.push_str("/edit\">open the editor</a> to customize your Box.</div>");
    }

    html.push_str("</div>");
    html.push_str("</body></html>");
    html
}

// Compact thousands/millions formatting for social counts. Integer math only
// — wasm-opt -Os rejects f64-to-int conversions (i32.trunc_sat_f64_u) without
// the non-trapping-float-to-int feature flag.
// 1234 -> "1.2K", 1_500_000 -> "1.5M".
fn format_count(n: u32) -> String {
    if n < 1000 {
        return n.to_string();
    }
    if n < 1_000_000 {
        let tenths = n / 100; // 1234 -> 12, 1999 -> 19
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
