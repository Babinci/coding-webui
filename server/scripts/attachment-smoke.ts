import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeAttachments } from '../src/ws/ws-handler.js';

const directory = await mkdtemp(join(tmpdir(), 'coding-webui-attachments-'));
process.env.WEBUI_ATTACHMENT_DIR = directory;

try {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X3KfrwAAAABJRU5ErkJggg==', 'base64');
  const stored = await storeAttachments([{
    name: '../phone photo.png',
    mime: 'image/png',
    data: `data:image/png;base64,${image.toString('base64')}`,
  }]);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].name, 'phone photo.png');
  assert.deepEqual(await readFile(stored[0].path), image);
  await assert.rejects(() => storeAttachments([{ name: 'bad.txt', mime: 'text/plain', data: 'data:text/plain;base64,dGV4dA==' }]));
  console.log('attachment smoke: ok');
} finally {
  await rm(directory, { recursive: true, force: true });
}
