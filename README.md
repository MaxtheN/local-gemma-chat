# Local Gemma Chat

A small, protected browser chat for a local Gemma model served by
[Ollama](https://ollama.com/). The Node.js gateway has no runtime package
dependencies, connects to Ollama over loopback by default, and can optionally be
shared through a temporary Cloudflare Quick Tunnel.

This is a small trusted-sharing demo, not a production identity or multi-tenant
chat system. It supports separate browser-device sessions and a configurable
number of simultaneous generations (15 by default).

## Highlights

- Local inference through an Ollama chat model; no model weights are bundled.
- Shared 256-bit enrollment key with timing-safe comparison.
- Isolated browser-device sessions using an HttpOnly cookie plus a separate
  device ID; jobs cannot be read across sessions.
- Responsive dependency-free HTML, CSS, and JavaScript interface.
- Strict request schemas, input/output bounds, rate limits, and configurable
  generation concurrency.
- Async in-memory jobs keep slow inference away from the HTTP request timeout.
- Security headers, same-origin checks, a static-file allowlist, and no CORS.
- Optional Cloudflare Quick Tunnel exposes only the chat gateway—not Ollama,
  files, or agent tools.

## Architecture

```mermaid
flowchart LR
    LB[Local browser] --> G[Node chat gateway<br/>127.0.0.1:3000]
    RB[Remote browser] -. optional .-> CF[Cloudflare Quick Tunnel]
    CF -.-> G
    G --> O[Ollama<br/>127.0.0.1:11434]
```

The gateway accepts only bounded text conversations. It does not expose a
general proxy, model selection from the browser, filesystem access, browsing,
or tools.

## Requirements

- Node.js 22 or newer (a currently supported release).
- Ollama running locally with a chat-capable model installed.
- Optional: `cloudflared` for temporary public sharing.

The default model tag is [`gemma4:26b-mlx`](https://ollama.com/library/gemma4),
an approximately 18 GB MLX model for Apple Silicon. The gateway and UI also
support other locally installed Gemma 4 tags through `OLLAMA_MODEL`; use a
smaller tag such as `gemma4:e2b` on more constrained hardware.

## Quick start

```sh
git clone https://github.com/MaxtheN/local-gemma-chat.git
cd local-gemma-chat

# Download the default model. Choose another Gemma 4 tag if needed.
ollama pull gemma4:26b-mlx

# Create the private bearer key and print the protected local URL.
npm run keygen

# Use the default model, or set OLLAMA_MODEL to another installed Gemma tag.
npm start
```

Open the protected URL printed by `npm run keygen`. It looks like:

```text
http://127.0.0.1:3000/#key=64-hexadecimal-characters
```

The browser exchanges the fragment key once for an isolated device session,
then immediately removes the fragment from the address bar. The shared key is
not retained in browser storage. Each browser profile keeps a random device ID
in `localStorage`; the server pairs it with a separate HttpOnly, same-site
cookie. Both credentials are required for chat and job polling.

Opening the same protected link on another phone, computer, or browser profile
creates a different session. It does not reveal another device's jobs or local
conversation history. The **Lock** button invalidates only the current device
session. If the server is temporarily unreachable, Lock removes the browser's
local half of the credential so the retained server session is no longer usable
from that browser profile.

Authentication is shared by tabs in the same browser profile and origin, while
conversation history is a per-tab in-memory array and disappears on reload.
Opening the protected key link again in the same profile rotates that device's
server token, so jobs owned by the previous token are no longer accessible.

To run a smaller Gemma model:

```sh
ollama pull gemma4:e2b
OLLAMA_MODEL='gemma4:e2b' npm start
```

## Configuration

Configuration is supplied through environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHAT_HOST` | `127.0.0.1` | Interface used by the Node gateway. |
| `CHAT_PORT` | `3000` | Gateway TCP port. |
| `CHAT_MAX_CONCURRENCY` | `15` | Maximum simultaneous generations (1–100). |
| `CHAT_ACCESS_KEY_FILE` | `.state/chat.key` | File containing one 64-character hexadecimal key. |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Trusted Ollama server; HTTP and HTTPS are accepted. |
| `OLLAMA_MODEL` | `gemma4:26b-mlx` | Exact Gemma model tag sent to Ollama and shown in the UI. |
| `CHAT_BASE_URL` | `http://127.0.0.1:3000` | Base URL used only by the local integration test. |
| `PUBLIC_CHAT_URL` | Unset | Public base URL used by the tunnel test; when unset, the test reads `.state/tunnel-url`. |

Example:

```sh
CHAT_PORT=8080 \
OLLAMA_MODEL='gemma4:e2b' \
npm run keygen

CHAT_PORT=8080 \
OLLAMA_MODEL='gemma4:e2b' \
npm start
```

Use the same `CHAT_HOST` and `CHAT_PORT` values for key generation and server
startup so the printed protected URL is correct.

The key is read once at startup. Stop the running server, rotate the key, and
then start the server again. Restarting also invalidates every in-memory device
session:

```sh
npm run keygen:rotate
```

Never commit `.state/`, paste the key into an issue, or publish a key-bearing
URL. The repository's `.gitignore` excludes local state and common secret files.

## Temporary public sharing

With the chat server running, start a Quick Tunnel:

```sh
cloudflared tunnel --url http://127.0.0.1:3000
```

Append `/#key=...` from the protected local URL to the generated
`https://...trycloudflare.com` hostname. Share that complete link only with
people allowed to use the host's compute.

Quick Tunnels are ephemeral development links. Their hostname changes, they
have no uptime guarantee, and traffic transits Cloudflare even though inference
remains local. Keep Ollama bound to loopback; only tunnel the Node gateway.
Keep `CHAT_HOST=127.0.0.1` as well: binding the gateway to `0.0.0.0` exposes it
directly on the local network without the tunnel's TLS boundary.

## API

| Method and route | Authentication | Description |
| --- | --- | --- |
| `POST /api/session` | `X-Chat-Key` + `X-Chat-Device` | Exchanges the shared key for a device-bound session cookie. |
| `DELETE /api/session` | Optional device session | Idempotently invalidates the current session and clears its cookie. |
| `GET /api/health` | Optional device session | Reports model readiness and whether the device session is valid. |
| `POST /api/chat` | Device session | Validates a conversation and creates a session-owned async job. |
| `GET /api/chat/:id` | Owning device session | Polls only jobs created by the same session. |

A device session requires both the HttpOnly `gemma_chat_session` cookie and the
64-character `X-Chat-Device` identifier. Knowing a job ID and the shared access
key is not enough to read another session's job.

`POST /api/chat` accepts only a JSON object with a `messages` array. Messages
must alternate `user` and `assistant`, start and end with `user`, and contain
text only.

## Guardrails and limits

| Limit | Value |
| --- | ---: |
| Request body | 16 KiB |
| Conversation messages | 1–8 |
| Individual message | 3 KiB UTF-8 |
| Conversation text | 10 KiB UTF-8 |
| Generated answer | 64 KiB UTF-8 |
| Active generations | 1 |
| Inference timeout | 120 seconds |
| Retained jobs | 12 maximum, 5-minute TTL |
| Device sessions | 128 maximum, 24-hour TTL |
| Ollama context/output | 8192 context, 512 predicted tokens |

Rate limits, jobs, and device sessions are process-local and reset whenever the
server restarts.

## Testing

Fast syntax checks do not require Ollama:

```sh
npm test
```

The local API-level integration/security suite expects the server, configured
model, and access key to be ready. It performs a real inference and checks
authentication, two-device session isolation, rejection of cross-session job
polling, rejection of mismatched `Origin` headers, schemas, content types,
security headers, path traversal resistance, atomic concurrency enforcement,
and job polling:

```sh
npm run test:integration
```

To test a running Quick Tunnel:

```sh
PUBLIC_CHAT_URL='https://example.trycloudflare.com' npm run test:public
```

The public test verifies Cloudflare transit, rejects unauthenticated chat,
confirms that `/api/tags` is not exposed through the gateway, and performs a
real inference. It does not inspect Ollama's independent network binding. The
test suites simulate browser credentials at the HTTP API; they do not automate
browser storage, tab, reload, or offline behavior.

## Security and privacy notes

- The access key is a shared enrollment secret, not an account system. Anyone
  with the complete link can create a new device session and consume model
  resources, but cannot read another session's jobs.
- URL fragments are not sent in HTTP requests or referrer headers, but the
  original message or document containing the shared URL still contains the key.
- "Device-bound" means one browser profile: a random local device ID is paired
  with an HttpOnly session cookie. It is not hardware attestation and cannot
  protect a session after the browser profile or host device is compromised.
- Session cookies are `HttpOnly` and `SameSite=Strict`; the gateway also marks
  them `Secure` when the request arrives through HTTPS. Local loopback HTTP is
  supported for development.
- Request logs contain method, path, status, and duration—not prompt bodies.
  Prompts and answers still exist temporarily in browser, Node, and Ollama
  memory; completed jobs retain answers for up to five minutes.
- `/api/health` intentionally remains public and reveals the configured model,
  readiness, busy state, and whether the supplied device session is valid.
- The in-memory rate limiter trusts Cloudflare's `CF-Connecting-IP` header for
  the intended loopback-plus-Cloudflare topology. Do not place the gateway
  behind an arbitrary proxy without revisiting that trust boundary.
- Model responses may be inaccurate. Session authentication gates compute; it
  does not make model prompts or answers trustworthy.

## Project layout

```text
.
├── .gitignore          # Excludes keys, state, dependencies, and local files
├── package.json        # Commands and Node.js compatibility
├── public/
│   ├── app.js          # Browser state, authentication, polling, and rendering
│   ├── index.html      # Accessible chat shell
│   └── styles.css      # Responsive interface
├── scripts/
│   └── generate-key.mjs
├── server.mjs          # Static server, API gateway, limits, and Ollama client
├── test.mjs            # Local integration and security smoke tests
└── test-public.mjs     # Cloudflare Quick Tunnel smoke test
```

## License and model terms

This repository contains source code only and does not grant an open-source
license; all rights are reserved. Model weights are not distributed here. The
selected model and Ollama remain subject to their own licenses and usage terms.
