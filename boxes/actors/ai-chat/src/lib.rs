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
    /// Model awareness (agent-core owns loading, we just check status)
    model_ready: bool,
    error: String,
    /// Conversation management
    published: bool,
    publish_pending: bool,
    /// System prompt (configurable by the owner)
    system_prompt: String,
    /// Supplementary context from agent-context actor
    agent_context: String,
    /// Whether agent-reason is present — routes user input through it instead of direct inference
    has_reasoning: bool,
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
        .unwrap_or("You are a helpful assistant on a edgeBox page. Be concise and friendly.")
        .to_string();
    let has_reasoning = config.get("hasReasoning").and_then(|v| v.as_bool()).unwrap_or(false);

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
        model_ready: false,
        error: String::new(),
        published: false,
        publish_pending: false,
        system_prompt,
        agent_context: String::new(),
        has_reasoning,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot flag
    state.publish_pending = false;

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
                    if !text.is_empty() && !state.generating {
                        state.messages.push(Message {
                            role: Role::User,
                            text,
                        });
                        state.input.clear();
                        state.error.clear();
                        state.generating = true;
                        state.streaming_text.clear();
                        if !state.has_reasoning {
                            state.request_counter += 1;
                            state.request_id = format!("ai-{}", state.request_counter);
                        }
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
            // Just track ready/error — agent-core handles loading UX
            let status = event.get("status").and_then(|s| s.as_str()).unwrap_or("");
            match status {
                "ready" => {
                    state.model_ready = true;
                }
                "error" => {
                    state.model_ready = false;
                    if let Some(err) = event.get("error").and_then(|e| e.as_str()) {
                        state.error = err.to_string();
                    }
                }
                _ => {}
            }
        }
        "agent.directive" => {
            let instruction = event.get("instruction").and_then(|i| i.as_str()).unwrap_or("");
            let role = event.get("role").and_then(|r| r.as_str()).unwrap_or("user");
            if !instruction.is_empty() {
                if role == "assistant" {
                    // Response from agent-reason — display as assistant message, stop waiting
                    state.messages.push(Message {
                        role: Role::Assistant,
                        text: instruction.to_string(),
                    });
                    state.generating = false;
                    state.streaming_text.clear();
                } else if !state.generating && state.model_ready {
                    // Programmatic user directive — trigger inference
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
        }
        "agent.context.update" => {
            let ctx = event.get("context").and_then(|c| c.as_str()).unwrap_or("");
            state.agent_context = ctx.to_string();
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

    if state.generating {
        html.push_str("<span style=\"font-size:0.8rem;color:#8b5cf6\">&#x25CF; generating</span>");
    } else if state.model_ready {
        html.push_str("<span style=\"font-size:0.8rem;color:#16a34a\">&#x25CF; ready</span>");
    } else {
        html.push_str("<span style=\"font-size:0.8rem;color:#9ca3af\">&#x25CF; waiting</span>");
    }
    html.push_str("</div></div>");

    // Main content area
    html.push_str("<div style=\"flex:1;overflow-y:auto;padding:0.75rem 1rem;display:flex;flex-direction:column;gap:0.5rem\">");

    if !state.is_owner {
        // Visitor view
        html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;color:#6b7280;font-size:0.9rem\">");
        html.push_str("AI-powered chat");
        html.push_str("</div>");
    } else if !state.model_ready && state.messages.is_empty() {
        // Model not loaded — point to agent-core
        html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:0.5rem;color:#6b7280\">");
        html.push_str("<div style=\"font-size:1.5rem\">&#x2728;</div>");
        html.push_str("<div style=\"font-size:0.85rem\">Enable AI in the Agent panel</div>");
        html.push_str("<div style=\"font-size:0.75rem;color:#9ca3af\">Load the model to start chatting</div>");
        html.push_str("</div>");
    } else {
        // Chat view (works even before model ready if there are messages)
        render_chat_messages(&mut html, state);
    }

    html.push_str("</div>");

    // Input area (only when model is ready and owner)
    if state.is_owner && state.model_ready {
        render_input_area(&mut html, state);
    }

    html.push_str("</div>");

    // --- Commands ---

    // When reasoning is available, route the latest user message to agent-reason
    if state.has_reasoning && state.generating && state.streaming_text.is_empty() && state.request_id.is_empty() {
        if let Some(last) = state.messages.last() {
            if last.role == Role::User {
                commands.push(serde_json::json!({
                    "type": "agent.directive.send",
                    "directive": { "instruction": last.text }
                }));
            }
        }
    }

    // Emit inference.complete when generating starts (direct inference path only)
    if state.generating && state.streaming_text.is_empty() && !state.has_reasoning {
        let mut chat_messages: Vec<serde_json::Value> = Vec::new();
        // Build system prompt: base prompt + agent context if available
        let mut sys = state.system_prompt.clone();
        if !state.agent_context.is_empty() {
            sys.push_str("\n\n## Context\n");
            sys.push_str(&state.agent_context);
        }
        if !sys.is_empty() {
            chat_messages.push(serde_json::json!({
                "role": "system",
                "content": sys,
            }));
        }
        // Send last N turns to keep prompt size bounded.
        // A 2B model loses coherence with too much context anyway.
        let max_turns = 6; // 3 user + 3 assistant messages
        let start = if state.messages.len() > max_turns {
            state.messages.len() - max_turns
        } else {
            0
        };
        for msg in &state.messages[start..] {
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

    // Streaming response
    if state.generating {
        html.push_str("<div style=\"display:flex;flex-direction:column;align-items:flex-start\">");
        html.push_str("<div style=\"max-width:80%;padding:0.5rem 0.75rem;border-radius:12px 12px 12px 2px;background:#f3f4f6;color:#1f2937;font-size:0.9rem;word-break:break-word;white-space:pre-wrap\">");
        if state.streaming_text.is_empty() {
            html.push_str("<span style=\"color:#9ca3af\">Thinking</span>");
            html.push_str("<span style=\"display:inline-block;width:2px;height:1em;background:var(--lb-thinking,#8b5cf6);vertical-align:text-bottom;margin-left:4px;animation:lb-blink 1s steps(2) infinite\"></span>");
        } else {
            html.push_str(&escape_html(&state.streaming_text));
            html.push_str("<span style=\"display:inline-block;width:2px;height:1em;background:var(--lb-thinking,#8b5cf6);vertical-align:text-bottom;margin-left:2px;animation:lb-blink 1s steps(2) infinite\"></span>");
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
