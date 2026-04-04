/**
 * Simple cookie-based session auth. In-memory sessions, SHA-256 passwords.
 * This is MVP auth for local dev — refined later.
 */

import { createHash, randomUUID } from "node:crypto";

const sessions = new Map();

export function hashPassword(password) {
  return createHash("sha256").update(password).digest("hex");
}

export function createSession(username) {
  const id = randomUUID();
  sessions.set(id, { username });
  return id;
}

export function destroySession(sessionId) {
  sessions.delete(sessionId);
}

export function getSession(req) {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  const entry = cookie.split("; ").find((c) => c.startsWith("session="));
  if (!entry) return null;
  const id = entry.slice(8);
  return sessions.get(id) || null;
}

export function setSessionCookie(res, sessionId, req) {
  const proto = req && req.headers["x-forwarded-proto"];
  const secure = proto === "https" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `session=${sessionId}; HttpOnly; Path=/; SameSite=Lax${secure}`);
}

export function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", "session=; HttpOnly; Path=/; Max-Age=0");
}
