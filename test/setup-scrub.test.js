// The hermetic env scrub in test/setup.js must remove ambient patchling
// configuration while preserving the two harness variables that enable
// the mixed-language cache tests (CACHE_PROTOCOL.md). Before the fix the
// scrub deleted those too, so the mixed-language tests skipped under
// `npm test` no matter what the caller exported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

test('setup scrub drops config vars but keeps the cache-test harness vars', async () => {
  const probe = [
    'const names = ["PATCHLING_MODEL", "GPTDIFF_MODEL", "PATCHLING_PY_SOURCE", "PATCHLING_PYTHON"];',
    'console.log(JSON.stringify(names.map((n) => [n, process.env[n] ?? null])));',
  ].join('\n');
  const { stdout } = await exec(process.execPath, ['--import', join(here, 'setup.js'), '--input-type=module', '-e', probe], {
    env: {
      ...process.env,
      PATCHLING_MODEL: 'ambient-config',
      GPTDIFF_MODEL: 'ambient-legacy',
      PATCHLING_PY_SOURCE: '/some/python/checkout',
      PATCHLING_PYTHON: '/some/python/bin/python',
    },
  });
  const seen = Object.fromEntries(JSON.parse(stdout));
  assert.equal(seen.PATCHLING_MODEL, null);
  assert.equal(seen.GPTDIFF_MODEL, null);
  assert.equal(seen.PATCHLING_PY_SOURCE, '/some/python/checkout');
  assert.equal(seen.PATCHLING_PYTHON, '/some/python/bin/python');
});
