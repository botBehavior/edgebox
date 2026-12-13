// Audio Player Actor — Micro-Actor for music playback
// State machine: manages play/pause state and track info.
// Uses command output channel for audio resource management.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

#[derive(Serialize, Deserialize, Clone)]
pub struct State {
    src: String,
    title: String,
    artist: String,
    art_url: Option<String>,
    playing: bool,
    position: u32,
    duration: u32,
}

pub fn actor_init(config: serde_json::Value) -> State {
    State {
        src: config.get("src").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        title: config.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled").to_string(),
        artist: config.get("artist").and_then(|v| v.as_str()).unwrap_or("Unknown").to_string(),
        art_url: config.get("artUrl").and_then(|v| v.as_str()).map(|s| s.to_string()),
        playing: false,
        position: 0,
        duration: 0,
    }
}

pub fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match event_type {
        "toggle" => {
            state.playing = !state.playing;
        }
        "progress" => {
            if let Some(pos) = event.get("position").and_then(|v| v.as_u64()) {
                state.position = pos as u32;
            }
            if let Some(dur) = event.get("duration").and_then(|v| v.as_u64()) {
                state.duration = dur as u32;
            }
        }
        "ended" => {
            state.playing = false;
            state.position = 0;
        }
        _ => {}
    }

    state
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            _ => out.push(c),
        }
    }
    out
}

pub fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(1024);

    let play_icon = if state.playing { "\u{23F8}" } else { "\u{25B6}" };

    html.push_str("<div style=\"display:flex;align-items:center;gap:0.75rem;padding:0.75rem;background:#f8f8f8;border-radius:8px\">");

    // Album art
    if let Some(ref art) = state.art_url {
        html.push_str(&format!(
            "<img src=\"{}\" style=\"width:64px;height:64px;object-fit:cover;border-radius:4px\">",
            escape_html(art)
        ));
    }

    // Track info
    html.push_str("<div style=\"flex:1;min-width:0\">");
    html.push_str(&format!("<div style=\"font-weight:500\">{}</div>", escape_html(&state.title)));
    html.push_str(&format!("<div style=\"font-size:0.85rem;color:#666\">{}</div>", escape_html(&state.artist)));
    html.push_str("</div>");

    // Play/pause button
    html.push_str(&format!(
        "<button data-actor-event='{{\"type\":\"toggle\"}}' style=\"width:36px;height:36px;border-radius:50%;border:none;background:#2563eb;color:#fff;font-size:1rem;cursor:pointer\">{}</button>",
        play_icon
    ));

    // Progress bar (integer math to avoid f64 wasm-opt issues)
    let pct = if state.duration > 0 {
        (state.position as u64 * 100 / state.duration as u64) as u32
    } else { 0 };
    html.push_str("<div style=\"flex:1;height:4px;background:#ddd;border-radius:2px;overflow:hidden\">");
    html.push_str(&format!("<div style=\"height:100%;width:{}%;background:#2563eb;transition:width 0.3s\"></div>", pct));
    html.push_str("</div>");

    html.push_str("</div>");

    // Commands
    let mut commands = vec![];
    if state.playing {
        commands.push(serde_json::json!({
            "type": "audio.play",
            "src": state.src
        }));
    } else {
        commands.push(serde_json::json!({
            "type": "audio.pause"
        }));
    }

    ActorOutput { html, commands }
}
