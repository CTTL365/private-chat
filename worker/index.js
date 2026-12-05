const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Key",
  "Access-Control-Max-Age": "86400"
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const enc = new TextEncoder();
const FIREBASE_BUCKET = "our-private-space-589d7.firebasestorage.app";
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const FIREBASE_SCOPE = "https://www.googleapis.com/auth/devstorage.read_write";
let cachedFirebaseToken = null, firebaseTokenExpiresAt = 0, firebaseTokenRequest = null;
const hex = bytes => [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
const randomHex = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); };
async function sha256(value) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(value))); }
function base64Url(value) {
  const bytes = typeof value === "string" ? enc.encode(value) : new Uint8Array(value);
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function firebaseAccessToken(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) throw new Error("Firebase service account is not configured.");
  if (cachedFirebaseToken && firebaseTokenExpiresAt > Date.now() + 60000) return cachedFirebaseToken;
  if (!firebaseTokenRequest) {
    firebaseTokenRequest = (async () => {
      const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (!account.client_email || !account.private_key) throw new Error("Firebase service account is invalid.");
      const tokenUri = "https://oauth2.googleapis.com/token";
      const issuedAt = Math.floor(Date.now() / 1000);
      const unsigned = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." +
        base64Url(JSON.stringify({ iss: account.client_email, scope: FIREBASE_SCOPE, aud: tokenUri, iat: issuedAt, exp: issuedAt + 3600 }));
      const pem = account.private_key.replace(/\\n/g, "\n");
      const privateKey = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
      const binaryKey = atob(privateKey);
      const keyBytes = Uint8Array.from(binaryKey, character => character.charCodeAt(0));
      const signingKey = await crypto.subtle.importKey("pkcs8", keyBytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, enc.encode(unsigned));
      const assertion = unsigned + "." + base64Url(signature);
      const response = await fetch(tokenUri, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) throw new Error("Firebase token exchange failed: " + (data.error_description || response.status));
      cachedFirebaseToken = data.access_token;
      firebaseTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
      return cachedFirebaseToken;
    })();
  }
  try { return await firebaseTokenRequest; }
  finally { firebaseTokenRequest = null; }
}
async function readFileBody(request) {
  const reader = request.body && request.body.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_FILE_SIZE) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  const file = new Uint8Array(size);
  let offset = 0;
  chunks.forEach(chunk => { file.set(chunk, offset); offset += chunk.byteLength; });
  return file;
}
function storageObjectUrl(key, upload = false) {
  const base = upload
    ? "https://storage.googleapis.com/upload/storage/v1/b/" + encodeURIComponent(FIREBASE_BUCKET) + "/o"
    : "https://storage.googleapis.com/storage/v1/b/" + encodeURIComponent(FIREBASE_BUCKET) + "/o/" + encodeURIComponent(key);
  const url = new URL(base);
  if (upload) url.searchParams.set("uploadType", "media");
  if (!upload) url.searchParams.set("alt", "media");
  if (upload) url.searchParams.set("name", key);
  return url;
}
async function firebaseStorageRequest(env, url, options = {}) {
  const accessToken = await firebaseAccessToken(env);
  return fetch(url, { ...options, headers: { Authorization: "Bearer " + accessToken, ...(options.headers || {}) } });
}
async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 210000 }, key, 256));
}
function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function session(request, env) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\\s+/i, "");
  if (!token || token.length < 40) return null;
  const row = await env.DB.prepare("SELECT room_id, expires_at FROM sessions WHERE token_hash = ?").bind(await sha256(token)).first();
  if (!row || row.expires_at < Date.now()) return null;
  return row.room_id;
}
async function handle(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const url = new URL(request.url);
  if (url.pathname === "/api/health") return json({ ok: true, service: "private-chat", features: { attachments: true, storageConfigured: Boolean(env.FIREBASE_SERVICE_ACCOUNT_JSON) } });
  if (url.pathname === "/api/rooms" && request.method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, name FROM rooms ORDER BY created_at ASC").all();
    return json({ rooms: results || [] });
  }
  if (url.pathname === "/api/files" && request.method === "POST") {
    const roomId = await session(request, env);
    if (!roomId) return json({ error: "Your room session expired. Enter the password again." }, 401);
    if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return json({ error: "File storage is not configured yet." }, 503);
    const declaredSize = Number(request.headers.get("Content-Length") || 0);
    if (declaredSize > MAX_FILE_SIZE) return json({ error: "Choose a file smaller than 25 MB." }, 413);
    const name = String(url.searchParams.get("name") || "").trim().replace(/[\\/\u0000-\u001f\u007f]/g, "_").slice(0, 120);
    const type = String(request.headers.get("Content-Type") || "application/octet-stream").slice(0, 120);
    if (!name || !/^[\w.+-]+\/[\w.+-]+$/.test(type)) return json({ error: "Choose a valid file." }, 400);
    const file = await readFileBody(request);
    if (!file) return json({ error: "Choose a file smaller than 25 MB." }, 413);
    const key = "rooms/" + roomId + "/" + randomHex(16);
    const response = await firebaseStorageRequest(env, storageObjectUrl(key, true), {
      method: "POST",
      headers: { "Content-Type": type },
      body: file
    });
    if (!response.ok) {
      console.error("Firebase Storage upload failed", response.status, await response.text());
      return json({ error: "File upload failed. Check Firebase Storage configuration." }, 502);
    }
    return json({ key, name, type, size: file.byteLength }, 201);
  }
  if (url.pathname === "/api/files" && request.method === "GET") {
    const roomId = await session(request, env);
    if (!roomId) return json({ error: "Your room session expired. Enter the password again." }, 401);
    const key = String(url.searchParams.get("key") || "");
    const roomPrefix = "rooms/" + roomId + "/";
    if (!key.startsWith(roomPrefix) || !/^[a-f0-9]{32}$/.test(key.slice(roomPrefix.length))) return json({ error: "File not found." }, 404);
    const response = await firebaseStorageRequest(env, storageObjectUrl(key));
    if (!response.ok) {
      if (response.status === 404) return json({ error: "File not found." }, 404);
      console.error("Firebase Storage download failed", response.status, await response.text());
      return json({ error: "Could not load this file." }, 502);
    }
    return new Response(response.body, {
      headers: { ...cors, "Content-Type": response.headers.get("Content-Type") || "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
    });
  }
  if (url.pathname === "/api/login" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const roomId = String(body.roomId || "");
    const password = String(body.password || "");
    const sender = String(body.name || "Guest").trim().slice(0, 32) || "Guest";
    if (!roomId || password.length < 1 || password.length > 256) return json({ error: "Enter the room password." }, 400);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const attemptKey = await sha256(roomId + ":" + ip);
    const now = Date.now();
    const attempt = await env.DB.prepare("SELECT attempts, window_started FROM login_attempts WHERE attempt_key = ?").bind(attemptKey).first();
    if (attempt && now - attempt.window_started < 900000 && attempt.attempts >= 8) return json({ error: "Too many attempts. Try again in 15 minutes." }, 429);
    const room = await env.DB.prepare("SELECT id, salt, password_hash FROM rooms WHERE id = ?").bind(roomId).first();
    const candidate = room ? await passwordHash(password, room.salt) : await passwordHash(password, "not-a-real-room-salt");
    if (!room || !equal(candidate, room.password_hash)) {
      if (attempt && now - attempt.window_started < 900000) {
        await env.DB.prepare("UPDATE login_attempts SET attempts = attempts + 1 WHERE attempt_key = ?").bind(attemptKey).run();
      } else {
        await env.DB.prepare("INSERT OR REPLACE INTO login_attempts (attempt_key, attempts, window_started) VALUES (?, 1, ?)").bind(attemptKey, now).run();
      }
      return json({ error: "That password didn't match. Try again." }, 401);
    }
    await env.DB.prepare("DELETE FROM login_attempts WHERE attempt_key = ?").bind(attemptKey).run();
    const token = randomHex(32);
    const expires = now + 7 * 24 * 60 * 60 * 1000;
    await env.DB.prepare("INSERT INTO sessions (token_hash, room_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), roomId, expires, now).run();
    return json({ token, roomId, name: sender, expiresAt: expires });
  }
  if (url.pathname === "/api/messages" && request.method === "GET") {
    const roomId = await session(request, env);
    if (!roomId) return json({ error: "Your room session expired. Enter the password again." }, 401);
    const after = Math.max(0, Number(url.searchParams.get("after") || 0));
    const { results } = await env.DB.prepare("SELECT id, sender, content, created_at AS createdAt FROM messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT 200").bind(roomId, after).all();
    return json({ messages: results || [] });
  }
  if (url.pathname === "/api/messages" && request.method === "POST") {
    const roomId = await session(request, env);
    if (!roomId) return json({ error: "Your room session expired. Enter the password again." }, 401);
    const body = await request.json().catch(() => ({}));
    const content = String(body.content || "").trim();
    const sender = String(body.sender || "Guest").trim().slice(0, 32) || "Guest";
    if (content.length > 4000) return json({ error: "Messages must be at most 4000 characters." }, 400);
    let attachment = body.attachment;
    let storedContent = content;
    if (attachment) {
      if (typeof attachment !== "object") return json({ error: "Invalid attachment." }, 400);
      const name = String(attachment.name || "").trim().slice(0, 120);
      const type = String(attachment.type || "application/octet-stream").slice(0, 120);
      const size = Number(attachment.size);
      if (!name || !Number.isInteger(size) || size < 0 || size > MAX_FILE_SIZE) return json({ error: "Choose a valid file smaller than 25 MB." }, 400);
      if (attachment.key) {
        const key = String(attachment.key);
        const prefix = "rooms/" + roomId + "/";
        if (!key.startsWith(prefix) || !/^[a-f0-9]{32}$/.test(key.slice(prefix.length))) return json({ error: "Invalid attachment reference." }, 400);
        storedContent = "[[velochat-file:" + JSON.stringify({ name: encodeURIComponent(name), type, size, key }) + "]]" + content;
      } else {
        const dataUrl = String(attachment.dataUrl || "");
        const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl);
        if (size > 750 * 1024 || !match || dataUrl.length > 1024 * 1024 || match[1] !== type) return json({ error: "Choose a valid file smaller than 750 KB." }, 400);
        let actualSize;
        try { actualSize = atob(match[2]).length; } catch (_) { return json({ error: "Invalid attachment data." }, 400); }
        if (actualSize !== size) return json({ error: "Invalid attachment size." }, 400);
        storedContent = "[[velochat-file:" + JSON.stringify({ name: encodeURIComponent(name), type, size, dataUrl }) + "]]" + content;
      }
    }
    if (!storedContent) return json({ error: "Write a message or attach a file." }, 400);
    const result = await env.DB.prepare("INSERT INTO messages (room_id, sender, content, created_at) VALUES (?, ?, ?, ?)").bind(roomId, sender, storedContent, Date.now()).run();
    return json({ id: result.meta.last_row_id, ok: true }, 201);
  }
  if (url.pathname === "/api/setup" && request.method === "POST") {
    const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM rooms").first();
    if (count && count.total > 0) return json({ error: "Initial setup is already complete. Use the admin key to add rooms." }, 409);
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || "").trim().slice(0, 60);
    const password = String(body.password || "");
    if (!name || password.length < 8 || password.length > 256) return json({ error: "Room name is required; use a password of at least 8 characters." }, 400);
    const id = randomHex(12), salt = randomHex(16), hash = await passwordHash(password, salt);
    const inserted = await env.DB.prepare("INSERT OR IGNORE INTO rooms (id, name, salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, name, salt, hash, Date.now()).run();
    if (!inserted.meta.changes) return json({ error: "Initial setup was already completed." }, 409);
    return json({ room: { id, name } }, 201);
  }
  if (url.pathname === "/api/admin/rooms" && request.method === "POST") {
    if (!env.ADMIN_KEY || !equal(request.headers.get("X-Admin-Key") || "", env.ADMIN_KEY)) return json({ error: "Admin key required." }, 403);
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || "").trim().slice(0, 60);
    const password = String(body.password || "");
    if (!name || password.length < 8 || password.length > 256) return json({ error: "Room name is required; use a password of at least 8 characters." }, 400);
    const id = randomHex(12), salt = randomHex(16), hash = await passwordHash(password, salt);
    await env.DB.prepare("INSERT INTO rooms (id, name, salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, name, salt, hash, Date.now()).run();
    return json({ room: { id, name } }, 201);
  }
  return json({ error: "Not found." }, 404);
}
export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) { console.error("Private chat API error", error); return json({ error: "Server error. Please try again." }, 500); }
  }
};
