// Agent Context — Aggregates events and user-provided context into a window
// that ai-chat (and other actors) consume for richer inference.
//
// Two context sources:
// 1. Automatic: platform events, agent-core actions, matter flow
// 2. Manual: owner pastes text into the context box
//
// Emits agent.context.update whenever context changes, which ai-chat
// picks up and prepends to its inference prompts.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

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

#[derive(Serialize, Deserialize, Clone)]
struct ContextEntry {
    source: String,  // "event", "action", "user"
    text: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct State {
    entries: Vec<ContextEntry>,
    user_context: String,  // manually pasted context
    is_owner: bool,
    context_dirty: bool,   // true when context changed and needs broadcast
    max_entries: usize,
    show_detail: bool,
}

const MAX_ENTRIES: usize = 15;
const MAX_CONTEXT_CHARS: usize = 800; // Keep tight — each char ≈ 0.25 tokens, 800 chars ≈ 200 tokens

fn actor_init(config: serde_json::Value) -> State {
    let is_owner = match (config.get("username"), config.get("pageOwner")) {
        (Some(u), Some(p)) => u == p,
        _ => false,
    };
    State {
        entries: Vec::new(),
        user_context: String::new(),
        is_owner,
        context_dirty: false,
        max_entries: MAX_ENTRIES,
        show_detail: false,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot flag
    state.context_dirty = false;

    match event_type {
        // --- Owner UI ---
        "input" => {
            let field = event.get("field").and_then(|v| v.as_str()).unwrap_or("");
            let value = event.get("value").and_then(|v| v.as_str()).unwrap_or("");
            if field == "user-context" {
                state.user_context = value.to_string();
                state.context_dirty = true;
            }
        }
        "click" => {
            let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
            match target {
                "clear" => {
                    state.entries.clear();
                    state.user_context.clear();
                    state.context_dirty = true;
                }
                "clear-events" => {
                    state.entries.retain(|e| e.source == "user");
                    state.context_dirty = true;
                }
                "toggle-detail" => {
                    state.show_detail = !state.show_detail;
                }
                _ => {}
            }
        }

        // --- Platform events (auto-capture) ---
        "platform.visitor" => {
            let viewer = event.get("viewer");
            let is_owner_visit = viewer
                .and_then(|v| v.get("isOwner"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !is_owner_visit {
                let name = viewer
                    .and_then(|v| v.get("username"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("anonymous");
                add_entry(&mut state, "event", &format!("Visitor: {}", name));
            }
        }
        "platform.matter" => {
            let matter_type = event.get("matter")
                .and_then(|m| m.get("type"))
                .and_then(|t| t.as_str())
                .unwrap_or("unknown");
            let title = event.get("matter")
                .and_then(|m| m.get("title"))
                .and_then(|t| t.as_str())
                .unwrap_or("");
            let content = event.get("matter")
                .and_then(|m| m.get("content"))
                .and_then(|t| t.as_str())
                .unwrap_or("");
            // Include a snippet of content for context
            let snippet = if content.len() > 100 {
                format!("{}...", &content[..100])
            } else {
                content.to_string()
            };
            add_entry(&mut state, "event", &format!("Matter ({}): {} — {}", matter_type, title, snippet));
        }
        "platform.catalog" => {
            let count = event.get("catalog")
                .and_then(|c| c.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            // Only log if count changed meaningfully — avoid noise
            let last_catalog = state.entries.iter().rev()
                .find(|e| e.text.starts_with("Catalog:"));
            let should_log = match last_catalog {
                Some(entry) => !entry.text.contains(&format!("{} actors", count)),
                None => count > 0,
            };
            if should_log {
                add_entry(&mut state, "event", &format!("Catalog: {} actors online", count));
            }
        }

        // --- Agent-core actions (capture what the agent decided) ---
        "agent.directive" => {
            let instruction = event.get("instruction").and_then(|i| i.as_str()).unwrap_or("");
            if !instruction.is_empty() {
                add_entry(&mut state, "action", &format!("Directive set: {}", instruction));
            }
        }

        // Ignore events we don't need
        _ => {}
    }

    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(2048);
    let mut commands: Vec<serde_json::Value> = vec![];

    if !state.is_owner {
        // Visitor: invisible
        html.push_str("<div></div>");
        return ActorOutput { html, commands };
    }

    html.push_str("<div style=\"font-family:system-ui,sans-serif;font-size:0.85rem;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;background:#fff\">");

    // Header
    html.push_str("<div style=\"padding:0.5rem 0.75rem;background:#fafafa;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;justify-content:space-between\">");
    html.push_str("<span style=\"font-weight:600;font-size:0.8rem\">Context</span>");
    html.push_str("<div style=\"display:flex;align-items:center;gap:0.4rem\">");
    html.push_str(&format!(
        "<span style=\"font-size:0.7rem;color:#9ca3af\">{} entries</span>",
        state.entries.len()
    ));
    let detail_label = if state.show_detail { "Simple" } else { "Detail" };
    html.push_str(&format!(
        "<button data-actor-event='{{\"type\":\"click\",\"target\":\"toggle-detail\"}}' style=\"padding:0.15rem 0.4rem;border:1px solid #d1d5db;border-radius:4px;background:transparent;font-size:0.65rem;cursor:pointer;color:#9ca3af\">{}</button>",
        detail_label
    ));
    html.push_str("</div></div>");

    // Body
    html.push_str("<div style=\"padding:0.5rem 0.75rem;max-height:180px;overflow-y:auto\">");

    // User context input
    html.push_str("<div style=\"margin-bottom:0.5rem\">");
    html.push_str(&format!(
        "<textarea data-actor-input=\"user-context\" placeholder=\"Paste context here (about you, your page, topics of interest)...\" \
        style=\"width:100%;min-height:50px;padding:0.35rem 0.5rem;border:1px solid #d1d5db;border-radius:4px;font-size:0.8rem;box-sizing:border-box;resize:vertical;font-family:inherit\">{}</textarea>",
        escape_html(&state.user_context)
    ));
    html.push_str("</div>");

    // Event entries (only in detail mode)
    if state.show_detail && !state.entries.is_empty() {
        html.push_str("<div style=\"font-size:0.7rem;color:#6b7280;margin-bottom:0.25rem\">Captured events</div>");
        let start = if state.entries.len() > 8 { state.entries.len() - 8 } else { 0 };
        for entry in &state.entries[start..] {
            let icon = match entry.source.as_str() {
                "event" => "&#x25CB;",
                "action" => "&#x25B8;",
                "user" => "&#x270E;",
                _ => "&#x25CB;",
            };
            let color = match entry.source.as_str() {
                "action" => "#8b5cf6",
                _ => "#9ca3af",
            };
            html.push_str(&format!(
                "<div style=\"font-size:0.7rem;color:{};padding:1px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\">{} {}</div>",
                color, icon, escape_html(&entry.text)
            ));
        }
    }

    // Action buttons
    html.push_str("<div style=\"display:flex;gap:0.5rem;margin-top:0.35rem;justify-content:flex-end\">");
    if state.show_detail && !state.entries.is_empty() {
        html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"clear-events\"}' style=\"border:none;background:none;color:#9ca3af;font-size:0.65rem;cursor:pointer;text-decoration:underline\">clear events</button>");
    }
    if !state.entries.is_empty() || !state.user_context.is_empty() {
        html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"clear\"}' style=\"border:none;background:none;color:#9ca3af;font-size:0.65rem;cursor:pointer;text-decoration:underline\">clear all</button>");
    }
    html.push_str("</div>");

    html.push_str("</div></div>");

    // --- Emit context update only when content changed ---
    if state.context_dirty {
        let context = build_context_string(state);
        commands.push(serde_json::json!({
            "type": "agent.context.update",
            "context": context
        }));
    }

    ActorOutput { html, commands }
}

fn add_entry(state: &mut State, source: &str, text: &str) {
    state.entries.push(ContextEntry {
        source: source.to_string(),
        text: text.to_string(),
    });
    if state.entries.len() > state.max_entries {
        state.entries.remove(0);
    }
    state.context_dirty = true;
}

/// Build the context string that gets sent to ai-chat.
/// Bounded to MAX_CONTEXT_CHARS to keep inference prompts reasonable.
fn build_context_string(state: &State) -> String {
    let mut ctx = String::with_capacity(MAX_CONTEXT_CHARS);

    // User-provided context first (highest priority)
    if !state.user_context.is_empty() {
        ctx.push_str("## User Context\n");
        ctx.push_str(&state.user_context);
        ctx.push_str("\n\n");
    }

    // Recent events
    if !state.entries.is_empty() {
        ctx.push_str("## Recent Activity\n");
        // Take recent entries, fitting within budget
        let remaining = MAX_CONTEXT_CHARS.saturating_sub(ctx.len());
        let mut event_text = String::new();
        for entry in state.entries.iter().rev() {
            let line = format!("- [{}] {}\n", entry.source, entry.text);
            if event_text.len() + line.len() > remaining {
                break;
            }
            event_text = line + &event_text; // prepend to maintain chronological order
        }
        ctx.push_str(&event_text);
    }

    // Hard truncate if somehow over budget
    if ctx.len() > MAX_CONTEXT_CHARS {
        ctx.truncate(MAX_CONTEXT_CHARS);
    }

    ctx
}
