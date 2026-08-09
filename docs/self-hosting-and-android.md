# Self-hosting and Android

Coding WebUI is a single-owner remote control plane for coding agents running on one machine. It is
not a multi-user SaaS: anyone who can log in can read sessions, drive agents, answer approvals, and
reach files inside the configured workspace.

```mermaid
flowchart LR
  B[Desktop browser] -->|HTTPS| P[TLS reverse proxy]
  A[Android app] -->|HTTPS| P
  P -->|loopback HTTP| W[Coding WebUI]
  W --> C[Codex app-server / CLI]
  W --> L[Claude CLI]
  W --> S[Session stores and allowed workspace]
```

## VPS setup

The VPS must run the coding CLIs and hold their authenticated session stores. The web container does
not copy credentials to another provider and does not make a remote machine control your local laptop.

1. Install Docker Engine with Compose, and authenticate the Codex CLI on the VPS. Claude is optional.
2. Clone this repository on the VPS.
3. Create a dedicated DNS name, such as `code.example.com`, pointing at the VPS.
4. Create the private configuration:

   ```bash
   cp .env.example .env
   chmod 600 .env
   ```

   Set:

   - `PUBLIC_HOST`: the DNS hostname only, without a scheme or path.
   - `WEBUI_USERNAME`: the one owner login.
   - `WEBUI_PASSWORD`: a long, unique random password.
   - `WORKSPACE_DIR`: one absolute host directory agents may access.

5. Build and start the loopback-only service. The Compose deployment uses Linux host networking,
   but the application itself binds only to `127.0.0.1`:

   ```bash
   docker compose up -d --build
   curl http://127.0.0.1:4173/api/health
   ```

6. Put a TLS reverse proxy in front. A minimal Caddy site is:

   ```caddyfile
   code.example.com {
       reverse_proxy 127.0.0.1:4173
   }
   ```

   Caddy supplies and renews the certificate and forwards the original HTTPS scheme. Nginx, Traefik,
   or a managed tunnel is also valid if it preserves the public `Host`, sets `X-Forwarded-Proto:
   https`, supports WebSocket upgrades, and cannot reach port 4173 from the public internet.

7. Keep TCP 4173 blocked in the VPS firewall. Only ports 80/443 should reach the reverse proxy.

## Authentication contract

- Plain HTTP is accepted only when both the TCP peer and `Host` are loopback.
- Remote requests must use the configured public host and arrive from an HTTPS proxy.
- The first valid Basic-auth request receives a password-derived, HttpOnly, Secure, SameSite=Strict
  session cookie. Changing the configured password invalidates every existing cookie.
- Cross-origin browser and WebSocket requests are rejected.
- New sessions, draft dictation, and served report/media resources are restricted to
  `WEBUI_ALLOWED_ROOTS` (Compose sets it from `WORKSPACE_DIR`).

Use a strong password and rate limiting at the TLS edge if the hostname is internet-visible. This
application has host-owner authority; do not share its login with untrusted people.

## Android install and login

Build the installable test APK with JDK 17 and Android SDK 34:

```bash
cd mobile
./gradlew lintDebug assembleDebug
```

The APK is `mobile/app/build/outputs/apk/debug/app-debug.apk`. Copy it to the phone, allow installing
from that source when Android asks, then install it. On first launch enter:

- URL: `https://code.example.com` (origin only; no subpath)
- the same `WEBUI_USERNAME`
- the same `WEBUI_PASSWORD`

The app verifies `/api/health` before saving anything. The URL, username, and password are encrypted
with an AES-GCM key held by Android Keystore. Android backup is disabled, credentials are never
placed in JavaScript, cleartext traffic is disabled, TLS errors cannot be bypassed, and navigation
outside the configured origin opens in the system browser.

The WebUI settings sheet includes **Change mobile server or login** when it runs inside the app.

## Native phone behavior

- The existing React interface remains the source of truth for sessions, streaming, settings,
  attachments, and approvals; there is no second mobile protocol implementation to drift.
- The composer microphone uses Android `SpeechRecognizer` through a credential-free JavaScript
  event contract. Ordinary browsers keep the existing Codex realtime WebRTC dictation path.
- Active native recognition reports that it stopped and releases the microphone when the app leaves
  the foreground; a permission dialog alone does not cancel a pending start.
- File attachments use Android's system picker, allow at most four returned content URIs, and still
  pass the web and server size/type validation.
- Android back navigation first walks WebView history. Backgrounded sockets use the web client's
  existing reconnect behavior.

Speech recognition availability and whether it processes audio on-device depend on the phone's
installed recognition service. It is short-form voice typing, not continuous background listening.

## Tests

```bash
npm run test:all
cd mobile && ./gradlew lintDebug assembleDebug
```

The suite covers HTTPS/host/origin auth policy (including hostile loopback origins), Basic-to-cookie
login, authenticated WebSocket handshake, an attachment-sized WebSocket frame, workspace/resource
containment, transcript/resource/attachment parsing, Codex app-server contracts, the web/native
dictation event, Android URL and credential payload rules, TypeScript, production builds, Android
lint, and APK assembly/signing. `web/e2e/browser-smoke.mjs` is the dependency-free production UI
acceptance flow for Codex's Browser runtime; it creates a draft but never sends an agent message.

For an actual release, configure a private release keystore outside this repository and publish a
signed release APK or App Bundle. The repository intentionally does not generate or commit a release
identity.

## Troubleshooting

- `503`: set both `PUBLIC_HOST` and `WEBUI_PASSWORD` and recreate the container.
- redirect loop: the reverse proxy is not forwarding `X-Forwarded-Proto: https`.
- `421 Host not allowed`: proxy/DNS hostname does not match `PUBLIC_HOST`.
- Android rejects the URL: use an HTTPS origin only; subpath hosting is not supported because the
  existing API and WebSocket routes are root-relative.
- Android cannot connect: fix DNS/TLS on the VPS; the app deliberately refuses self-signed or invalid
  certificates.
- no speech input: grant microphone permission and install/enable an Android speech-recognition
  service; browser access can still use the original web dictation path.
