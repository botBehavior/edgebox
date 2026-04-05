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
    html.push_str(":root{--box-bg:#0a0a0a;--box-text:#f48aeb;--box-accent:#ff00ff;--box-font:monospace;--box-radius:4px;}");
    html.push_str("body{background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);margin:0;padding:1.5rem;}");
    html.push_str("a{color:var(--box-accent);}");
    html.push_str("img{max-width:100%;height:auto;}");
    html.push_str("@media(max-width:640px){body{padding:1rem;}[style*=grid]{display:flex!important;flex-direction:column!important;gap:1rem!important;}[style*=grid]>div{grid-column:auto!important;grid-row:auto!important;width:100%!important;padding:0.75rem;}}");
    html.push_str("</style>");

    html.push_str("<div style=\"display:grid; grid-template-columns:repeat(12,1fr); gap:1rem\">");

    html.push_str("<div style=\"grid-column:2/span 3; grid-row:18/span 1\">");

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

    html.push_str("<div style=\"grid-column:2/span 3; grid-row:3/span 2\">");

    // Image (external)
    html.push_str(&format!("<img src=\"{}\" style=\"max-width:100%;height:auto;display:block\">", sanitize_url("https://imgs.search.brave.com/IRVFLelDKpEA_S40Jylq-NXlx2uvPn11r4vhxuHwPJc/rs:fit:860:0:0:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMTI4/MDU1ODM3OC9waG90/by9oaWdoLWFuZ2xl/LXZpZXctb2YtaW5z/ZWN0LW9uLXdvb2Qu/anBnP3M9NjEyeDYx/MiZ3PTAmaz0yMCZj/PVFmOVY2THBnT0xU/UER1NVgwb2Nwd3JW/ZjgtMmdnaGdHR2Nt/RlBqQUJTNEE9")));
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:2/span 3; grid-row:9/span 3\">");

    // Image (external)
    html.push_str(&format!("<img src=\"{}\" style=\"max-width:100%;height:auto;display:block\">", sanitize_url("https://imgs.search.brave.com/NK61n5WRNnS0PIDb4-gvOwFapMcLMwjzKx99bax38eQ/rs:fit:860:0:0:0/g:ce/aHR0cHM6Ly9pbWFn/ZXMuZnJlZWltYWdl/cy5jb20vdmFyaWFu/dHMvVlA1VVNITHZU/R2dyTTQ5c3dUTlRW/UEZVLzYyNGYwZGMx/ZGZmOWJkY2NhYjAz/MmY5M2MzM2U3OWRl/Nzg0ODE3NzBlNzll/MjFkM2IwNDY5ZGFm/NTFmMDI3OTc")));
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:2/span 3; grid-row:2/span 1; padding:1rem; border-radius:9999px\">");

    // Text
    html.push_str("<div style=\"font-size:1.5rem;color:#d574dc;text-align:center;font-weight:bold\">");
    html.push_str(&escape_html("govspiders"));
    html.push_str("</div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:7/span 4; grid-row:3/span 1\">");

    // Text
    html.push_str("<div style=\"font-size:1rem;color:#893dc7;text-align:center;font-style:italic\">");
    html.push_str(&escape_html("this is my biohazard blarg"));
    html.push_str("</div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:7/span 4; grid-row:4/span 1; background:#121111; color:#fe90fa\">");

    // Music (Micro-Actor)
    html.push_str("<div class=\"music-player\" data-audio-src=\"/box-assets/");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("/assets/sample-12s.mp3\" data-audio-state=\"paused\" style=\"display:flex;align-items:center;gap:0.75rem;padding:0.75rem;background:var(--box-bg,#f8f8f8);border:1px solid #e5e7eb;border-radius:var(--box-radius,8px)\">");
    html.push_str("<img src=\"");
    html.push_str(&sanitize_url("https://imgs.search.brave.com/ODzvwIvEGOTxe-rGeRR2sT68xuYz81kofy3FT6GPTWI/rs:fit:860:0:0:0/g:ce/aHR0cHM6Ly9tZWRp/YS5nZXR0eWltYWdl/cy5jb20vaWQvMTQy/NDc3MzYzL3Bob3Rv/L25ldy15b3JrLW55/LXBoaW5lYXMtYW5k/LWZlcmItdmlzaXQt/dGhlLWVtcGlyZS1z/dGF0ZS1idWlsZGlu/Zy1vbi1hcHJpbC01/LTIwMTItaW4tbmV3/LXlvcmstY2l0eS5q/cGc_cz02MTJ4NjEy/Jnc9MCZrPTIwJmM9/MUZWZl96alhoNGxi/dHlLeWVqMENETXFI/Y3J0SmdCX1lGakt0/WG5GMjJaRT0"));
    html.push_str("\" style=\"width:64px;height:64px;object-fit:cover;border-radius:4px\">");
    html.push_str("<div style=\"flex:1;min-width:0\">");
    html.push_str("<div style=\"font-weight:500\">");
    html.push_str(&escape_html("test"));
    html.push_str("</div>");
    html.push_str("<div style=\"font-size:0.85rem;color:#666\">");
    html.push_str(&escape_html("tone"));
    html.push_str("</div></div>");
    html.push_str("<button data-audio-action=\"toggle\" style=\"width:36px;height:36px;border-radius:50%;border:none;background:var(--box-accent,#2563eb);color:#fff;font-size:1rem;cursor:pointer;transition:opacity 0.15s\">&#9654;</button>");
    html.push_str("<div class=\"progress-bar\" data-audio-position=\"0\" data-audio-duration=\"0\" style=\"flex:1;height:6px;background:#e5e7eb;border-radius:3px;overflow:hidden;cursor:pointer\">");
    html.push_str("<div class=\"progress-fill\" style=\"height:100%;width:0%;background:var(--box-accent,#2563eb);border-radius:3px;transition:width 0.3s\"></div>");
    html.push_str("</div></div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:6/span 5; grid-row:7/span 9\">");

    // Actor mount point
    html.push_str("<div data-actor=\"ai-chat\" data-actor-config='{}' data-actor-user=\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\"></div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:2/span 3; grid-row:6/span 2\">");

    // Actor mount point
    html.push_str("<div data-actor=\"agent-core\" data-actor-config='{}' data-actor-user=\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\"></div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:2/span 3; grid-row:13/span 4\">");

    // Actor mount point
    html.push_str("<div data-actor=\"agent-context\" data-actor-config='{}' data-actor-user=\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\"></div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:6/span 5; grid-row:16/span 4\">");

    // Actor mount point
    html.push_str("<div data-actor=\"tictactoe\" data-actor-config='{}' data-actor-user=\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\"></div>");
    html.push_str("</div>");

    html.push_str("<div style=\"grid-column:6/span 5; grid-row:5/span 2\">");

    // Actor mount point
    html.push_str("<div data-actor=\"agent-reason\" data-actor-config='{}' data-actor-user=\"");
    html.push_str(&escape_html(&input.profile.username));
    html.push_str("\"></div>");
    html.push_str("</div>");

    html.push_str("</div>");
    html.push_str("</body></html>");
    html
}
