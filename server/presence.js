/**
 * Presence tracking module.
 * Tracks online users and their installed actors via SSE.
 * Provides a live, ephemeral catalog aggregated from all online users.
 */

// Map<username, { actors: [{id, name, description, tags, size, author, class, emits, consumes, autonomy, requires, renderMode}], lastSeen: number, sseRes: response|null, grace: boolean }>
const online = new Map();

const GRACE_PERIOD_MS = 5000; // 5 seconds
const SWEEP_INTERVAL_MS = 5000; // check every 5s
const KEEPALIVE_INTERVAL_MS = 30000; // SSE keepalive every 30s

/**
 * Announce a user's presence with their actor catalog.
 * Opens an SSE connection for catalog updates and seed requests.
 */
export function announcePresence(username, actors, res) {
  const existing = online.get(username);
  // If reconnecting (grace period), cancel the grace
  if (existing && existing.grace) {
    existing.grace = false;
  }
  // Close previous SSE if still open
  if (existing && existing.sseRes && existing.sseRes !== res) {
    try { existing.sseRes.end(); } catch {}
  }

  const prevActorIds = existing ? existing.actors.map((a) => a.id).sort().join(",") : "";
  const newActorIds = (actors || []).map((a) => a.id).sort().join(",");
  const wasGrace = existing && existing.grace;

  online.set(username, {
    actors: actors || [],
    lastSeen: Date.now(),
    sseRes: res,
    grace: false,
  });

  // Only broadcast if this is a new user, returning from grace, or actor list changed
  if (!existing || wasGrace || prevActorIds !== newActorIds) {
    broadcastCatalogUpdate();
  }
}

/**
 * Start grace period for a user (SSE disconnected, may reconnect).
 */
export function startGracePeriod(username) {
  const entry = online.get(username);
  if (!entry) return;
  entry.grace = true;
  entry.lastSeen = Date.now();
  entry.sseRes = null;
}

/**
 * Immediately remove a user from presence.
 */
export function removePresence(username) {
  online.delete(username);
  broadcastCatalogUpdate();
}

/**
 * Get aggregated catalog from all online users.
 * Deduplicates actors by id, counts seeders.
 */
export function getOnlineCatalog() {
  const actorMap = new Map(); // actorId -> { ...meta, seeders, seederList }

  for (const [username, entry] of online) {
    if (entry.grace) continue; // don't show users in grace period
    for (const actor of entry.actors) {
      const key = actor.id;
      if (actorMap.has(key)) {
        const existing = actorMap.get(key);
        existing.seeders++;
        existing.seederList.push(username);
      } else {
        actorMap.set(key, {
          id: actor.id,
          name: actor.name || actor.id,
          description: actor.description || "",
          tags: actor.tags || [],
          size: actor.size || 0,
          author: actor.author || username,
          class: actor.class || "actor",
          emits: actor.emits || [],
          consumes: actor.consumes || [],
          autonomy: actor.autonomy || {},
          requires: actor.requires || {},
          renderMode: actor.renderMode || "standard",
          seeders: 1,
          seederList: [username],
        });
      }
    }
  }

  return Array.from(actorMap.values());
}

/**
 * Send a message to a specific online user via their SSE connection.
 */
export function sendToUser(username, message) {
  const entry = online.get(username);
  if (!entry || !entry.sseRes) return false;
  try {
    entry.sseRes.write(`data: ${JSON.stringify(message)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Broadcast catalog update to all connected SSE clients.
 */
export function broadcastCatalogUpdate() {
  const catalog = getOnlineCatalog();
  const msg = JSON.stringify({ type: "catalog.update", catalog });
  for (const [, entry] of online) {
    if (entry.sseRes && !entry.grace) {
      try { entry.sseRes.write(`data: ${msg}\n\n`); } catch {}
    }
  }
}

/**
 * Get list of online usernames.
 */
export function getOnlineUsers() {
  return Array.from(online.keys()).filter((u) => {
    const e = online.get(u);
    return e && !e.grace;
  });
}

/**
 * Check if a user is online (not in grace period).
 */
export function isOnline(username) {
  const entry = online.get(username);
  return entry && !entry.grace;
}

// --- Periodic sweep: remove users past grace period ---
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const [username, entry] of online) {
    if (entry.grace && now - entry.lastSeen > GRACE_PERIOD_MS) {
      online.delete(username);
      changed = true;
    }
  }
  if (changed) broadcastCatalogUpdate();
}, SWEEP_INTERVAL_MS);

// --- Keepalive: prevent SSE timeout ---
setInterval(() => {
  for (const [, entry] of online) {
    if (entry.sseRes && !entry.grace) {
      try { entry.sseRes.write(`data: ${JSON.stringify({ type: "keepalive" })}\n\n`); } catch {}
    }
  }
}, KEEPALIVE_INTERVAL_MS);
