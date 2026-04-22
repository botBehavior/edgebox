/**
 * Parse robustness fixtures — realistic LLM output shapes.
 *
 * The agent's parse_output accepts `Thought: ... \n Action: ...` format.
 * Real LLM output drifts: leading/trailing whitespace, markdown fences,
 * extra blank lines, lowercased prefixes, swapped order, missing sections.
 * Each fixture below asserts what the parser does with one of these shapes.
 *
 * We drive the parser through the wasm — which means testing the full
 * loop (agent.ask → synthesized inference.result with the fixture text →
 * assert pending_invoke OR falls through to Wait). This is closer to
 * production than unit-testing the Rust parse_output in isolation.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createActor } from "../../runner/actor_runtime.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(__dirname, "..", "..");
const AGENT_WASM = join(ROOT, "data", "boxes", "dist", "actors", "agent.wasm");

async function prepareAgent() {
  const bytes = await readFile(AGENT_WASM);
  const actor = await createActor(bytes, JSON.stringify({
    username: "alice",
    pageOwner: "alice",
    equippedActors: [
      { id: "tictactoe", name: "Tic-Tac-Toe", skills: [
        { name: "start_bot_game", description: "", params: {}, event: { type: "select.bot" } },
        { name: "make_move", description: "", params: { cell: "0-8" }, event: { type: "click", target: "cell-{cell}" } },
      ]},
    ],
    actors: [],
    pageData: {},
  }));
  actor.update(JSON.stringify({ type: "inference.status", status: "ready" }));
  return actor;
}

function readState(actor) {
  const memory = actor._exports.memory;
  const ptr = actor._stateHandle;
  const dv = new DataView(memory.buffer, ptr, 4);
  const len = dv.getUint32(0, true);
  const bytes = new Uint8Array(memory.buffer, ptr + 4, len);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function driveInference(actor, llmText) {
  actor.update(JSON.stringify({ type: "agent.ask", instruction: "test" }));
  const s = readState(actor);
  return actor.update(JSON.stringify({
    type: "inference.result",
    requestId: s.request_id,
    text: llmText,
    done: true,
  }));
}

test("standard Thought/Action format with CALL", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: start the game\nAction: CALL my.tictactoe.start_bot_game");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.ok(inv, "parses standard format");
  assert.equal(inv.targetActor, "my.tictactoe");
});

test("leading whitespace before Thought/Action", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "   Thought: start\n   Action: CALL my.tictactoe.start_bot_game");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.ok(inv, "tolerates indentation (uses trim)");
});

test("extra blank line between Thought and Action", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: start\n\nAction: CALL my.tictactoe.start_bot_game");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.ok(inv, "blank line between is fine");
});

test("missing Thought still parses Action", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Action: CALL my.tictactoe.start_bot_game");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.ok(inv, "action-only output still works");
});

test("missing Action falls back to SAY with the Thought as reply", async () => {
  // Real Gemma output frequently skips the Action line when the model
  // interprets a user question as conversational. Rather than swallowing
  // the response in silence (which looks like the chat is broken),
  // fall back to SAY so the user sees what the model produced.
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: I don't have enough info to act");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  const tell = result.commands.find((c) => c.type === "agent.tell");
  assert.equal(inv, undefined, "no invoke when no Action");
  assert.ok(tell, "tell emitted as fallback");
  assert.equal(tell.role, "assistant");
  assert.match(tell.text, /don't have enough info/);
});

test("SAY action emits agent.tell with role=assistant", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: just chatting\nAction: SAY Hello there");
  const tell = result.commands.find((c) => c.type === "agent.tell");
  assert.ok(tell, "SAY emits tell");
  assert.equal(tell.text, "Hello there");
  assert.equal(tell.role, "assistant");
});

test("CALL with cell parameter substitutes correctly", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: center move\nAction: CALL my.tictactoe.make_move cell=4");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.ok(inv, "parameterized call parses");
  assert.equal(inv.event.type, "click");
  assert.equal(inv.event.target, "cell-4", "param substitution in event template");
});

test("unknown skill falls through with history note", async () => {
  const actor = await prepareAgent();
  const before = readState(actor).action_history.length;
  const result = await driveInference(actor, "Thought: do it\nAction: CALL my.tictactoe.fake_skill");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.equal(inv, undefined, "no invoke for unknown skill");
  const after = readState(actor).action_history;
  assert.ok(after.length > before, "history records the failed attempt");
  assert.match(after[after.length - 1].result_summary, /skill not found|not/i);
});

test("INSPECT my.actor emits agent.inspect invoke", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: check board\nAction: INSPECT my.tictactoe");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  assert.ok(inv, "INSPECT emits invoke");
  assert.equal(inv.targetActor, "my.tictactoe");
  assert.equal(inv.event.type, "agent.inspect");
});

test("NOTE appends to scratch and continues reasoning", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "Thought: need to remember\nAction: NOTE the user prefers short replies");
  assert.equal(readState(actor).scratch, "the user prefers short replies");
  // cycle_count increments and reasoning resumes (another inference.complete emitted)
  const infer = result.commands.find((c) => c.type === "inference.complete");
  assert.ok(infer, "reasoning continues after NOTE");
});

test("WAIT clears observations and tool_results", async () => {
  const actor = await prepareAgent();
  await driveInference(actor, "Thought: nothing\nAction: WAIT");
  const s = readState(actor);
  assert.equal(s.observations.length, 0);
  assert.equal(s.tool_results.length, 0);
});

test("unstructured output falls back to SAY", async () => {
  // When the model doesn't follow the Thought/Action format at all, we
  // don't want the user staring at a silent chat. Treat the whole
  // response as a reply. This is the common case for conversational
  // small talk ("hi", "what can you do?") where the model skips the
  // scaffolding entirely.
  const actor = await prepareAgent();
  const result = await driveInference(actor, "I am a large language model and I cannot do that.");
  const inv = result.commands.find((c) => c.type === "actor.invoke");
  const tell = result.commands.find((c) => c.type === "agent.tell");
  assert.equal(inv, undefined);
  assert.ok(tell, "fallback SAY emitted");
  assert.match(tell.text, /large language model/);
});

test("empty output is silent (no phantom tell)", async () => {
  const actor = await prepareAgent();
  const result = await driveInference(actor, "");
  const tell = result.commands.find((c) => c.type === "agent.tell");
  assert.equal(tell, undefined, "empty LLM output doesn't fabricate a reply");
});
