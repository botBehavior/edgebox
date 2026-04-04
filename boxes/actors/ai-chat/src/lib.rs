// AI Chat Actor — Conversational interface to the inference service.
// Fork of the P2P chat actor: same UI shell, but the "peer" is the LLM.
// Streams tokens as assistant messages, maintains conversation history as context.
// Dual render: owner gets full chat, visitor sees read-only recent exchange.
//
// Requires user consent before downloading the model (~3 GB).
// Shows progress stages: importing → tokenizer → downloading → compiling → ready.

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
    streaming_text: String,
    generating: bool,
    request_id: String,
    request_counter: u32,
    is_owner: bool,
    username: String,
    page_owner: String,
    /// Model lifecycle
    model_consented: bool,
    model_status: String, // "idle", "importing", "tokenizer", "model", "warmup", "ready", "error"
    load_detail: String,  // human-readable detail (e.g. "Downloading: 45%")
    error: String,
    /// Conversation management
    published: bool,
    publish_pending: bool,
    /// System prompt (configurable by the owner)
    system_prompt: String,
    /// Whether to emit load command this render
    needs_load: bool,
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
    let system_prompt = config.get("systemPrompt").and_then(|v| v.as_str())
        .unwrap_or("You are a helpful assistant on a linkBox page. Be concise and friendly.")
        .to_string();

    State {
        messages: Vec::new(),
        input: String::new(),
        streaming_text: String::new(),
        generating: false,
        request_id: String::new(),
        request_counter: 0,
        is_owner,
        username,
        page_owner,
        model_consented: false,
        model_status: "idle".to_string(),
        load_detail: String::new(),
        error: String::new(),
        published: false,
        publish_pending: false,
        system_prompt,
        needs_load: false,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot flags
    state.publish_pending = false;
    state.needs_load = false;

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
                "consent" => {
                    state.model_consented = true;
                    state.model_status = "importing".to_string();
                    state.load_detail = "Starting...".to_string();
                    state.needs_load = true;
                }
                "send" => {
                    let text = state.input.trim().to_string();
                    if !text.is_empty() && !state.generating {
                        state.messages.push(Message {
                            role: Role::User,
                            text,
                        });
                        state.input.clear();
                        state.error.clear();
                        state.request_counter += 1;
                        state.request_id = format!("ai-{}", state.request_counter);
                        state.generating = true;
                        state.streaming_text.clear();
                    }
                }
                "stop" => {
                    if state.generating {
                        if !state.streaming_text.is_empty() {
                            state.messages.push(Message {
                                role: Role::Assistant,
                                text: state.streaming_text.clone(),
                            });
                        }
                        state.streaming_text.clear();
                        state.generating = false;
                    }
                }
                "clear" => {
                    state.messages.clear();
                    state.streaming_text.clear();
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
        "inference.token" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id && state.generating {
                let token = event.get("token").and_then(|t| t.as_str()).unwrap_or("");
                state.streaming_text = token.to_string();
            }
        }
        "inference.result" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id {
                let text = event.get("text").and_then(|t| t.as_str()).unwrap_or("");
                let final_text = if text.is_empty() { state.streaming_text.clone() } else { text.to_string() };
                if !final_text.is_empty() {
                    state.messages.push(Message {
                        role: Role::Assistant,
                        text: final_text,
                    });
                }
                state.streaming_text.clear();
                state.generating = false;
            }
        }
        "inference.error" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id {
                let err = event.get("error").and_then(|e| e.as_str()).unwrap_or("Unknown error");
                state.error = err.to_string();
                state.generating = false;
            }
        }
        "inference.status" => {
            // Update loading progress from the worker
            if let Some(progress) = event.get("progress") {
                if let Some(stage) = progress.get("stage").and_then(|s| s.as_str()) {
                    state.model_status = stage.to_string();
                }
                if let Some(status_text) = progress.get("status").and_then(|s| s.as_str()) {
                    state.load_detail = status_text.to_string();
                }
                // Track download percentage for model stage (integer math only — no f64 in Wasm)
                if let Some(loaded) = progress.get("loaded").and_then(|l| l.as_u64()) {
                    if let Some(total) = progress.get("total").and_then(|t| t.as_u64()) {
                        if total > 0 {
                            let pct = loaded * 100 / total;
                            if let Some(file) = progress.get("file").and_then(|f| f.as_str()) {
                                state.load_detail = format!("Downloading {}: {}%", file, pct);
                            } else {
                                state.load_detail = format!("Downloading: {}%", pct);
                            }
                        }
                    }
                }
            }
            // Check for ready/error from the status event itself
            let status = event.get("status").and_then(|s| s.as_str()).unwrap_or("");
            match status {
                "ready" => {
                    state.model_status = "ready".to_string();
                    state.load_detail = "Model ready".to_string();
                }
                "error" => {
                    state.model_status = "error".to_string();
                    if let Some(err) = event.get("error").and_then(|e| e.as_str()) {
                        state.error = err.to_string();
                    }
                }
                _ => {}
            }
        }
        "agent.directive" => {
            let instruction = event.get("instruction").and_then(|i| i.as_str()).unwrap_or("");
            if !instruction.is_empty() && !state.generating && state.model_consented {
                state.messages.push(Message {
                    role: Role::User,
                    text: instruction.to_string(),
                });
                state.request_counter += 1;
                state.request_id = format!("ai-{}", state.request_counter);
                state.generating = true;
                state.streaming_text.clear();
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

    html.push_str("<div style=\"font-family:system-ui,sans-serif;max-width:400px;margin:0 auto;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;height:420px;background:#fff\">");

    // Header
    html.push_str("<div style=\"padding:0.75rem 1rem;border-bottom:1px solid #e5e7eb;background:#fafafa;flex-shrink:0\">");
    html.push_str("<div style=\"display:flex;align-items:center;justify-content:space-between\">");
    html.push_str("<span style=\"font-weight:600;font-size:0.95rem\">AI Chat</span>");

    // Status indicator
    match state.model_status.as_str() {
        "ready" => {
            if state.generating {
                html.push_str("<span style=\"font-size:0.8rem;color:#8b5cf6\">&#x25CF; generating</span>");
            } else {
                html.push_str("<span style=\"font-size:0.8rem;color:#16a34a\">&#x25CF; ready</span>");
            }
        }
        "importing" | "tokenizer" | "model" | "warmup" => {
            html.push_str("<span style=\"font-size:0.8rem;color:#f59e0b\">&#x25CF; loading</span>");
        }
        "error" => {
            html.push_str("<span style=\"font-size:0.8rem;color:#dc2626\">&#x25CF; error</span>");
        }
        _ => {
            html.push_str("<span style=\"font-size:0.8rem;color:#9ca3af\">&#x25CF; idle</span>");
        }
    }
    html.push_str("</div></div>");

    // Main content area
    html.push_str("<div style=\"flex:1;overflow-y:auto;padding:0.75rem 1rem;display:flex;flex-direction:column;gap:0.5rem\">");

    if !state.model_consented && state.is_owner {
        // --- Consent screen ---
        render_consent_screen(&mut html);
    } else if !state.model_consented && !state.is_owner {
        // Visitor — no consent needed, just show badge
        html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;color:#6b7280;font-size:0.9rem\">");
        html.push_str("AI-powered chat");
        html.push_str("</div>");
    } else if state.model_status != "ready" && state.model_status != "error" && state.messages.is_empty() {
        // --- Loading screen ---
        render_loading_screen(&mut html, state);
    } else {
        // --- Chat view ---
        render_chat_messages(&mut html, state);
    }

    html.push_str("</div>");

    // Input area (only when model is ready and owner)
    if state.is_owner && state.model_consented && state.model_status == "ready" {
        render_input_area(&mut html, state);
    }

    html.push_str("</div>");

    // --- Commands ---

    // Load model on consent
    if state.needs_load {
        commands.push(serde_json::json!({
            "type": "inference.load"
        }));
    }

    // Emit inference.complete when generating starts
    if state.generating && state.streaming_text.is_empty() {
        let mut chat_messages: Vec<serde_json::Value> = Vec::new();
        if !state.system_prompt.is_empty() {
            chat_messages.push(serde_json::json!({
                "role": "system",
                "content": state.system_prompt,
            }));
        }
        for msg in &state.messages {
            let role = match msg.role {
                Role::User => "user",
                Role::Assistant => "assistant",
            };
            chat_messages.push(serde_json::json!({
                "role": role,
                "content": msg.text,
            }));
        }
        commands.push(serde_json::json!({
            "type": "inference.complete",
            "messages": chat_messages,
            "requestId": state.request_id,
            "options": { "max_tokens": 512 }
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

fn render_consent_screen(html: &mut String) {
    html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:1rem;padding:1rem\">");
    html.push_str("<div style=\"font-size:2rem\">&#x2728;</div>");
    html.push_str("<div style=\"font-weight:600;font-size:1rem;color:#1f2937\">AI Chat</div>");
    html.push_str("<div style=\"font-size:0.85rem;color:#6b7280;text-align:center;line-height:1.5\">");
    html.push_str("This runs <strong>Gemma 4</strong> locally in your browser using WebGPU. ");
    html.push_str("The model is <strong>~3 GB</strong> and will be downloaded and cached on your device. ");
    html.push_str("No data is sent to any server.");
    html.push_str("</div>");
    html.push_str("<div style=\"font-size:0.75rem;color:#9ca3af;text-align:center\">");
    html.push_str("Requires a WebGPU-capable browser and a GPU with 4+ GB VRAM");
    html.push_str("</div>");
    html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"consent\"}' style=\"padding:0.6rem 2rem;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:0.9rem;font-weight:500;cursor:pointer\">Load Model</button>");
    html.push_str("</div>");
}

fn render_loading_screen(html: &mut String, state: &State) {
    html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:1rem;padding:1rem\">");

    // Stage indicators
    let stages = [
        ("importing", "Import library"),
        ("tokenizer", "Load tokenizer"),
        ("model", "Download model"),
        ("warmup", "Compile shaders"),
    ];

    html.push_str("<div style=\"width:100%;max-width:280px\">");
    for (stage_id, label) in &stages {
        let is_current = state.model_status == *stage_id;
        let is_done = match (state.model_status.as_str(), *stage_id) {
            ("tokenizer", "importing") => true,
            ("model", "importing") | ("model", "tokenizer") => true,
            ("warmup", "importing") | ("warmup", "tokenizer") | ("warmup", "model") => true,
            ("ready", _) => true,
            _ => false,
        };

        let (icon, color) = if is_done {
            ("&#x2713;", "#16a34a")
        } else if is_current {
            ("&#x25CB;", "#2563eb")
        } else {
            ("&#x25CB;", "#d1d5db")
        };

        let font_weight = if is_current { "600" } else { "400" };

        html.push_str(&format!(
            "<div style=\"display:flex;align-items:center;gap:0.5rem;padding:0.4rem 0;font-size:0.85rem;color:{};font-weight:{}\">\
                <span style=\"font-size:0.75rem\">{}</span> {}\
            </div>",
            color, font_weight, icon, label
        ));

        // Show detail under current stage
        if is_current && !state.load_detail.is_empty() {
            html.push_str(&format!(
                "<div style=\"padding-left:1.25rem;font-size:0.75rem;color:#6b7280;margin-bottom:0.25rem\">{}</div>",
                escape_html(&state.load_detail)
            ));
        }
    }
    html.push_str("</div>");

    html.push_str("</div>");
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

        html.push_str(&format!(
            "<div style=\"display:flex;flex-direction:column;align-items:{}\">\
                <div style=\"max-width:80%;padding:0.5rem 0.75rem;border-radius:{};background:{};color:{};font-size:0.9rem;word-break:break-word;white-space:pre-wrap\">{}</div>\
                <div style=\"font-size:0.65rem;color:#9ca3af;margin-top:2px\">{}</div>\
            </div>",
            align, radius, bg, color, escape_html(&msg.text), label,
        ));
    }

    // Streaming response
    if state.generating {
        html.push_str("<div style=\"display:flex;flex-direction:column;align-items:flex-start\">");
        html.push_str("<div style=\"max-width:80%;padding:0.5rem 0.75rem;border-radius:12px 12px 12px 2px;background:#f3f4f6;color:#1f2937;font-size:0.9rem;word-break:break-word;white-space:pre-wrap\">");
        if state.streaming_text.is_empty() {
            html.push_str("<span style=\"color:#9ca3af\">Thinking...</span>");
        } else {
            html.push_str(&escape_html(&state.streaming_text));
            html.push_str("<span style=\"color:#8b5cf6\"> &#x2588;</span>");
        }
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

    if state.generating {
        html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"stop\"}' style=\"padding:0.5rem 1rem;border:none;border-radius:8px;background:#dc2626;color:#fff;font-size:0.9rem;font-weight:500;cursor:pointer\">Stop</button>");
    } else {
        html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"send\"}' style=\"padding:0.5rem 1rem;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:0.9rem;font-weight:500;cursor:pointer\">Send</button>");
    }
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
