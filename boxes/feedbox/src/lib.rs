// FeedBox — Social Feed Runtime (Class B)
// Renders aggregated posts from subscribed users.
// Never executes foreign Box logic — renders Matter with local Views only.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/box_sdk.rs"]
mod sdk;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/escape.rs"]
mod escape;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/rich.rs"]
mod rich;

use escape::{escape_html, sanitize_url};
use rich::{render_post_content, render_embed, render_interaction_bar_raw, render_repost_banner_raw};
use sdk::{Facet, Embed};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeedData {
    posts: Vec<FeedPost>,
    subscriptions: Vec<String>,
    viewer_username: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FeedPost {
    #[serde(default)]
    title: String,
    #[serde(default)]
    content: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    post_type: Option<String>,
    #[serde(default)]
    artist: Option<String>,
    #[serde(default)]
    src: Option<String>,
    #[serde(default)]
    art_url: Option<String>,
    // Rich content: facets (link/mention/tag spans) + embeds (images, cards, quotes).
    // Populated by the AppView normalizer from atproto records; legacy plain-text
    // posts just leave them empty and render as plain.
    #[serde(default)]
    facets: Vec<Facet>,
    #[serde(default)]
    embeds: Vec<Embed>,
    // Interaction metadata + repost attribution (populated by the server from
    // Bluesky AppView hydration). All optional / zero when not applicable.
    #[serde(default)]
    uri: Option<String>,
    #[serde(default)]
    cid: Option<String>,
    #[serde(default)]
    like_count: u32,
    #[serde(default)]
    repost_count: u32,
    #[serde(default)]
    reply_count: u32,
    #[serde(default)]
    viewer_like_uri: Option<String>,
    #[serde(default)]
    viewer_repost_uri: Option<String>,
    #[serde(default)]
    reposted_by: Option<RepostedBy>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RepostedBy {
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    handle: Option<String>,
}

fn render_page(input: sdk::Input) -> String {
    let feed: FeedData = serde_json::from_str(&input.profile.bio).unwrap_or_else(|_| {
        FeedData { posts: vec![], subscriptions: vec![], viewer_username: None }
    });

    let is_logged_in = input.viewer.is_owner;
    let _viewer = feed.viewer_username.as_deref().unwrap_or("");

    let mut html = String::with_capacity(8192);

    html.push_str("<style>");
    html.push_str(r#"
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;color:#1a1a1a;background:#f5f5f5}
main{max-width:600px;margin:0 auto;padding:1.5rem 1rem}
h1{font-size:1.4rem;margin-bottom:1.5rem}
.post-form{background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:1rem;margin-bottom:1.5rem}
.post-form input,.post-form textarea{display:block;width:100%;padding:0.5rem;margin:0.5rem 0;border:1px solid #ccc;border-radius:4px;font-size:1rem;font-family:inherit;box-sizing:border-box}
.post-form textarea{resize:vertical;min-height:80px}
.post-form button{padding:0.5rem 1.5rem;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:1rem}
.post-form button:hover{background:#1d4ed8}
.post{background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:1rem;margin-bottom:0.75rem}
.post h3{font-size:1.1rem;margin-bottom:0.5rem}
.post p{margin-bottom:0.5rem;line-height:1.5}
.post-meta{font-size:0.85rem;color:#666}
.post-meta a{color:#2563eb;text-decoration:none}
.post-meta a:hover{text-decoration:underline}
.empty{color:#888;text-align:center;padding:3rem 1rem}
.subs{font-size:0.85rem;color:#888;margin-bottom:1rem}
"#);
    html.push_str("</style>");

    html.push_str("<main>");
    html.push_str("<h1>Feed</h1>");

    // Subscriptions indicator
    if !feed.subscriptions.is_empty() {
        html.push_str("<div class=\"subs\">Following: ");
        for (i, sub) in feed.subscriptions.iter().enumerate() {
            if i > 0 { html.push_str(", "); }
            html.push_str(&format!("<a href=\"/@{}\" style=\"color:#2563eb\">@{}</a>",
                escape_html(sub), escape_html(sub)));
        }
        html.push_str("</div>");
    }

    // Compose Micro-Actor mount point (logged in only)
    if is_logged_in {
        html.push_str(r#"<div data-actor="compose" data-actor-config="{}" data-actor-user="_shared">"#);
        // Fallback form for non-JS / SSR (replaced by Actor when Wasm loads)
        html.push_str(r#"<div class="post-form"><form method="POST" action="/feed">"#);
        html.push_str(r#"<input name="title" placeholder="Title" required maxlength="200">"#);
        html.push_str(r#"<textarea name="content" placeholder="What's on your mind?" required maxlength="5000"></textarea>"#);
        html.push_str(r#"<button type="submit">Post</button></form></div>"#);
        html.push_str("</div>");
    }

    // Posts
    if feed.posts.is_empty() {
        html.push_str("<div class=\"empty\">");
        html.push_str("<div style=\"font-size:1.5rem;margin-bottom:0.5rem\">&#x1F4ED;</div>");
        html.push_str("<p style=\"font-weight:500;margin-bottom:0.25rem\">Your feed is empty</p>");
        if is_logged_in {
            html.push_str("<p>Visit <a href=\"/marketplace\" style=\"color:#2563eb\">Explore</a> to find users and subscribe to their content.</p>");
        } else {
            html.push_str("<p><a href=\"/login\" style=\"color:#2563eb\">Log in</a> to subscribe to users and see their posts.</p>");
        }
        html.push_str("</div>");
    } else {
        for post in &feed.posts {
            html.push_str("<div class=\"post\">");
            if let Some(rb) = &post.reposted_by {
                html.push_str(&render_repost_banner_raw(
                    rb.display_name.as_deref().unwrap_or(""),
                    rb.handle.as_deref().unwrap_or(""),
                ));
            }

            // Music post
            let is_music = post.post_type.as_deref() == Some("music") && post.src.is_some();
            if is_music {
                let src = post.src.as_deref().unwrap_or("");
                html.push_str(&format!("<div class=\"music-player\" data-audio-src=\"{}\" data-audio-state=\"paused\" style=\"display:flex;align-items:center;gap:0.75rem;margin-bottom:0.5rem\">",
                    sanitize_url(src)));
                if let Some(ref art) = post.art_url {
                    html.push_str(&format!("<img src=\"{}\" style=\"width:48px;height:48px;object-fit:cover;border-radius:4px\">",
                        sanitize_url(art)));
                }
                html.push_str("<div style=\"flex:1;min-width:0\">");
                html.push_str(&format!("<div style=\"font-weight:500\">{}</div>", escape_html(&post.title)));
                if let Some(ref artist) = post.artist {
                    html.push_str(&format!("<div style=\"font-size:0.85rem;color:#666\">{}</div>", escape_html(artist)));
                }
                html.push_str("</div>");
                html.push_str("<button data-audio-action=\"toggle\" style=\"width:32px;height:32px;border-radius:50%;border:none;background:#2563eb;color:#fff;cursor:pointer\">&#9654;</button>");
                html.push_str("<div class=\"progress-bar\" data-audio-position=\"0\" data-audio-duration=\"0\" style=\"flex:1;height:4px;background:#ddd;border-radius:2px;overflow:hidden\">");
                html.push_str("<div class=\"progress-fill\" style=\"height:100%;width:0%;background:#2563eb;transition:width 0.3s\"></div>");
                html.push_str("</div></div>");
            } else {
                // Regular text post — render facets + embeds when present.
                if !post.title.is_empty() {
                    html.push_str(&format!("<h3>{}</h3>", escape_html(&post.title)));
                }
                if !post.content.is_empty() {
                    html.push_str("<p>");
                    html.push_str(&render_post_content(&post.content, &post.facets));
                    html.push_str("</p>");
                }
                for embed in &post.embeds {
                    html.push_str(&render_embed(embed));
                }
            }
            html.push_str("<div class=\"post-meta\">");
            html.push_str(&format!("by <a href=\"/@{}\">@{}</a>",
                escape_html(&post.username),
                escape_html(&post.display_name)));
            html.push_str(&format!(" · {}", escape_html(&post.created_at)));
            html.push_str("</div>");
            html.push_str(&render_interaction_bar_raw(
                post.uri.as_deref().unwrap_or(""),
                post.cid.as_deref().unwrap_or(""),
                post.like_count,
                post.repost_count,
                post.reply_count,
                post.viewer_like_uri.as_deref(),
                post.viewer_repost_uri.as_deref(),
            ));
            html.push_str("</div>");
        }
    }

    html.push_str("</main>");
    html
}
