use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};

use serde::{Deserialize, Serialize};

// --- Data types matching Host API v1 (camelCase JSON ↔ snake_case Rust) ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    #[serde(rename = "_version")]
    pub version: String,
    pub profile: Profile,
    pub posts: Vec<Post>,
    pub links: Vec<Link>,
    pub viewer: Viewer,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub username: String,
    pub display_name: String,
    pub bio: String,
    pub avatar_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub title: String,
    pub content: String,
    pub created_at: String,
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

#[no_mangle]
pub extern "C" fn alloc(len: u32) -> *mut u8 {
    let layout = Layout::from_size_align(len as usize, 1).unwrap();
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: u32) {
    let layout = Layout::from_size_align(len as usize, 1).unwrap();
    unsafe { std_dealloc(ptr, layout) }
}

#[no_mangle]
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

    let input: Input = match serde_json::from_str(input_str) {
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
