/**
 * Signaling server for WebRTC peer connections.
 * Uses SSE (Server-Sent Events) for server→client push and POST for client→server.
 * Zero dependencies — uses standard Node.js HTTP.
 *
 * Room model: each room is a string ID with a set of connected peers.
 * When a peer sends a signal, it's broadcast to all other peers in the room via SSE.
 */

// rooms: Map<roomId, Map<username, { res: ServerResponse }>>
const rooms = new Map();

/**
 * Add a peer to a room and start SSE stream.
 * @param {string} roomId
 * @param {string} username
 * @param {import('http').ServerResponse} res - SSE response to keep open
 */
export function joinRoom(roomId, username, res) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, new Map());
  }
  const room = rooms.get(roomId);

  // If user already in room, close old connection
  if (room.has(username)) {
    try { room.get(username).res.end(); } catch {}
  }

  room.set(username, { res });

  // Notify other peers
  broadcast(roomId, username, {
    type: "peer.joined",
    from: username,
    peers: [...room.keys()],
  });
}

/**
 * Remove a peer from a room.
 */
export function leaveRoom(roomId, username) {
  const room = rooms.get(roomId);
  if (!room) return;

  const peer = room.get(username);
  if (peer) {
    try { peer.res.end(); } catch {}
    room.delete(username);
  }

  // Notify remaining peers
  broadcast(roomId, username, {
    type: "peer.left",
    from: username,
    peers: [...room.keys()],
  });

  // Clean up empty rooms
  if (room.size === 0) {
    rooms.delete(roomId);
  }
}

/**
 * Send a message to all peers in a room except the sender.
 */
export function broadcast(roomId, fromUsername, message) {
  const room = rooms.get(roomId);
  if (!room) return;

  const data = JSON.stringify({ ...message, from: fromUsername });

  for (const [username, peer] of room) {
    if (username === fromUsername) continue;
    try {
      peer.res.write(`data: ${data}\n\n`);
    } catch {
      // Connection dropped — clean up
      room.delete(username);
    }
  }
}

/**
 * Send a message to a specific peer in a room.
 */
export function sendTo(roomId, fromUsername, toUsername, message) {
  const room = rooms.get(roomId);
  if (!room) return;

  const peer = room.get(toUsername);
  if (!peer) return;

  const data = JSON.stringify({ ...message, from: fromUsername });
  try {
    peer.res.write(`data: ${data}\n\n`);
  } catch {
    room.delete(toUsername);
  }
}

/**
 * Get the list of peers in a room.
 */
export function getRoomPeers(roomId) {
  const room = rooms.get(roomId);
  return room ? [...room.keys()] : [];
}
