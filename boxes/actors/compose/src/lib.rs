// Compose Micro-Actor — Content creation primitive
// Used in FeedBox (top of feed) and UserBox (post from your page).
// Emits matter.publish commands to create content.

#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

#[derive(Serialize, Deserialize, Clone)]
struct Draft {
    title: String,
    content: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct State {
    title: String,
    content: String,
    content_type: String,
    submitting: bool,
    submitted: bool,
    error: Option<String>,
    pending_draft: Option<Draft>,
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

pub fn actor_init(_config: serde_json::Value) -> State {
    State {
        title: String::new(),
        content: String::new(),
        content_type: "text".to_string(),
        submitting: false,
        submitted: false,
        error: None,
        pending_draft: None,
    }
}

pub fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match event_type {
        "input" => {
            let field = event.get("field").and_then(|v| v.as_str()).unwrap_or("");
            let value = event.get("value").and_then(|v| v.as_str()).unwrap_or("");
            match field {
                "title" => state.title = value.to_string(),
                "content" => state.content = value.to_string(),
                _ => {}
            }
        }
        "change" => {
            let field = event.get("field").and_then(|v| v.as_str()).unwrap_or("");
            let value = event.get("value").and_then(|v| v.as_str()).unwrap_or("");
            if field == "contentType" {
                state.content_type = value.to_string();
            }
        }
        "submit" => {
            if !state.title.trim().is_empty() || !state.content.trim().is_empty() {
                state.submitting = true;
                state.error = None;
            }
        }
        "publish.success" => {
            state.submitting = false;
            state.submitted = true;
            state.title = String::new();
            state.content = String::new();
            state.error = None;
        }
        "publish.error" => {
            state.submitting = false;
            state.submitted = false;
            state.error = event.get("error").and_then(|v| v.as_str()).map(|s| s.to_string());
        }
        "reset" => {
            state.submitted = false;
            state.error = None;
        }
        "agent.compose" => {
            let title = event.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let content = event.get("content").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if !title.is_empty() || !content.is_empty() {
                state.pending_draft = Some(Draft { title, content });
            }
        }
        "publish-draft" => {
            if let Some(draft) = state.pending_draft.take() {
                state.title = draft.title;
                state.content = draft.content;
                state.submitting = true;
                state.error = None;
            }
        }
        "discard-draft" => {
            state.pending_draft = None;
        }
        _ => {}
    }

    state
}

pub fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(2048);
    let mut commands = Vec::new();

    html.push_str("<div style=\"background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:1rem;margin-bottom:1.5rem;font-family:system-ui,sans-serif\">");

    if let Some(ref draft) = state.pending_draft {
        let title_esc = escape_html(&draft.title);
        let content_esc = escape_html(&draft.content);
        html.push_str("<div style=\"margin-bottom:0.5rem;font-size:0.8rem;font-weight:600;color:#6b7280;text-transform:uppercase;letter-spacing:0.05em\">Draft ready</div>");
        if !draft.title.is_empty() {
            html.push_str(&format!("<div style=\"font-weight:600;margin-bottom:0.25rem\">{}</div>", title_esc));
        }
        html.push_str(&format!("<div style=\"color:#374151;margin-bottom:0.75rem;white-space:pre-wrap\">{}</div>", content_esc));
        html.push_str("<div style=\"display:flex;gap:0.5rem\">");
        html.push_str("<button data-actor-event='{\"type\":\"publish-draft\"}' style=\"padding:0.4rem 1rem;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:0.9rem\">Publish</button>");
        html.push_str("<button data-actor-event='{\"type\":\"discard-draft\"}' style=\"padding:0.4rem 1rem;background:#fff;color:#6b7280;border:1px solid #d1d5db;border-radius:4px;cursor:pointer;font-size:0.9rem\">Discard</button>");
        html.push_str("</div>");
    } else if state.submitted {
        html.push_str("<div style=\"text-align:center;padding:1rem\">");
        html.push_str("<div style=\"color:#16a34a;font-weight:500;margin-bottom:0.5rem\">Published!</div>");
        html.push_str("<button data-actor-event='{\"type\":\"reset\"}' style=\"padding:0.3rem 1rem;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer\">Compose another</button>");
        html.push_str("</div>");
    } else {
        // Title input
        let title_escaped = escape_html(&state.title);
        html.push_str(&format!(
            "<input data-actor-input=\"title\" value=\"{}\" placeholder=\"Title\" maxlength=\"200\" style=\"display:block;width:100%;padding:0.5rem;margin-bottom:0.5rem;border:1px solid #ccc;border-radius:4px;font-size:1rem;box-sizing:border-box\">",
            title_escaped
        ));

        // Content textarea
        let content_escaped = escape_html(&state.content);
        html.push_str(&format!(
            "<textarea data-actor-input=\"content\" placeholder=\"What's on your mind?\" maxlength=\"5000\" rows=\"3\" style=\"display:block;width:100%;padding:0.5rem;margin-bottom:0.25rem;border:1px solid #ccc;border-radius:4px;font-size:1rem;font-family:inherit;resize:vertical;box-sizing:border-box\">{}</textarea>",
            content_escaped
        ));
        // Character counter
        let char_count = state.content.len();
        let counter_color = if char_count > 4500 { "#dc2626" } else if char_count > 4000 { "#f59e0b" } else { "#9ca3af" };
        html.push_str(&format!(
            "<div style=\"text-align:right;font-size:0.7rem;color:{};margin-bottom:0.5rem\">{} / 5000</div>",
            counter_color, char_count
        ));

        // Submit row
        html.push_str("<div style=\"display:flex;align-items:center;gap:0.5rem\">");

        if state.submitting {
            html.push_str("<span style=\"color:#666;font-size:0.9rem\">Publishing...</span>");
        } else {
            html.push_str("<button data-actor-event='{\"type\":\"submit\"}' style=\"padding:0.5rem 1.5rem;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:1rem\">Post</button>");
        }

        // Error
        if let Some(ref err) = state.error {
            html.push_str(&format!("<span style=\"color:#dc2626;font-size:0.85rem\">{}</span>", escape_html(err)));
        }

        html.push_str("</div>");
    }

    html.push_str("</div>");

    // Emit matter.publish command when submitting
    if state.submitting {
        commands.push(serde_json::json!({
            "type": "matter.publish",
            "matter": {
                "type": state.content_type,
                "title": state.title.trim(),
                "content": state.content.trim(),
            }
        }));
    }

    ActorOutput { html, commands }
}
