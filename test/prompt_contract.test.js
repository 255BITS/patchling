import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { callLlmForApply, callLlmForDiff, filterRelevant } from '../src/index.js';
import fixture from './fixtures/parity/prompt-requests.json' with { type: 'json' };
import relevance from './fixtures/parity/relevance.json' with { type: 'json' };

const bytes = readFileSync(new URL('../src/parity/prompts.json', import.meta.url));
const prompts = JSON.parse(bytes);

test('packaged prompts match the shared Python/JS fixture digest', () => {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), fixture.contractSha256);
});

for (const { id, repeat } of fixture.models) {
  test(`diff, apply and relevance send the shared prompt contract for ${id}`, async () => {
    const requests = [];
    const callLlm = async ({ messages }) => {
      requests.push(messages);
      return { choices: [{ message: { content: 'yes' } }] };
    };
    const opts = { apiKey: 'test-key', callLlm };
    const images = [{ media_type: 'image/png', data: 'YQ==' }];
    await callLlmForDiff('instructions', 'change π', 'File: a.txt\nold', id, { ...opts, images });
    await callLlmForApply('a.txt', 'old', '-old\n+new', id, { ...opts, extraPrompt: 'keep π' });
    await filterRelevant({ 'a.txt': 'old' }, 'change π', { ...opts, model: id, cache: false });

    const expected = (system, user, image = false) => {
      const text = repeat ? system + '\n' + user : user;
      const content = image ? [
        { type: 'text', text },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,YQ==' } },
      ] : text;
      return [{ role: 'system', content: system }, { role: 'user', content }];
    };
    assert.deepEqual(requests, [
      expected('instructions\n' + prompts.diffToolPrompt, fixture.diffUser, true),
      expected(prompts.applySystemPrompt, fixture.applyUser + '\n\n' + prompts.applyReminder + '\n\nkeep π'),
      expected(relevance.systemPrompt, fixture.filterUser),
    ]);
  });
}
