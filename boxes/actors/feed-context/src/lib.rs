#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

#[derive(Serialize, Deserialize, Clone)]
struct Post {
    username: String,
    title: String,
    content: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct State {
    posts: Vec<Post>,
    feed_loaded: bool,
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
        posts: Vec::new(),
        feed_loaded: false,
        is_owner,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match event_type {
        "platform.feed" => {
            if let Some(posts_val) = event.get("posts").and_then(|v| v.as_array()) {
                state.posts = posts_val
                    .iter()
                    .take(30)
                    .filter_map(|p| {
                        let username = p.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let title = p.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let content = p.get("content").and_then(|v| v.as_str()).unwrap_or("");
                        let content = content.chars().take(120).collect::<String>();
                        if username.is_empty() && title.is_empty() && content.is_empty() {
                            return None;
                        }
                        Some(Post { username, title, content })
                    })
                    .collect();
                state.feed_loaded = true;
            }
        }
        "get_feed" => {
            // Skill invocation — no state change needed, render handles the response
        }
        _ => {}
    }

    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(1024);
    let commands = Vec::new();

    html.push_str("<div style=\"font-family:system-ui,sans-serif;font-size:0.8rem;padding:0.5rem;border:1px solid #e0e0e0;border-radius:6px;background:#f9fafb\">");

    if state.is_owner {
        if state.feed_loaded {
            let count = state.posts.len();
            html.push_str(&format!(
                "<span style=\"color:#16a34a\">Feed: {} post{} loaded</span>",
                count,
                if count == 1 { "" } else { "s" }
            ));

            // Build compact summary for agent-reason tool result extraction
            if !state.posts.is_empty() {
                html.push_str("<div style=\"display:none\" id=\"feed-summary\">");
                let summary: Vec<String> = state.posts.iter().take(10).map(|p| {
                    let text = if !p.title.is_empty() { &p.title } else { &p.content };
                    let snippet: String = text.chars().take(60).collect();
                    format!("@{}: {}", escape_html(&p.username), escape_html(&snippet))
                }).collect();
                html.push_str(&summary.join(" · "));
                html.push_str("</div>");
            }
        } else {
            html.push_str("<span style=\"color:#9ca3af\">Feed: waiting for data...</span>");
        }
    }

    html.push_str("</div>");

    ActorOutput { html, commands }
}
