const SESSION_COOKIE = "__Host-velochat_session";
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const encoder = new TextEncoder();

function isConfigured(env) {
  return Boolean(env.SITE_PASSWORD && env.SITE_SESSION_SECRET && env.SITE_SESSION_SECRET.length >= 32);
}

function response(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      ...headers
    }
  });
}

function loginPage(message = "") {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#101827">
  <title>Unlock VeloChat</title>
  <style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 70% 0%,#1a2544 0,#0b1120 55%);color:#edf3ff;font:16px system-ui,sans-serif}
    main{width:min(390px,100%);padding:32px;border:1px solid #ffffff20;border-radius:20px;background:#111a2bf2;box-shadow:0 28px 90px #0006}
    h1{margin:0;font-size:24px}p{color:#8998b1;line-height:1.55}.error{min-height:1.4em;color:#ff9caa;font-size:13px}
    label{display:block;margin:20px 0 8px;color:#aab7cc;font-size:13px;font-weight:600}
    input{width:100%;padding:13px;border:1px solid #ffffff22;border-radius:10px;outline:none;background:#0b1120;color:#edf3ff;font:inherit}
    input:focus{border-color:#8b7cff}button{width:100%;margin-top:16px;padding:13px;border:0;border-radius:10px;background:linear-gradient(135deg,#8c7dff,#695bdc);color:#fff;font:700 14px system-ui,sans-serif;cursor:pointer}
  </style>
</head>
<body>
  <main>
    <h1>VeloChat</h1>
    <p>This private website requires a password to continue.</p>
    <form method="post" action="/__site_login">
      <label for="password">Website password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Unlock website</button>
      <p class="error" role="alert">${message}</p>
    </form>
  </main>
</body>
</html>`;
}

function constantTimeEqual(left, right) {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    difference |= (a[index] || 0) ^ (b[index] || 0);
  }
  return difference === 0;
}

async function signSession(secret, expiresAt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode("velochat-site-session:" + expiresAt)));
  let binary = "";
  signature.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function readCookie(request, name) {
  const cookies = request.headers.get("Cookie") || "";
  const value = cookies.split(";").map(item => item.trim()).find(item => item.startsWith(name + "="));
  if (!value) return null;
  try { return decodeURIComponent(value.slice(name.length + 1)); } catch (_) { return null; }
}

async function readFormBody(request) {
  const reader = request.body && request.body.getReader();
  if (!reader) return "";
  const chunks = [];
  let length = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    length += part.value.byteLength;
    if (length > 8192) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  chunks.forEach(chunk => { body.set(chunk, offset); offset += chunk.byteLength; });
  return new TextDecoder().decode(body);
}

async function hasValidSession(request, secret) {
  const value = readCookie(request, SESSION_COOKIE);
  if (!value) return false;
  const separator = value.indexOf(".");
  if (separator < 1) return false;
  const expiresAt = value.slice(0, separator);
  if (!/^\d+$/.test(expiresAt)) return false;
  const expires = Number(expiresAt);
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + SESSION_SECONDS) return false;
  return constantTimeEqual(value.slice(separator + 1), await signSession(secret, expiresAt));
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  if (url.pathname === "/__site_login") {
    if (request.method === "GET") return response(loginPage());
    if (request.method !== "POST") return response("Method not allowed.", 405, { Allow: "GET, POST", "Content-Type": "text/plain; charset=utf-8" });
    if (!isConfigured(env)) {
      return response(loginPage("Website password protection is not configured. Contact the site administrator."), 503);
    }
    const contentType = request.headers.get("Content-Type") || "";
    if (contentType.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") {
      return response(loginPage("Invalid sign-in request."), 415);
    }
    const body = await readFormBody(request);
    if (body === null) return response(loginPage("The submitted form is too large."), 413);
    const form = new URLSearchParams(body);
    if (!constantTimeEqual(form.get("password") || "", env.SITE_PASSWORD)) {
      return response(loginPage("That password didn’t match. Try again."), 401);
    }
    const expiresAt = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
    const signature = await signSession(env.SITE_SESSION_SECRET, expiresAt);
    return new Response(null, {
      status: 303,
      headers: {
        "Location": "/",
        "Cache-Control": "no-store",
        "Set-Cookie": `${SESSION_COOKIE}=${expiresAt}.${signature}; Path=/; Secure; HttpOnly; SameSite=Strict`
      }
    });
  }

  if (!isConfigured(env)) {
    return response("Website password protection is not configured. Contact the site administrator.", 503);
  }
  if (!await hasValidSession(request, env.SITE_SESSION_SECRET)) return response(loginPage(), 401);
  return context.next();
}
