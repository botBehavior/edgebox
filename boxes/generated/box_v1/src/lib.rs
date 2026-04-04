#[path = "../../../sdk/box_sdk.rs"]
mod sdk;
#[path = "../../../sdk/escape.rs"]
mod escape;

use escape::{escape_html, sanitize_url};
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

    // Posts
    if !input.posts.is_empty() {
        html.push_str("<section>");
        for post in &input.posts {
            html.push_str("<article>");
            html.push_str(&format!("<h2>{}</h2>", escape_html(&post.title)));
            html.push_str(&format!("<p>{}</p>", escape_html(&post.content)));
            html.push_str(&format!("<time>{}</time>", escape_html(&post.created_at)));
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
