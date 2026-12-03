import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const corpus = JSON.parse(readFileSync(new URL('./corpus.json', import.meta.url), 'utf8'));

function gitBlob(text) {
  return createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
}

// The archive's after__*.c files include another applier's mistakes. Rebuild
// the label at the reviewed source locations from the recorded edit text only.
function archivedExpected(original, patch, locations) {
  const edits = [];
  for (const body of patch.split(/^@@[^\n]*\n/gm).slice(1)) {
    for (const match of body.matchAll(/(?:^-[^\n]*\n)+(?:^\+[^\n]*\n)+/gm)) {
      const lines = match[0].slice(0, -1).split('\n');
      const old = lines.filter(l => l.startsWith('-')).map(l => l.slice(1));
      const updated = lines.filter(l => l.startsWith('+')).map(l => l.slice(1));
      if (old.join('\n') !== updated.join('\n')) edits.push({ old, updated });
    }
  }
  assert.equal(edits.length, locations.length);
  const lines = original.split('\n');
  for (let i = edits.length - 1; i >= 0; i--) {
    const start = locations[i] - 1;
    const { old, updated } = edits[i];
    assert.deepEqual(lines.slice(start, start + old.length), old);
    lines.splice(start, old.length, ...updated);
  }
  return lines.join('\n');
}

test('corpus labels resolve to the reviewed edit or the historical target blob', () => {
  const ids = new Set(), patches = new Set();
  for (const { id, patch, original, expected, provenance } of corpus) {
    assert.ok(!ids.has(id) && !patches.has(patch), id);
    ids.add(id);
    patches.add(patch);
    const paths = Object.keys(original);
    assert.equal(paths.length, 1, id);
    assert.deepEqual(Object.keys(expected), paths, id);
    const before = original[paths[0]], after = expected[paths[0]];
    assert.notEqual(before, after, id);
    assert.equal(gitBlob(before), provenance.beforeBlob, id);
    assert.ok(provenance.licenses.length, id);
    for (const file of provenance.licenses) {
      assert.match(file, /^[\w-]+\.txt$/);
      assert.ok(readFileSync(new URL('./licenses/' + file, import.meta.url), 'utf8').length > 100);
    }
    switch (provenance.source) {
      case 'llm-patch':
        assert.equal(gitBlob(patch), provenance.patchBlob, id);
        assert.equal(archivedExpected(before, patch, provenance.locations), after, id);
        break;
      case 'aider-swe-bench': {
        const { retrySearch, retryReplacement } = provenance;
        assert.equal(before.split(retrySearch).length, 2, id);
        assert.equal(before.replace(retrySearch, () => retryReplacement), after, id);
        break;
      }
      case 'generateDiff':
        assert.equal(gitBlob(after), provenance.afterBlob, id);
        assert.equal(createHash('sha256').update(patch).digest('hex'), provenance.patchSha256, id);
        break;
      default:
        assert.fail(`Unknown source for ${id}`);
    }
  }
});
