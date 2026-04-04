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
      description: "Conversational AI interface",
      tags: ["agent", "inference", "chat"],
      size: 109348,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.complete", "inference.interrupt", "matter.publish"],
      consumes: ["inference.token", "inference.result", "inference.error", "inference.status", "agent.directive", "agent.context.update"],
      autonomy: { "inference.*": "auto", "matter.publish": "confirm" },
      requires: { services: ["inference"] },
      renderMode: "dual"
    },
    {
      id: "compose",
      name: "Compose",
      description: "Create and publish posts",
      tags: ["social", "content"],
      size: 83081,
      author: "dist",
      class: "micro-actor",
      emits: ["matter.publish"],
      consumes: [],
      renderMode: "standard"
    },
    {
      id: "tictactoe",
      name: "Tic-Tac-Toe",
      description: "Classic game",
      tags: ["game", "multiplayer"],
      size: 95632,
      author: "dist",
      class: "actor",
      emits: ["peer.connect", "peer.send", "peer.disconnect", "matter.publish"],
      consumes: ["peer.message", "peer.connected", "peer.disconnected"],
      renderMode: "standard"
    },
    {
      id: "audio-player",
      name: "Audio Player",
      description: "Play audio files",
      tags: ["media", "audio"],
      size: 82437,
      author: "dist",
      class: "micro-actor",
      emits: ["audio.play", "audio.pause"],
      consumes: [],
      renderMode: "standard"
    },
    {
      id: "echo",
      name: "Echo",
      description: "Agent foundation PoC",
      tags: ["agent"],
      size: 73472,
      author: "dist",
      class: "agent-surface",
      emits: ["agent.state.sync"],
      consumes: ["platform.visitor"],
      renderMode: "dual"
    },
    {
      id: "prompt",
      name: "Prompt",
      description: "Inference PoC",
      tags: ["agent", "inference"],
      size: 86853,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.complete"],
      consumes: ["inference.token", "inference.result", "inference.error", "inference.status"],
      autonomy: { "inference.*": "auto" },
      requires: { services: ["inference"] },
      renderMode: "dual"
    },
    {
      id: "chat",
      name: "Chat",
      description: "P2P live text chat",
      tags: ["social", "p2p"],
      size: 103000,
      author: "dist",
      class: "actor",
      emits: ["peer.connect", "peer.send", "peer.disconnect"],
      consumes: ["peer.message", "peer.connected", "peer.disconnected"],
      renderMode: "standard"
    },
    {
      id: "agent-core",
      name: "Agent",
      description: "Orchestration layer — model lifecycle, event routing, actor coordination",
      tags: ["agent", "orchestration"],
      size: 106303,
      author: "dist",
      class: "agent-surface",
      emits: ["inference.load", "actor.invoke"],
      consumes: ["platform.*", "inference.status"],
      autonomy: { "inference.load": "auto", "actor.invoke": "auto" },
      requires: {},
      renderMode: "dual"
    },
    {
      id: "agent-context",
      name: "Context",
      description: "Aggregates events and user context for AI chat enrichment",
      tags: ["agent", "context"],
      size: 0,
      author: "dist",
      class: "agent-surface",
      emits: ["agent.context.update"],
      consumes: ["platform.*", "agent.directive"],
      autonomy: { "agent.context.update": "auto" },
      requires: {},
      renderMode: "dual"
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
