import test from "node:test";
import assert from "node:assert/strict";
import { createCompileQueue } from "../../server/appview/compile_queue.js";

const DID = "did:plc:abc";
const DID_B = "did:plc:xyz";

function silent() {
  return { log() {}, warn() {}, error() {} };
}

test("enqueue collapses rapid calls for the same DID into one compile", async () => {
  let compiles = 0;
  const queue = createCompileQueue({
    compile: async () => { compiles++; },
    debounceMs: 30,
    logger: silent(),
  });

  queue.enqueue(DID);
  queue.enqueue(DID);
  queue.enqueue(DID);
  await queue.flush();
  assert.equal(compiles, 1, "three enqueue calls should collapse to one compile");
});

test("enqueue for different DIDs runs each once", async () => {
  const compiled = new Set();
  const queue = createCompileQueue({
    compile: async (did) => { compiled.add(did); },
    debounceMs: 30,
    logger: silent(),
  });

  queue.enqueue(DID);
  queue.enqueue(DID_B);
  await queue.flush();
  assert.deepEqual([...compiled].sort(), [DID, DID_B].sort());
});

test("runNow bypasses debounce and returns the compile result", async () => {
  const queue = createCompileQueue({
    compile: async (did) => ({ ok: true, did }),
    debounceMs: 1000,
    logger: silent(),
  });

  const result = await queue.runNow(DID);
  assert.deepEqual(result, { ok: true, did: DID });
});

test("compile errors are caught and logged, not thrown", async () => {
  const warnings = [];
  const queue = createCompileQueue({
    compile: async () => { throw new Error("boom"); },
    debounceMs: 10,
    logger: { log() {}, warn(...args) { warnings.push(args); }, error() {} },
  });

  queue.enqueue(DID);
  await queue.flush();
  assert.ok(warnings.length > 0, "failure should be logged");
});

test("pending() reports DIDs awaiting compile", async () => {
  const queue = createCompileQueue({
    compile: async () => {},
    debounceMs: 50,
    logger: silent(),
  });
  queue.enqueue(DID);
  queue.enqueue(DID_B);
  assert.deepEqual([...queue.pending()].sort(), [DID, DID_B].sort());
  await queue.flush();
  assert.equal(queue.pending().size, 0);
});

test("flush waits for in-flight compiles to settle", async () => {
  let finished = false;
  const queue = createCompileQueue({
    compile: async () => {
      await new Promise((r) => setTimeout(r, 20));
      finished = true;
    },
    debounceMs: 5,
    logger: silent(),
  });
  queue.enqueue(DID);
  await queue.flush();
  assert.equal(finished, true, "flush should await in-flight compiles");
});

test("re-enqueue during a running compile schedules a follow-up run", async () => {
  let compiles = 0;
  let queue;
  queue = createCompileQueue({
    compile: async () => {
      compiles++;
      if (compiles === 1) {
        // Re-enqueue while the first compile is running to trigger a re-run.
        queue.enqueue(DID);
      }
    },
    debounceMs: 5,
    logger: silent(),
  });

  queue.enqueue(DID);
  await queue.flush();
  assert.equal(compiles, 2, "should recompile once when queued mid-compile");
});
