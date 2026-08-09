# BOOX remote access and dictation

This records the working setup and the failures observed while making Coding WebUI usable from an ONYX BOOX tablet.

## Working setup

- Use Firefox on the tested BOOX. Chrome and Brave did not load ChatGPT correctly on this uncertified device, while Firefox did.
- Open `https://codex.torquenode.win`. The server redirects plain HTTP to HTTPS because browser microphone APIs require a secure context.
- Enter the Coding WebUI username and password in Firefox's native authentication prompt.
- Open a Codex session and use the microphone in the composer. Dictation uses the mounted Codex login and App Server realtime WebRTC; it does not require an OpenAI API key or local GPU.

## What the investigation proved

ChatGPT Web microphone input working in Firefox proved that the BOOX microphone, Android permission, and Firefox media capture were functional. The decisive diagnostic difference was:

- BOOX over HTTP: `clicked -> unsupported -> InsecureContext`.
- Linux and Windows over HTTPS: microphone capture, WebRTC offer/answer, realtime ready, and transcript received.

The public hostname previously returned the application over both HTTP and HTTPS. Firefox retained the HTTP address, making `window.isSecureContext` false. The application now returns a permanent `308` redirect from HTTP to HTTPS while leaving localhost HTTP available for same-machine use.

## Diagnostic logging

The server logs privacy-safe dictation stages with the browser user-agent. It records capability checks, microphone acquisition, WebRTC negotiation, App Server startup, and whether a transcript arrived. It never logs audio, SDP content, or transcript text.

```bash
docker logs --since 10m coding-webui 2>&1 | rg 'dictation client stage|dictation server stage'
```

Useful stopping points:

- `InsecureContext`: reload the explicit HTTPS URL.
- `GetUserMediaUnavailable`: browser media capture is unavailable.
- `RTCPeerConnectionUnavailable`: browser WebRTC is unavailable.
- `media-requested` without `media-ready`: permission or device capture is stalled.
- `start-requested` without `start-received`: WebSocket delivery failed.
- `start-received` without `realtime-ready`: Codex App Server or realtime startup failed.

## Authentication

The public site uses browser-native HTTP Basic authentication. Credentials come from `.env`, which is ignored by Git. Localhost remains password-free; every non-local request, including API and WebSocket traffic, is protected. Never commit the real `.env`.

To rotate the password, edit `WEBUI_PASSWORD` in `.env` and recreate the container:

```bash
docker compose up -d --build
```
