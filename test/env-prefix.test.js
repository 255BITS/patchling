// PATCHLING_ is the canonical env prefix; GPTDIFF_ remains a legacy alias.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getEnv, setEnv } from '../src/env.js';

const VARS = ['PATCHLING_MODEL', 'GPTDIFF_MODEL', 'PATCHLING_LLM_API_KEY', 'GPTDIFF_LLM_API_KEY'];

function clean() {
  for (const v of VARS) {
    delete process.env[v];
    setEnv(v, undefined);
  }
}

test('patchling name read from process.env', () => {
  clean();
  process.env.PATCHLING_MODEL = 'new-model';
  assert.equal(getEnv('PATCHLING_MODEL'), 'new-model');
  clean();
});

test('legacy gptdiff spelling still resolves', () => {
  clean();
  process.env.GPTDIFF_MODEL = 'legacy-model';
  assert.equal(getEnv('PATCHLING_MODEL'), 'legacy-model');
  clean();
});

test('patchling spelling wins over legacy', () => {
  clean();
  process.env.PATCHLING_MODEL = 'new-model';
  process.env.GPTDIFF_MODEL = 'legacy-model';
  assert.equal(getEnv('PATCHLING_MODEL'), 'new-model');
  clean();
});

test('legacy lookup also prefers patchling', () => {
  clean();
  process.env.PATCHLING_LLM_API_KEY = 'new-key';
  process.env.GPTDIFF_LLM_API_KEY = 'legacy-key';
  assert.equal(getEnv('GPTDIFF_LLM_API_KEY'), 'new-key');
  clean();
});

test('setEnv override registered under the legacy name', () => {
  clean();
  setEnv('GPTDIFF_MODEL', 'override-model');
  assert.equal(getEnv('PATCHLING_MODEL'), 'override-model');
  clean();
});

test('unprefixed names untouched', () => {
  clean();
  process.env.ANTHROPIC_BUDGET_TOKENS = '1024';
  assert.equal(getEnv('ANTHROPIC_BUDGET_TOKENS'), '1024');
  assert.equal(getEnv('PATCHLING_NOT_A_REAL_VAR', 'fallback'), 'fallback');
  delete process.env.ANTHROPIC_BUDGET_TOKENS;
  clean();
});
