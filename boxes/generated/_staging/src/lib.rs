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

    html.push_str("<style>");
    html.push_str(":root{--box-bg:#ffffff;--box-text:#1a1a1a;--box-accent:#2563eb;--box-font:system-ui, sans-serif;--box-radius:8px;}");
    html.push_str("body{background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);margin:0;padding:1.5rem;}");
    html.push_str("a{color:var(--box-accent);}");
    html.push_str("img{max-width:100%;height:auto;}");
    html.push_str("@media(max-width:640px){body{padding:1rem;}[style*=grid]{display:flex!important;flex-direction:column!important;gap:1rem!important;}[style*=grid]>div{grid-column:auto!important;grid-row:auto!important;width:100%!important;padding:0.75rem;}}");
    html.push_str("</style>");

    html.push_str("<div style=\"display:grid; grid-template-columns:repeat(12,1fr); gap:1rem\">");

    html.push_str("<div style=\"grid-column:1/span 12; grid-row:1/span 1\">");

    // Text
    html.push_str("<div style=\"font-size:2rem;text-align:center;font-weight:bold\">");
    html.push_str(&escape_html("Alice Johnson"));
    html.push_str("</div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:1/span 12; grid-row:2/span 1\">");

    // Text
    html.push_str("<div style=\"color:#666666;text-align:center\">");
    html.push_str(&escape_html("Designer, developer, and digital creator. Building things that matter."));
    html.push_str("</div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:1/span 12; grid-row:3/span 1\">");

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
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:1/span 6; grid-row:4/span 1\">");

    // Link
    html.push_str("<a href=\"");
    html.push_str(&sanitize_url("https://alicejohnson.dev"));
    html.push_str("\" style=\"display:block;text-decoration:none;color:inherit\">");
    html.push_str(&escape_html("My Portfolio"));
    html.push_str("</a>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:7/span 6; grid-row:4/span 1\">");

    // Link
    html.push_str("<a href=\"");
    html.push_str(&sanitize_url("https://github.com/alice"));
    html.push_str("\" style=\"display:block;text-decoration:none;color:inherit\">");
    html.push_str(&escape_html("GitHub"));
    html.push_str("</a>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:4/span 5; grid-row:7/span 4\">");

    // Actor mount point
    html.push_str("<div data-actor=\"ai-chat\" data-actor-config='{}' data-actor-user=\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\"></div>");
    html.push_str("</div>");

    html.push_str("</div>");
    html.push_str("</body></html>");
    html
}
