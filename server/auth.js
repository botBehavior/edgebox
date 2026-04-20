// File-backed DID-keyed sessions. A session is the platform's record of a
// successful atproto auth — it carries the user's DID, handle, PDS endpoint,
// and the tokens needed to act on their PDS. Phase 13G replaces the bearer
// token model with full OAuth+DPoP; the session shape grows at that point.

import { randomUUID } from "node:crypto";
import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

// Resolved lazily so tests can override via DATA_DIR.
function sessionsDir() {
  const data = process.env.DATA_DIR || join(ROOT_DIR, "data");
  return join(data, "appview", "sessions");
}

async function ensureDir() {
  const dir = sessionsDir();
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
}

function sessionPath(id) {
  return join(sessionsDir(), `${id}.json`);
}

// Creates a session from atproto auth data. Returns the opaque session id
// that is placed in the HttpOnly cookie.
//
// Fields persisted:
//   did          — the user's DID (stable identity)
//   handle       — current handle (may change; DID is the authority)
//   pdsUrl       — the user's PDS service endpoint
//   accessJwt    — short-lived bearer token for writes against the PDS
//   refreshJwt   — long-lived refresh token
//   displayName  — cached Bluesky profile displayName (optional)
export async function createSession(data) {
  await ensureDir();
  const id = randomUUID();
  const session = {
    sessionId: id,
    createdAt: new Date().toISOString(),
    did: data.did,
    handle: data.handle,
    pdsUrl: data.pdsUrl,
    accessJwt: data.accessJwt,
    refreshJwt: data.refreshJwt,
    displayName: data.displayName || null,
  };
  await writeFile(sessionPath(id), JSON.stringify(session, null, 2));
  return id;
}

export async function destroySession(sessionId) {
  if (!sessionId) return;
  try {
    await unlink(sessionPath(sessionId));
  } catch {
    // already gone
  }
}

// Overwrite a session file with fresh data. Used after a PDS token refresh
// so the next request picks up the new accessJwt/refreshJwt.
export async function updateSession(sessionId, data) {
  if (!sessionId) return;
  await ensureDir();
  const updated = { ...data, sessionId, updatedAt: new Date().toISOString() };
  await writeFile(sessionPath(sessionId), JSON.stringify(updated, null, 2));
}

export async function getSession(req) {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  const entry = cookie.split("; ").find((c) => c.startsWith("session="));
  if (!entry) return null;
  const id = entry.slice(8);
  if (!id) return null;
  try {
    const raw = await readFile(sessionPath(id), "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function setSessionCookie(res, sessionId, req) {
  const proto = req && req.headers["x-forwarded-proto"];
  const secure = proto === "https" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `session=${sessionId}; HttpOnly; Path=/; SameSite=Lax${secure}`,
  );
}

export function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", "session=; HttpOnly; Path=/; Max-Age=0");
}

// Destroys whichever session id is in the request's cookie.
export async function destroyRequestSession(req) {
  const cookie = req.headers.cookie || "";
  const entry = cookie.split("; ").find((c) => c.startsWith("session="));
  if (entry) await destroySession(entry.slice(8));
}
