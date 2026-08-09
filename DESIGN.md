# Coding WebUI — Locked Architecture

## Web + Android boundary

The server, React UI, REST routes, and WebSocket protocol remain one same-origin system. Android is
a thin native shell, not a second client implementation: WebView renders the proven responsive UI;
Android Keystore, `SpeechRecognizer`, the system file picker, navigation, and lifecycle are the only
native responsibilities. The same configured username/password establishes both Basic auth and a
Secure/HttpOnly same-site session cookie so WebSocket auth is browser-independent.

The deployment boundary is single-owner and loopback-first. A TLS reverse proxy is the only public
ingress; remote host/origin checks, HTTPS enforcement, and configured-workspace containment fail
closed. Multi-user identity, OAuth, background services, push notifications, and a duplicate native
protocol stack are intentionally out of scope.

Unified dashboard that lists and drives **running Codex + Claude Code** coding-agent
sessions in one web UI. Built from verified control surfaces (probed this session on
claude 2.1.200 + codex 0.142.5) + fleet design analysis (glm architect, codex critic,
m3 UX) + reference-repo intelligence (friuns2/codexui, tfriedel/openwebui-claude-code,
open-webui).

## Verified control surfaces (ground truth)

| Concern | Mechanism |
|---|---|
| Codex live chat (golden) | `codex app-server` JSON-RPC over WS/stdio — **multiplexed, one daemon**. Bindings via `generate-ts`; authoritative method set from friuns2 vendored schema. |
| Codex headless fallback | `codex exec --skip-git-repo-check --json` → `thread.started/turn.started/item.completed/turn.completed`. Verified end-to-end. |
| Codex discovery | `~/.codex/session_index.jsonl` + rollouts `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`; records `session_meta/response_item/event_msg/turn_context`. |
| Claude live chat (golden) | `claude -p --resume <id> --output-format stream-json --verbose --model --effort --permission-mode`. **`auto` mode verified valid.** |
| Claude live list | `claude agents --json` → `[{pid,sessionId,cwd,kind,name,status,state}]`. |
| Claude discovery | `~/.claude/projects/<cwd-encoded>/<sid>.jsonl`; types `user/assistant/mode/permission-mode/ai-title`; content[] `text\|tool_use\|tool_result`. |

## Codex app-server RPC contract (authoritative)

- **Initialize:** `initialize` (ClientRequest) → capabilities.
- **Drive:** `newConversation` / `resumeConversation` → `sendUserMessage` (or `turn/start`).
- **Control:** `setDefaultModel`, `interruptConversation` / `turn/interrupt`, `turn/steer`.
- **List:** `listConversations`, `getConversationSummary`.
- **Receive (notifications):** `thread/started`, `turn/started`, `item/started`,
  `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`, `item/reasoning/summaryPartAdded`,
  `item/commandExecution/outputDelta`, `item/completed`, `turn/completed`, `thread/tokenUsage/updated`.
- **Receive (ServerRequests — BLOCKING, need replies):** `item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, `item/permissions/requestApproval`, legacy
  `execCommandApproval`/`applyPatchApproval`. Each carries an **id**; reply with the typed
  decision (`accept`/`acceptForSession`/policy amendment/`decline`/`cancel`). Guardian warnings
  surface separately; `thread/approveGuardianDeniedAction` needs explicit confirmation.

## Architecture

**One Fastify (Node/TS) process.** Adapters behind one `DriverAdapter` interface; a typed
`EventBus` fans canonical events to a multiplexed WebSocket with per-session rooms.

```
server/src/
  index.ts                      # Fastify boot, static serve, WS, refresh timer
  types.ts                      # normalized model (SessionSummary, ChatMessage, StreamEvent)
  drivers/
    types.ts                    # DriverAdapter interface
    live-detector.ts            # claude agents --json + codex app-server daemon status
    claude-driver.ts            # claude -p --resume stream-json (per-turn subprocess)
    codex-driver.ts             # codex exec fallback + app-server notification mapping
    appserver-client.ts         # SHARED codex app-server WS/stdio client (singleton, multiplexed)
    session-manager.ts          # Map<uid,DriverAdapter>; one driver per session; interrupt/idle
  store/
    session-store.ts            # summaries + settings + recent cwds + parsed-history cache
    claude-parse.ts codex-parse.ts  # JSONL → normalized (append-only tail for live)
  transport/
    event-bus.ts                # canonical event pub/sub
    ws-rooms.ts                 # subscribe/unsubscribe + broadcast to room
  routes/
    sessions.ts messages.ts settings.ts models.ts new-session.ts
```

## Canonical model

Already in `types.ts`: `SessionSummary`, `ChatMessage{role,parts[]}`, `MessagePart`
(`text|reasoning|tool_use|tool_result`), `StreamEvent`, `SessionSettings{model,mode,effort}`.
Raw driver types (Codex `ResponseItem`, Claude `message.content[]`) **never** cross the API.

## Settings flow

- Per-session settings persisted in our store (keyed by uid), survives reopen; global defaults too.
- **Claude default mode = `auto`** (pinned, not inherited from ambient CLI defaults).
- Claude: stored settings applied as `--model/--effort/--permission-mode` on next resume turn.
- Codex app-server: `setDefaultModel` + reasoning_effort applied next turn. Codex exec: flags per turn.

## REST + WS

```
GET    /api/sessions?agent=&live=
GET    /api/sessions/:uid/messages
POST   /api/sessions/:uid/messages          { text }
PATCH  /api/sessions/:uid/settings          { model?, mode?, effort? }
POST   /api/sessions/:uid/interrupt
POST   /api/sessions                        { agent, cwd, prompt, settings, resumeSessionId? }
GET    /api/models?agent=
GET    /api/defaults  |  PATCH /api/defaults
GET    /api/cwds
WS     /ws  (subscribe/unsubscribe/message/interrupt/resolveApproval)
```

## Key risks (from codex critic) + mitigations

1. **Approval deadlock** → first-class pending-`ServerRequest` queue keyed by id; UI must resolve.
2. **Wrong Codex turn model** → event-sourced item tree keyed by itemId; deltas append by id.
3. **Claude `user` events ≠ human** → lane separation (tool results/permission outcomes not rendered as chat).
4. **Live/disk races** → live process authoritative; disk eventually-consistent; tail by byte offset, dedup by id.
5. **Security** → localhost bind, allowlist workspaces, deny client cwd outside roots, server-side approval/sandbox.

## Frontend (React/Vite/TS) — per m3 UX spec

- **Dark default**, palette: bg `#0B0D10`, surface `#14171C`, border `#252A33`, text `#E6E8EC`,
  accent `#7C9CFF` (Claude), codex-accent `#A78BFA`. Inter + JetBrains Mono.
- **Responsive:** mobile <768px = drawer + bottom tabs; ≥1024px = persistent 280px rail (Ctrl+B collapse).
- **Sidebar:** sessions grouped Codex / Claude Code, live badge (pulse), fuzzy search.
- **Chat header chips (ALWAYS VISIBLE):** model + mode + effort — one tap to edit. (User requirement.)
- **Chat:** streaming markdown + syntax-highlighted code (copy btn), collapsible tool cards, dimmed collapsible reasoning, jump-to-latest.
- **New session:** Cmd-K palette → agent → cwd → model/mode/effort → launch.
- Mobile drawer pattern confirmed by friuns2/codexui (`matchMedia max-width:767px`, Teleport, 85vw/max320, bg-black/40).
- Perf: 4-layer render cache + `v-memo`-style memoization for streaming rows (friuns2).

## Auth / deployment (from open-webui discussion + tfriedel)

Single-user, host-local: bind to localhost; uses the host's existing Claude/Codex auth
(OAuth/API key already on the machine). Never build a shared-login gateway (TOS tripwire).

## Fleet roster (synthesis provenance)

| member | model | role | status | used |
|---|---|---|---|---|
| glm | GLM-5.2 | ARCHITECT | OK (83s) | yes |
| codex | GPT-5.5 | CRITIC | OK (230s) | yes |
| m3 | MiniMax M3 | UX LEAD | OK (20s) | yes |
| native agents | Claude | gather: friuns2/codexui, open-webui discussion | OK | yes |
| native agents | Claude | gather: tfriedel, harryneopotter | running | pending |
