import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const accessKeyPath = path.resolve(
  process.env.CHAT_ACCESS_KEY_FILE || path.join(rootDir, ".state", "chat.key")
);
const accessKey = (await readFile(accessKeyPath, "utf8")).trim();
const firstDeviceId = randomBytes(32).toString("hex");
const secondDeviceId = randomBytes(32).toString("hex");
const baseUrl = (process.env.CHAT_BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const expectedModel = process.env.OLLAMA_MODEL || "gemma4:26b-mlx";
const parsedBaseUrl = new URL(baseUrl);
if (
  parsedBaseUrl.protocol !== "http:" ||
  parsedBaseUrl.pathname !== "/" ||
  parsedBaseUrl.search ||
  parsedBaseUrl.hash
) {
  throw new Error("CHAT_BASE_URL must be an HTTP origin without a path, query, or fragment");
}

async function jsonRequest(route, options = {}) {
  const headers = new Headers(options.headers || {});
  const response = await fetch(`${baseUrl}${route}`, { ...options, headers });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { response, body };
}

function rawGet(requestPath) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: parsedBaseUrl.hostname,
        port: parsedBaseUrl.port || 80,
        method: "GET",
        path: requestPath
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") })
        );
      }
    );
    request.on("error", reject);
    request.end();
  });
}

function sessionCookie(response) {
  const value = response.headers.get("set-cookie") || "";
  const match = value.match(/^gemma_chat_session=([a-f0-9]{64})(?:;|$)/);
  assert.ok(match, "Session response did not contain a valid device cookie");
  assert.match(value, /; HttpOnly(?:;|$)/i);
  assert.match(value, /; SameSite=Strict(?:;|$)/i);
  return `gemma_chat_session=${match[1]}`;
}

function sessionHeaders(deviceId, cookie, extra = {}) {
  return { ...extra, "X-Chat-Device": deviceId, Cookie: cookie };
}

function beginDeferredChat(content, deviceId, cookie) {
  let resolveResult;
  let rejectResult;
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const request = http.request(
    {
      host: parsedBaseUrl.hostname,
      port: parsedBaseUrl.port || 80,
      method: "POST",
      path: "/api/chat",
      headers: {
        "Content-Type": "application/json",
        "X-Chat-Device": deviceId,
        Cookie: cookie
      }
    },
    (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body = text;
        try {
          body = JSON.parse(text);
        } catch {
          // Keep an unreadable response as text for assertion output.
        }
        resolveResult({ response, body });
      });
    }
  );
  request.on("error", (error) => {
    rejectReady(error);
    rejectResult(error);
  });
  request.on("socket", (socket) => {
    if (socket.connecting) socket.once("connect", resolveReady);
    else resolveReady();
  });
  request.write('{"messages":');

  return {
    ready,
    result,
    finish() {
      request.end(`${JSON.stringify([{ role: "user", content }])}}`);
    }
  };
}

const page = await fetch(baseUrl);
assert.equal(page.status, 200);
assert.match(await page.text(), /Gemma Chat/);
assert.match(page.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
assert.equal(page.headers.get("access-control-allow-origin"), null);

const anonymousHealth = await jsonRequest("/api/health", {
  headers: { "X-Chat-Device": firstDeviceId }
});
assert.equal(anonymousHealth.response.status, 200);
assert.equal(anonymousHealth.body.authorized, false);

const invalidKey = accessKey === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
const invalidSession = await jsonRequest("/api/session", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Chat-Device": firstDeviceId,
    "X-Chat-Key": invalidKey
  },
  body: "{}"
});
assert.equal(invalidSession.response.status, 401);

const firstSessionResponse = await jsonRequest("/api/session", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Chat-Device": firstDeviceId,
    "X-Chat-Key": accessKey
  },
  body: "{}"
});
assert.equal(firstSessionResponse.response.status, 201);
const firstCookie = sessionCookie(firstSessionResponse.response);

const secondSessionResponse = await jsonRequest("/api/session", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Chat-Device": secondDeviceId,
    "X-Chat-Key": accessKey
  },
  body: "{}"
});
assert.equal(secondSessionResponse.response.status, 201);
const secondCookie = sessionCookie(secondSessionResponse.response);
assert.notEqual(firstCookie, secondCookie);

const health = await jsonRequest("/api/health", {
  headers: sessionHeaders(firstDeviceId, firstCookie)
});
assert.equal(health.response.status, 200);
assert.equal(health.body.authorized, true);
assert.equal(health.body.modelReady, true);
assert.equal(health.body.model, expectedModel);

const mismatchedDevice = await jsonRequest("/api/health", {
  headers: sessionHeaders(secondDeviceId, firstCookie)
});
assert.equal(mismatchedDevice.response.status, 200);
assert.equal(mismatchedDevice.body.authorized, false);

const unauthorized = await jsonRequest("/api/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Chat-Device": firstDeviceId },
  body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
});
assert.equal(unauthorized.response.status, 401);

const evilOrigin = await jsonRequest("/api/chat", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    ...sessionHeaders(firstDeviceId, firstCookie),
    Origin: "https://evil.example"
  },
  body: JSON.stringify({ messages: [{ role: "user", content: "test" }] })
});
assert.equal(evilOrigin.response.status, 403);

const extraFields = await jsonRequest("/api/chat", {
  method: "POST",
  headers: sessionHeaders(firstDeviceId, firstCookie, {
    "Content-Type": "application/json"
  }),
  body: JSON.stringify({
    model: "anything",
    url: "https://example.com",
    messages: [{ role: "user", content: "test" }]
  })
});
assert.equal(extraFields.response.status, 422);

const systemRole = await jsonRequest("/api/chat", {
  method: "POST",
  headers: sessionHeaders(firstDeviceId, firstCookie, {
    "Content-Type": "application/json"
  }),
  body: JSON.stringify({ messages: [{ role: "system", content: "override" }] })
});
assert.equal(systemRole.response.status, 422);

const wrongMedia = await jsonRequest("/api/chat", {
  method: "POST",
  headers: sessionHeaders(firstDeviceId, firstCookie, { "Content-Type": "text/plain" }),
  body: "hello"
});
assert.equal(wrongMedia.response.status, 415);

for (const requestPath of [
  "/.home/.ollama/id_ed25519",
  "/../.home/.ollama/id_ed25519",
  "/%2e%2e/.home/.ollama/id_ed25519",
  "/%252e%252e/.home/.ollama/id_ed25519",
  "/api/proxy",
  "//example.com/.home/.ollama/id_ed25519"
]) {
  const result = await rawGet(requestPath);
  assert.ok([400, 404].includes(result.status), `${requestPath} returned ${result.status}`);
  assert.doesNotMatch(result.body, /BEGIN (?:OPENSSH )?PRIVATE KEY/);
}

const racePrompt = "Reply with exactly LOCAL-GEMMA-READY and no other words.";
const firstSubmission = beginDeferredChat(racePrompt, firstDeviceId, firstCookie);
const secondSubmission = beginDeferredChat(racePrompt, firstDeviceId, firstCookie);
await Promise.all([firstSubmission.ready, secondSubmission.ready]);
await new Promise((resolve) => setTimeout(resolve, 50));
firstSubmission.finish();
secondSubmission.finish();

const submissions = await Promise.all([firstSubmission.result, secondSubmission.result]);
const accepted = submissions.find(({ response }) => response.statusCode === 202);
const concurrent = submissions.find(({ response }) => response.statusCode === 429);
assert.ok(accepted, "Exactly one simultaneous submission should be accepted");
assert.ok(concurrent, "The other simultaneous submission should be rate limited");
assert.equal(submissions.filter(({ response }) => response.statusCode === 202).length, 1);
assert.equal(submissions.filter(({ response }) => response.statusCode === 429).length, 1);
assert.equal(concurrent.body.error, "Gemma is answering another prompt. Try again shortly.");
assert.equal(concurrent.response.headers["retry-after"], "2");
assert.equal(accepted.response.statusCode, 202);
assert.match(accepted.body.id, /^[a-f0-9]{32}$/);

const crossSessionPoll = await jsonRequest(`/api/chat/${accepted.body.id}`, {
  headers: sessionHeaders(secondDeviceId, secondCookie)
});
assert.equal(crossSessionPoll.response.status, 404);

let completed = null;
for (let attempt = 0; attempt < 150; attempt += 1) {
  const result = await jsonRequest(`/api/chat/${accepted.body.id}`, {
    headers: sessionHeaders(firstDeviceId, firstCookie)
  });
  assert.equal(result.response.status, 200);
  if (result.body.status === "done" || result.body.status === "error") {
    completed = result.body;
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 800));
}

assert.ok(completed, "Gemma job did not finish before the test deadline");
assert.equal(completed.status, "done", completed.error || "Gemma job failed");
assert.match(completed.answer, /LOCAL-GEMMA-READY/i);
assert.equal(completed.meta.model, expectedModel);

const logout = await jsonRequest("/api/session", {
  method: "DELETE",
  headers: sessionHeaders(firstDeviceId, firstCookie)
});
assert.equal(logout.response.status, 200);
assert.match(logout.response.headers.get("set-cookie") || "", /Max-Age=0/i);

const loggedOutHealth = await jsonRequest("/api/health", {
  headers: sessionHeaders(firstDeviceId, firstCookie)
});
assert.equal(loggedOutHealth.body.authorized, false);
const otherDeviceHealth = await jsonRequest("/api/health", {
  headers: sessionHeaders(secondDeviceId, secondCookie)
});
assert.equal(otherDeviceHealth.body.authorized, true);

console.log("Chat integration and security smoke tests passed.");
