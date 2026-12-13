// Debounced per-DID compile queue. Rapid edits collapse into a single
// compile; in-flight compiles get a follow-up run if new work arrives.
//
// Not a general-purpose job scheduler — keeps edgeBox's compile pipeline
// responsive to firehose bursts without drowning the server.

export function createCompileQueue({ compile, debounceMs = 200, logger = console } = {}) {
  if (typeof compile !== "function") {
    throw new Error("createCompileQueue: compile is required");
  }

  const timers = new Map();   // did -> setTimeout handle (debounce window)
  const running = new Map();  // did -> Promise<void> (in-flight compile)
  const pending = new Set();  // did currently scheduled or running
  const waiters = new Set();  // resolve() callbacks waiting on flush()

  const queue = {
    enqueue,
    runNow,
    pending: () => new Set(pending),
    flush,
  };

  // Wake every flush() waiter so it re-checks state. flush() loops until
  // pending and timers are both empty, so an early wake is harmless. Waking
  // only when pending was empty left flush() parked behind an unref'd
  // follow-up timer, which never fires once nothing else holds the loop open.
  function wakeWaiters() {
    for (const resolve of waiters) resolve();
    waiters.clear();
  }

  async function runOne(did) {
    // If there's already a compile running for this DID, chain onto it.
    if (running.has(did)) {
      // Mark "re-run after current finishes".
      const chained = running.get(did).then(() => doCompile(did)).finally(() => {
        if (running.get(did) === chained) running.delete(did);
      });
      running.set(did, chained);
      return chained;
    }
    const p = doCompile(did).finally(() => {
      // Only clear our own entry: a chained follow-up may have replaced it.
      if (running.get(did) === p) running.delete(did);
    });
    running.set(did, p);
    return p;
  }

  async function doCompile(did) {
    try {
      await compile(did);
    } catch (err) {
      logger.warn(`[compile-queue] ${did}: ${err?.message || err}`);
    } finally {
      // If another enqueue landed while we were compiling, a timer is
      // already scheduled — leave `pending` marking the DID as still owed
      // work so flush() keeps waiting.
      if (!timers.has(did)) {
        pending.delete(did);
      }
      wakeWaiters();
    }
  }

  function enqueue(did) {
    pending.add(did);
    if (timers.has(did)) clearTimeout(timers.get(did));
    const t = setTimeout(() => {
      timers.delete(did);
      runOne(did);
    }, debounceMs);
    // Prevent the timer from holding the event loop open in tests/CLIs.
    if (typeof t.unref === "function") t.unref();
    timers.set(did, t);
  }

  async function runNow(did) {
    // Cancel any scheduled debounce for this DID.
    if (timers.has(did)) {
      clearTimeout(timers.get(did));
      timers.delete(did);
    }
    pending.add(did);
    try {
      const result = await compile(did);
      return result;
    } finally {
      pending.delete(did);
      wakeWaiters();
    }
  }

  async function flush() {
    // Loop until both the pending set AND the timer map are empty. Follow-up
    // enqueues during a compile schedule new timers, which this loop drains.
    //
    // Snapshot-then-delete per entry — not timers.clear() — because runOne
    // synchronously starts a compile, which may call enqueue() and register
    // a fresh timer before our for-loop exits. A blanket clear would wipe
    // that follow-up.
    while (pending.size > 0 || timers.size > 0) {
      for (const [did, t] of [...timers.entries()]) {
        timers.delete(did);
        clearTimeout(t);
        runOne(did);
      }
      if (pending.size === 0) break;
      await new Promise((resolve) => waiters.add(resolve));
    }
  }

  return queue;
}
