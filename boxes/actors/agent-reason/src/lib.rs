// Agent-Reason — ReAct reasoning engine.
// Receives heartbeats from agent-core, runs inference to decide actions,
// executes tool calls via actor.invoke, and chains multi-step reasoning.
//
// Actions: CALL actor.skill param=value, INSPECT actor, SAY text, NOTE text, WAIT
// Output format: "Thought: ...\nAction: ..."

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

#[derive(Serialize, Deserialize, Clone, PartialEq)]
enum Phase {
    Idle,
    Thinking,
    Acting,
}

#[derive(Serialize, Deserialize, Clone)]
struct Task {
    intent: String,
    context: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct ToolResult {
    call_id: String,
    actor_id: String,
    result: String,
    ok: bool,
}

#[derive(Serialize, Deserialize, Clone)]
struct ActionEntry {
    action: String,
    result_summary: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct ActorSkill {
    actor_id: String,
    skill_name: String,
    description: String,
    params: String,
    event_template: serde_json::Value,
}

#[derive(Serialize, Deserialize, Clone)]
struct ActorSummary {
    id: String,
    name: String,
    summary: String,
    skills: Vec<ActorSkill>,
}

#[derive(Serialize, Deserialize, Clone)]
struct PendingInvoke {
    target_actor: String,
    event: serde_json::Value,
    tool_call_id: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct State {
    phase: Phase,
    task: Option<Task>,
    observations: Vec<String>,
    tool_results: Vec<ToolResult>,
    action_history: Vec<ActionEntry>,
    actor_directory: Vec<ActorSummary>,
    scratch: String,
    cycle_count: u32,
    cycle_budget: u32,
    request_counter: u32,
    is_owner: bool,
    model_ready: bool,
    generating: bool,
    streaming_text: String,
    request_id: String,
    page_owner: String,
    last_thought: String,
    last_action_raw: String,
    show_detail: bool,
    // One-shot command fields (cleared after render)
    pending_invoke: Option<PendingInvoke>,
    pending_say: Option<String>,
}

const MAX_OBSERVATIONS: usize = 10;
const MAX_HISTORY: usize = 10;
const MAX_SCRATCH: usize = 400;
const CYCLE_BUDGET: u32 = 5;

// --- Parsed Action ---

enum ParsedAction {
    Call { actor_id: String, skill_name: String, params: Vec<(String, String)> },
    Inspect { actor_id: String },
    Say { text: String },
    Note { text: String },
    Wait,
}

// --- Lifecycle ---

fn actor_init(config: serde_json::Value) -> State {
    let is_owner = match (config.get("username"), config.get("pageOwner")) {
        (Some(u), Some(p)) => u == p,
        _ => false,
    };
    let page_owner = config.get("pageOwner").and_then(|v| v.as_str())
        .unwrap_or("").to_string();

    // Build actor directory from config skills data
    let actor_directory = build_directory_from_config(&config);

    State {
        phase: Phase::Idle,
        task: None,
        observations: Vec::new(),
        tool_results: Vec::new(),
        action_history: Vec::new(),
        actor_directory,
        scratch: String::new(),
        cycle_count: 0,
        cycle_budget: CYCLE_BUDGET,
        request_counter: 0,
        is_owner,
        model_ready: false,
        generating: false,
        streaming_text: String::new(),
        request_id: String::new(),
        page_owner,
        last_thought: String::new(),
        last_action_raw: String::new(),
        show_detail: false,
        pending_invoke: None,
        pending_say: None,
    }
}

fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear one-shot fields
    state.pending_invoke = None;
    state.pending_say = None;

    match event_type {
        // --- Heartbeat from agent-core ---
        "agent.heartbeat" => {
            if !state.model_ready || state.generating {
                return state;
            }
            // Collect observations from heartbeat
            if let Some(obs) = event.get("observations").and_then(|o| o.as_array()) {
                for o in obs {
                    if let Some(s) = o.as_str() {
                        add_observation(&mut state, s);
                    }
                }
            }
            // Also capture the trigger as an observation
            if let Some(trigger) = event.get("trigger").and_then(|t| t.as_str()) {
                if !trigger.is_empty() {
                    add_observation(&mut state, &format!("[trigger] {}", trigger));
                }
            }
            // Start reasoning cycle
            state.cycle_count = 0;
            start_reasoning(&mut state);
        }

        // --- Inference results ---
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
                let final_text = if text.is_empty() {
                    state.streaming_text.clone()
                } else {
                    text.to_string()
                };
                state.generating = false;
                state.streaming_text.clear();

                // Parse and execute the action
                let (thought, action) = parse_output(&final_text);
                state.last_thought = thought;
                state.last_action_raw = format_action_summary(&action);
                execute_action(&mut state, action);
            }
        }
        "inference.error" => {
            let req_id = event.get("requestId").and_then(|r| r.as_str()).unwrap_or("");
            if req_id == state.request_id {
                state.generating = false;
                state.streaming_text.clear();
                state.phase = Phase::Idle;
                add_history(&mut state, "ERROR", "Inference failed");
            }
        }

        // --- Tool results ---
        "agent.tool.result" => {
            let call_id = event.get("toolCallId").and_then(|c| c.as_str()).unwrap_or("").to_string();
            let actor_id = event.get("actorId").and_then(|a| a.as_str()).unwrap_or("").to_string();
            let result = event.get("result").and_then(|r| r.as_str()).unwrap_or("").to_string();
            let ok = event.get("ok").and_then(|o| o.as_bool()).unwrap_or(false);

            state.tool_results.push(ToolResult { call_id, actor_id: actor_id.clone(), result: result.clone(), ok });

            // Record in history
            let summary = if result.len() > 80 {
                format!("{}...", &result[..77])
            } else {
                result
            };
            let action_raw = state.last_action_raw.clone();
            add_history(&mut state, &action_raw, &summary);

            // Continue reasoning if budget allows
            state.cycle_count += 1;
            if state.cycle_count < state.cycle_budget && !state.generating {
                start_reasoning(&mut state);
            } else {
                state.phase = Phase::Idle;
            }
        }

        // --- Model status ---
        "inference.status" => {
            let status = event.get("status").and_then(|s| s.as_str()).unwrap_or("");
            match status {
                "ready" => { state.model_ready = true; }
                "error" => { state.model_ready = false; }
                _ => {}
            }
        }

        // --- UI clicks ---
        "click" => {
            let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
            if target == "toggle-detail" {
                state.show_detail = !state.show_detail;
            }
        }

        // --- Task directive ---
        "agent.directive" => {
            let instruction = event.get("instruction").and_then(|i| i.as_str()).unwrap_or("");
            if !instruction.is_empty() {
                state.task = Some(Task {
                    intent: instruction.to_string(),
                    context: String::new(),
                });
            }
        }

        _ => {}
    }

    state
}

fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(2048);
    let mut commands: Vec<serde_json::Value> = vec![];

    // --- Visitor: activity feed ---
    if !state.is_owner {
        if state.action_history.is_empty() {
            html.push_str("<div></div>");
            return ActorOutput { html, commands };
        }
        html.push_str("<div style=\"font-family:system-ui,sans-serif;font-size:0.8rem;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;background:#fff\">");
        html.push_str("<div style=\"padding:0.4rem 0.75rem;background:#fafafa;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;gap:0.4rem\">");
        html.push_str("<span style=\"font-size:0.7rem\">&#x2726;</span>");
        html.push_str("<span style=\"font-weight:500;font-size:0.75rem;color:#6b7280\">Agent Activity</span>");
        html.push_str("</div>");
        html.push_str("<div style=\"padding:0.4rem 0.75rem\">");
        let start = if state.action_history.len() > 5 { state.action_history.len() - 5 } else { 0 };
        for entry in &state.action_history[start..] {
            let friendly = humanize_action(&entry.action, &entry.result_summary);
            if !friendly.is_empty() {
                html.push_str(&format!(
                    "<div style=\"font-size:0.75rem;color:#6b7280;padding:2px 0\">{}</div>",
                    escape_html(&friendly)
                ));
            }
        }
        html.push_str("</div></div>");
        return ActorOutput { html, commands };
    }

    // --- Owner view ---
    html.push_str("<div style=\"font-family:system-ui,sans-serif;font-size:0.85rem;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;background:#fff\">");

    // Header
    html.push_str("<div style=\"padding:0.5rem 0.75rem;background:#fafafa;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;justify-content:space-between\">");
    html.push_str("<span style=\"font-weight:600;font-size:0.8rem\">Reasoning</span>");
    html.push_str("<div style=\"display:flex;align-items:center;gap:0.4rem\">");

    let (color, label) = match state.phase {
        Phase::Idle => ("#9ca3af", "idle"),
        Phase::Thinking => ("#8b5cf6", "thinking"),
        Phase::Acting => ("#f59e0b", "acting"),
    };
    html.push_str(&format!(
        "<span style=\"font-size:0.7rem;color:{}\">&#x25CF; {}</span>",
        color, label
    ));
    if state.model_ready {
        let detail_label = if state.show_detail { "Simple" } else { "Detail" };
        html.push_str(&format!(
            "<button data-actor-event='{{\"type\":\"click\",\"target\":\"toggle-detail\"}}' style=\"padding:0.15rem 0.4rem;border:1px solid #d1d5db;border-radius:4px;background:transparent;font-size:0.65rem;cursor:pointer;color:#9ca3af\">{}</button>",
            detail_label
        ));
    }
    html.push_str("</div></div>");

    // Body
    html.push_str("<div style=\"padding:0.5rem 0.75rem;max-height:200px;overflow-y:auto\">");

    if !state.model_ready {
        html.push_str("<div style=\"font-size:0.75rem;color:#9ca3af;padding:0.25rem 0\">Waiting for model...</div>");
    } else if !state.show_detail {
        // Simplified view: task + last thought only
        if let Some(task) = &state.task {
            html.push_str(&format!(
                "<div style=\"font-size:0.8rem;color:#4b5563;padding:0.15rem 0\">Task: {}</div>",
                escape_html(&task.intent)
            ));
        }
        if !state.last_thought.is_empty() {
            html.push_str(&format!(
                "<div style=\"font-size:0.75rem;color:#6b7280;padding:0.15rem 0\">&#x1F4AD; {}</div>",
                escape_html(&state.last_thought)
            ));
        }
        if state.generating {
            html.push_str("<div style=\"font-size:0.75rem;color:#8b5cf6;padding:2px 0\">Thinking...</div>");
        }
        if state.task.is_none() && state.last_thought.is_empty() && !state.generating {
            html.push_str("<div style=\"font-size:0.75rem;color:#9ca3af\">No task set</div>");
        }
    } else {
        // Detail view: full history
        if let Some(task) = &state.task {
            html.push_str(&format!(
                "<div style=\"font-size:0.7rem;color:#6b7280;margin-bottom:0.35rem\">Task: {}</div>",
                escape_html(&task.intent)
            ));
        } else {
            html.push_str("<div style=\"font-size:0.7rem;color:#9ca3af;margin-bottom:0.35rem\">No task set</div>");
        }
        if !state.last_thought.is_empty() {
            html.push_str(&format!(
                "<div style=\"font-size:0.7rem;color:#4b5563;padding:2px 0\">&#x1F4AD; {}</div>",
                escape_html(&state.last_thought)
            ));
        }
        if !state.action_history.is_empty() {
            let start = if state.action_history.len() > 5 { state.action_history.len() - 5 } else { 0 };
            for entry in &state.action_history[start..] {
                let result_display = if entry.result_summary.is_empty() {
                    String::new()
                } else {
                    format!(" <span style=\"color:#9ca3af\">&#x2192; {}</span>", escape_html(&entry.result_summary))
                };
                html.push_str(&format!(
                    "<div style=\"font-size:0.7rem;color:#6b7280;padding:1px 0\">&#x25B8; {}{}</div>",
                    escape_html(&entry.action), result_display
                ));
            }
        }
        if !state.scratch.is_empty() {
            html.push_str(&format!(
                "<div style=\"font-size:0.65rem;color:#9ca3af;margin-top:0.25rem;border-top:1px solid #f3f4f6;padding-top:0.25rem\">Notes: {}</div>",
                escape_html(&state.scratch)
            ));
        }
        if state.generating {
            html.push_str("<div style=\"font-size:0.7rem;color:#8b5cf6;padding:2px 0\">Thinking...</div>");
        }
    }

    html.push_str("</div></div>");

    // --- Commands ---

    // Emit inference.complete when generating flag is set and no streaming yet
    if state.generating && state.streaming_text.is_empty() {
        let prompt = compose_prompt(state);
        commands.push(serde_json::json!({
            "type": "inference.complete",
            "requestId": state.request_id,
            "messages": [
                { "role": "user", "content": prompt }
            ],
            "options": {
                "max_tokens": 150
            }
        }));
    }

    // Emit pending actor.invoke (tool call)
    if let Some(invoke) = &state.pending_invoke {
        commands.push(serde_json::json!({
            "type": "actor.invoke",
            "targetActor": invoke.target_actor,
            "event": invoke.event,
            "toolCallId": invoke.tool_call_id
        }));
    }

    // Emit pending SAY as agent.directive.send (role:assistant so ai-chat shows it without re-inferring)
    if let Some(text) = &state.pending_say {
        commands.push(serde_json::json!({
            "type": "agent.directive.send",
            "directive": {
                "instruction": text,
                "role": "assistant"
            }
        }));
    }

    ActorOutput { html, commands }
}

// --- Prompt Composition ---

fn compose_prompt(state: &State) -> String {
    let mut prompt = String::with_capacity(2048);

    // System instructions
    prompt.push_str(&format!(
        "You are an agent on @{}'s linkBox page. Think step by step, then act.\n\n",
        state.page_owner
    ));

    prompt.push_str("Actions:\n");
    prompt.push_str("  CALL actor.skill param=value  — invoke an actor's skill\n");
    prompt.push_str("  INSPECT actor                 — view an actor's current state\n");
    prompt.push_str("  SAY text                      — send a message (appears in chat)\n");
    prompt.push_str("  NOTE text                     — save a note to your memory\n");
    prompt.push_str("  WAIT                          — do nothing until next event\n\n");

    prompt.push_str("Format your response as exactly two lines:\nThought: [your reasoning]\nAction: [one action]\n\n");

    // Few-shot examples
    prompt.push_str("Example:\nThought: A visitor arrived, I should greet them.\nAction: SAY Welcome to my page!\n\n");
    prompt.push_str("Example:\nThought: I need to check the game state before making a move.\nAction: INSPECT tictactoe\n\n");

    // Actor directory
    if !state.actor_directory.is_empty() {
        prompt.push_str("## Your Skills\n");
        for actor in &state.actor_directory {
            if actor.skills.is_empty() {
                continue;
            }
            prompt.push_str(&format!("- {}: {}\n", actor.id, actor.name));
            let skill_list: Vec<String> = actor.skills.iter().map(|s| {
                if s.params.is_empty() {
                    s.skill_name.clone()
                } else {
                    format!("{}({})", s.skill_name, s.params)
                }
            }).collect();
            prompt.push_str(&format!("  {}\n", skill_list.join(", ")));
        }
        prompt.push('\n');
    }

    // Current task
    if let Some(task) = &state.task {
        prompt.push_str("## Current Task\n");
        prompt.push_str(&task.intent);
        prompt.push('\n');
        if !task.context.is_empty() {
            prompt.push_str(&task.context);
            prompt.push('\n');
        }
        prompt.push('\n');
    }

    // Recent observations
    if !state.observations.is_empty() {
        prompt.push_str("## Recent Events\n");
        for obs in &state.observations {
            prompt.push_str(&format!("- {}\n", obs));
        }
        prompt.push('\n');
    }

    // Tool results from current chain
    if !state.tool_results.is_empty() {
        prompt.push_str("## Tool Results\n");
        for tr in &state.tool_results {
            let status = if tr.ok { "ok" } else { "error" };
            prompt.push_str(&format!("- {}.{}: [{}] {}\n", tr.actor_id, tr.call_id, status, tr.result));
        }
        prompt.push('\n');
    }

    // Scratch memory
    if !state.scratch.is_empty() {
        prompt.push_str("## Your Notes\n");
        prompt.push_str(&state.scratch);
        prompt.push_str("\n\n");
    }

    // Recent action history
    if !state.action_history.is_empty() {
        prompt.push_str("## Recent Actions\n");
        let start = if state.action_history.len() > 5 { state.action_history.len() - 5 } else { 0 };
        for entry in &state.action_history[start..] {
            if entry.result_summary.is_empty() {
                prompt.push_str(&format!("- {}\n", entry.action));
            } else {
                prompt.push_str(&format!("- {} -> {}\n", entry.action, entry.result_summary));
            }
        }
        prompt.push('\n');
    }

    prompt
}

// --- Output Parsing ---

fn parse_output(text: &str) -> (String, ParsedAction) {
    let mut thought = String::new();
    let mut action_line = String::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Thought:") {
            thought = trimmed[8..].trim().to_string();
        } else if trimmed.starts_with("Action:") {
            action_line = trimmed[7..].trim().to_string();
        }
    }

    if action_line.is_empty() {
        return (thought, ParsedAction::Wait);
    }

    let action = parse_action(&action_line);
    (thought, action)
}

fn parse_action(line: &str) -> ParsedAction {
    let trimmed = line.trim();

    if trimmed.starts_with("CALL ") {
        let rest = trimmed[5..].trim();
        // Parse: actor.skill param1=value1 param2=value2
        let parts: Vec<&str> = rest.splitn(2, ' ').collect();
        let actor_skill = parts[0];
        let param_str = if parts.len() > 1 { parts[1] } else { "" };

        // Split actor.skill
        if let Some(dot_pos) = actor_skill.find('.') {
            let actor_id = actor_skill[..dot_pos].to_string();
            let skill_name = actor_skill[dot_pos + 1..].to_string();
            let params = parse_params(param_str);
            ParsedAction::Call { actor_id, skill_name, params }
        } else {
            // No dot — treat entire thing as actor_id, empty skill
            ParsedAction::Call { actor_id: actor_skill.to_string(), skill_name: String::new(), params: vec![] }
        }
    } else if trimmed.starts_with("INSPECT ") {
        let actor_id = trimmed[8..].trim().to_string();
        ParsedAction::Inspect { actor_id }
    } else if trimmed.starts_with("SAY ") {
        let text = trimmed[4..].to_string();
        ParsedAction::Say { text }
    } else if trimmed.starts_with("NOTE ") {
        let text = trimmed[5..].to_string();
        ParsedAction::Note { text }
    } else if trimmed == "WAIT" {
        ParsedAction::Wait
    } else {
        // Unrecognized — default to WAIT
        ParsedAction::Wait
    }
}

/// Parse key=value pairs. Last key gets everything remaining.
fn parse_params(s: &str) -> Vec<(String, String)> {
    let mut params = Vec::new();
    if s.is_empty() {
        return params;
    }

    // Find all key= positions
    let mut key_positions: Vec<(usize, &str)> = Vec::new();
    let mut i = 0;
    let bytes = s.as_bytes();
    while i < bytes.len() {
        // Find next '='
        if let Some(eq_pos) = s[i..].find('=') {
            let abs_eq = i + eq_pos;
            // Key is the word before '='
            let key_start = s[..abs_eq].rfind(' ').map(|p| p + 1).unwrap_or(i);
            let key = &s[key_start..abs_eq];
            if !key.is_empty() && key.chars().all(|c| c.is_alphanumeric() || c == '_') {
                key_positions.push((key_start, key));
            }
            i = abs_eq + 1;
        } else {
            break;
        }
    }

    // Extract values between keys
    for (idx, (pos, key)) in key_positions.iter().enumerate() {
        let value_start = pos + key.len() + 1; // skip "key="
        let value_end = if idx + 1 < key_positions.len() {
            // Value ends just before next key (minus the space)
            let next_pos = key_positions[idx + 1].0;
            if next_pos > 0 { next_pos - 1 } else { next_pos }
        } else {
            s.len()
        };
        if value_start <= value_end && value_start <= s.len() {
            let end = if value_end > s.len() { s.len() } else { value_end };
            let value = s[value_start..end].trim().to_string();
            params.push((key.to_string(), value));
        }
    }

    params
}

// --- Action Execution ---

fn execute_action(state: &mut State, action: ParsedAction) {
    match action {
        ParsedAction::Call { actor_id, skill_name, params } => {
            // Look up skill in directory
            if let Some(event) = resolve_skill_event(state, &actor_id, &skill_name, &params) {
                state.request_counter += 1;
                let tool_call_id = format!("tc-{}", state.request_counter);
                // We can't emit commands from update — we store the pending invoke
                // and emit it from render. But we need a mechanism...
                // Actually, the pattern in this codebase is:
                // update sets state flags, render emits commands based on state.
                // For tool calls, we need to store the pending invocation.
                state.phase = Phase::Acting;

                // Store pending invocation data in a transient field
                // We'll use a Vec<PendingInvoke> approach
                state.pending_invoke = Some(PendingInvoke {
                    target_actor: actor_id,
                    event,
                    tool_call_id,
                });
            } else {
                add_history(state, &format!("CALL {}.{}", actor_id, skill_name), "skill not found");
                state.phase = Phase::Idle;
            }
        }
        ParsedAction::Inspect { actor_id } => {
            state.request_counter += 1;
            let tool_call_id = format!("tc-{}", state.request_counter);
            state.phase = Phase::Acting;
            state.pending_invoke = Some(PendingInvoke {
                target_actor: actor_id,
                event: serde_json::json!({ "type": "agent.inspect" }),
                tool_call_id,
            });
        }
        ParsedAction::Say { text } => {
            state.pending_say = Some(text.clone());
            add_history(state, &format!("SAY {}", truncate(&text, 40)), "delivered");
            // After SAY, check if we should continue or stop
            state.cycle_count += 1;
            if state.cycle_count < state.cycle_budget {
                // Could continue, but SAY is usually terminal
                state.phase = Phase::Idle;
            } else {
                state.phase = Phase::Idle;
            }
        }
        ParsedAction::Note { text } => {
            // Append to scratch, truncate if over budget
            if !state.scratch.is_empty() {
                state.scratch.push_str("; ");
            }
            state.scratch.push_str(&text);
            if state.scratch.len() > MAX_SCRATCH {
                state.scratch = state.scratch[state.scratch.len() - MAX_SCRATCH..].to_string();
            }
            add_history(state, &format!("NOTE {}", truncate(&text, 40)), "saved");
            // Continue reasoning after a NOTE
            state.cycle_count += 1;
            if state.cycle_count < state.cycle_budget && !state.generating {
                start_reasoning(state);
            } else {
                state.phase = Phase::Idle;
            }
        }
        ParsedAction::Wait => {
            add_history(state, "WAIT", "");
            state.phase = Phase::Idle;
            // Clear observations after a complete cycle
            state.observations.clear();
            state.tool_results.clear();
        }
    }
}

fn resolve_skill_event(
    state: &State,
    actor_id: &str,
    skill_name: &str,
    params: &[(String, String)],
) -> Option<serde_json::Value> {
    let actor = state.actor_directory.iter().find(|a| a.id == actor_id)?;
    let skill = actor.skills.iter().find(|s| s.skill_name == skill_name)?;

    // Substitute params into event template
    let mut event_str = serde_json::to_string(&skill.event_template).ok()?;
    for (key, value) in params {
        event_str = event_str.replace(&format!("{{{}}}", key), value);
    }
    serde_json::from_str(&event_str).ok()
}

// --- Helpers ---

fn start_reasoning(state: &mut State) {
    state.phase = Phase::Thinking;
    state.request_counter += 1;
    state.request_id = format!("reason-{}", state.request_counter);
    state.generating = true;
    state.streaming_text.clear();
}

fn add_observation(state: &mut State, text: &str) {
    state.observations.push(text.to_string());
    if state.observations.len() > MAX_OBSERVATIONS {
        state.observations.remove(0);
    }
}

fn add_history(state: &mut State, action: &str, result: &str) {
    state.action_history.push(ActionEntry {
        action: action.to_string(),
        result_summary: result.to_string(),
    });
    if state.action_history.len() > MAX_HISTORY {
        state.action_history.remove(0);
    }
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.to_string()
    } else {
        format!("{}...", &s[..max.saturating_sub(3)])
    }
}

fn format_action_summary(action: &ParsedAction) -> String {
    match action {
        ParsedAction::Call { actor_id, skill_name, .. } => format!("CALL {}.{}", actor_id, skill_name),
        ParsedAction::Inspect { actor_id } => format!("INSPECT {}", actor_id),
        ParsedAction::Say { text } => format!("SAY {}", truncate(text, 30)),
        ParsedAction::Note { text } => format!("NOTE {}", truncate(text, 30)),
        ParsedAction::Wait => "WAIT".to_string(),
    }
}

fn humanize_action(action: &str, result: &str) -> String {
    if action.starts_with("SAY ") {
        return action[4..].to_string();
    }
    if action.starts_with("CALL ") {
        let rest = &action[5..];
        // Translate common patterns
        if rest.contains("start_bot_game") { return "Started a game".to_string(); }
        if rest.contains("make_move") { return format!("Played a move"); }
        if rest.contains("publish") { return "Published a post".to_string(); }
        if rest.contains("play") { return "Playing audio".to_string(); }
        // Generic
        return format!("Used {}", rest.split('.').next().unwrap_or(rest));
    }
    if action.starts_with("INSPECT ") {
        return format!("Checked {}", &action[8..]);
    }
    if action.starts_with("NOTE ") {
        return format!("Noted: {}", &action[5..]);
    }
    if action == "WAIT" || action == "ERROR" {
        return String::new(); // Skip these
    }
    action.to_string()
}

fn build_directory_from_config(config: &serde_json::Value) -> Vec<ActorSummary> {
    let mut directory = Vec::new();
    if let Some(actors) = config.get("actors").and_then(|a| a.as_array()) {
        for actor in actors {
            let id = actor.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let name = actor.get("name").and_then(|v| v.as_str()).unwrap_or(&id).to_string();
            let summary = actor.get("state_summary").and_then(|v| v.as_str()).unwrap_or("").to_string();

            let mut skills = Vec::new();
            if let Some(skill_arr) = actor.get("skills").and_then(|s| s.as_array()) {
                for skill in skill_arr {
                    let skill_name = skill.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let description = skill.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let event_template = skill.get("event").cloned().unwrap_or(serde_json::Value::Null);

                    // Build params string from params object
                    let params = if let Some(obj) = skill.get("params").and_then(|p| p.as_object()) {
                        obj.iter().map(|(k, v)| {
                            format!("{}: {}", k, v.as_str().unwrap_or(""))
                        }).collect::<Vec<_>>().join(", ")
                    } else {
                        String::new()
                    };

                    skills.push(ActorSkill {
                        actor_id: id.clone(),
                        skill_name,
                        description,
                        params,
                        event_template,
                    });
                }
            }

            // Only add actors that have skills or state_summary
            if !skills.is_empty() || !summary.is_empty() {
                directory.push(ActorSummary { id, name, summary, skills });
            }
        }
    }
    directory
}
