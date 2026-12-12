// Run with Node from the checkout. Only --live can send these two files.
import assert from 'node:assert/strict';
import { applyDiff, buildEnvironment, generateDiff, parseDiffPerFile, resolveApiKey } from 'patchling';

const files = { 'settings.py': 'TIMEOUT = 10\n', 'README.md': 'Timeout: 10 seconds\n' };
const goal = 'Increase the timeout to 30 seconds in settings.py and README.md.';
const recorded = [
  '```diff',
  '--- a/settings.py', '+++ b/settings.py', '@@ -1 +1 @@', '-TIMEOUT = 10', '+TIMEOUT = 30',
  '--- a/README.md', '+++ b/README.md', '@@ -1 +1 @@', '-Timeout: 10 seconds', '+Timeout: 30 seconds',
  '```',
].join('\n');

const live = process.argv.includes('--live');
if (live && !resolveApiKey()) throw new Error('Set PATCHLING_LLM_API_KEY or omit --live.');
const options = live ? {} : {
  callLlm: async () => ({ choices: [{ finish_reason: 'stop', message: { content: recorded } }] }),
};
const diff = await generateDiff(buildEnvironment(files), goal, options);
console.log(diff);

// Check both the proposed scope and the actual result before accepting it.
const paths = parseDiffPerFile(diff).map(([path]) => path).sort();
assert.deepEqual(paths, Object.keys(files).sort(), 'Unexpected target files');
const preview = applyDiff(files, diff);
assert.ok(preview.changed, 'No local match. Inspect the proposal before trying repair.');
assert.deepEqual(preview.files, { 'settings.py': 'TIMEOUT = 30\n', 'README.md': 'Timeout: 30 seconds\n' });
assert.equal(files['settings.py'], 'TIMEOUT = 10\n');
console.log('Verified both edits in memory. No files written.');
