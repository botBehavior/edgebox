//! Layout interpreter Box.
//!
//! One prebuilt Box that draws any edgeBox layout from data. The host passes
//! the user's layout spec in `input.layout`; this Box walks it at render
//! time. It replaces per-user Rust code generation and server-side cargo
//! builds: a layout is data, never code.
//!
//! The host validates and sanitizes the spec before sending it
//! (server/layout_spec.js). This Box applies the same allowlists again, so
//! it is safe on its own: a value that fails a check is dropped, exactly as
//! the host would drop it.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../sdk/box_sdk.rs"]
mod sdk;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../sdk/escape.rs"]
mod escape;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../sdk/rich.rs"]
mod rich;

use escape::{escape_html, sanitize_url};
use rich::{format_count, post_has_image_embed, render_post_article};
use sdk::Post;
use serde_json::{Map, Value};

type Input = sdk::Input<Value>;

type Node = Map<String, Value>;

const MAX_GRID_UNITS: u64 = 1000;
const MAX_POSTS_LIMIT: u64 = 1000;
const MAX_COLUMNS: u64 = 48;
const MAX_NODES: usize = 200;

// --- Value checks (mirror server/layout_spec.js) ------------------------

/// Plain CSS value: [A-Za-z0-9#.,%()\s+\-/'!]{1,200}, and no url(),
/// expression, @import or javascript:.
fn is_safe_css(v: &str) -> bool {
    let n = v.chars().count();
    if n == 0 || n > 200 {
        return false;
    }
    let charset_ok = v.chars().all(|c| {
        c.is_ascii_alphanumeric()
            || matches!(c, '#' | '.' | ',' | '%' | '(' | ')' | '+' | '-' | '/' | '\'' | '!')
            || is_js_whitespace(c)
    });
    if !charset_ok {
        return false;
    }
    let lower = v.to_ascii_lowercase();
    if lower.contains("expression") || lower.contains("@import") || lower.contains("javascript:") {
        return false;
    }
    // url\s*(
    let bytes: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if bytes[i] == 'u' && bytes[i + 1] == 'r' && bytes[i + 2] == 'l' {
            let mut j = i + 3;
            while j < bytes.len() && is_js_whitespace(bytes[j]) {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == '(' {
                return false;
            }
        }
        i += 1;
    }
    true
}

/// JavaScript's \s class.
fn is_js_whitespace(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn safe_css(v: Option<&Value>) -> Option<&str> {
    match v {
        Some(Value::String(s)) if is_safe_css(s) => Some(s.as_str()),
        _ => None,
    }
}

/// ^\d{1,5}(\.\d{1,4})?(px|rem|em|%|vh|vw|ch)?$ or "auto".
fn is_css_length(v: &str) -> bool {
    if v == "auto" {
        return true;
    }
    let mut rest = v;
    for unit in ["px", "rem", "em", "%", "vh", "vw", "ch"] {
        if let Some(r) = v.strip_suffix(unit) {
            rest = r;
            break;
        }
    }
    let (int, frac) = match rest.split_once('.') {
        Some((a, b)) => (a, Some(b)),
        None => (rest, None),
    };
    let digits = |s: &str, max: usize| !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_digit());
    digits(int, 5) && frac.is_none_or(|f| digits(f, 4))
}

/// Strings that are CSS lengths pass; non-negative numbers become "{n}px".
fn safe_css_length(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if is_css_length(s) => Some(s.clone()),
        Some(Value::Number(n)) => {
            let f = n.as_f64()?;
            if f.is_finite() && f >= 0.0 { Some(format!("{}px", js_number(n))) } else { None }
        }
        _ => None,
    }
}

/// Formats a JSON number the way JavaScript's String(n) does for the values
/// we accept (integers print without a decimal point).
fn js_number(n: &serde_json::Number) -> String {
    if let Some(u) = n.as_u64() {
        return u.to_string();
    }
    if let Some(i) = n.as_i64() {
        return i.to_string();
    }
    // Rust prints whole floats without ".0" (5.0 -> "5"), like JavaScript.
    format!("{}", n.as_f64().unwrap_or(0.0))
}

fn is_external_url(v: &str) -> bool {
    let rest = match v.strip_prefix("https://").or_else(|| v.strip_prefix("http://")) {
        Some(r) => r,
        None => return false,
    };
    let n = rest.chars().count();
    (1..=2000).contains(&n)
        && rest.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(
                    c,
                    '-' | '.' | '_' | '~' | ':' | '/' | '?' | '#' | '[' | ']' | '@' | '!' | '$' | '&' | '*' | '+'
                        | ',' | ';' | '=' | '%'
                )
        })
}

fn is_asset_path(v: &str) -> bool {
    let mut chars = v.chars();
    let first_ok = matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric() || c == '_' || c == '-');
    first_ok
        && v.len() <= 200
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
        && !v.split('/').any(|seg| seg == "..")
}

/// External http(s) URL or a bundled asset path. Anything else is dropped.
fn safe_media_ref(v: Option<&Value>) -> Option<&str> {
    match v {
        Some(Value::String(s)) if !s.is_empty() && (is_external_url(s) || is_asset_path(s)) => Some(s.as_str()),
        _ => None,
    }
}

fn is_actor_id(v: &str) -> bool {
    let mut chars = v.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric())
        && v.len() <= 64
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn is_external(s: &str) -> bool {
    s.starts_with("http://") || s.starts_with("https://")
}

/// Integer in 1..=max, or None.
fn grid_int(v: Option<&Value>, max: u64) -> Option<u64> {
    v.and_then(Value::as_u64).filter(|n| (1..=max).contains(n))
}

/// The value as a string, like the host's optString: strings as-is, other
/// non-null values stringified.
fn opt_string(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(js_number(n)),
        Some(Value::Bool(b)) => Some(b.to_string()),
        Some(other) => Some(other.to_string()),
    }
}

/// JavaScript truthiness for an optional string: None and "" are falsy.
fn truthy(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

// --- Rendering ---------------------------------------------------------------

struct Ctx<'a> {
    input: &'a Input,
    username_html: String,
}

fn render_page(input: Input) -> String {
    let mut html = String::with_capacity(8192);
    html.push_str("<!DOCTYPE html><html><head>");
    html.push_str("<meta charset=\"utf-8\">");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">");
    html.push_str(&format!("<title>@{}</title>", escape_html(&input.profile.username)));
    html.push_str("</head><body>");

    let spec = match input.layout.as_ref() {
        Some(Value::Object(m)) => m.clone(),
        _ => default_layout(),
    };
    match check_spec(&spec) {
        Ok(()) => render_layout(&mut html, &input, &spec),
        Err(e) => {
            html.push_str("<p class=\"lb-layout-error\">This layout could not be drawn: ");
            html.push_str(&escape_html(e));
            html.push_str("</p>");
        }
    }

    html.push_str("</body></html>");
    html
}

/// The shape checks that, on the host, reject a layout outright.
fn check_spec(spec: &Node) -> Result<(), &'static str> {
    let nodes = match spec.get("layout") {
        Some(Value::Array(a)) if !a.is_empty() => a,
        _ => return Err("layout must be a non-empty array"),
    };
    if nodes.len() > MAX_NODES {
        return Err("too many nodes");
    }
    if let Some(g) = spec.get("grid")
        && !g.is_null()
    {
        let g = g.as_object().ok_or("grid must be an object")?;
        if let Some(c) = g.get("columns")
            && !c.is_null()
            && grid_int(Some(c), MAX_COLUMNS).is_none()
        {
            return Err("grid.columns out of range");
        }
    }
    for node in nodes {
        let n = node.as_object().ok_or("layout nodes must be objects")?;
        for k in ["col", "row", "colSpan", "rowSpan"] {
            if let Some(v) = n.get(k)
                && !v.is_null()
                && grid_int(Some(v), MAX_GRID_UNITS).is_none()
            {
                return Err("grid position out of range");
            }
        }
        if let Some(v) = n.get("limit")
            && !v.is_null()
            && grid_int(Some(v), MAX_POSTS_LIMIT).is_none()
        {
            return Err("posts limit out of range");
        }
    }
    Ok(())
}

fn default_layout() -> Node {
    let v = serde_json::json!({
        "boxType": "personal",
        "grid": { "columns": 12, "gap": "1rem" },
        "layout": [
            { "type": "text", "class": "view", "col": 1, "colSpan": 12, "row": 1, "rowSpan": 1,
              "content": "Welcome", "fontSize": "2rem", "fontWeight": "bold", "textAlign": "center" },
            { "type": "posts", "class": "view", "col": 1, "colSpan": 12, "row": 2, "rowSpan": 1 }
        ]
    });
    match v {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

fn render_layout(html: &mut String, input: &Input, spec: &Node) {
    let ctx = Ctx { input, username_html: escape_html(&input.profile.username) };
    let empty = Vec::new();
    let nodes: Vec<&Node> = spec
        .get("layout")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .filter_map(Value::as_object)
        .filter(|n| n.get("visible") != Some(&Value::Bool(false)))
        .collect();
    let grid = spec.get("grid").and_then(Value::as_object);

    // Base style block: always emitted. The theme block below wins where it overlaps.
    html.push_str("<style>");
    html.push_str("*,*::before,*::after{box-sizing:border-box}");
    html.push_str("body{margin:0;padding:0.75rem 1rem 2rem 1rem;font-family:system-ui,sans-serif}");
    html.push_str("@media(max-width:640px){body{padding:0.5rem 0.5rem 1.5rem 0.5rem}}");
    html.push_str("</style>");

    if let Some(theme) = spec.get("theme").and_then(Value::as_object) {
        render_theme(html, &ctx, theme);
    }

    if let Some(g) = grid {
        let cols = grid_int(g.get("columns"), MAX_COLUMNS).unwrap_or(12);
        let gap = safe_css_length(g.get("gap")).unwrap_or_else(|| "1rem".to_string());
        let row_height = match safe_css_length(g.get("rowHeight")) {
            Some(r) if r != "auto" && r != "0" => r,
            _ => "80px".to_string(),
        };
        let mut max_row = 1;
        for n in &nodes {
            let r = grid_int(n.get("row"), MAX_GRID_UNITS).unwrap_or(1)
                + grid_int(n.get("rowSpan"), MAX_GRID_UNITS).unwrap_or(1)
                - 1;
            if r > max_row {
                max_row = r;
            }
        }
        html.push_str(&format!(
            "<div class=\"lb-layout\" style=\"--cols:{cols};--row-h:{row_height};--gap:{gap};--col-w:calc((100% - (var(--cols) - 1) * var(--gap)) / var(--cols));position:relative;width:100%;height:calc({max_row} * var(--row-h) + ({max_row} - 1) * var(--gap))\">"
        ));
    }

    for (index, node) in nodes.iter().enumerate() {
        let view_style = view_style(node);
        let col = grid_int(node.get("col"), MAX_GRID_UNITS);
        match (grid, col) {
            (Some(_), Some(col)) => {
                let cs = grid_int(node.get("colSpan"), MAX_GRID_UNITS).unwrap_or(1);
                let row = grid_int(node.get("row"), MAX_GRID_UNITS).unwrap_or(1);
                let rs = grid_int(node.get("rowSpan"), MAX_GRID_UNITS).unwrap_or(1);
                html.push_str(&format!(
                    "<div data-lb-cell style=\"position:absolute;left:calc(({col} - 1) * (var(--col-w) + var(--gap)));top:calc(({row} - 1) * (var(--row-h) + var(--gap)));width:calc({cs} * var(--col-w) + ({cs} - 1) * var(--gap));height:calc({rs} * var(--row-h) + ({rs} - 1) * var(--gap));overflow:auto{view_style}\">"
                ));
                render_node(html, &ctx, node, index);
                html.push_str("</div>");
            }
            _ if !view_style.is_empty() => {
                html.push_str(&format!("<div style=\"{}\">", &view_style[2..]));
                render_node(html, &ctx, node, index);
                html.push_str("</div>");
            }
            _ => render_node(html, &ctx, node, index),
        }
    }

    if grid.is_some() {
        html.push_str("</div>");
    }
}

/// Per-View style: "; background:x; color:y; ..." or "".
fn view_style(node: &Node) -> String {
    let style = match node.get("style").and_then(Value::as_object) {
        Some(s) => s,
        None => return String::new(),
    };
    let mut parts = Vec::new();
    for (key, prop) in [
        ("background", "background"),
        ("color", "color"),
        ("padding", "padding"),
        ("borderRadius", "border-radius"),
        ("border", "border"),
    ] {
        if let Some(v) = safe_css(style.get(key)) {
            parts.push(format!("{prop}:{v}"));
        }
    }
    if parts.is_empty() { String::new() } else { format!("; {}", parts.join("; ")) }
}

const PRESETS: [(&str, [&str; 5]); 5] = [
    ("light", ["#ffffff", "#1a1a1a", "#2563eb", "system-ui, sans-serif", "8px"]),
    ("dark", ["#1a1a2e", "#e0e0e0", "#e94560", "system-ui, sans-serif", "8px"]),
    ("warm", ["#faf5f0", "#3d2c1e", "#c75c2e", "Georgia, serif", "6px"]),
    ("neon", ["#0a0a0a", "#00ff88", "#ff00ff", "monospace", "4px"]),
    ("minimal", ["#f8f8f8", "#333333", "#333333", "system-ui, sans-serif", "0px"]),
];

fn render_theme(html: &mut String, ctx: &Ctx, theme: &Node) {
    let preset = theme
        .get("preset")
        .and_then(Value::as_str)
        .and_then(|p| PRESETS.iter().find(|(name, _)| *name == p))
        .map(|(_, v)| *v);
    let pick = |key: &str, idx: usize, fallback: &'static str| -> String {
        safe_css(theme.get(key))
            .map(str::to_string)
            .or_else(|| preset.map(|p| p[idx].to_string()))
            .unwrap_or_else(|| fallback.to_string())
    };
    let background = pick("background", 0, "#ffffff");
    let text = pick("textColor", 1, "#1a1a1a");
    let accent = pick("accentColor", 2, "#2563eb");
    let font = pick("fontFamily", 3, "system-ui, sans-serif");
    let radius = pick("borderRadius", 4, "8px");
    let padding = safe_css(theme.get("padding")).unwrap_or("1.5rem");
    let bg_image = safe_media_ref(theme.get("backgroundImage"));

    html.push_str("<style>");
    html.push_str(&format!(
        ":root{{--box-bg:{background};--box-text:{text};--box-accent:{accent};--box-font:{font};--box-radius:{radius};}}"
    ));
    match bg_image {
        Some(img) if !is_external(img) => {
            html.push_str(&format!(
                "body{{background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);margin:0;padding:{padding};background-image:url(/box-assets/"
            ));
            html.push_str(&ctx.username_html);
            html.push_str(&format!("/{img});background-size:cover;background-position:center;}}"));
        }
        _ => {
            let bg = match bg_image {
                Some(img) => format!(
                    "background-image:url({img}); background-size:cover; background-position:center; "
                ),
                None => String::new(),
            };
            html.push_str(&format!(
                "body{{background:var(--box-bg);color:var(--box-text);font-family:var(--box-font);margin:0;padding:{padding};{bg}}}"
            ));
        }
    }
    html.push_str("a{color:var(--box-accent);}");
    html.push_str("img{max-width:100%;height:auto;}");
    html.push_str("@media(max-width:640px){body{padding:1rem;}.lb-layout{height:auto!important}.lb-layout>[data-lb-cell]{position:static!important;width:100%!important;height:auto!important;left:auto!important;top:auto!important;margin-bottom:var(--gap,1rem)}}");
    html.push_str("</style>");
}

fn render_node(html: &mut String, ctx: &Ctx, node: &Node, index: usize) {
    match node.get("type").and_then(Value::as_str) {
        Some("text") => render_text(html, node),
        Some("image") => render_image(html, ctx, node),
        Some("banner") => render_banner(html, ctx),
        Some("posts") => render_posts(html, ctx, node),
        Some("feed") => render_feed(html, ctx, node, index),
        Some("identity") => render_identity(html, ctx),
        Some("link") => render_link(html, ctx, node),
        Some("music") => render_music(html, ctx, node),
        Some("actor") => render_actor(html, ctx, node),
        _ => {}
    }
}

fn render_text(html: &mut String, node: &Node) {
    let content = opt_string(node.get("content")).unwrap_or_default();
    let mut styles = Vec::new();
    for (key, prop) in [
        ("fontSize", "font-size"),
        ("color", "color"),
        ("textAlign", "text-align"),
        ("fontWeight", "font-weight"),
        ("fontStyle", "font-style"),
    ] {
        if let Some(v) = safe_css(node.get(key)) {
            styles.push(format!("{prop}:{v}"));
        }
    }
    if styles.is_empty() {
        html.push_str("<div>");
    } else {
        html.push_str(&format!("<div style=\"{}\">", styles.join(";")));
    }
    html.push_str(&escape_html(&content));
    html.push_str("</div>");
}

const IMG_FILL: &str = "width:100%;height:100%;object-fit:cover;display:block";

fn render_image(html: &mut String, ctx: &Ctx, node: &Node) {
    let src = safe_media_ref(node.get("src")).unwrap_or("");
    if is_external(src) {
        html.push_str(&format!("<img src=\"{}\" style=\"{IMG_FILL}\">", sanitize_url(src)));
        return;
    }
    let img_src = sanitize_url(src);
    if img_src != "#" {
        html.push_str("<img src=\"/box-assets/");
        html.push_str(&ctx.username_html);
        html.push('/');
        html.push_str(&img_src);
        html.push_str(&format!("\" style=\"{IMG_FILL}\">"));
    }
}

fn render_banner(html: &mut String, ctx: &Ctx) {
    if let Some(banner) = ctx.input.profile.banner_url.as_deref()
        && !banner.is_empty()
    {
        html.push_str(&format!(
            "<div class=\"lb-banner\" style=\"width:100%;height:100%\"><img src=\"{}\" alt=\"\" loading=\"lazy\" style=\"width:100%;height:100%;object-fit:cover;display:block;border-radius:var(--lb-radius,8px)\"></div>",
            sanitize_url(banner),
        ));
    }
}

fn render_posts(html: &mut String, ctx: &Ctx, node: &Node) {
    let posts = &ctx.input.posts;
    if posts.is_empty() {
        return;
    }
    match safe_css_length(node.get("maxHeight")) {
        Some(max) if max != "auto" && max != "0" => html.push_str(&format!(
            "<section class=\"lb-posts lb-posts-scroll\" style=\"--lb-posts-max:{max}\">"
        )),
        _ => html.push_str("<section class=\"lb-posts\">"),
    }
    let limit = grid_int(node.get("limit"), MAX_POSTS_LIMIT).map_or(usize::MAX, |n| n as usize);
    for post in posts.iter().take(limit) {
        html.push_str(&render_post_article(post));
    }
    html.push_str("</section>");
}

fn render_feed(html: &mut String, ctx: &Ctx, node: &Node, idx: usize) {
    const TABS: [(&str, &str); 4] = [("posts", "Posts"), ("replies", "Replies"), ("media", "Media"), ("likes", "Likes")];
    let default_tab = node
        .get("defaultTab")
        .and_then(Value::as_str)
        .filter(|t| TABS.iter().any(|(k, _)| k == t))
        .unwrap_or("posts");
    let id = |name: &str| format!("lb-feed-{idx}-{name}");

    let panels_sel: Vec<String> = TABS
        .iter()
        .map(|(k, _)| format!("#{}:checked ~ .lb-feed-panels .lb-feed-panel-{k}", id(k)))
        .collect();
    let labels_sel: Vec<String> = TABS
        .iter()
        .map(|(k, _)| format!("#{}:checked ~ .lb-feed-tabs label[for={}]", id(k), id(k)))
        .collect();
    let instance_style = format!(
        "{}{{display:flex}}{}{{color:var(--lb-text,#1f2937);border-bottom-color:var(--lb-accent,var(--lb-primary,#3b82f6))}}",
        panels_sel.join(","),
        labels_sel.join(","),
    );

    html.push_str(&format!("<section class=\"lb-feed\" data-feed=\"{idx}\">"));
    for (k, _) in TABS {
        let checked = if k == default_tab { " checked" } else { "" };
        html.push_str(&format!("<input type=\"radio\" name=\"lb-feed-{idx}\" id=\"{}\"{checked}>", id(k)));
    }
    html.push_str("<nav class=\"lb-feed-tabs\">");
    for (k, label) in TABS {
        html.push_str(&format!("<label for=\"{}\">{label}</label>", id(k)));
    }
    html.push_str("</nav>");
    html.push_str(&format!("<style>{instance_style}</style>"));
    html.push_str("<div class=\"lb-feed-panels\">");

    let input = ctx.input;
    let panel = |html: &mut String, name: &str, posts: &mut dyn Iterator<Item = &Post>| {
        html.push_str(&format!("<section class=\"lb-feed-panel lb-feed-panel-{name}\">"));
        for post in posts {
            html.push_str(&render_post_article(post));
        }
        html.push_str("</section>");
    };
    panel(html, "posts", &mut input.posts.iter());
    panel(html, "replies", &mut input.replies.iter());
    panel(
        html,
        "media",
        &mut input.posts.iter().chain(input.replies.iter()).filter(|p| post_has_image_embed(p)),
    );
    panel(html, "likes", &mut input.likes.iter());

    html.push_str("</div></section>");
}

fn render_identity(html: &mut String, ctx: &Ctx) {
    let profile = &ctx.input.profile;
    html.push_str("<section class=\"lb-identity\">");

    html.push_str("<div class=\"lb-identity-banner\">");
    if let Some(banner) = profile.banner_url.as_deref()
        && !banner.is_empty()
    {
        html.push_str(&format!("<img src=\"{}\" alt=\"\" loading=\"lazy\">", sanitize_url(banner)));
    }
    html.push_str("</div>");

    if let Some(avatar) = profile.avatar_url.as_deref()
        && !avatar.is_empty()
    {
        html.push_str(&format!("<img class=\"lb-identity-avatar\" src=\"{}\" alt=\"\">", sanitize_url(avatar)));
    }

    html.push_str("<div class=\"lb-identity-body\">");
    if !profile.display_name.is_empty() {
        html.push_str(&format!("<h1 class=\"lb-identity-name\">{}</h1>", escape_html(&profile.display_name)));
    }
    if !profile.username.is_empty() {
        html.push_str(&format!("<span class=\"lb-identity-handle\">@{}</span>", ctx.username_html));
    }
    if !profile.bio.is_empty() {
        html.push_str(&format!("<p class=\"lb-identity-bio\">{}</p>", escape_html(&profile.bio)));
    }

    html.push_str("<div class=\"lb-identity-stats\">");
    html.push_str(&format!("<span><strong>{}</strong> followers</span>", format_count(profile.followers_count)));
    html.push_str(&format!("<span><strong>{}</strong> following</span>", format_count(profile.follows_count)));
    html.push_str(&format!("<span><strong>{}</strong> posts</span>", format_count(profile.posts_count)));
    if let Some(joined) = profile.joined_at.as_deref()
        && let (Some(year), Some(month)) = (joined.get(0..4), joined.get(5..7))
    {
        const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        let name = match month.as_bytes() {
            [b'0', d @ b'1'..=b'9'] => MONTHS.get((d - b'1') as usize),
            [b'1', d @ b'0'..=b'2'] => MONTHS.get((9 + d - b'0') as usize),
            _ => None,
        };
        if let Some(name) = name {
            html.push_str(&format!("<time class=\"lb-identity-joined\">Joined {name} {year}</time>"));
        }
    }
    html.push_str("</div>");

    if let Some(pinned) = profile.pinned_post.as_ref() {
        html.push_str("<div class=\"lb-identity-pinned\">");
        html.push_str(&render_post_article(pinned));
        html.push_str("</div>");
    }

    html.push_str("</div></section>");
}

fn render_link(html: &mut String, ctx: &Ctx, node: &Node) {
    let url = opt_string(node.get("url")).unwrap_or_default();
    let label = opt_string(node.get("label")).unwrap_or_default();
    if let Some(img) = safe_media_ref(node.get("imageUrl")) {
        const STYLE: &str = "max-width:100%;height:auto;display:block;margin-bottom:0.5rem";
        if is_external(img) {
            html.push_str(&format!("<img src=\"{}\" style=\"{STYLE}\">", sanitize_url(img)));
        } else {
            html.push_str("<img src=\"/box-assets/");
            html.push_str(&ctx.username_html);
            html.push_str(&format!("/{img}\" style=\"{STYLE}\">"));
        }
    }
    html.push_str("<a href=\"");
    html.push_str(&sanitize_url(&url));
    html.push_str("\" style=\"display:block;text-decoration:none;color:inherit\">");
    html.push_str(&escape_html(&label));
    html.push_str("</a>");
}

fn render_music(html: &mut String, ctx: &Ctx, node: &Node) {
    let title = opt_string(node.get("title"));
    let artist = opt_string(node.get("artist"));
    let title = truthy(&title).unwrap_or("Untitled");
    let artist = truthy(&artist).unwrap_or("Unknown Artist");
    let src = safe_media_ref(node.get("src")).unwrap_or("");
    const PLAYER: &str = "\" data-audio-state=\"paused\" style=\"display:flex;align-items:center;gap:0.75rem;padding:0.75rem;background:var(--box-bg,#f8f8f8);border:1px solid #e5e7eb;border-radius:var(--box-radius,8px)\">";

    if is_external(src) {
        html.push_str("<div class=\"music-player\" data-audio-src=\"");
        html.push_str(&sanitize_url(src));
    } else {
        html.push_str("<div class=\"music-player\" data-audio-src=\"/box-assets/");
        html.push_str(&ctx.username_html);
        html.push('/');
        html.push_str(src);
    }
    html.push_str(PLAYER);

    if let Some(art) = safe_media_ref(node.get("artUrl")) {
        const ART: &str = "\" style=\"width:64px;height:64px;object-fit:cover;border-radius:4px\">";
        if is_external(art) {
            html.push_str("<img src=\"");
            html.push_str(&sanitize_url(art));
        } else {
            html.push_str("<img src=\"/box-assets/");
            html.push_str(&ctx.username_html);
            html.push('/');
            html.push_str(art);
        }
        html.push_str(ART);
    }

    html.push_str("<div style=\"flex:1;min-width:0\">");
    html.push_str("<div style=\"font-weight:500\">");
    html.push_str(&escape_html(title));
    html.push_str("</div>");
    html.push_str("<div style=\"font-size:0.85rem;color:#666\">");
    html.push_str(&escape_html(artist));
    html.push_str("</div></div>");
    html.push_str("<button data-audio-action=\"toggle\" style=\"width:36px;height:36px;border-radius:50%;border:none;background:var(--box-accent,#2563eb);color:#fff;font-size:1rem;cursor:pointer;transition:opacity 0.15s\">&#9654;</button>");
    html.push_str("<div class=\"progress-bar\" data-audio-position=\"0\" data-audio-duration=\"0\" style=\"flex:1;height:6px;background:#e5e7eb;border-radius:3px;overflow:hidden;cursor:pointer\">");
    html.push_str("<div class=\"progress-fill\" style=\"height:100%;width:0%;background:var(--box-accent,#2563eb);border-radius:3px;transition:width 0.3s\"></div>");
    html.push_str("</div></div>");
}

fn render_actor(html: &mut String, ctx: &Ctx, node: &Node) {
    let actor_id = match node.get("actorId").and_then(Value::as_str) {
        Some(id) if is_actor_id(id) => id,
        _ => return,
    };
    // The host serializes actorConfig with JSON.stringify (key order kept) and
    // sends it as actorConfigJson; fall back to serializing it here.
    let config = match node.get("actorConfigJson").and_then(Value::as_str) {
        Some(json) => json.to_string(),
        None => match node.get("actorConfig") {
            Some(v @ Value::Object(_)) => v.to_string(),
            _ => "{}".to_string(),
        },
    };
    html.push_str(&format!(
        "<div data-actor=\"{actor_id}\" data-actor-config='{}' data-actor-user=\"",
        escape_html(&config)
    ));
    html.push_str(&ctx.username_html);
    html.push_str("\"></div>");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_allowlist() {
        assert!(is_safe_css("#fff"));
        assert!(is_safe_css("rgb(1, 2, 3)"));
        assert!(is_safe_css("Georgia, 'Times New Roman', serif"));
        assert!(!is_safe_css(""));
        assert!(!is_safe_css("red\"><img"));
        assert!(!is_safe_css("url (x)"));
        assert!(!is_safe_css("URL(x)"));
        assert!(!is_safe_css("expression(alert(1))"));
        assert!(!is_safe_css("red;background:blue"));
    }

    #[test]
    fn css_lengths() {
        for ok in ["0", "80px", "1.5rem", "100%", "12345.1234vh", "auto"] {
            assert!(is_css_length(ok), "{ok}");
        }
        for bad in ["", "px", "1.", ".5rem", "123456px", "1.12345px", "10pt", "1e3px"] {
            assert!(!is_css_length(bad), "{bad}");
        }
    }

    #[test]
    fn media_refs() {
        assert!(is_external_url("https://example.com/a.png?x=1&y=2"));
        assert!(!is_external_url("https://example.com/a\".png"));
        assert!(!is_external_url("javascript:alert(1)"));
        assert!(is_asset_path("assets/song.mp3"));
        assert!(!is_asset_path("../secret"));
        assert!(!is_asset_path("a/../../b"));
        assert!(!is_asset_path("/etc/passwd"));
        assert!(!is_asset_path("a\"b"));
    }

    #[test]
    fn actor_ids() {
        assert!(is_actor_id("tictactoe"));
        assert!(is_actor_id("agent-core.v2"));
        assert!(!is_actor_id("-x"));
        assert!(!is_actor_id("a\"b"));
        assert!(!is_actor_id(""));
    }

    #[test]
    fn bad_spec_is_reported_not_drawn() {
        let spec = serde_json::json!({ "layout": [{ "type": "posts", "limit": "1); evil" }] });
        assert!(check_spec(spec.as_object().unwrap()).is_err());
    }
}
