import assert from 'node:assert/strict';
import { appServer, mapAppServerNotification } from '../src/drivers/appserver-client.js';
import { parseCodexPinnedThreadIds } from '../src/store/codex-parse.js';

await appServer.ensure();
assert.equal(appServer.ready, true);
assert.deepEqual(mapAppServerNotification('turn/started', { turn: { id: 'turn-1' } }), [
  { type: 'message_start', role: 'assistant' },
]);
assert.deepEqual(mapAppServerNotification('item/completed', { item: {
  type: 'fileChange', status: 'completed', changes: [{ path: '/tmp/app.ts', kind: 'update', diff: '@@\n-old\n+new' }],
} }), [{
  type: 'file_change', status: 'completed', changes: [{ path: '/tmp/app.ts', kind: 'update', diff: '@@\n-old\n+new', additions: 1, deletions: 1 }],
}]);
assert.deepEqual(mapAppServerNotification('thread/realtime/transcript/done', { text: 'hello' }), []);
assert.deepEqual([...parseCodexPinnedThreadIds('{"pinned-thread-ids":["one",42,"two"]}')], ['one', 'two']);
const models = await appServer.request('model/list', { limit: 100, includeHidden: false });
assert.ok(models.data.some((model: any) => model.isDefault && model.id && model.displayName));
const dictationThread = await appServer.createDictationThread(process.cwd());
assert.match(dictationThread, /^[0-9a-f-]{36}$/i);
await appServer.releaseThread(dictationThread);
const persistedThread = await appServer.createThread(process.cwd());
assert.match(persistedThread, /^[0-9a-f-]{36}$/i);
await appServer.releaseThread(persistedThread);
await appServer.dispose();

console.log('APPSERVER_SMOKE_OK');
