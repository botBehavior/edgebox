// Jetstream firehose consumer. Subscribes to com.atproto.sync.subscribeRepos
// via Jetstream (JSON-serialized, no MST verification), dispatches events to
// registered handlers keyed by collection NSID.
//
// Phase 13A: stub that connects and logs. Indexer wiring arrives in 13C+.

const DEFAULT_ENDPOINT = 'wss://jetstream2.us-east.bsky.network/subscribe';

// A Jetstream client with pluggable handlers.
export class JetstreamClient {
  constructor({ endpoint = DEFAULT_ENDPOINT, wantedCollections = [], logger = console } = {}) {
    this.endpoint = endpoint;
    this.wantedCollections = wantedCollections;
    this.logger = logger;
    this.handlers = new Map(); // nsid -> Set<handler>
    this.identityHandlers = new Set();
    this.ws = null;
    this.cursor = null;
    this.reconnectDelay = 1000;
    this.stopped = false;
  }

  // Register a handler for a specific collection NSID.
  // handler({ did, collection, rkey, operation, record, time })
  on(collection, handler) {
    if (!this.handlers.has(collection)) this.handlers.set(collection, new Set());
    this.handlers.get(collection).add(handler);
    return () => this.handlers.get(collection)?.delete(handler);
  }

  // Register a handler for identity events (handle/DID doc changes).
  onIdentity(handler) {
    this.identityHandlers.add(handler);
    return () => this.identityHandlers.delete(handler);
  }

  async start() {
    this.stopped = false;
    await this._connect();
  }

  stop() {
    this.stopped = true;
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }

  async _connect() {
    if (this.stopped) return;
    const url = new URL(this.endpoint);
    for (const c of this.wantedCollections) url.searchParams.append('wantedCollections', c);
    if (this.cursor) url.searchParams.set('cursor', String(this.cursor));

    this.logger.log(`[jetstream] connecting to ${url}`);

    // Node 22 has a built-in WebSocket global; older runtimes need 'ws' package.
    // We intentionally avoid adding 'ws' as a dependency — require Node 22+ for this feature.
    if (typeof WebSocket === 'undefined') {
      this.logger.warn('[jetstream] WebSocket not available in this Node version; Jetstream disabled');
      return;
    }

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.logger.log('[jetstream] connected');
      this.reconnectDelay = 1000;
    });

    ws.addEventListener('message', (event) => {
      try {
        this._dispatch(JSON.parse(event.data));
      } catch (err) {
        this.logger.warn('[jetstream] bad message', err);
      }
    });

    ws.addEventListener('close', () => {
      this.ws = null;
      if (this.stopped) return;
      const delay = Math.min(30000, this.reconnectDelay);
      this.reconnectDelay = Math.min(30000, this.reconnectDelay * 2);
      this.logger.warn(`[jetstream] disconnected; reconnecting in ${delay}ms`);
      setTimeout(() => this._connect(), delay);
    });

    ws.addEventListener('error', (err) => {
      this.logger.warn('[jetstream] error', err?.message || err);
    });
  }

  // Dispatches an event to registered handlers. Returns a Promise that
  // resolves once all handler promises have settled — callers may either
  // ignore it (production: WebSocket onmessage) or await it (tests).
  _dispatch(event) {
    if (!event || typeof event !== 'object') return Promise.resolve();
    if (event.time_us) this.cursor = event.time_us;

    if (event.kind === 'identity') {
      const pending = [];
      for (const h of this.identityHandlers) {
        try { pending.push(Promise.resolve(h(event.identity))); }
        catch (err) { this.logger.warn('[jetstream] identity handler', err); }
      }
      return Promise.allSettled(pending);
    }

    if (event.kind !== 'commit' || !event.commit) return Promise.resolve();
    const { commit } = event;
    const collection = commit.collection;
    const handlers = this.handlers.get(collection);
    if (!handlers || handlers.size === 0) return Promise.resolve();

    const evt = {
      did: event.did,
      collection,
      rkey: commit.rkey,
      operation: commit.operation, // 'create' | 'update' | 'delete'
      record: commit.record || null,
      cid: commit.cid || null,
      time: event.time_us,
    };
    const pending = [];
    for (const h of handlers) {
      try { pending.push(Promise.resolve(h(evt))); }
      catch (err) { this.logger.warn('[jetstream] handler', err); }
    }
    return Promise.allSettled(pending);
  }
}

// Collections the linkBox AppView cares about. Used by the indexer.
export const LINKBOX_COLLECTIONS = [
  'com.linkbox.profile',
  'com.linkbox.box.layout',
  'com.linkbox.actor.manifest',
  'com.linkbox.actor.publication',
  'com.linkbox.matter.post',
  'com.linkbox.matter.track',
  'com.linkbox.matter.image',
  'com.linkbox.matter.game',
  'com.linkbox.graph.follow',
  'com.linkbox.agent.permissionSet',
  'app.bsky.actor.profile',
  'app.bsky.graph.follow',
];
