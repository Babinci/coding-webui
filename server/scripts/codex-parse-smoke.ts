import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { extractExecCommands, parseCodexJsonl, parseCodexSidebarState, resolveCodexProjectRoot } from '../src/store/codex-parse.js';
import { transcriptRevisionChanged } from '../src/store/session-store.js';
import { activitySummary, buildCodexTranscript } from '../../web/src/codex-transcript.ts';
import { extractLocalResources } from '../../web/src/resources.ts';

const records = [
  { timestamp: '2026-08-06T10:00:00.000Z', type: 'session_meta', payload: { id: 'fixture', cwd: '/tmp/project' } },
  { timestamp: '2026-08-06T10:00:01.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1', started_at: 1786010401 } },
  { timestamp: '2026-08-06T10:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'internal' }] } },
  { timestamp: '2026-08-06T10:00:03.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'Please inspect this.' } },
  { timestamp: '2026-08-06T10:00:04.000Z', type: 'event_msg', payload: { type: 'agent_message', phase: 'commentary', message: 'I am checking it.' } },
  { timestamp: '2026-08-06T10:00:05.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'const result = await tools.exec_command({cmd:"git status --short"});' } },
  { timestamp: '2026-08-06T10:00:06.000Z', type: 'response_item', payload: { type: 'custom_tool_call_output', output: 'raw output must stay hidden' } },
  { timestamp: '2026-08-06T10:00:07.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'wait', input: '{"cell_id":"1"}' } },
  { timestamp: '2026-08-06T10:00:08.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'await tools.apply_patch("patch");' } },
  { timestamp: '2026-08-06T10:00:09.000Z', type: 'event_msg', payload: { type: 'patch_apply_end', turn_id: 'turn-1', success: true, changes: {
    '/tmp/project/report.html': { type: 'add', content: '<h1>Report</h1>\n' },
    '/tmp/project/src/app.ts': { type: 'update', unified_diff: '@@ -1 +1 @@\n-old\n+new\n' },
  } } },
  { timestamp: '2026-08-06T10:00:11.000Z', type: 'event_msg', payload: { type: 'agent_message', phase: 'final_answer', message: 'Done.\n\n::git-commit{cwd="/tmp/project"}' } },
  { timestamp: '2026-08-06T10:00:11.100Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1', duration_ms: 10_100 } },
].map(record => JSON.stringify(record)).join('\n');

const completed = parseCodexJsonl(records, 'codex:fixture');
const { messages } = completed;
assert.equal(completed.activeTurn, false);
assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'assistant', 'assistant', 'assistant']);
assert.deepEqual(messages.flatMap(message => message.parts).map(part => part.kind), ['text', 'text', 'tool_use', 'file_change', 'text']);
assert.deepEqual(messages.flatMap(message => message.parts).filter(part => part.kind === 'tool_use').map(part => part.toolName), ['command']);
assert.equal(messages.some(message => message.parts.some(part => part.kind === 'tool_result')), false);
assert.equal(messages.at(-1)?.parts[0].kind === 'text' ? messages.at(-1)?.parts[0].text : '', 'Done.');
assert.equal(messages[0].turnStatus, 'completed');
assert.equal(messages[0].turnDurationMs, 10_100);
assert.deepEqual(extractExecCommands('await tools.exec_command({cmd:`npm test`});'), ['npm test']);

const transcript = buildCodexTranscript(messages);
assert.deepEqual(transcript.map(block => block.kind), ['message', 'work', 'message', 'files']);
const work = transcript[1];
assert.equal(work.kind === 'work' ? work.status : '', 'worked');
assert.deepEqual(work.kind === 'work' ? work.children?.map(block => block.kind) : [], ['message', 'activity']);
const activity = work.kind === 'work' ? work.children?.find(block => block.kind === 'activity') : undefined;
assert.equal(activity?.kind === 'activity' ? activitySummary(activity.parts) : '', 'Read files');
const files = transcript[3];
assert.deepEqual(files.kind === 'files' ? files.changes.map(change => [change.kind, change.additions, change.deletions]) : [], [
  ['add', 1, 0],
  ['update', 1, 1],
]);

assert.deepEqual(extractLocalResources('Created [Report](</tmp/project/my report.html>) and [notes](/tmp/project/notes.md).'), [
  { path: '/tmp/project/my report.html', title: 'Report', kind: 'website' },
  { path: '/tmp/project/notes.md', title: 'notes', kind: 'markdown' },
]);

assert.equal(activitySummary([
  { kind: 'tool_use', toolName: 'command', input: { commands: [
    "sed -n '1,200p' .codex/skills/fleet/SKILL.md",
    'npm run build',
    "curl -sS https://example.com/status | jq '.'",
  ] } },
]), 'Loaded a tool, read files, ran a command, searched the web');

const interrupted = parseCodexJsonl([
  JSON.stringify({ timestamp: '2026-08-06T10:01:00.000Z', type: 'event_msg', payload: { type: 'task_started', turn_id: 'stopped', started_at: 1786010460 } }),
  JSON.stringify({ timestamp: '2026-08-06T10:01:00.100Z', type: 'event_msg', payload: { type: 'user_message', message: 'Stop this.' } }),
  JSON.stringify({ timestamp: '2026-08-06T10:01:02.000Z', type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'stopped', duration_ms: 2_000 } }),
].join('\n'), 'codex:stopped').messages;
assert.equal(interrupted[0].turnStatus, 'interrupted');
assert.deepEqual(buildCodexTranscript(interrupted).map(block => block.kind === 'work' ? block.status : block.kind), ['message', 'stopped']);

const active = parseCodexJsonl([
  JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'active' } }),
  JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Keep working.' } }),
].join('\n'), 'codex:active');
assert.equal(active.activeTurn, true);

const runningRevision = { agent: 'codex' as const, updatedAt: '2026-08-06T10:00:00.000Z', messageCount: 2, liveness: 'live' as const };
assert.equal(transcriptRevisionChanged(runningRevision, { ...runningRevision }), false);
assert.equal(transcriptRevisionChanged(runningRevision, { ...runningRevision, updatedAt: '2026-08-06T10:00:01.000Z' }), true);
assert.equal(transcriptRevisionChanged(runningRevision, { ...runningRevision, liveness: 'history' }), true);

const mixed = parseCodexJsonl([
  JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Event user' } }),
  JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'duplicate user' }] } }),
  JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Response-only assistant' }] } }),
].join('\n'), 'codex:mixed');
assert.deepEqual(mixed.messages.map(message => message.parts[0]), [
  { kind: 'text', text: 'Event user' },
  { kind: 'text', text: 'Response-only assistant' },
]);

const repoRoot = resolve(process.cwd(), '..');
assert.equal(await resolveCodexProjectRoot(resolve(repoRoot, 'tmp', 'part-01')), repoRoot);

const sidebarState = parseCodexSidebarState(JSON.stringify({
  'pinned-thread-ids': ['thread-red', 'thread-invalid', 42],
  'sidebar-thread-metadata': {
    'thread-red': { labelColor: '#EF4444', futureField: true },
    'thread-invalid': { labelColor: 'url(javascript:bad)' },
    'thread-missing': { futureField: true },
  },
}));
assert.deepEqual([...sidebarState.pinnedThreadIds], ['thread-red', 'thread-invalid']);
assert.deepEqual([...sidebarState.threadLabelColors], [['thread-red', '#ef4444']]);
assert.deepEqual(parseCodexSidebarState('{broken'), {
  pinnedThreadIds: new Set(),
  threadLabelColors: new Map(),
});
console.log('codex parser smoke: ok');
