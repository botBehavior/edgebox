// Actor SDK — init/update/render ABI for composable Actors
// Actor authors implement: actor_init, actor_update, actor_render
// This SDK handles memory management, serialization, and ABI exports.

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};

use serde::{Serialize, Deserialize};

/// Actor output: HTML to render + optional commands for the host
#[derive(Serialize)]
pub struct ActorOutput {
    pub html: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub commands: Vec<serde_json::Value>,
}

// --- ABI exports ---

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

/// Initialize the Actor with a config JSON. Returns a state handle.
/// The state handle is a pointer to [len: u32 LE][json_bytes] in linear memory.
#[unsafe(no_mangle)]
pub extern "C" fn init(config_ptr: *mut u8, config_len: u32) -> u32 {
    let config_bytes = unsafe { std::slice::from_raw_parts(config_ptr, config_len as usize) };
    let config_str = match std::str::from_utf8(config_bytes) {
        Ok(s) => s,
        Err(_) => return 0,
    };
    let config: serde_json::Value = match serde_json::from_str(config_str) {
        Ok(v) => v,
        Err(_) => return 0,
    };

    let state = super::actor_init(config);
    store_state(&state)
}

/// Handle an event. Takes current state handle + event JSON. Returns new state handle.
#[unsafe(no_mangle)]
pub extern "C" fn update(state_handle: u32, event_ptr: *mut u8, event_len: u32) -> u32 {
    let event_bytes = unsafe { std::slice::from_raw_parts(event_ptr, event_len as usize) };
    let event_str = match std::str::from_utf8(event_bytes) {
        Ok(s) => s,
        Err(_) => return state_handle,
    };
    let event: serde_json::Value = match serde_json::from_str(event_str) {
        Ok(v) => v,
        Err(_) => return state_handle,
    };

    let state: super::State = match load_state(state_handle) {
        Some(s) => s,
        None => return state_handle,
    };

    // Free old state
    free_state(state_handle);

    let new_state = super::actor_update(state, event);
    store_state(&new_state)
}

/// Render the current state. Returns packed (ptr << 32 | len) as u64.
#[unsafe(no_mangle)]
pub extern "C" fn render(state_handle: u32) -> u64 {
    let state: super::State = match load_state(state_handle) {
        Some(s) => s,
        None => {
            let err = r#"{"html":"<div>Actor error: invalid state</div>","commands":[]}"#;
            return pack_output(err.to_string());
        }
    };

    let output = super::actor_render(&state);
    let json = match serde_json::to_string(&output) {
        Ok(j) => j,
        Err(_) => r#"{"html":"<div>Actor error: render failed</div>","commands":[]}"#.to_string(),
    };
    pack_output(json)
}

// --- State storage: length-prefixed JSON in linear memory ---

fn store_state<S: Serialize>(state: &S) -> u32 {
    let json = match serde_json::to_string(state) {
        Ok(j) => j,
        Err(_) => return 0,
    };
    let json_bytes = json.as_bytes();
    let total_len = 4 + json_bytes.len();
    let layout = Layout::from_size_align(total_len, 1).unwrap();
    let ptr = unsafe { std_alloc(layout) };
    if ptr.is_null() { return 0; }

    // Write length prefix (LE u32)
    let len_bytes = (json_bytes.len() as u32).to_le_bytes();
    unsafe {
        std::ptr::copy_nonoverlapping(len_bytes.as_ptr(), ptr, 4);
        std::ptr::copy_nonoverlapping(json_bytes.as_ptr(), ptr.add(4), json_bytes.len());
    }
    ptr as u32
}

fn load_state<S: for<'de> Deserialize<'de>>(handle: u32) -> Option<S> {
    if handle == 0 { return None; }
    let ptr = handle as *const u8;
    let len = unsafe {
        let mut buf = [0u8; 4];
        std::ptr::copy_nonoverlapping(ptr, buf.as_mut_ptr(), 4);
        u32::from_le_bytes(buf) as usize
    };
    let json_bytes = unsafe { std::slice::from_raw_parts(ptr.add(4), len) };
    let json_str = std::str::from_utf8(json_bytes).ok()?;
    serde_json::from_str(json_str).ok()
}

fn free_state(handle: u32) {
    if handle == 0 { return; }
    let ptr = handle as *mut u8;
    let len = unsafe {
        let mut buf = [0u8; 4];
        std::ptr::copy_nonoverlapping(ptr as *const u8, buf.as_mut_ptr(), 4);
        u32::from_le_bytes(buf) as usize
    };
    let layout = Layout::from_size_align(4 + len, 1).unwrap();
    unsafe { std_dealloc(ptr, layout) };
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
