import assert from 'node:assert/strict';
import { mergeNativeTranscript, NATIVE_DICTATION_EVENT } from '../../web/src/native-dictation.js';

assert.equal(NATIVE_DICTATION_EVENT, 'coding-webui:native-dictation');
assert.equal(mergeNativeTranscript('', 'hello world'), 'hello world');
assert.equal(mergeNativeTranscript('Existing draft', 'hello world'), 'Existing draft hello world');
assert.equal(mergeNativeTranscript('Existing draft  ', '  hello world  '), 'Existing draft hello world');
assert.equal(mergeNativeTranscript('Existing draft', ''), 'Existing draft');

console.log('native dictation contract smoke: ok');
