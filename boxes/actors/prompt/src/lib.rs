// Prompt Actor — Inference proof of concept.
// Emits inference.complete, receives streamed tokens, renders live output.
// Dual render: owner gets input + output, visitor sees AI-powered badge.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

#[derive(Serialize, Deserialize, Clone)]
struct State {
    input: String,
    output: String,
    request_id: String,
    status: String, // "idle", "generating", "done", "error"
    is_owner: bool,
    error: String,
    request_counter: u32,
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn actor_init(config: serde_json::Value) -> State {
    let is_owner = match (config.get("username"), config.get("pageOwner")) {
        (Some(u), Some(p)) => u == p,
        _ => false,
    };
    State {
        input: String::new(),
        output: String::new(),
        request_id: String::new(),
        status: "idle".to_string(),
        is_owner,
        error: String::new(),
        request_counter: 0,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|t| t.as_str()).unwrap_or("");

    match event_type {
        "input" => {
            let field = event.get("field").and_then(|f| f.as_str()).unwrap_or("");
            let value = event.get("value").and_then(|v| v.as_str()).unwrap_or("");
            if field == "prompt" {
                state.input = value.to_string();
            }
        }
        "click" => {
            let target = event.get("target").and_then(|t| t.as_str()).unwrap_or("");
            match target {
                "submit" => {
                    if !state.input.trim().is_empty() {
                        state.request_counter += 1;
                        state.request_id = format!("req-{}", state.request_counter);
                        state.status = "generating".to_string();
                        state.output.clear();
                        state.error.clear();
                    }
                }
                "clear" => {
                    state.status = "idle".to_string();
                    state.output.clear();
                    state.error.clear();
                }
                _ => {}
            }
        }
        "inference.token" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id {
                let token = event.get("token").and_then(|t| t.as_str()).unwrap_or("");
                state.output = token.to_string();
            }
        }
        "inference.result" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id {
                let text = event.get("text").and_then(|t| t.as_str()).unwrap_or("");
                state.output = text.to_string();
                state.status = "done".to_string();
            }
        }
        "inference.error" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id {
                let err = event.get("error").and_then(|e| e.as_str()).unwrap_or("Unknown error");
                state.error = err.to_string();
                state.status = "error".to_string();
            }
        }
        "inference.status" => {
            // Model loading status — could update a loading indicator
        }
        _ => {}
    }

    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(1024);
    let mut commands = Vec::new();

    html.push_str(r#"<div style="font-family:system-ui,sans-serif;font-size:0.9rem">"#);

    if state.is_owner {
        // Owner view: input + submit + output
        html.push_str(r#"<div style="margin-bottom:0.5rem;font-weight:500;font-size:0.8rem;color:#888">Prompt</div>"#);

        // Input row
        html.push_str(r#"<div style="display:flex;gap:0.5rem;margin-bottom:0.75rem">"#);
        html.push_str(&format!(
            r#"<input data-actor-input="prompt" type="text" value="{}" placeholder="Ask anything..." style="flex:1;padding:0.5rem 0.75rem;border:1px solid #d1d5db;border-radius:6px;font-size:0.85rem;outline:none"{}>"#,
            escape_html(&state.input),
            if state.status == "generating" { " disabled" } else { "" }
        ));

        if state.status == "generating" {
            html.push_str(r#"<button disabled style="padding:0.5rem 1rem;border-radius:6px;border:none;background:#9ca3af;color:#fff;font-size:0.85rem;cursor:not-allowed">...</button>"#);
        } else {
            html.push_str(r#"<button data-actor-event='{"type":"click","target":"submit"}' style="padding:0.5rem 1rem;border-radius:6px;border:none;background:#3b82f6;color:#fff;font-size:0.85rem;cursor:pointer">Send</button>"#);
        }
        html.push_str("</div>");

        // Output area
        match state.status.as_str() {
            "generating" => {
                html.push_str(r#"<div style="padding:0.75rem;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;min-height:2rem;white-space:pre-wrap;word-break:break-word;font-size:0.85rem">"#);
                if state.output.is_empty() {
                    html.push_str(r#"<span style="color:#9ca3af">Thinking...</span>"#);
                } else {
                    html.push_str(&escape_html(&state.output));
                    html.push_str(r#"<span style="color:#3b82f6"> ▌</span>"#);
                }
                html.push_str("</div>");
            }
            "done" => {
                html.push_str(r#"<div style="padding:0.75rem;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;min-height:2rem;white-space:pre-wrap;word-break:break-word;font-size:0.85rem">"#);
                html.push_str(&escape_html(&state.output));
                html.push_str("</div>");
                html.push_str(r#"<button data-actor-event='{"type":"click","target":"clear"}' style="margin-top:0.5rem;padding:0.25rem 0.75rem;border-radius:4px;border:1px solid #d1d5db;background:#fff;font-size:0.8rem;cursor:pointer;color:#6b7280">Clear</button>"#);
            }
            "error" => {
                html.push_str(&format!(
                    r#"<div style="padding:0.75rem;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;color:#dc2626;font-size:0.85rem">{}</div>"#,
                    escape_html(&state.error)
                ));
                html.push_str(r#"<button data-actor-event='{"type":"click","target":"clear"}' style="margin-top:0.5rem;padding:0.25rem 0.75rem;border-radius:4px;border:1px solid #d1d5db;background:#fff;font-size:0.8rem;cursor:pointer;color:#6b7280">Clear</button>"#);
            }
            _ => {
                // idle — no output area
            }
        }

        // Emit inference.complete when status just changed to generating
        if state.status == "generating" && state.output.is_empty() {
            commands.push(serde_json::json!({
                "type": "inference.complete",
                "prompt": state.input.trim(),
                "requestId": state.request_id
            }));
        }
    } else {
        // Visitor view: minimal badge
        html.push_str(r#"<div style="display:inline-flex;align-items:center;gap:0.35rem;padding:0.35rem 0.75rem;background:#f0f9ff;border:1px solid #bae6fd;border-radius:999px;font-size:0.75rem;color:#0369a1">"#);
        html.push_str(r#"<span style="font-size:0.65rem">&#x2728;</span> AI-powered"#);
        html.push_str("</div>");
    }

    html.push_str("</div>");

    ActorOutput { html, commands }
}
