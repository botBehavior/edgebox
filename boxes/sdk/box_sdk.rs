use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};

use serde::{Deserialize, Serialize};

// --- Data types matching Host API v1 (camelCase JSON ↔ snake_case Rust) ---

/// `L` is the type of the optional `layout` field. Boxes that don't draw
/// layouts keep the default, `IgnoredAny`, which skips the value without
/// storing it, so they pay nothing for the field. The layout interpreter Box
/// (boxes/layoutbox) uses `Input<serde_json::Value>` to read the spec.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input<L = serde::de::IgnoredAny> {
    #[serde(rename = "_version")]
    pub version: String,
    pub profile: Profile,
    pub posts: Vec<Post>,
    #[serde(default)]
    pub replies: Vec<Post>,
    #[serde(default)]
    pub likes: Vec<Post>,
    pub links: Vec<Link>,
    pub viewer: Viewer,
    /// Layout spec for the layout interpreter Box. The host sends the
    /// user's validated, sanitized layout here when the page has one.
    #[serde(default = "no_layout")]
    pub layout: Option<L>,
}

fn no_layout<L>() -> Option<L> {
    None
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub bio: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    // Atproto profile banner — additive v1 extension. Empty for pre-atproto
    // users; populated from app.bsky.actor.profile.banner blob reference.
    #[serde(default)]
    pub banner_url: Option<String>,
    // Atproto social-proof counts from ProfileViewDetailed. Zero when the
    // user isn't on atproto or when the AppView was unreachable.
    #[serde(default)]
    pub followers_count: u32,
    #[serde(default)]
    pub follows_count: u32,
    #[serde(default)]
    pub posts_count: u32,
    // ISO datetime of account creation on atproto (when known).
    #[serde(default)]
    pub joined_at: Option<String>,
    // Pinned post, resolved via Bluesky's AppView. Same shape as a Post,
    // included separately so Views can give it a dedicated slot above the
    // main feed.
    #[serde(default)]
    pub pinned_post: Option<Post>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub created_at: String,
    // Additive v1 extensions — optional fields carrying rich structure
    // normalized from atproto. Old Boxes compiled before these existed
    // simply ignore them; new codegen uses them to render richer HTML.
    #[serde(default)]
    pub facets: Vec<Facet>,
    #[serde(default)]
    pub embeds: Vec<Embed>,
    #[serde(default)]
    pub author: Option<AuthorRef>,
    // Interaction state (sourced from Bluesky AppView hydration).
    #[serde(default)]
    pub uri: Option<String>,
    #[serde(default)]
    pub cid: Option<String>,
    #[serde(default)]
    pub like_count: u32,
    #[serde(default)]
    pub repost_count: u32,
    #[serde(default)]
    pub reply_count: u32,
    #[serde(default)]
    pub viewer_like_uri: Option<String>,
    #[serde(default)]
    pub viewer_repost_uri: Option<String>,
    // Set when this feed item is a repost — the original post's content/author
    // stays in the regular fields; repostedBy is the account that reposted.
    #[serde(default)]
    pub reposted_by: Option<AuthorRef>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Facet {
    #[serde(default)]
    pub byte_start: usize,
    #[serde(default)]
    pub byte_end: usize,
    #[serde(rename = "type", default)]
    pub facet_type: String, // "link" | "mention" | "tag"
    #[serde(default)]
    pub uri: Option<String>,
    #[serde(default)]
    pub did: Option<String>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub handle: Option<String>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Embed {
    #[serde(rename = "type", default)]
    pub embed_type: String, // "image" | "external" | "quote"
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub alt: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub uri: Option<String>, // for quote
    #[serde(default)]
    pub cid: Option<String>,
    // Hydrated quote fields — populated when Bluesky's AppView resolves
    // embed.record into a viewable post. Empty means "link-only quote".
    #[serde(default)]
    pub quoted_text: Option<String>,
    #[serde(default)]
    pub quoted_author: Option<AuthorRef>,
}

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AuthorRef {
    #[serde(default)]
    pub did: Option<String>,
    #[serde(default)]
    pub handle: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub label: String,
    pub url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Viewer {
    pub is_owner: bool,
}

#[derive(Serialize)]
pub struct Output {
    pub html: String,
}

#[derive(Serialize)]
pub struct OutputError {
    pub error: String,
}

// --- ABI exports: alloc / render / dealloc ---

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: u32) -> *mut u8 {
    let layout = Layout::from_size_align(len as usize, 1).unwrap();
    unsafe { std_alloc(layout) }
}

#[unsafe(no_mangle)]
pub extern "C" fn dealloc(ptr: *mut u8, len: u32) {
    let layout = Layout::from_size_align(len as usize, 1).unwrap();
    unsafe { std_dealloc(ptr, layout) }
}

#[unsafe(no_mangle)]
pub extern "C" fn render(ptr: *mut u8, len: u32) -> u64 {
    // Guard against oversized input (2MB limit)
    if len > 2_097_152 {
        return pack_error("Input too large");
    }

    let input_bytes = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
    let input_str = match std::str::from_utf8(input_bytes) {
        Ok(s) => s,
        Err(e) => return pack_error(&format!("Invalid UTF-8 input: {}", e)),
    };

    // The Input type (and so how `layout` is read) comes from the Box's
    // render_page signature.
    let input = match serde_json::from_str(input_str) {
        Ok(i) => i,
        Err(e) => return pack_error(&format!("Invalid input JSON: {}", e)),
    };

    let html = super::render_page(input);

    let output = Output { html };
    let output_json = match serde_json::to_string(&output) {
        Ok(j) => j,
        Err(_) => r#"{"error":"internal: output serialization failed"}"#.to_string(),
    };
    pack_output(output_json)
}

fn pack_error(msg: &str) -> u64 {
    let err = OutputError { error: msg.to_string() };
    let json = match serde_json::to_string(&err) {
        Ok(j) => j,
        Err(_) => r#"{"error":"internal: error serialization failed"}"#.to_string(),
    };
    pack_output(json)
}

fn pack_output(json: String) -> u64 {
    let bytes = json.into_bytes();
    let len = bytes.len();
    let layout = Layout::from_size_align(len, 1).unwrap();
    let ptr = unsafe { std_alloc(layout) };
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, len) };
    std::mem::forget(bytes);
    ((ptr as u64) << 32) | (len as u64)
}
