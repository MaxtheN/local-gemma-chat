"use strict";

const accessPanel = document.querySelector("#accessPanel");
const accessForm = document.querySelector("#accessForm");
const accessInput = document.querySelector("#accessKey");
const accessError = document.querySelector("#accessError");
const chatPanel = document.querySelector("#chatPanel");
const messagesElement = document.querySelector("#messages");
const welcome = document.querySelector("#welcome");
const composer = document.querySelector("#composer");
const promptInput = document.querySelector("#prompt");
const sendButton = document.querySelector("#sendButton");
const clearButton = document.querySelector("#clearButton");
const lockButton = document.querySelector("#lockButton");
const activity = document.querySelector("#activity");
const activityText = document.querySelector("#activityText");
const elapsed = document.querySelector("#elapsed");
const characterCount = document.querySelector("#characterCount");
const statusDot = document.querySelector("#statusDot");
const statusText = document.querySelector("#statusText");
const modelLabel = document.querySelector("#modelLabel");
const modelFooter = document.querySelector("#modelFooter");

const deviceStorageName = "gemma-chat-device-id-v1";
const legacyKeyStorageName = "gemma-chat-access-key";
const maxHistoryMessages = 8;
let deviceId = "";
let history = [];
let isGenerating = false;
let activityTimer = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setStatus(state, label) {
  statusDot.className = `status-dot ${state}`;
  statusText.textContent = label;
}

function setGenerating(value, label = "Gemma is thinking") {
  isGenerating = value;
  sendButton.disabled = value;
  promptInput.disabled = value;
  activity.hidden = !value;
  activityText.textContent = label;
  clearInterval(activityTimer);

  if (value) {
    const started = Date.now();
    elapsed.textContent = "0s";
    activityTimer = setInterval(() => {
      elapsed.textContent = `${Math.floor((Date.now() - started) / 1000)}s`;
    }, 500);
    setStatus("busy", "Generating");
  } else {
    elapsed.textContent = "0s";
    promptInput.disabled = false;
    updateHealth();
  }
}

function getDeviceId() {
  if (deviceId) return deviceId;
  try {
    const saved = localStorage.getItem(deviceStorageName);
    if (/^[a-f0-9]{64}$/.test(saved || "")) {
      deviceId = saved;
      return deviceId;
    }
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    deviceId = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(deviceStorageName, deviceId);
    return deviceId;
  } catch {
    throw new Error("This chat requires browser storage to lock the session to this device.");
  }
}

async function api(path, options = {}) {
  const { accessKey: requestAccessKey, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  headers.set("X-Chat-Device", getDeviceId());
  if (requestAccessKey) headers.set("X-Chat-Key", requestAccessKey);
  const response = await fetch(path, {
    ...fetchOptions,
    headers,
    cache: "no-store",
    credentials: "same-origin"
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = { error: "The server returned an unreadable response." };
  }
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status}).`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get("Retry-After") || 0);
    throw error;
  }
  return data;
}

async function verifyAccess(candidate) {
  const accessKey = candidate.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(accessKey)) {
    throw new Error("The key must contain 64 hexadecimal characters.");
  }
  try {
    await api("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      accessKey
    });
  } catch (error) {
    if (error.status === 401) throw new Error("That access key is not valid.");
    throw error;
  }
  const health = await api("/api/health");
  if (!health.authorized) {
    throw new Error("The server could not create a device session.");
  }
  accessInput.value = "";
  showChat();
  applyHealth(health);
}

function showChat() {
  accessPanel.hidden = true;
  chatPanel.hidden = false;
  clearButton.hidden = false;
  lockButton.hidden = false;
  accessError.textContent = "";
  promptInput.focus();
}

function showAccess() {
  accessPanel.hidden = false;
  chatPanel.hidden = true;
  clearButton.hidden = true;
  lockButton.hidden = true;
  accessInput.value = "";
  accessInput.focus();
}

function applyHealth(health) {
  if (typeof health.model === "string" && health.model) {
    modelLabel.textContent = health.model.toUpperCase();
    modelFooter.textContent = `Powered by ${health.model} through Ollama`;
  }
  if (!health.modelReady) setStatus("offline", "Model offline");
  else if (health.busy || isGenerating) setStatus("busy", "Generating");
  else setStatus("ready", "Gemma ready");
}

async function updateHealth() {
  try {
    const health = await api("/api/health");
    if (!health.authorized && !chatPanel.hidden) {
      clearConversation();
      showAccess();
    }
    applyHealth(health);
  } catch {
    setStatus("offline", "Server offline");
  }
}

function scrollToBottom() {
  messagesElement.scrollTo({ top: messagesElement.scrollHeight, behavior: "smooth" });
}

function addMessage(role, content, meta = null, isError = false) {
  welcome.hidden = true;
  const article = document.createElement("article");
  article.className = `message ${role}${isError ? " error" : ""}`;

  const avatar = document.createElement("div");
  avatar.className = "message-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = role === "assistant" ? "G" : "You";

  const body = document.createElement("div");
  const label = document.createElement("p");
  label.className = "message-label";
  label.textContent = role === "assistant" ? "Gemma" : "You";

  const text = document.createElement("p");
  text.className = "message-content";
  text.textContent = content;

  body.append(label, text);
  if (meta) {
    const metadata = document.createElement("p");
    metadata.className = "message-meta";
    const pieces = [];
    if (meta.outputTokens) pieces.push(`${meta.outputTokens} tokens`);
    if (meta.tokensPerSecond) pieces.push(`${meta.tokensPerSecond} tok/s`);
    metadata.textContent = pieces.join(" · ");
    if (pieces.length) body.append(metadata);
  }

  article.append(avatar, body);
  messagesElement.append(article);
  scrollToBottom();
}

function clearConversation() {
  history = [];
  for (const message of messagesElement.querySelectorAll(".message")) message.remove();
  welcome.hidden = false;
  promptInput.value = "";
  resizePrompt();
}

function resizePrompt() {
  promptInput.style.height = "auto";
  promptInput.style.height = `${Math.min(promptInput.scrollHeight, 160)}px`;
  characterCount.textContent = `${promptInput.value.length} / 3000`;
}

async function pollJob(id) {
  const deadline = Date.now() + 125_000;
  while (Date.now() < deadline) {
    const job = await api(`/api/chat/${id}`);
    if (job.status === "done") return job;
    if (job.status === "error") throw new Error(job.error || "Generation failed.");
    setGenerating(true, job.status === "running" ? "Gemma is thinking" : "Waiting for Gemma");
    await sleep(850);
  }
  throw new Error("The response took too long. Please try again.");
}

async function sendPrompt(rawPrompt) {
  const prompt = rawPrompt.trim();
  if (!prompt || isGenerating) return;

  history.push({ role: "user", content: prompt });
  while (history.length > maxHistoryMessages) history.shift();
  if (history[0]?.role !== "user") history.shift();

  addMessage("user", prompt);
  promptInput.value = "";
  resizePrompt();
  setGenerating(true);

  try {
    const accepted = await api("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: history })
    });
    const result = await pollJob(accepted.id);
    history.push({ role: "assistant", content: result.answer });
    while (history.length > maxHistoryMessages) history.shift();
    addMessage("assistant", result.answer, result.meta);
  } catch (error) {
    if (history.at(-1)?.role === "user") history.pop();
    const retry = error.retryAfter ? ` Try again in ${error.retryAfter} seconds.` : "";
    addMessage("assistant", `${error.message}${retry}`, null, true);
    if (error.status === 401) {
      clearConversation();
      showAccess();
    }
  } finally {
    setGenerating(false);
    promptInput.focus();
  }
}

accessForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  accessError.textContent = "";
  const button = accessForm.querySelector("button");
  button.disabled = true;
  try {
    await verifyAccess(accessInput.value);
  } catch (error) {
    accessError.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  sendPrompt(promptInput.value);
});

promptInput.addEventListener("input", resizePrompt);
promptInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    composer.requestSubmit();
  }
});

clearButton.addEventListener("click", clearConversation);
lockButton.addEventListener("click", async () => {
  lockButton.disabled = true;
  let serverInvalidated = false;
  let deviceCredentialRemoved = false;
  try {
    await api("/api/session", { method: "DELETE" });
    serverInvalidated = true;
  } catch {
    // Removing the local half of the credential still locks an offline session.
  }
  try {
    localStorage.removeItem(deviceStorageName);
    deviceId = "";
    deviceCredentialRemoved = true;
  } catch {
    // A successful server invalidation is sufficient when storage is unavailable.
  }

  if (serverInvalidated || deviceCredentialRemoved) {
    clearConversation();
    showAccess();
    lockButton.textContent = "Lock";
  } else {
    lockButton.textContent = "Lock failed — retry";
    setStatus("offline", "Lock failed");
  }
  lockButton.disabled = false;
});

for (const suggestion of document.querySelectorAll("[data-prompt]")) {
  suggestion.addEventListener("click", () => {
    promptInput.value = suggestion.dataset.prompt || "";
    resizePrompt();
    promptInput.focus();
  });
}

async function initialize() {
  try {
    sessionStorage.removeItem(legacyKeyStorageName);
  } catch {
    // Legacy cleanup is best effort; device storage is validated below.
  }
  try {
    getDeviceId();
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const fragmentKey = fragment.get("key");
    if (fragmentKey) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`
      );
      await verifyAccess(fragmentKey);
    } else {
      const health = await api("/api/health");
      if (health.authorized) showChat();
      else showAccess();
      applyHealth(health);
    }
  } catch (error) {
    showAccess();
    if (error?.message) {
      accessError.textContent = error.message;
      if (error.status === 401) accessError.textContent = "That access key is not valid.";
    }
  }
  setInterval(updateHealth, 30_000);
}

resizePrompt();
initialize();
