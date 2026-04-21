// AI Chat Actor — a pure UI surface over the runtime agent.
//
// Since the runtime-native agent now lives in the shared inference worker
// (see runner/inference_worker.js + runner/agent_client.js), ai-chat no
// longer runs inference directly. It emits agent.ask for user messages,
// consumes agent.tell for replies, and consumes agent.status to render
// model lifecycle state. Consent + load UI are rendered here too, and
// clicks on Enable-AI forward as agent.consent commands.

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

#[derive(Serialize, Deserialize, Clone, PartialEq)]
enum Role {
    User,
    Assistant,
}

#[derive(Serialize, Deserialize, Clone)]
struct Message {
    role: Role,
    text: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct State {
    messages: Vec<Message>,
    input: String,
    generating: bool,
    is_owner: bool,
    username: String,
    page_owner: String,
    /// From agent.status: "off" | "loading" | "importing" | "tokenizer" |
    /// "model" | "warmup" | "ready" | "error".
    model_status: String,
    model_ready: bool,
    load_detail: String,
    /// Whether the consent button has been clicked; prevents flash between
    /// click and the first agent.status update.
    consent_pending: bool,
    /// Whether we've received at least one agent.status event from the
    /// runtime agent. Before that, we don't know whether the model is
    /// loaded or the user needs to consent — so the consent screen would
    /// flash every nav. With this flag we render a "Connecting..." stub
    /// until the worker tells us the real state.
    has_heard_agent: bool,
    error: String,
    /// Publish-as-matter flow.
    published: bool,
    publish_pending: bool,
    /// One-shot command flag — cleared at top of every update.
    emit_consent: bool,
    emit_ask: Option<String>,
}

fn actor_init(config: serde_json::Value) -> State {
    let is_owner = match (config.get("username"), config.get("pageOwner")) {
        (Some(u), Some(p)) => u == p,
        _ => false,
    };
    let username = config.get("username").and_then(|v| v.as_str())
        .unwrap_or("").to_string();
    let page_owner = config.get("pageOwner").and_then(|v| v.as_str())
        .unwrap_or("").to_string();

    State {
        messages: Vec::new(),
        input: String::new(),
        generating: false,
        is_owner,
        username,
        page_owner,
        model_status: "off".to_string(),
        model_ready: false,
        load_detail: String::new(),
        consent_pending: false,
        has_heard_agent: false,
        error: String::new(),
        published: false,
        publish_pending: false,
        emit_consent: false,
        emit_ask: None,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot flags
    state.publish_pending = false;
    state.emit_consent = false;
    state.emit_ask = None;

    match event_type {
        "input" => {
            let field = event.get("field").and_then(|v| v.as_str()).unwrap_or("");
            let value = event.get("value").and_then(|v| v.as_str()).unwrap_or("");
            if field == "chat-input" {
                state.input = value.to_string();
            }
        }
        "click" => {
            let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
            match target {
                "send" => {
                    let text = state.input.trim().to_string();
                    if !text.is_empty() && !state.generating && state.model_ready {
                        state.messages.push(Message {
                            role: Role::User,
                            text: text.clone(),
                        });
                        state.input.clear();
                        state.error.clear();
                        state.generating = true;
                        state.emit_ask = Some(text);
                    }
                }
                "consent" => {
                    state.consent_pending = true;
                    state.emit_consent = true;
                }
                "clear" => {
                    state.messages.clear();
                    state.generating = false;
                    state.error.clear();
                    state.published = false;
                }
                "save" if !state.published && !state.messages.is_empty() => {
                    state.published = true;
                    state.publish_pending = true;
                }
                _ => {}
            }
        }
        "agent.tell" => {
            // Reply from the runtime agent. role="assistant" → append as
            // assistant message and stop waiting. role="status" → ignored
            // for now (future: ephemeral status line above the input).
            let text = event.get("text").and_then(|t| t.as_str()).unwrap_or("");
            let role = event.get("role").and_then(|r| r.as_str()).unwrap_or("assistant");
            if role == "assistant" && !text.is_empty() {
                state.messages.push(Message {
                    role: Role::Assistant,
                    text: text.to_string(),
                });
                state.generating = false;
            }
        }
        "agent.status" => {
            // modelStatus ∈ {off, importing, tokenizer, model, warmup, ready, error}
            // Treat "idle" as a synonym for "off" — the agent's internal
            // default before it's had a chance to sync with the worker's
            // _model variable. Either way: not loaded, not loading.
            state.has_heard_agent = true;
            if let Some(m) = event.get("modelStatus").and_then(|v| v.as_str()) {
                let normalized = if m == "idle" { "off" } else { m };
                state.model_status = normalized.to_string();
                state.model_ready = normalized == "ready";
                if normalized == "ready" || normalized == "error" {
                    state.consent_pending = false;
                }
            }
            if let Some(g) = event.get("generating").and_then(|v| v.as_bool()) {
                // Follow worker-reported generating only when it's true;
                // local state already clears generating on agent.tell.
                if g { state.generating = true; }
            }
        }
        "load.progress" => {
            // Bridged through agent_client so ai-chat can render progress
            // inline without subscribing to the raw inference channel.
            if let Some(p) = event.get("progress") {
                if let Some(status) = p.get("status").and_then(|s| s.as_str()) {
                    state.load_detail = status.to_string();
                }
                if let Some(loaded) = p.get("loaded").and_then(|l| l.as_u64()) {
                    if let Some(total) = p.get("total").and_then(|t| t.as_u64()) {
                        if total > 0 {
                            let pct = loaded * 100 / total;
                            let file = p.get("file").and_then(|f| f.as_str()).unwrap_or("");
                            state.load_detail = if file.is_empty() {
                                format!("{}%", pct)
                            } else {
                                format!("{}: {}%", file, pct)
                            };
                        }
                    }
                }
            }
        }
        "load.error" => {
            state.model_status = "error".to_string();
            state.model_ready = false;
            state.consent_pending = false;
            if let Some(err) = event.get("error").and_then(|e| e.as_str()) {
                state.error = err.to_string();
            }
        }
        "publish.success" => {}
        "publish.error" => {}
        _ => {}
    }

    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(4096);
    let mut commands: Vec<serde_json::Value> = vec![];

    html.push_str("<div style=\"font-family:system-ui,sans-serif;width:100%;height:100%;min-height:0;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;background:#fff\">");

    // Header
    html.push_str("<div style=\"padding:0.75rem 1rem;border-bottom:1px solid #e5e7eb;background:#fafafa;flex-shrink:0\">");
    html.push_str("<div style=\"display:flex;align-items:center;justify-content:space-between\">");
    html.push_str("<span style=\"font-weight:600;font-size:0.95rem\">AI Chat</span>");
    let (dot_color, dot_label) = status_badge(state);
    html.push_str(&format!(
        "<span style=\"font-size:0.8rem;color:{}\">&#x25CF; {}</span>",
        dot_color, dot_label
    ));
    html.push_str("</div></div>");

    // Main content area
    html.push_str("<div style=\"flex:1;overflow-y:auto;padding:0.75rem 1rem;display:flex;flex-direction:column;gap:0.5rem\">");

    if !state.is_owner {
        // Visitor view — just a placeholder.
        html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;color:#6b7280;font-size:0.9rem\">");
        html.push_str("AI-powered chat");
        html.push_str("</div>");
    } else if !state.has_heard_agent {
        // Before the first agent.status arrives we don't know whether the
        // model is loaded, loading, or needs consent. Render a neutral
        // "Connecting..." placeholder instead of flashing the consent
        // screen for the ~100-500 ms it takes the worker to boot.
        html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:0.5rem;color:#9ca3af;font-size:0.85rem\">");
        html.push_str("<div style=\"font-size:1.25rem\">&#x2728;</div>");
        html.push_str("<div>Connecting to agent...</div>");
        html.push_str("</div>");
    } else if state.model_status == "off" && !state.consent_pending {
        // Consent flow — model not downloaded yet.
        render_consent(&mut html);
    } else if is_loading_status(&state.model_status) || state.consent_pending {
        // Loading progress — same stages as the old agent tile.
        render_loading(&mut html, state);
    } else if state.model_status == "error" {
        html.push_str(&format!(
            "<div style=\"flex:1;display:flex;align-items:center;justify-content:center;color:#dc2626;font-size:0.85rem;text-align:center;padding:1rem\">{}</div>",
            escape_html(if state.error.is_empty() { "Model failed to load." } else { &state.error })
        ));
    } else {
        // Chat view.
        render_chat_messages(&mut html, state);
    }

    html.push_str("</div>");

    // Input area only when model is ready and owner.
    if state.is_owner && state.model_ready {
        render_input_area(&mut html, state);
    }

    html.push_str("</div>");

    // --- Commands ---

    if state.emit_consent {
        commands.push(serde_json::json!({ "type": "agent.consent" }));
    }

    if let Some(instr) = &state.emit_ask {
        commands.push(serde_json::json!({
            "type": "agent.ask",
            "instruction": instr,
        }));
    }

    // Publish conversation as matter
    if state.publish_pending && !state.messages.is_empty() {
        let mut transcript = String::new();
        for msg in &state.messages {
            let role = match msg.role {
                Role::User => "user",
                Role::Assistant => "ai",
            };
            transcript.push_str(role);
            transcript.push_str(": ");
            transcript.push_str(&msg.text);
            transcript.push('\n');
        }
        commands.push(serde_json::json!({
            "type": "matter.publish",
            "matter": {
                "type": "conversation",
                "title": "AI Chat",
                "content": transcript.trim_end(),
            }
        }));
    }

    ActorOutput { html, commands }
}

fn status_badge(state: &State) -> (&'static str, &'static str) {
    if state.generating {
        ("#8b5cf6", "thinking")
    } else if state.model_ready {
        ("#16a34a", "ready")
    } else if state.model_status == "error" {
        ("#dc2626", "error")
    } else if is_loading_status(&state.model_status) || state.consent_pending {
        ("#f59e0b", "loading")
    } else {
        ("#9ca3af", "off")
    }
}

fn is_loading_status(s: &str) -> bool {
    matches!(s, "loading" | "importing" | "tokenizer" | "model" | "warmup")
}

fn render_consent(html: &mut String) {
    html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:0.5rem;padding:1rem;text-align:center\">");
    html.push_str("<div style=\"font-size:1.5rem\">&#x2728;</div>");
    html.push_str("<div style=\"font-size:0.9rem;font-weight:500;color:#1f2937\">Enable AI</div>");
    html.push_str("<div style=\"font-size:0.75rem;color:#6b7280;line-height:1.4;max-width:320px\">Downloads <strong>Gemma 4</strong> (~3 GB) to run locally via WebGPU. No data is sent to servers. Cached after the first load.</div>");
    html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"consent\"}' style=\"margin-top:0.5rem;padding:0.4rem 1.25rem;border:none;border-radius:6px;background:#2563eb;color:#fff;font-size:0.85rem;cursor:pointer\">Load Model</button>");
    html.push_str("</div>");
}

fn render_loading(html: &mut String, state: &State) {
    let stages = [
        ("importing", "Import library"),
        ("tokenizer", "Load tokenizer"),
        ("model", "Download model"),
        ("warmup", "Compile shaders"),
    ];
    html.push_str("<div style=\"flex:1;padding:1rem;display:flex;flex-direction:column;justify-content:center\">");
    html.push_str("<div style=\"font-size:0.85rem;font-weight:500;color:#1f2937;margin-bottom:0.75rem;text-align:center\">Loading AI...</div>");
    for (stage_id, label) in &stages {
        let is_current = state.model_status == *stage_id;
        let is_done = is_stage_complete(&state.model_status, stage_id);
        let (icon, col) = if is_done {
            ("&#x2713;", "#16a34a")
        } else if is_current {
            ("&#x25CB;", "#2563eb")
        } else {
            ("&#x25CB;", "#d1d5db")
        };
        let fw = if is_current { "600" } else { "400" };
        html.push_str(&format!(
            "<div style=\"display:flex;align-items:center;gap:0.4rem;padding:0.2rem 0;font-size:0.8rem;color:{};font-weight:{}\">{} {}</div>",
            col, fw, icon, label
        ));
        if is_current && !state.load_detail.is_empty() {
            let pct = extract_percentage(&state.load_detail);
            if *stage_id == "model" && pct > 0 {
                html.push_str(&format!(
                    "<div style=\"margin:0.25rem 0 0.15rem 1.1rem;height:6px;background:#e5e7eb;border-radius:3px;overflow:hidden\"><div style=\"height:100%;width:{}%;background:#2563eb;border-radius:3px;transition:width 0.3s\"></div></div>",
                    pct
                ));
            }
            html.push_str(&format!(
                "<div style=\"padding-left:1.1rem;font-size:0.7rem;color:#6b7280\">{}</div>",
                escape_html(&state.load_detail)
            ));
        }
    }
    html.push_str("</div>");
}

fn is_stage_complete(current: &str, stage: &str) -> bool {
    let order = ["importing", "tokenizer", "model", "warmup", "ready"];
    let cur_idx = order.iter().position(|&s| s == current).unwrap_or(0);
    let stage_idx = order.iter().position(|&s| s == stage).unwrap_or(99);
    cur_idx > stage_idx
}

fn extract_percentage(s: &str) -> u32 {
    let mut num = 0u32;
    let mut in_num = false;
    for c in s.chars() {
        if c.is_ascii_digit() {
            in_num = true;
            num = num * 10 + (c as u32 - '0' as u32);
        } else if c == '%' && in_num {
            return if num > 100 { 100 } else { num };
        } else {
            in_num = false;
            num = 0;
        }
    }
    0
}

/// Minimal markdown: **bold**, `inline code`, ```code blocks```.
/// Input is raw text (not escaped). Output is HTML-safe.
fn simple_markdown(text: &str) -> String {
    let escaped = escape_html(text);
    let mut result = escaped;
    // Code blocks: ```...``` → <code style="...">...</code>
    while let Some(start) = result.find("```") {
        if let Some(end) = result[start + 3..].find("```") {
            let code = &result[start + 3..start + 3 + end];
            let replacement = format!(
                "<code style=\"background:#e5e7eb;padding:0.15rem 0.3rem;border-radius:3px;font-size:0.85em\">{}</code>",
                code
            );
            result = format!("{}{}{}", &result[..start], replacement, &result[start + 3 + end + 3..]);
        } else {
            break;
        }
    }
    // Inline code: `...` → <code>
    while let Some(start) = result.find('`') {
        if let Some(end) = result[start + 1..].find('`') {
            let code = &result[start + 1..start + 1 + end];
            let replacement = format!(
                "<code style=\"background:#e5e7eb;padding:0.1rem 0.25rem;border-radius:3px;font-size:0.85em\">{}</code>",
                code
            );
            result = format!("{}{}{}", &result[..start], replacement, &result[start + 1 + end + 1..]);
        } else {
            break;
        }
    }
    // Bold: **...** → <strong>
    while let Some(start) = result.find("**") {
        if let Some(end) = result[start + 2..].find("**") {
            let bold = &result[start + 2..start + 2 + end];
            let replacement = format!("<strong>{}</strong>", bold);
            result = format!("{}{}{}", &result[..start], replacement, &result[start + 2 + end + 2..]);
        } else {
            break;
        }
    }
    result
}

fn render_chat_messages(html: &mut String, state: &State) {
    if state.messages.is_empty() && !state.generating {
        html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:0.75rem;color:#6b7280\">");
        html.push_str("<div style=\"font-size:2rem\">&#x2728;</div>");
        if state.is_owner {
            html.push_str("<div style=\"font-size:0.9rem;text-align:center\">Ask me anything</div>");
        } else {
            html.push_str("<div style=\"font-size:0.9rem;text-align:center\">AI-powered conversation</div>");
        }
        html.push_str("</div>");
        return;
    }

    for msg in &state.messages {
        let is_user = msg.role == Role::User;
        let align = if is_user { "flex-end" } else { "flex-start" };
        let bg = if is_user { "#2563eb" } else { "#f3f4f6" };
        let color = if is_user { "#fff" } else { "#1f2937" };
        let radius = if is_user { "12px 12px 2px 12px" } else { "12px 12px 12px 2px" };
        let label = if is_user { "you" } else { "ai" };

        // User messages: plain escaped text. Assistant: simple markdown.
        let rendered = if is_user {
            escape_html(&msg.text)
        } else {
            simple_markdown(&msg.text)
        };

        html.push_str(&format!(
            "<div style=\"display:flex;flex-direction:column;align-items:{}\">\
                <div style=\"max-width:80%;padding:0.5rem 0.75rem;border-radius:{};background:{};color:{};font-size:0.9rem;word-break:break-word;white-space:pre-wrap\">{}</div>\
                <div style=\"font-size:0.65rem;color:#9ca3af;margin-top:2px\">{}</div>\
            </div>",
            align, radius, bg, color, rendered, label,
        ));
    }

    // Generating indicator. The worker streams tokens into its own state;
    // ai-chat only sees the final assistant message via agent.tell. Show a
    // simple spinner in the meantime. (Future: worker emits agent.tell with
    // role="status" for in-flight streaming if we want tokens here.)
    if state.generating {
        html.push_str("<div style=\"display:flex;flex-direction:column;align-items:flex-start\">");
        html.push_str("<div style=\"max-width:80%;padding:0.5rem 0.75rem;border-radius:12px 12px 12px 2px;background:#f3f4f6;color:#1f2937;font-size:0.9rem\">");
        html.push_str("<span style=\"color:#9ca3af\">Thinking</span>");
        html.push_str("<span style=\"display:inline-block;width:2px;height:1em;background:var(--lb-thinking,#8b5cf6);vertical-align:text-bottom;margin-left:4px;animation:lb-blink 1s steps(2) infinite\"></span>");
        html.push_str("</div>");
        html.push_str("<div style=\"font-size:0.65rem;color:#9ca3af;margin-top:2px\">ai</div>");
        html.push_str("</div>");
    }

    // Error display
    if !state.error.is_empty() && !state.generating {
        html.push_str(&format!(
            "<div style=\"text-align:center;padding:0.4rem;color:#dc2626;font-size:0.8rem;background:#fef2f2;border-radius:6px\">{}</div>",
            escape_html(&state.error)
        ));
    }
}

fn render_input_area(html: &mut String, state: &State) {
    html.push_str("<div style=\"padding:0.75rem 1rem;border-top:1px solid #e5e7eb;flex-shrink:0;background:#fafafa\">");
    html.push_str("<div style=\"display:flex;gap:0.5rem\">");
    html.push_str(&format!(
        "<input data-actor-input=\"chat-input\" value=\"{}\" placeholder=\"Type a message...\" \
        onkeydown=\"if(event.key==='Enter'){{event.preventDefault();this.closest('[data-actor]').querySelector('[data-actor-event*=send]').click()}}\" \
        style=\"flex:1;padding:0.5rem 0.75rem;border:1px solid #d1d5db;border-radius:8px;font-size:0.9rem;outline:none\"{}/>",
        escape_html(&state.input),
        if state.generating { " disabled" } else { "" },
    ));

    // No Stop button yet — the worker agent owns the inference lifecycle
    // and ai-chat can't synchronously interrupt from here. Can add a
    // "cancel" that emits agent.interrupt later.
    let send_disabled = if state.generating { " disabled style=\"opacity:0.5\"" } else { "" };
    html.push_str(&format!(
        "<button data-actor-event='{{\"type\":\"click\",\"target\":\"send\"}}' style=\"padding:0.5rem 1rem;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:0.9rem;font-weight:500;cursor:pointer\"{}>Send</button>",
        send_disabled,
    ));
    html.push_str("</div>");

    // Action row
    if !state.messages.is_empty() && !state.generating {
        html.push_str("<div style=\"display:flex;gap:0.75rem;margin-top:0.4rem;justify-content:flex-end\">");
        if !state.published {
            html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"save\"}' style=\"border:none;background:none;color:#6b7280;font-size:0.75rem;cursor:pointer;text-decoration:underline\">save conversation</button>");
        } else {
            html.push_str("<span style=\"color:#16a34a;font-size:0.75rem\">saved!</span>");
        }
        html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"clear\"}' style=\"border:none;background:none;color:#9ca3af;font-size:0.75rem;cursor:pointer;text-decoration:underline\">clear</button>");
        html.push_str("</div>");
    }

    html.push_str("</div>");
}
