// Agent-Core — Orchestration layer and model lifecycle owner.
// A configurable event router, NOT an inference consumer.
// Routes platform events to target actors based on owner-configured subscriptions.
// Owns the model consent/loading UX — once loaded, all inference actors benefit.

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

// --- Data Structures ---

#[derive(Serialize, Deserialize, Clone)]
struct Subscription {
    event_pattern: String,
    target_actor: String,
    enabled: bool,
}

#[derive(Serialize, Deserialize, Clone)]
struct EventEntry {
    event_type: String,
    routed_to: String, // actor id or "logged"
}

#[derive(Serialize, Deserialize, Clone)]
struct State {
    is_owner: bool,
    // Model lifecycle
    model_consented: bool,
    model_status: String, // "idle", "importing", "tokenizer", "model", "warmup", "ready", "error"
    load_detail: String,
    needs_load: bool,
    // Routing
    subscriptions: Vec<Subscription>,
    show_config: bool,
    // Dashboard
    event_log: Vec<EventEntry>,
    route_count: u32,
    show_detail: bool,
    // Pending invocations (emitted in render)
    pending_invocations: Vec<PendingInvocation>,
    // Heartbeat system
    pending_observations: Vec<String>,
    last_heartbeat_tick: u64,
    current_tick: u64,
    has_sent_heartbeat: bool,
    pending_heartbeat: Option<PendingHeartbeat>,
}

#[derive(Serialize, Deserialize, Clone)]
struct PendingHeartbeat {
    trigger: String,
    observations: Vec<String>,
    timestamp: u64,
}

#[derive(Serialize, Deserialize, Clone)]
struct PendingInvocation {
    target_actor: String,
    event: serde_json::Value,
}

const MAX_EVENT_LOG: usize = 20;

// --- Lifecycle ---

fn actor_init(config: serde_json::Value) -> State {
    let is_owner = match (config.get("username"), config.get("pageOwner")) {
        (Some(u), Some(p)) => u == p,
        _ => false,
    };

    // Default subscriptions — sensible out of the box
    let subscriptions = vec![
        Subscription { event_pattern: "platform.catalog".to_string(), target_actor: "agent-context".to_string(), enabled: true },
        Subscription { event_pattern: "platform.matter".to_string(), target_actor: "agent-context".to_string(), enabled: true },
        Subscription { event_pattern: "platform.visitor".to_string(), target_actor: "agent-context".to_string(), enabled: true },
        Subscription { event_pattern: "agent.directive".to_string(), target_actor: "ai-chat".to_string(), enabled: true },
    ];

    State {
        is_owner,
        model_consented: false,
        model_status: "idle".to_string(),
        load_detail: String::new(),
        needs_load: false,
        subscriptions,
        show_config: false,
        event_log: Vec::new(),
        route_count: 0,
        show_detail: false,
        pending_invocations: Vec::new(),
        pending_observations: Vec::new(),
        last_heartbeat_tick: 0,
        current_tick: 0,
        has_sent_heartbeat: false,
        pending_heartbeat: None,
    }
}

const COOLDOWN_TICKS: u64 = 1; // Minimum ticks between heartbeats (each tick ~15s)
const MAX_PENDING_OBS: usize = 10;

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot flags
    state.needs_load = false;
    state.pending_invocations.clear();
    state.pending_heartbeat = None;

    match event_type {
        // --- Tick for cooldown tracking ---
        "platform.tick" => {
            state.current_tick += 1;
        }
        // --- Owner UI ---
        "click" => {
            let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
            match target {
                "consent" => {
                    state.model_consented = true;
                    state.model_status = "importing".to_string();
                    state.load_detail = "Starting...".to_string();
                    state.needs_load = true;
                }
                "toggle-config" => {
                    state.show_config = !state.show_config;
                }
                "toggle-detail" => {
                    state.show_detail = !state.show_detail;
                }
                "clear-logs" => {
                    state.event_log.clear();
                    state.route_count = 0;
                }
                t if t.starts_with("toggle-sub-") => {
                    if let Ok(idx) = t[11..].parse::<usize>() {
                        if let Some(sub) = state.subscriptions.get_mut(idx) {
                            sub.enabled = !sub.enabled;
                        }
                    }
                }
                _ => {}
            }
        }

        // --- Model lifecycle ---
        "inference.status" => {
            if let Some(progress) = event.get("progress") {
                if let Some(stage) = progress.get("stage").and_then(|s| s.as_str()) {
                    state.model_status = stage.to_string();
                }
                if let Some(status_text) = progress.get("status").and_then(|s| s.as_str()) {
                    state.load_detail = status_text.to_string();
                }
                // Download percentage (integer math only)
                if let Some(loaded) = progress.get("loaded").and_then(|l| l.as_u64()) {
                    if let Some(total) = progress.get("total").and_then(|t| t.as_u64()) {
                        if total > 0 {
                            let pct = loaded * 100 / total;
                            if let Some(file) = progress.get("file").and_then(|f| f.as_str()) {
                                state.load_detail = format!("{}: {}%", file, pct);
                            } else {
                                state.load_detail = format!("{}%", pct);
                            }
                        }
                    }
                }
            }
            let status = event.get("status").and_then(|s| s.as_str()).unwrap_or("");
            match status {
                "ready" => {
                    state.model_status = "ready".to_string();
                    state.load_detail = String::new();
                    state.model_consented = true;
                }
                "error" => {
                    state.model_status = "error".to_string();
                    if let Some(err) = event.get("error").and_then(|e| e.as_str()) {
                        state.load_detail = err.to_string();
                    }
                }
                _ => {}
            }
        }

        // --- agent.tool.result: always forward to agent-reason (chain continuation) ---
        "agent.tool.result" => {
            state.pending_invocations.push(PendingInvocation {
                target_actor: "agent-reason".to_string(),
                event: event.clone(),
            });
            log_event(&mut state, event_type, "agent-reason");
            state.route_count += 1;
        }

        // --- Routable platform events + heartbeat ---
        _ => {
            // Collect matches first (avoid borrow conflict with log_event)
            let matches: Vec<(String, String)> = state.subscriptions.iter()
                .filter(|sub| sub.enabled && matches_pattern(&sub.event_pattern, event_type))
                .map(|sub| (sub.target_actor.clone(), sub.event_pattern.clone()))
                .collect();

            if matches.is_empty() {
                if event_type.starts_with("platform.") {
                    log_event(&mut state, event_type, "logged");
                }
            } else {
                for (target, _) in &matches {
                    state.pending_invocations.push(PendingInvocation {
                        target_actor: target.clone(),
                        event: event.clone(),
                    });
                    state.route_count += 1;
                }
                // Log the first route
                log_event(&mut state, event_type, &matches[0].0);
            }

            // --- Heartbeat logic ---
            if state.model_status == "ready" {
                let signal = classify_signal(event_type);
                match signal {
                    Signal::High => {
                        // Trigger heartbeat if cooldown elapsed
                        let cooldown_ok = if !state.has_sent_heartbeat {
                            true // First heartbeat ever
                        } else {
                            state.current_tick >= state.last_heartbeat_tick + COOLDOWN_TICKS
                        };
                        if cooldown_ok {
                            let mut obs = state.pending_observations.clone();
                            // Add a summary of this trigger event
                            let trigger_obs = format_event_observation(event_type, &event);
                            if !trigger_obs.is_empty() {
                                obs.push(trigger_obs);
                            }
                            state.pending_heartbeat = Some(PendingHeartbeat {
                                trigger: event_type.to_string(),
                                observations: obs,
                                timestamp: state.current_tick,
                            });
                            state.pending_observations.clear();
                            state.last_heartbeat_tick = state.current_tick;
                            state.has_sent_heartbeat = true;
                        } else {
                            // Cooldown active — accumulate as observation
                            let obs = format_event_observation(event_type, &event);
                            if !obs.is_empty() {
                                add_pending_observation(&mut state, &obs);
                            }
                        }
                    }
                    Signal::Low => {
                        // Just accumulate
                        let obs = format_event_observation(event_type, &event);
                        if !obs.is_empty() {
                            add_pending_observation(&mut state, &obs);
                        }
                    }
                    Signal::None => {}
                }
            }
        }
    }

    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(2048);
    let mut commands: Vec<serde_json::Value> = vec![];

    if !state.is_owner {
        html.push_str("<div></div>");
        return ActorOutput { html, commands };
    }

    html.push_str("<div style=\"font-family:system-ui,sans-serif;font-size:0.85rem;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;background:#fff\">");

    // Header
    html.push_str("<div style=\"padding:0.5rem 0.75rem;background:#fafafa;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;justify-content:space-between\">");
    html.push_str("<span style=\"font-weight:600;font-size:0.8rem\">Agent</span>");
    html.push_str("<div style=\"display:flex;align-items:center;gap:0.5rem\">");

    // Model status
    let (color, label) = match state.model_status.as_str() {
        "ready" => ("#16a34a", "ready"),
        "importing" | "tokenizer" | "model" | "warmup" => ("#f59e0b", "loading"),
        "error" => ("#dc2626", "error"),
        _ => ("#9ca3af", "off"),
    };
    html.push_str(&format!(
        "<span style=\"font-size:0.7rem;color:{}\">&#x25CF; {}</span>",
        color, label
    ));

    // Detail/config toggles
    if state.model_status == "ready" {
        let detail_label = if state.show_detail { "Simple" } else { "Detail" };
        html.push_str(&format!(
            "<button data-actor-event='{{\"type\":\"click\",\"target\":\"toggle-detail\"}}' style=\"padding:0.15rem 0.4rem;border:1px solid #d1d5db;border-radius:4px;background:transparent;font-size:0.65rem;cursor:pointer;color:#9ca3af\">{}</button>",
            detail_label
        ));
        if state.show_detail {
            let cfg_bg = if state.show_config { "#e5e7eb" } else { "transparent" };
            html.push_str(&format!(
                "<button data-actor-event='{{\"type\":\"click\",\"target\":\"toggle-config\"}}' style=\"padding:0.15rem 0.4rem;border:1px solid #d1d5db;border-radius:4px;background:{};font-size:0.7rem;cursor:pointer;color:#6b7280\" title=\"Configure subscriptions\">...</button>",
                cfg_bg
            ));
        }
    }

    html.push_str("</div></div>");

    // Body
    html.push_str("<div style=\"padding:0.5rem 0.75rem;max-height:250px;overflow-y:auto\">");

    if !state.model_consented {
        // --- Consent screen ---
        render_consent(&mut html);
    } else if state.model_status != "ready" && state.model_status != "error" {
        // --- Loading progress ---
        render_loading(&mut html, state);
    } else if state.model_status == "error" {
        // --- Error ---
        html.push_str(&format!(
            "<div style=\"color:#dc2626;font-size:0.8rem;padding:0.25rem 0\">{}</div>",
            escape_html(&state.load_detail)
        ));
    } else {
        // --- Ready ---
        if !state.show_detail {
            // Simplified: one-line status
            html.push_str(&format!(
                "<div style=\"font-size:0.8rem;color:#4b5563;padding:0.25rem 0\">{} events routed</div>",
                state.route_count
            ));
        } else if state.show_config {
            render_config(&mut html, state);
        } else {
            render_dashboard(&mut html, state);
        }
    }

    html.push_str("</div></div>");

    // --- Commands ---

    if state.needs_load {
        commands.push(serde_json::json!({ "type": "inference.load" }));
    }

    // Emit actor.invoke for each pending routing
    for inv in &state.pending_invocations {
        commands.push(serde_json::json!({
            "type": "actor.invoke",
            "targetActor": inv.target_actor,
            "event": inv.event
        }));
    }

    // Emit heartbeat to agent-reason
    if let Some(hb) = &state.pending_heartbeat {
        commands.push(serde_json::json!({
            "type": "actor.invoke",
            "targetActor": "agent-reason",
            "event": {
                "type": "agent.heartbeat",
                "trigger": hb.trigger,
                "observations": hb.observations,
                "timestamp": hb.timestamp
            }
        }));
    }

    ActorOutput { html, commands }
}

// --- Render helpers ---

fn render_consent(html: &mut String) {
    html.push_str("<div style=\"text-align:center;padding:0.75rem 0.5rem\">");
    html.push_str("<div style=\"font-size:1.25rem;margin-bottom:0.5rem\">&#x2728;</div>");
    html.push_str("<div style=\"font-size:0.85rem;font-weight:500;margin-bottom:0.5rem\">Enable AI</div>");
    html.push_str("<div style=\"font-size:0.75rem;color:#6b7280;line-height:1.4;margin-bottom:0.75rem\">");
    html.push_str("Downloads <strong>Gemma 4</strong> (~3 GB) to run locally via WebGPU. No data sent to servers. Cached after first load.");
    html.push_str("</div>");
    html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"consent\"}' style=\"padding:0.4rem 1.25rem;border:none;border-radius:6px;background:#2563eb;color:#fff;font-size:0.8rem;cursor:pointer\">Load Model</button>");
    html.push_str("</div>");
}

fn render_loading(html: &mut String, state: &State) {
    let stages = [
        ("importing", "Import library"),
        ("tokenizer", "Load tokenizer"),
        ("model", "Download model"),
        ("warmup", "Compile shaders"),
    ];

    html.push_str("<div style=\"padding:0.25rem 0\">");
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
            // Show visual progress bar for model download stage
            let pct = extract_percentage(&state.load_detail);
            if *stage_id == "model" && pct > 0 {
                html.push_str(&format!(
                    "<div style=\"margin:0.25rem 0 0.15rem 1.1rem;height:6px;background:#e5e7eb;border-radius:3px;overflow:hidden\">\
                    <div style=\"height:100%;width:{}%;background:var(--lb-primary,#2563eb);border-radius:3px;transition:width 0.3s\"></div></div>",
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

fn render_config(html: &mut String, state: &State) {
    html.push_str("<div style=\"font-size:0.75rem;color:#6b7280;margin-bottom:0.35rem\">Event Subscriptions</div>");

    for (i, sub) in state.subscriptions.iter().enumerate() {
        let check = if sub.enabled { "&#x2611;" } else { "&#x2610;" };
        let col = if sub.enabled { "#1f2937" } else { "#9ca3af" };
        html.push_str(&format!(
            "<div data-actor-event='{{\"type\":\"click\",\"target\":\"toggle-sub-{}\"}}' style=\"display:flex;align-items:center;gap:0.4rem;padding:0.25rem 0;cursor:pointer;font-size:0.8rem;color:{}\">\
                <span>{}</span>\
                <span style=\"flex:1\">{}</span>\
                <span style=\"color:#9ca3af;font-size:0.7rem\">&#x2192; {}</span>\
            </div>",
            i, col, check,
            escape_html(&sub.event_pattern),
            escape_html(&sub.target_actor),
        ));
    }
}

fn render_dashboard(html: &mut String, state: &State) {
    // Stats line
    html.push_str(&format!(
        "<div style=\"font-size:0.7rem;color:#9ca3af;margin-bottom:0.35rem\">{} events routed</div>",
        state.route_count
    ));

    // Recent events
    if !state.event_log.is_empty() {
        let start = if state.event_log.len() > 6 { state.event_log.len() - 6 } else { 0 };
        for entry in &state.event_log[start..] {
            let icon = if entry.routed_to == "logged" { "&#x25CB;" } else { "&#x25B8;" };
            let target = if entry.routed_to == "logged" {
                String::new()
            } else {
                format!(" <span style=\"color:#9ca3af\">&#x2192; {}</span>", escape_html(&entry.routed_to))
            };
            html.push_str(&format!(
                "<div style=\"font-size:0.7rem;color:#6b7280;padding:1px 0\">{} {}{}</div>",
                icon, escape_html(&entry.event_type), target
            ));
        }

        html.push_str("<div style=\"text-align:right;margin-top:0.25rem\">");
        html.push_str("<button data-actor-event='{\"type\":\"click\",\"target\":\"clear-logs\"}' style=\"border:none;background:none;color:#9ca3af;font-size:0.6rem;cursor:pointer;text-decoration:underline\">clear</button>");
        html.push_str("</div>");
    } else {
        html.push_str("<div style=\"font-size:0.75rem;color:#9ca3af;padding:0.25rem 0\">Waiting for events...</div>");
    }
}

// --- Signal Classification ---

enum Signal { High, Low, None }

fn classify_signal(event_type: &str) -> Signal {
    match event_type {
        "platform.visitor" => Signal::High,
        "agent.directive" => Signal::High,
        "platform.catalog" => Signal::Low,
        "platform.matter" => Signal::Low,
        "platform.tick" => Signal::None,
        _ if event_type.starts_with("platform.") => Signal::Low,
        _ => Signal::None,
    }
}

fn format_event_observation(event_type: &str, event: &serde_json::Value) -> String {
    match event_type {
        "platform.visitor" => {
            let name = event.get("viewer")
                .and_then(|v| v.get("username"))
                .and_then(|v| v.as_str())
                .unwrap_or("anonymous");
            format!("Visitor: {} arrived", name)
        }
        "platform.catalog" => {
            let count = event.get("catalog")
                .and_then(|c| c.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            format!("Catalog: {} actors online", count)
        }
        "platform.matter" => {
            let title = event.get("matter")
                .and_then(|m| m.get("title"))
                .and_then(|t| t.as_str())
                .unwrap_or("untitled");
            format!("New matter: {}", title)
        }
        "agent.directive" => {
            let instr = event.get("instruction")
                .and_then(|i| i.as_str())
                .unwrap_or("");
            format!("Directive: {}", instr)
        }
        _ => event_type.to_string(),
    }
}

fn add_pending_observation(state: &mut State, obs: &str) {
    state.pending_observations.push(obs.to_string());
    if state.pending_observations.len() > MAX_PENDING_OBS {
        state.pending_observations.remove(0);
    }
}

// --- Helpers ---

fn matches_pattern(pattern: &str, event_type: &str) -> bool {
    if pattern == event_type { return true; }
    if pattern.ends_with(".*") {
        let prefix = &pattern[..pattern.len() - 1]; // "platform." from "platform.*"
        return event_type.starts_with(prefix);
    }
    false
}

fn is_stage_complete(current: &str, stage: &str) -> bool {
    let order = ["importing", "tokenizer", "model", "warmup", "ready"];
    let cur_idx = order.iter().position(|&s| s == current).unwrap_or(0);
    let stage_idx = order.iter().position(|&s| s == stage).unwrap_or(99);
    cur_idx > stage_idx
}

fn extract_percentage(s: &str) -> u32 {
    // Find a number followed by % in strings like "model: 45%" or "45%"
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

fn log_event(state: &mut State, event_type: &str, routed_to: &str) {
    state.event_log.push(EventEntry {
        event_type: event_type.to_string(),
        routed_to: routed_to.to_string(),
    });
    if state.event_log.len() > MAX_EVENT_LOG {
        state.event_log.remove(0);
    }
}
