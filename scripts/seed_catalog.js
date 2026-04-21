import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const dataDir = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const catalogPath = path.join(dataDir, "marketplace", "_catalog.json");

const catalog = {
  items: [
    {
      id: "ai-chat",
      name: "AI Chat",
      description: "Conversational AI interface — streams inference responses in a chat UI. Pairs with the agent actor via agent.ask/agent.tell, or falls back to direct inference when no agent is present.",
      tags: ["agent", "inference", "chat"],
      size: 109701,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.complete", "inference.interrupt", "agent.ask", "matter.publish"],
      consumes: ["inference.token", "inference.result", "inference.error", "inference.status", "agent.tell"],
      autonomy: { "inference.*": "auto", "agent.ask": "auto", "matter.publish": "confirm" },
      requires: { services: ["inference"] },
      renderMode: "dual",
      skills: [
        {
          name: "send_message",
          description: "Send a message in the AI chat conversation. Routes through the agent if present, otherwise uses direct inference.",
          params: { text: "message text" },
          event: { type: "agent.ask", instruction: "{text}" },
          returns: "Message sent; response appears in chat"
        }
      ],
      state_summary: "conversation messages, generating status, model ready"
    },
    {
      id: "compose",
      name: "Compose",
      description: "Create and publish posts to your feed",
      tags: ["social", "content"],
      size: 83328,
      author: "dist",
      class: "micro-actor",
      emits: ["matter.publish"],
      consumes: [],
      renderMode: "standard",
      skills: [
        {
          name: "publish",
          description: "Create and publish a post to the feed",
          params: { title: "post title", content: "post body text" },
          event: { type: "agent.compose", title: "{title}", content: "{content}" },
          returns: "Post published to feed"
        }
      ],
      state_summary: "draft title, draft content, published status"
    },
    {
      id: "tictactoe",
      name: "Tic-Tac-Toe",
      description: "Classic game — play against a bot or a friend over P2P",
      tags: ["game", "multiplayer"],
      size: 95756,
      author: "dist",
      class: "actor",
      emits: ["peer.connect", "peer.send", "peer.disconnect", "matter.publish"],
      consumes: ["peer.message", "peer.connected", "peer.disconnected"],
      renderMode: "standard",
      skills: [
        {
          name: "make_move",
          description: "Place a mark on a board cell",
          params: { cell: "0-8, left-to-right top-to-bottom" },
          event: { type: "click", target: "cell-{cell}" },
          returns: "Board updated, winner checked"
        },
        {
          name: "start_bot_game",
          description: "Start a new game against the AI bot",
          event: { type: "select.bot" },
          returns: "New game started, player is X"
        },
        {
          name: "start_peer_game",
          description: "Start a new P2P multiplayer game",
          event: { type: "select.peer" },
          returns: "Waiting for opponent to connect"
        },
        {
          name: "reset",
          description: "Reset the game to mode selection",
          event: { type: "reset" },
          returns: "Game reset to selection screen"
        }
      ],
      state_summary: "board: 9 cells (0=empty,1=X,2=O), turn, winner, mode (selecting/bot/peer)"
    },
    {
      id: "audio-player",
      name: "Audio Player",
      description: "Play audio files from your box bundle",
      tags: ["media", "audio"],
      size: 82437,
      author: "dist",
      class: "micro-actor",
      emits: ["audio.play", "audio.pause"],
      consumes: [],
      renderMode: "standard",
      skills: [
        {
          name: "play",
          description: "Play an audio track",
          params: { src: "audio file path from bundle assets" },
          event: { type: "click", target: "play-{src}" },
          returns: "Audio playback started"
        },
        {
          name: "pause",
          description: "Pause current audio playback",
          event: { type: "click", target: "pause" },
          returns: "Audio paused"
        }
      ],
      state_summary: "playing: bool, current track, playlist"
    },
    {
      id: "echo",
      name: "Echo",
      description: "Agent foundation PoC — event bus, capabilities, dual render, state sync",
      tags: ["agent", "foundation"],
      size: 73472,
      author: "dist",
      class: "agent-surface",
      emits: ["agent.state.sync"],
      consumes: ["platform.visitor"],
      renderMode: "dual",
      skills: [],
      state_summary: "event bus proof of concept, visitor tracking"
    },
    {
      id: "prompt",
      name: "Prompt",
      description: "Inference PoC — emits inference.complete, streams tokens, dual render",
      tags: ["agent", "inference"],
      size: 86853,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.complete"],
      consumes: ["inference.token", "inference.result", "inference.error", "inference.status"],
      autonomy: { "inference.*": "auto" },
      requires: { services: ["inference"] },
      renderMode: "dual",
      skills: [
        {
          name: "generate",
          description: "Send a prompt and get an AI-generated response",
          params: { text: "prompt text" },
          event: { type: "agent.compose", text: "{text}" },
          returns: "AI-generated response streamed"
        }
      ],
      state_summary: "prompt input, generated response, streaming status"
    },
    {
      id: "chat",
      name: "Chat",
      description: "P2P live text chat",
      tags: ["social", "p2p"],
      size: 104807,
      author: "dist",
      class: "actor",
      emits: ["peer.connect", "peer.send", "peer.disconnect"],
      consumes: ["peer.message", "peer.connected", "peer.disconnected"],
      renderMode: "standard"
    },
    {
      id: "agent-core",
      name: "Agent (legacy)",
      description: "DEPRECATED — superseded by the `agent` actor. Old orchestration layer that paired with agent-reason, agent-context, and feed-context. Kept installable for compatibility; prefer `agent` instead.",
      tags: ["agent", "orchestration", "deprecated"],
      deprecated: true,
      size: 120417,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.load", "actor.invoke"],
      consumes: ["platform.*", "inference.status", "agent.tool.result"],
      autonomy: { "inference.load": "auto", "actor.invoke": "auto" },
      requires: {},
      renderMode: "dual",
      skills: [],
      state_summary: "model status, event routing subscriptions, route count"
    },
    {
      id: "agent-context",
      name: "Context (legacy)",
      description: "DEPRECATED — superseded by the `agent` actor (which owns its own context capture). Kept installable for compatibility.",
      tags: ["agent", "context", "deprecated"],
      deprecated: true,
      size: 87418,
      author: "dist",
      class: "agent-surface",
      emits: ["agent.context.update"],
      consumes: ["platform.*", "agent.directive"],
      autonomy: { "agent.context.update": "auto" },
      requires: {},
      renderMode: "dual",
      skills: [
        {
          name: "set_context",
          description: "Set the user context text for AI enrichment",
          params: { text: "context text to set" },
          event: { type: "input", field: "user-context", value: "{text}" },
          returns: "Context updated, broadcast to consumers"
        },
        {
          name: "clear",
          description: "Clear all captured context and events",
          event: { type: "click", target: "clear" },
          returns: "All context cleared"
        }
      ],
      state_summary: "captured events, user-provided context text, entry count"
    },
    {
      id: "agent-reason",
      name: "Reasoning (legacy)",
      description: "DEPRECATED — superseded by the `agent` actor (unified brain with reasoning, context, feed, and model lifecycle). Kept installable for compatibility; has a known echo-loop bug on self-emitted directives that is fixed in `agent`.",
      tags: ["agent", "reasoning", "deprecated"],
      deprecated: true,
      size: 152055,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.complete", "actor.invoke", "agent.directive.send"],
      consumes: ["agent.heartbeat", "inference.token", "inference.result", "inference.error", "inference.status", "agent.tool.result", "agent.directive"],
      autonomy: { "inference.*": "auto", "actor.invoke": "auto", "agent.directive.send": "auto" },
      requires: { services: ["inference"] },
      renderMode: "dual",
      skills: [],
      state_summary: "reasoning phase, current task, action history, scratch memory"
    },
    {
      id: "agent",
      name: "Agent",
      description: "Autonomous agent — model lifecycle, ReAct reasoning, context capture, feed awareness, tool use. Pairs with ai-chat or any surface via agent.ask / agent.tell.",
      tags: ["agent", "reasoning", "inference"],
      size: 179573,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.load", "inference.complete", "inference.interrupt", "actor.invoke", "agent.tell"],
      consumes: ["platform.tick", "platform.visitor", "platform.catalog", "platform.matter", "platform.feed", "inference.token", "inference.result", "inference.error", "inference.status", "agent.tool.result", "agent.ask"],
      autonomy: { "inference.*": "auto", "actor.invoke": "auto", "agent.tell": "auto" },
      requires: { services: ["inference"] },
      renderMode: "dual",
      skills: [
        {
          name: "ask",
          description: "Send an instruction to the agent. Kicks off a reasoning cycle; agent may call tools, post replies, or take other actions.",
          params: { instruction: "the question or command" },
          event: { type: "agent.ask", instruction: "{instruction}" },
          returns: "Agent response (summarized as a tool result)"
        }
      ],
      state_summary: "phase, task, feed posts, context entries, action history, model status"
    }
  ]
};

fs.mkdirSync(path.join(dataDir, "marketplace", "actors"), { recursive: true });

// Also copy dist actor wasm files to marketplace if available
const distActors = path.join(dataDir, "boxes", "dist", "actors");
const mktActors = path.join(dataDir, "marketplace", "actors");
try {
  for (const item of catalog.items) {
    const src = path.join(distActors, `${item.id}.wasm`);
    const dest = path.join(mktActors, `${item.author}_${item.id}.wasm`);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
      console.log("  Copied " + item.id + ".wasm");
    }
  }
} catch (e) {
  console.log("  (dist actors not available, skipping wasm copy)");
}
fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2));
console.log(catalog.items.length + " items written to " + catalogPath);
