import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DEFAULT_MODEL } from '../src/index.js';
import assert from 'node:assert/strict';
import { models, tasks, plan, trial, suiteSha256, maxOutputTokens } from '../benchmark/models/suite.js';
import { measuredClient } from '../benchmark/models/run.js';
import { renderReport } from '../benchmark/models/report.js';

function reply(content) {
  return { choices: [{ message: { content } }] };
}

// Build full-file hunks from local answers. These are only offline controls.
function referenceDiff(task) {
  const patches = [];
  for (const path of new Set([...Object.keys(task.before), ...Object.keys(task.after)])) {
    if (task.before[path] === task.after[path]) continue;
    const lines = value => value === undefined ? [] : value.trimEnd().split('\n');
    const before = lines(task.before[path]);
    const after = lines(task.after[path]);
    patches.push(['--- ' + (before.length ? 'a/' + path : '/dev/null'),
      '+++ ' + (after.length ? 'b/' + path : '/dev/null'),
      '@@ -' + (before.length ? 1 : 0) + ',' + before.length + ' +' + (after.length ? 1 : 0) + ',' + after.length + ' @@',
      ...before.map(s => '-' + s), ...after.map(s => '+' + s)].join('\n'));
  }
  return '```diff\n' + patches.join('\n') + '\n```';
}

test('all 30 public tasks have distinct IDs and reference edits reach their gold file maps', async () => {
  assert.equal(new Set(tasks.map(t => t.id)).size, 30);
  assert.equal(tasks.length, 30);
  assert.equal(new Set(tasks.map(t => t.category)).size, 4);
  for (const task of tasks) {
    assert.notDeepEqual(task.before, task.after);
    const row = await trial(task, models[0], async () => reply(referenceDiff(task)));
    assert.equal(row.outcome, 'correct', task.id);
    assert.deepEqual(row.calls.map(c => c.stage), ['generate']);
  }
});

test('empty, unrelated and wrong patches do not score', async () => {
  const task = tasks[0];
  for (const [output, expected] of [
    ['No change.', 'no-patch'], [referenceDiff(task).replaceAll('timer.js', 'extra.js'), 'unexpected-path'],
    [referenceDiff(task).replace('5000', '5001'), 'wrong-files'],
  ]) {
    assert.equal((await trial(task, models[0], async () => reply(output))).outcome, expected);
  }
});

test('a stale patch can call the same model for repair; both calls count', async () => {
  const task = tasks[0];
  const generated = '```diff\n--- a/timer.js\n+++ b/timer.js\n@@ -1 +1 @@\n-export const timeout = 2500;\n+export const timeout = 5000;\n```';
  const result = await trial(task, models[0], async (options, metric) => {
    assert.equal(options.model, models[0]);
    return reply(metric.stage === 'generate' ? generated : task.after['timer.js']);
  });
  assert.equal(result.outcome, 'correct');
  assert.deepEqual(result.calls.map(c => c.stage), ['generate', 'repair']);
  const missingLF = await trial(task, models[0], async (_options, metric) =>
    reply(metric.stage === 'generate' ? generated : task.after['timer.js'].trimEnd()));
  assert.equal(missingLF.outcome, 'wrong-files');
});

const catalog = models.map(id => ({ id, architecture: { output_modalities: ['text'] },
  pricing: { unit: 'per_million_tokens', currency: 'USD', prompt: 0.1, completion: 0.2 } }));

test('catalog changes fail before any completions', () => {
  assert.equal(plan(catalog).length, 8);
  assert.throws(() => plan(catalog.slice(1)), /Missing/);
  assert.throws(() => plan([{ ...catalog[0], available: false }, ...catalog.slice(1)]), /paused/);
  assert.throws(() => plan([{ ...catalog[0], pricing: {} }, ...catalog.slice(1)]), /USD/);
});

test('transport reserves before concurrent sends, uses standard routing and records usage on truncation', async () => {
  const roster = plan(catalog);
  const options = { model: models[0], messages: [{ role: 'user', content: 'hi' }], maxTokens: maxOutputTokens };
  let sent = 0;
  const client = measuredClient(roster, roster[0].perCallUsd, 'offline', async (_url, init) => {
    sent++;
    const body = JSON.parse(init.body);
    assert.deepEqual(body.provider, { sort: 'none' });
    assert.equal(body.include_usage, true);
    return Response.json({ choices: [{ finish_reason: 'length' }], usage: { prompt_tokens: 7, completion_tokens: 3 },
      x_nanogpt_pricing: { paymentSource: 'USD', cost: 0.00001 } });
  });
  const metric = { billedUsd: null };
  const both = await Promise.allSettled([client.complete(options, metric), client.complete(options, {})]);
  assert.equal(sent, 1);
  assert.equal(both[0].reason.name, 'IncompleteCompletionError');
  assert.match(both[1].reason.message, /before transport/);
  assert.deepEqual(metric, { input: 7, output: 3, billedUsd: 0.00001, status: 200 });
});

test('an oversized repair stops the run before making a request', async () => {
  const client = measuredClient(plan(catalog), 1, 'offline', () => assert.fail('unexpected transport'));
  const options = { model: models[0], messages: [{ content: 'x'.repeat(6200) }], maxTokens: maxOutputTokens };
  await assert.rejects(client.complete(options, {}), /outside benchmark limits/);
  assert.equal(client.isStopped(), true);
});

test('reports require one row per task/model; missing billing stays unknown and failures count', () => {
  const manifest = { schema: 1, suiteSha256, startedAt: '2026-01-01T00:00:00Z', roster: plan(catalog) };
  const rows = models.flatMap(model => tasks.map((task, i) => ({ model, task: task.id, latencyMs: i * 1000,
    calls: [{ stage: 'generate', input: 2, output: 1, billedUsd: null }], outcome: i === 0 ? 'wrong-files' : 'correct' })));
  assert.match(renderReport(manifest, rows), /29\/30 \(96.7%\).*unknown.*14.50 s/);
  assert.match(renderReport(manifest, rows, 'html'), /<caption>Patchling JS/);
  assert.throws(() => renderReport(manifest, rows.slice(1)), /Incomplete/);
  assert.throws(() => renderReport(manifest, [rows[0], ...rows]), /duplicate/);
});

test('the next plan exercises the current default, and the archived December report remains reproducible', () => {
  assert.equal(models[0], DEFAULT_MODEL);
  assert.equal(new Set(models).size, models.length);
  const archive = new URL('../benchmark/models/results/2026-12-03.jsonl', import.meta.url);
  const [manifest, ...trials] = readFileSync(archive, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const report = renderReport(manifest, trials, 'html');
  const landing = readFileSync(new URL('../landing/index.html', import.meta.url), 'utf8');
  assert.ok(landing.includes(report.slice(0, report.indexOf('</table>') + 8).replaceAll('\n', '\n    ')));
  assert.ok(!report.includes(DEFAULT_MODEL));
  manifest.roster[0].id = '<p>unknown roster</p>';
  assert.throws(() => renderReport(manifest, trials, 'html'), /matching benchmark/);
});
