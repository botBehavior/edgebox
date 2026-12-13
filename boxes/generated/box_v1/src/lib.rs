#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../sdk/box_sdk.rs"]
mod sdk;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../sdk/escape.rs"]
mod escape;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../sdk/rich.rs"]
mod rich;

use escape::{escape_html, sanitize_url};
use rich::{render_post_content, render_embed, render_interaction_bar, render_repost_banner};
use sdk::Input;

fn render_page(input: Input) -> String {
    let mut html = String::with_capacity(4096);

    html.push_str("<!DOCTYPE html><html><head>");
    html.push_str("<meta charset=\"utf-8\">");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
    html.push_str(&format!("<title>@{}</title>", escape_html(&input.profile.username)));
    html.push_str("</head><body>");

    // Header
    html.push_str("<header>");
    if let Some(ref avatar_url) = input.profile.avatar_url {
        html.push_str(&format!(
            "<img src=\"{}\" alt=\"{}\">",
            sanitize_url(avatar_url),
            escape_html(&input.profile.display_name)
        ));
    }
    html.push_str(&format!("<h1>{}</h1>", escape_html(&input.profile.display_name)));
    html.push_str(&format!("<p>{}</p>", escape_html(&input.profile.bio)));
    html.push_str("</header>");

    // Posts — rich rendering: author chip, faceted content, embeds.
    if !input.posts.is_empty() {
        html.push_str("<section class=\"lb-posts\">");
        for post in &input.posts {
            html.push_str("<article class=\"lb-post\">");
            html.push_str(&render_repost_banner(post));
            if let Some(author) = &post.author {
                html.push_str("<header class=\"lb-post-author\">");
                if let Some(avatar) = author.avatar_url.as_deref()
                    && !avatar.is_empty() {
                        html.push_str(&format!(
                            "<img class=\"lb-avatar\" src=\"{}\" alt=\"\">",
                            sanitize_url(avatar),
                        ));
                    }
                let display = author
                    .display_name
                    .as_deref()
                    .unwrap_or_else(|| author.handle.as_deref().unwrap_or(""));
                if !display.is_empty() {
                    html.push_str(&format!(
                        "<span class=\"lb-name\">{}</span>",
                        escape_html(display),
                    ));
                }
                if let Some(handle) = author.handle.as_deref()
                    && !handle.is_empty() {
                        html.push_str(&format!(
                            " <span class=\"lb-handle\">@{}</span>",
                            escape_html(handle),
                        ));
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

    // Links
    if !input.links.is_empty() {
        html.push_str("<nav>");
        for link in &input.links {
            html.push_str(&format!(
                "<a href=\"{}\">{}</a>",
                sanitize_url(&link.url),
                escape_html(&link.label)
            ));
        }
        html.push_str("</nav>");
    }

    html.push_str("</body></html>");
    html
}
