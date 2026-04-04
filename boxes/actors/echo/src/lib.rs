// Echo Actor — Proof of concept for the agent foundation.
// Validates: event bus (consumes platform.visitor), capability protocol,
// dual render mode (owner vs visitor), and agent state sync.

#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

#[derive(Serialize, Deserialize, Clone)]
struct State {
    visits: u32,
    is_owner: bool,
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
        visits: 0,
        is_owner,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|t| t.as_str()).unwrap_or("");
    match event_type {
        "platform.visitor" => {
            state.visits += 1;
            if let Some(viewer) = event.get("viewer") {
                if let Some(is_owner) = viewer.get("isOwner").and_then(|v| v.as_bool()) {
                    state.is_owner = is_owner;
                }
            }
        }
        _ => {}
    }
    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(512);
    let mut commands = Vec::new();

    html.push_str(r#"<div style="padding:0.75rem;border:1px solid #e0e0e0;border-radius:8px;font-family:system-ui,sans-serif;font-size:0.9rem;background:#f9fafb">"#);

    if state.is_owner {
        html.push_str(&format!(
            r#"<div style="font-weight:500">Echo Actor</div><div style="color:#666;margin-top:0.25rem">{} visit{}</div>"#,
            state.visits,
            if state.visits == 1 { "" } else { "s" }
        ));
    } else {
        html.push_str(r#"<div style="color:#666">Echo: welcome, visitor</div>"#);
    }

    html.push_str("</div>");

    // Sync visit count to agent state
    if state.visits > 0 {
        commands.push(serde_json::json!({
            "type": "agent.state.sync",
            "delta": { "echoVisits": state.visits }
        }));
    }

    ActorOutput { html, commands }
}
