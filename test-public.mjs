import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const publicUrl = (
  process.env.PUBLIC_CHAT_URL ||
  (await readFile(path.join(rootDir, ".state", "tunnel-url"), "utf8")).trim()
).replace(/\/+$/, "");
const accessKeyPath = path.resolve(
  process.env.CHAT_ACCESS_KEY_FILE || path.join(rootDir, ".state", "chat.key")
);
const accessKey = (await readFile(accessKeyPath, "utf8")).trim();
const deviceId = randomBytes(32).toString("hex");
const otherDeviceId = randomBytes(32).toString("hex");

async function request(route, options = {}) {
  const headers = new Headers(options.headers || {});
  const response = await fetch(`${publicUrl}${route}`, { ...options, headers, cache: "no-store" });
  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // HTML and plain-text responses are expected for some routes.
  }
  return { response, body };
}

function sessionCookie(response) {
  const value = response.headers.get("set-cookie") || "";
  const match = value.match(/^gemma_chat_session=([a-f0-9]{64})(?:;|$)/);
  assert.ok(match, "Public session response did not contain a valid device cookie");
  assert.match(value, /; HttpOnly(?:;|$)/i);
  assert.match(value, /; SameSite=Strict(?:;|$)/i);
  assert.match(value, /; Secure(?:;|$)/i);
  return `gemma_chat_session=${match[1]}`;
}

function sessionHeaders(cookie, currentDeviceId = deviceId, extra = {}) {
  return { ...extra, "X-Chat-Device": currentDeviceId, Cookie: cookie };
}

let page = null;
for (let attempt = 0; attempt < 30; attempt += 1) {
  try {
    page = await request("/");
    if (page.response.ok) break;
  } catch {
    // A new Quick Tunnel can need a few seconds of DNS warm-up.
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

assert.ok(page?.response.ok, "The public Cloudflare page did not become reachable");
assert.match(page.body, /Gemma Chat/);
assert.ok(page.response.headers.get("cf-ray"), "Response did not pass through Cloudflare");

const privateOllamaRoute = await request("/api/tags");
assert.equal(privateOllamaRoute.response.status, 404);

const unauthorized = await request("/api/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Chat-Device": deviceId },
  body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
});
assert.equal(unauthorized.response.status, 401);

const createdSession = await request("/api/session", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Chat-Device": deviceId,
    "X-Chat-Key": accessKey
  },
  body: "{}"
});
assert.equal(createdSession.response.status, 201);
const cookie = sessionCookie(createdSession.response);

const health = await request("/api/health", { headers: sessionHeaders(cookie) });
assert.equal(health.response.status, 200);
assert.equal(health.body.authorized, true);
assert.equal(health.body.modelReady, true);

const otherDeviceHealth = await request("/api/health", {
  headers: sessionHeaders(cookie, otherDeviceId)
});
assert.equal(otherDeviceHealth.body.authorized, false);

const accepted = await request("/api/chat", {
  method: "POST",
  headers: sessionHeaders(cookie, deviceId, { "Content-Type": "application/json" }),
  body: JSON.stringify({
    messages: [
      {
        role: "user",
        content: "Reply with exactly CLOUDFLARE-GEMMA-READY and no other words."
      }
    ]
  })
});
assert.equal(accepted.response.status, 202);

let completed = null;
for (let attempt = 0; attempt < 150; attempt += 1) {
  const job = await request(`/api/chat/${accepted.body.id}`, {
    headers: sessionHeaders(cookie)
  });
  assert.equal(job.response.status, 200);
  if (job.body.status === "done" || job.body.status === "error") {
    completed = job.body;
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 900));
}

assert.ok(completed, "The public Gemma job did not finish before the deadline");
assert.equal(completed.status, "done", completed.error || "Public Gemma job failed");
assert.match(completed.answer, /CLOUDFLARE-GEMMA-READY/i);

console.log(`Public Cloudflare chat test passed: ${publicUrl}`);
