import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveSessionResource } from '../src/resources.js';
import { resolveAllowedCwd } from '../src/workspaces.js';

const root = await mkdtemp(join(tmpdir(), 'coding-webui-resource-'));
const outside = await mkdtemp(join(tmpdir(), 'coding-webui-outside-'));
try {
  const report = join(root, 'report.html');
  const notes = join(root, 'notes.md');
  const secret = join(outside, 'secret.html');
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(report, '<h1>ok</h1>');
  await writeFile(notes, '# Notes\n');
  await writeFile(secret, '<h1>no</h1>');
  assert.deepEqual(await resolveSessionResource(report, [root]), {
    path: report,
    mime: 'text/html; charset=utf-8',
    size: 11,
  });
  assert.equal((await resolveSessionResource(notes, [root])).mime, 'text/markdown; charset=utf-8');
  await assert.rejects(resolveSessionResource(secret, [root]), /outside this project/);
  assert.equal(await resolveAllowedCwd(project, [root]), project);
  await assert.rejects(resolveAllowedCwd(outside, [root]), /outside configured workspaces/);
  await assert.rejects(resolveSessionResource(secret, [outside], [root]), /outside configured workspaces/);
  await assert.rejects(resolveSessionResource(join(root, 'archive.bin'), [root]), /unsupported resource type/);
} finally {
  await rm(root, { recursive: true });
  await rm(outside, { recursive: true });
}

console.log('resource smoke: ok');
