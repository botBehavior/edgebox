// Tic-Tac-Toe Actor — Bot or Peer mode
// Composable Actor with P2P multiplayer via peer.connect/send/message commands.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../../boxes/actor-sdk/actor_sdk.rs"]
mod sdk;

use serde::{Deserialize, Serialize};
use sdk::ActorOutput;

#[derive(Serialize, Deserialize, Clone, PartialEq)]
enum Mode {
    Selecting,
    Bot,
    Peer,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct State {
    mode: Mode,
    board: [u8; 9],      // 0=empty, 1=X, 2=O
    my_symbol: u8,        // 1=X or 2=O (for peer mode)
    turn: u8,             // 1=X, 2=O
    winner: u8,           // 0=ongoing, 1=X wins, 2=O wins, 3=draw
    last_move: Option<usize>,
    shared: bool,
    peer_connected: bool,
    room: String,
    waiting: bool,
    player_name: String,
    opponent_name: String,
}

pub fn actor_init(config: serde_json::Value) -> State {
    let room = config.get("room").and_then(|v| v.as_str())
        .unwrap_or("ttt-default").to_string();
    let player_name = config.get("username").and_then(|v| v.as_str())
        .unwrap_or("Player").to_string();
    State {
        mode: Mode::Selecting,
        board: [0; 9],
        my_symbol: 1,
        turn: 1,
        winner: 0,
        last_move: None,
        shared: false,
        peer_connected: false,
        player_name,
        opponent_name: String::new(),
        room,
        waiting: false,
    }
}

pub fn actor_update(mut state: State, event: serde_json::Value) -> State {
    let event_type = event.get("type").and_then(|v| v.as_str()).unwrap_or("");

    // Clear last_move at start of every update (it's only used for the immediate render after a click)
    state.last_move = None;

    match event_type {
        "select.bot" => {
            state.mode = Mode::Bot;
            state.my_symbol = 1;
            state.board = [0; 9];
            state.turn = 1;
            state.winner = 0;
            state.shared = false;
        }
        "select.peer" => {
            state.mode = Mode::Peer;
            state.waiting = true;
            state.board = [0; 9];
            state.turn = 1;
            state.winner = 0;
            state.shared = false;
            state.peer_connected = false;
            // peer.connect command emitted in render
        }
        "peer.connected" => {
            state.peer_connected = true;
            state.waiting = false;
            if let Some(sym) = event.get("mySymbol").and_then(|v| v.as_u64()) {
                state.my_symbol = sym as u8;
            }
            if let Some(opp) = event.get("opponent").and_then(|v| v.as_str()) {
                state.opponent_name = opp.to_string();
            }
        }
        "peer.message" => {
            if let Some(payload) = event.get("payload") {
                // Opponent's move
                if let Some(idx) = payload.get("move").and_then(|v| v.as_u64()) {
                    let idx = idx as usize;
                    if idx < 9 && state.board[idx] == 0 && state.winner == 0 {
                        let opponent = if state.my_symbol == 1 { 2 } else { 1 };
                        state.board[idx] = opponent;
                        state.winner = check_winner(&state.board);
                        state.turn = state.my_symbol;
                    }
                }
                // Symbol assignment from peer
                if let Some(sym) = payload.get("yourSymbol").and_then(|v| v.as_u64()) {
                    state.my_symbol = sym as u8;
                }
            }
        }
        "peer.disconnected" => {
            state.peer_connected = false;
            if state.winner == 0 {
                state.winner = 0; // Game interrupted but not ended
            }
        }
        "click" => {
            if state.winner != 0 { return state; }
            let target = event.get("target").and_then(|v| v.as_str()).unwrap_or("");
            if !target.starts_with("cell-") { return state; }
            let idx: usize = match target[5..].parse() {
                Ok(i) if i < 9 => i,
                _ => return state,
            };

            if state.board[idx] != 0 { return state; }

            match state.mode {
                Mode::Bot => {
                    if state.turn != 1 { return state; }
                    // Player move
                    state.board[idx] = 1;
                    state.winner = check_winner(&state.board);
                    if state.winner != 0 { return state; }
                    // AI move
                    state.turn = 2;
                    if let Some(ai_idx) = ai_move(&state.board) {
                        state.board[ai_idx] = 2;
                        state.winner = check_winner(&state.board);
                    }
                    state.turn = 1;
                }
                Mode::Peer => {
                    if state.turn != state.my_symbol { return state; }
                    if !state.peer_connected { return state; }
                    // Place my symbol
                    state.board[idx] = state.my_symbol;
                    state.last_move = Some(idx);
                    state.winner = check_winner(&state.board);
                    // Switch turn — peer.send emitted in render
                    state.turn = if state.my_symbol == 1 { 2 } else { 1 };
                }
                _ => {}
            }
        }
        "share" => {
            state.shared = true;
        }
        "publish.success" => {}
        "reset" => {
            let room = state.room.clone();
            state = actor_init(serde_json::json!({"room": room}));
        }
        "agent.inspect" => {
            // Return structured state summary for agent reasoning
            // (state unchanged — inspect is read-only)
        }
        _ => {}
    }

    state
}

pub fn actor_render(state: &State) -> ActorOutput {
    let mut html = String::with_capacity(2048);
    let mut commands = vec![];

    html.push_str("<div style=\"text-align:center;font-family:system-ui,sans-serif;border:1px solid var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);padding:0.75rem;background:var(--lb-bg,#fff)\">");

    match state.mode {
        Mode::Selecting => {
            html.push_str("<div style=\"padding:1rem\">");
            html.push_str("<div style=\"font-size:1.2rem;font-weight:600;margin-bottom:1rem\">Tic-Tac-Toe</div>");
            html.push_str("<div style=\"display:flex;gap:0.75rem;justify-content:center\">");
            html.push_str("<button data-actor-event='{\"type\":\"select.bot\"}' style=\"padding:0.75rem 1.5rem;border:2px solid #2563eb;border-radius:8px;background:#fff;color:#2563eb;font-size:1rem;font-weight:500;cursor:pointer\">Play vs Bot</button>");
            html.push_str("<button data-actor-event='{\"type\":\"select.peer\"}' style=\"padding:0.75rem 1.5rem;border:2px solid #16a34a;border-radius:8px;background:#fff;color:#16a34a;font-size:1rem;font-weight:500;cursor:pointer\">Play vs Peer</button>");
            html.push_str("</div></div>");
        }
        Mode::Peer if state.waiting && !state.peer_connected => {
            html.push_str("<div style=\"padding:2rem;color:#666\">");
            html.push_str("<div style=\"font-size:1.1rem;margin-bottom:0.5rem\">Waiting for opponent...</div>");
            html.push_str("<div style=\"font-size:0.85rem\">Share this page with a friend to play!</div>");
            html.push_str("</div>");
            // Emit peer.connect
            commands.push(serde_json::json!({
                "type": "peer.connect",
                "room": state.room
            }));
        }
        _ => {
            // Game board
            let my_label = if state.my_symbol == 1 { "X" } else { "O" };
            let status = if state.mode == Mode::Peer && !state.peer_connected {
                "Opponent disconnected"
            } else {
                match state.winner {
                    1 => if state.my_symbol == 1 { "You win! 🎉" } else { "Opponent wins!" },
                    2 => if state.my_symbol == 2 { "You win! 🎉" } else { "Opponent wins!" },
                    3 => "Draw!",
                    _ => {
                        if state.mode == Mode::Bot {
                            if state.turn == 1 { "Your turn (X)" } else { "AI thinking..." }
                        } else {
                            if state.turn == state.my_symbol { "Your turn" } else { "Opponent's turn" }
                        }
                    }
                }
            };

            if state.mode == Mode::Peer {
                html.push_str(&format!("<div style=\"font-size:0.8rem;color:#888;margin-bottom:0.25rem\">You are {}</div>", my_label));
            }
            html.push_str(&format!("<div style=\"font-size:1.1rem;margin-bottom:0.75rem;font-weight:500\">{}</div>", status));

            // Board
            html.push_str("<div style=\"display:inline-grid;grid-template-columns:repeat(3,60px);gap:4px\">");
            for i in 0..9 {
                let symbol = match state.board[i] { 1 => "X", 2 => "O", _ => "" };
                let color = match state.board[i] { 1 => "#2563eb", 2 => "#dc2626", _ => "#1a1a1a" };
                let can_click = state.board[i] == 0 && state.winner == 0 &&
                    (state.mode == Mode::Bot || (state.mode == Mode::Peer && state.turn == state.my_symbol && state.peer_connected));
                let cursor = if can_click { "pointer" } else { "default" };
                let bg = if can_click { "#f0f0f0" } else { "#fff" };

                html.push_str(&format!(
                    "<div data-actor-event='{{\"type\":\"click\",\"target\":\"cell-{}\"}}' style=\"width:60px;height:60px;display:flex;align-items:center;justify-content:center;font-size:1.5rem;font-weight:700;color:{};background:{};border:2px solid #ddd;border-radius:6px;cursor:{};user-select:none\">{}</div>",
                    i, color, bg, cursor, symbol
                ));
            }
            html.push_str("</div>");

            // Game-end buttons
            if state.winner != 0 {
                html.push_str("<div style=\"margin-top:0.75rem;display:flex;gap:0.5rem;justify-content:center\">");
                html.push_str("<button data-actor-event='{\"type\":\"reset\"}' style=\"padding:0.4rem 1rem;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;font-size:0.9rem\">Play Again</button>");

                let result_text = match state.winner {
                    1 => if state.my_symbol == 1 { "You win!" } else { "Opponent wins!" },
                    2 => if state.my_symbol == 2 { "You win!" } else { "Opponent wins!" },
                    3 => "Draw!",
                    _ => "",
                };

                if !state.shared {
                    html.push_str(&format!(
                        "<button data-actor-event='{{\"type\":\"share\"}}' style=\"padding:0.4rem 1rem;border:none;border-radius:4px;background:#2563eb;color:#fff;cursor:pointer;font-size:0.9rem\">Share: {}</button>",
                        result_text
                    ));
                } else {
                    html.push_str("<span style=\"padding:0.4rem;color:#16a34a;font-size:0.9rem\">Shared!</span>");
                }
                html.push_str("</div>");
            }

            // Peer mode: send our last move to opponent
            if state.mode == Mode::Peer && state.peer_connected
                && let Some(mv) = state.last_move {
                    commands.push(serde_json::json!({
                        "type": "peer.send",
                        "payload": { "move": mv }
                    }));
                }

            // Peer connect for joining player
            if state.mode == Mode::Peer && !state.peer_connected && !state.waiting {
                commands.push(serde_json::json!({
                    "type": "peer.connect",
                    "room": state.room
                }));
            }

            // Share command — with clear player/opponent/outcome attribution
            if state.shared && state.winner != 0 {
                let player = &state.player_name;
                let opponent = if state.mode == Mode::Bot {
                    "Bot".to_string()
                } else if state.opponent_name.is_empty() {
                    "Opponent".to_string()
                } else {
                    format!("@{}", state.opponent_name)
                };

                let (title, content) = match (state.winner, state.my_symbol) {
                    (w, s) if w == s => (
                        format!("{} beat {} in Tic-Tac-Toe", player, opponent),
                        format!("{} ({}) defeated {} ({}) \u{1F389}", player, if s == 1 {"X"} else {"O"}, opponent, if s == 1 {"O"} else {"X"}),
                    ),
                    (3, _) => (
                        format!("{} drew with {} in Tic-Tac-Toe", player, opponent),
                        format!("{} and {} played to a draw", player, opponent),
                    ),
                    (_w, _) => (
                        format!("{} lost to {} in Tic-Tac-Toe", player, opponent),
                        format!("{} was defeated by {}", player, opponent),
                    ),
                };

                commands.push(serde_json::json!({
                    "type": "matter.publish",
                    "matter": {
                        "type": "game-result",
                        "title": title,
                        "content": content,
                    }
                }));
            }
        }
    }

    html.push_str("</div>");
    ActorOutput { html, commands }
}

fn check_winner(board: &[u8; 9]) -> u8 {
    const LINES: [[usize; 3]; 8] = [
        [0,1,2],[3,4,5],[6,7,8],
        [0,3,6],[1,4,7],[2,5,8],
        [0,4,8],[2,4,6],
    ];
    for line in &LINES {
        if board[line[0]] != 0 && board[line[0]] == board[line[1]] && board[line[1]] == board[line[2]] {
            return board[line[0]];
        }
    }
    if board.iter().all(|&c| c != 0) { return 3; }
    0
}

fn ai_move(board: &[u8; 9]) -> Option<usize> {
    // Try to win
    for i in 0..9 {
        if board[i] == 0 {
            let mut b = *board;
            b[i] = 2;
            if check_winner(&b) == 2 { return Some(i); }
        }
    }
    // Block
    for i in 0..9 {
        if board[i] == 0 {
            let mut b = *board;
            b[i] = 1;
            if check_winner(&b) == 1 { return Some(i); }
        }
    }
    // Center, corners, any
    if board[4] == 0 { return Some(4); }
    for &i in &[0, 2, 6, 8] { if board[i] == 0 { return Some(i); } }
    board.iter().position(|&c| c == 0)
}
