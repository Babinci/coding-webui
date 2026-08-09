// End-to-end WS drive test: create a fresh session via REST, subscribe over WS,
// send its initial prompt, and assert we receive streamed assistant events.
import WebSocket from 'ws';

const PORT = process.env.PORT ?? '4174';
const AGENT = (process.env.TEST_AGENT ?? 'codex') as 'claude' | 'codex';
const CWD = process.env.TEST_CWD ?? '/tmp';

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
let gotHello = false, gotSubscribed = false, targetUid: string | null = null;
let textChars = 0, sawTurnEnd = false, sawAssistantMessage = false;
let errors: string[] = [];
const startedAt = Date.now();
let done = false;
function finish(ok: boolean, reason: string) {
  if (done) return; done = true;
  try { ws.close(); } catch { /* */ }
  console.log('\n========= RESULT =========');
  console.log({ agent: AGENT, gotHello, gotSubscribed, textChars, sawAssistantMessage, sawTurnEnd, errors, elapsedMs: Date.now() - startedAt, reason });
  console.log(ok ? '✅ END-TO-END DRIVE TEST PASSED' : '❌ TEST FAILED');
  process.exit(ok ? 0 : 1);
}

ws.on('open', () => console.log('[ws] connected'));
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  switch (m.t) {
    case 'hello':
      gotHello = true; console.log('[ws] hello, defaults=', m.defaults);
      // create a new session via REST, then subscribe to it
      fetch(`http://127.0.0.1:${PORT}/api/sessions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent: AGENT, cwd: CWD, settings: { model: AGENT === 'claude' ? 'glm-5.2' : 'auto', mode: 'acceptEdits', effort: 'low' } }),
      }).then(r => r.json()).then(res => {
        targetUid = res.uid; console.log('[ws] created session', targetUid, '→ subscribing');
        ws.send(JSON.stringify({ t: 'subscribe', uid: targetUid }));
      }).catch(e => { errors.push('create failed: ' + e.message); console.log('[ws] create failed', e.message); });
      break;
    case 'subscribed':
      gotSubscribed = true; console.log('[ws] subscribed to', m.uid);
      ws.send(JSON.stringify({ t: 'message', uid: targetUid, cwd: CWD, text: 'Reply with exactly: DRIVE_TEST_OK and nothing else.' }));
      break;
    case 'message':
      console.log('[ws] full message:', m.message?.role, JSON.stringify(m.message?.parts?.[0] ?? {}).slice(0, 80));
      if (m.message?.role === 'assistant') sawAssistantMessage = true;
      // success condition: assistant message arrived + we saw text stream
      if (sawAssistantMessage && textChars > 0) finish(true, 'assistant message received');
      break;
    case 'stream':
      if (m.event?.type === 'text_delta') { textChars += m.event.text.length; if (textChars <= 60) process.stdout.write(m.event.text); }
      else if (m.event?.type === 'turn_end') { sawTurnEnd = true; console.log('\n[ws] turn_end, usage=', JSON.stringify(m.event?.usage ?? {})); if (sawAssistantMessage) finish(true, 'turn_end after message'); }
      else if (m.event?.type === 'error') { errors.push(m.event.message); console.log('\n[ws] ERROR', m.event.message); }
      else if (m.event?.type === 'permission_request') { console.log('\n[ws] permission_request:', m.event.prompt?.slice(0, 80)); }
      break;
    case 'error': errors.push(m.event?.message ?? 'unknown'); console.log('[ws] error', m.event); finish(false, 'server error event'); break;
    default: break;
  }
});
ws.on('error', (e) => { console.error('[ws] socket error', e.message); process.exit(2); });

setTimeout(() => {
  const ok = gotHello && gotSubscribed && textChars > 0 && sawAssistantMessage && errors.length === 0;
  finish(ok, 'timeout');
}, 150000);
