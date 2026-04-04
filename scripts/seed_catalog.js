const fs = require("fs");
const path = require("path");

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
      consumes: ["inference.token", "inference.result", "inference.error", "inference.status", "agent.directive"],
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
    }
  ]
};

fs.mkdirSync(path.join(dataDir, "marketplace", "actors"), { recursive: true });
fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2));
console.log(catalog.items.length + " items written to " + catalogPath);
