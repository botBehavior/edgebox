// Chat Actor — P2P live text chat via peer.connect/send/message commands.
// Two-party ephemeral chat. Conversation history persists as Matter on disconnect.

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

#[derive(Serialize, Deserialize, Clone, PartialEq)]
enum Phase {
    Idle,       // Not connected, show connect button
    Waiting,    // peer.connect emitted, waiting for peer
    Connected,  // Live chat
    Ended,      // Peer disconnected, conversation over
}

#[derive(Serialize, Deserialize, Clone)]
pub struct Message {
    sender: String,
    text: String,
    ts: u64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct State {
    phase: Phase,
    room: String,
    username: String,
    peer_name: String,
    messages: Vec<Message>,
    input: String,
    peer_typing: bool,
    published: bool,
    publish_pending: bool,
    // Monotonic counter — incremented on each send so we can track outgoing messages
    seq: u64,
    // Last message seq we need to send (None = nothing pending)
    pending_send: Option<PendingMessage>,
}

#[derive(Serialize, Deserialize, Clone)]
struct PendingMessage {
    text: String,
    ts: u64,
}

pub fn actor_init(config: serde_json::Value) -> State {
    let room = config.get("room").and_then(|v| v.as_str())
        .unwrap_or("chat-default").to_string();
    let username = config.get("username").and_then(|v| v.as_str())
        .unwrap_or("Anonymous").to_string();
    State {
        phase: Phase::Idle,
        room,
        username,
        peer_name: String::new(),
        messages: Vec::new(),
        input: String::new(),
        peer_typing: false,
        published: false,
        publish_pending: false,
        seq: 0,
        pending_send: None,
    }
}

pub fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot flags — they were emitted in the previous render cycle
    state.pending_send = None;
    state.publish_pending = false;

    match event_type {
        "click" => {
            let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
            match target {
                "connect" if state.phase == Phase::Idle => {
                    state.phase = Phase::Waiting;
                    state.messages.clear();
                    state.published = false;
                }
                "send" if state.phase == Phase::Connected => {
                    let text = state.input.trim().to_string();
                    if !text.is_empty() {
                        state.seq += 1;
                        let ts = state.seq; // Use seq as timestamp proxy in Wasm (no clock)
                        state.messages.push(Message {
                            sender: state.username.clone(),
                            text: text.clone(),
                            ts,
                        });
                        state.pending_send = Some(PendingMessage { text, ts });
                        state.input.clear();
                    }
                }
                "disconnect" if state.phase == Phase::Connected => {
                    state.phase = Phase::Ended;
                }
                "new-chat" if state.phase == Phase::Ended => {
                    state.phase = Phase::Idle;
                    state.messages.clear();
                    state.peer_name.clear();
                    state.published = false;
                    state.peer_typing = false;
                }
                "save" if state.phase == Phase::Ended && !state.published => {
                    state.published = true;
                    state.publish_pending = true;
                }
                _ => {}
            }
        }
        "input" => {
            let field = event.get("field").and_then(|v| v.as_str()).unwrap_or("");
            let value = event.get("value").and_then(|v| v.as_str()).unwrap_or("");
            if field == "chat-input" {
                state.input = value.to_string();
            }
        }
        "keypress" => {
            // Enter key sends message
            let key = event.get("key").and_then(|v| v.as_str()).unwrap_or("");
            if key == "Enter" && state.phase == Phase::Connected {
                let text = state.input.trim().to_string();
                if !text.is_empty() {
                    state.seq += 1;
                    let ts = state.seq;
                    state.messages.push(Message {
                        sender: state.username.clone(),
                        text: text.clone(),
                        ts,
                    });
                    state.pending_send = Some(PendingMessage { text, ts });
                    state.input.clear();
                }
            }
        }
        "peer.connected" => {
            state.phase = Phase::Connected;
            if let Some(opp) = event.get("opponent").and_then(|v| v.as_str()) {
                state.peer_name = opp.to_string();
            }
        }
        "peer.message" => {
            if let Some(payload) = event.get("payload") {
                let msg_type = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match msg_type {
                    "chat.msg" => {
                        let text = payload.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let sender = payload.get("sender").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let ts = payload.get("ts").and_then(|v| v.as_u64()).unwrap_or(0);
                        if !text.is_empty() {
                            state.messages.push(Message { sender, text, ts });
                        }
                        state.peer_typing = false;
                    }
                    "chat.typing" => {
                        state.peer_typing = true;
                    }
                    "chat.stopped_typing" => {
                        state.peer_typing = false;
                    }
                    _ => {}
                }
            }
        }
        "peer.disconnected" => {
            if state.phase == Phase::Connected {
                state.phase = Phase::Ended;
            }
            state.peer_typing = false;
        }
        "publish.success" => {}
        "publish.error" => {}
        _ => {}
    }

    state
}

pub fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(4096);
    let mut commands: Vec<serde_json::Value> = vec![];

    html.push_str("<div style=\"font-family:system-ui,sans-serif;width:100%;height:100%;min-height:0;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;display:flex;flex-direction:column;background:#fff\">");

    // Header
    html.push_str("<div style=\"padding:0.75rem 1rem;border-bottom:1px solid #e5e7eb;background:#fafafa;flex-shrink:0\">");
    html.push_str("<div style=\"display:flex;align-items:center;justify-content:space-between\">");
    html.push_str("<span style=\"font-weight:600;font-size:0.95rem\">Chat</span>");

    match state.phase {
        Phase::Connected => {
            html.push_str(&format!(
                "<span style=\"font-size:0.8rem;color:#16a34a\">&#x25CF; {}</span>",
                escape_html(&state.peer_name)
            ));
        }
        Phase::Waiting => {
            html.push_str("<span style=\"font-size:0.8rem;color:#f59e0b\">&#x25CF; waiting...</span>");
        }
        Phase::Ended => {
            html.push_str("<span style=\"font-size:0.8rem;color:#9ca3af\">&#x25CF; ended</span>");
        }
        Phase::Idle => {
            html.push_str("<span style=\"font-size:0.8rem;color:#9ca3af\">&#x25CF; offline</span>");
        }
    }
    html.push_str("</div></div>");

    // Message area
    html.push_str("<div style=\"flex:1;overflow-y:auto;padding:0.75rem 1rem;display:flex;flex-direction:column;gap:0.5rem\" id=\"chat-messages\">");

    match state.phase {
        Phase::Idle => {
            html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:1rem;color:#6b7280\">");
            html.push_str("<div style=\"font-size:2rem\">&#x1F4AC;</div>");
            html.push_str("<div style=\"font-size:0.9rem\">Start a conversation</div>");
            html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"connect\"}' style=\"padding:0.6rem 1.5rem;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:0.9rem;font-weight:500;cursor:pointer\">Connect</button>");
            html.push_str("</div>");
        }
        Phase::Waiting => {
            html.push_str("<div style=\"flex:1;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:0.5rem;color:#6b7280\">");
            html.push_str("<div style=\"font-size:0.9rem\">Waiting for someone to join...</div>");
            html.push_str("<div style=\"font-size:0.8rem\">Share this page to chat</div>");
            html.push_str("</div>");
            // Emit peer.connect
            commands.push(serde_json::json!({
                "type": "peer.connect",
                "room": state.room
            }));
        }
        Phase::Connected | Phase::Ended => {
            if state.messages.is_empty() && state.phase == Phase::Connected {
                html.push_str("<div style=\"text-align:center;color:#9ca3af;font-size:0.8rem;padding:1rem 0\">Say hello!</div>");
            }

            for msg in &state.messages {
                let is_mine = msg.sender == state.username;
                let align = if is_mine { "flex-end" } else { "flex-start" };
                let bg = if is_mine { "#2563eb" } else { "#f3f4f6" };
                let color = if is_mine { "#fff" } else { "#1f2937" };
                let radius = if is_mine {
                    "12px 12px 2px 12px"
                } else {
                    "12px 12px 12px 2px"
                };

                html.push_str(&format!(
                    "<div style=\"display:flex;flex-direction:column;align-items:{}\">\
                        <div style=\"max-width:80%;padding:0.5rem 0.75rem;border-radius:{};background:{};color:{};font-size:0.9rem;word-break:break-word\">{}</div>\
                        <div style=\"font-size:0.65rem;color:#9ca3af;margin-top:2px\">{}</div>\
                    </div>",
                    align,
                    radius,
                    bg,
                    color,
                    escape_html(&msg.text),
                    escape_html(&msg.sender),
                ));
            }

            // Typing indicator
            if state.peer_typing && state.phase == Phase::Connected {
                html.push_str(&format!(
                    "<div style=\"display:flex;align-items:flex-start\">\
                        <div style=\"padding:0.4rem 0.75rem;border-radius:12px;background:#f3f4f6;color:#9ca3af;font-size:0.8rem;font-style:italic\">{} is typing...</div>\
                    </div>",
                    escape_html(&state.peer_name),
                ));
            }

            // End-of-conversation actions
            if state.phase == Phase::Ended {
                html.push_str("<div style=\"text-align:center;padding:0.5rem;color:#9ca3af;font-size:0.8rem;border-top:1px solid #e5e7eb;margin-top:0.5rem\">");
                html.push_str(&format!("{} disconnected", escape_html(&state.peer_name)));
                html.push_str("</div>");
            }
        }
    }

    html.push_str("</div>");

    // Input area
    match state.phase {
        Phase::Connected => {
            html.push_str("<div style=\"padding:0.75rem 1rem;border-top:1px solid #e5e7eb;flex-shrink:0;background:#fafafa\">");
            html.push_str("<div style=\"display:flex;gap:0.5rem\">");
            html.push_str(&format!(
                "<input data-actor-input=\"chat-input\" value=\"{}\" placeholder=\"Type a message...\" \
                onkeydown=\"if(event.key==='Enter'){{event.preventDefault();this.nextElementSibling.click()}}\" \
                style=\"flex:1;padding:0.5rem 0.75rem;border:1px solid #d1d5db;border-radius:8px;font-size:0.9rem;outline:none\" />",
                escape_html(&state.input),
            ));
            html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"send\"}' style=\"padding:0.5rem 1rem;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:0.9rem;font-weight:500;cursor:pointer\">Send</button>");
            html.push_str("</div>");
            html.push_str("<div style=\"text-align:right;margin-top:0.4rem\">");
            html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"disconnect\"}' style=\"border:none;background:none;color:#9ca3af;font-size:0.75rem;cursor:pointer;text-decoration:underline\">disconnect</button>");
            html.push_str("</div>");
            html.push_str("</div>");
        }
        Phase::Ended => {
            html.push_str("<div style=\"padding:0.75rem 1rem;border-top:1px solid #e5e7eb;flex-shrink:0;background:#fafafa;display:flex;gap:0.5rem;justify-content:center\">");
            if !state.published {
                html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"save\"}' style=\"padding:0.5rem 1rem;border:1px solid #2563eb;border-radius:8px;background:#fff;color:#2563eb;font-size:0.85rem;cursor:pointer\">Save conversation</button>");
            } else {
                html.push_str("<span style=\"color:#16a34a;font-size:0.85rem;padding:0.5rem\">Saved!</span>");
            }
            html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"new-chat\"}' style=\"padding:0.5rem 1rem;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:0.85rem;cursor:pointer\">New chat</button>");
            html.push_str("</div>");
        }
        _ => {}
    }

    html.push_str("</div>");

    // --- Commands ---

    // Send pending message to peer
    if state.phase == Phase::Connected
        && let Some(ref pending) = state.pending_send {
            commands.push(serde_json::json!({
                "type": "peer.send",
                "payload": {
                    "type": "chat.msg",
                    "text": pending.text,
                    "sender": state.username,
                    "ts": pending.ts,
                }
            }));
        }

    // Publish conversation as matter on save (one-shot)
    if state.publish_pending && !state.messages.is_empty() {
        // Build structured matter
        let peer = if state.peer_name.is_empty() { "someone" } else { &state.peer_name };
        let title = format!("Chat with @{}", peer);

        // Plain text transcript for backward-compatible rendering
        let mut transcript = String::new();
        let messages_json: Vec<serde_json::Value> = state.messages.iter().map(|m| {
            transcript.push_str(&m.sender);
            transcript.push_str(": ");
            transcript.push_str(&m.text);
            transcript.push('\n');
            serde_json::json!({
                "sender": m.sender,
                "text": m.text,
                "ts": m.ts,
            })
        }).collect();

        commands.push(serde_json::json!({
            "type": "matter.publish",
            "matter": {
                "type": "conversation",
                "title": title,
                "participants": [state.username, state.peer_name],
                "messages": messages_json,
                "content": transcript.trim_end(),
            }
        }));
    }

    // Peer connect (for rejoining after render cycle)
    if state.phase == Phase::Waiting {
        // Already emitted above in the Waiting render branch
    }

    ActorOutput { html, commands }
}
