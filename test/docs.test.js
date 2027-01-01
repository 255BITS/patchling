/** The examples, paths, commands and names in the documentation must stay true. Runs offline. */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as patchling from '../src/index.js';
import fixture from './fixtures/executor-contract.json' with { type: 'json' };
import partial from './fixtures/partial-patches.json' with { type: 'json' };

const root = fileURLToPath(new URL('..', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const { exports: entries, scripts } = JSON.parse(read('package.json'));

/** @returns {{language: string, code: string, line: number}[]} */
const fences = text => [...text.matchAll(/^```(\w*)[^\n]*\n(.*?)^```$/gms)]
  .map(match => ({ language: match[1], code: match[2], line: text.slice(0, match.index).split('\n').length }));
const jsFences = path => fences(read(path)).filter(({ language }) => language === 'js').map(fence => ({ path, ...fence }));

const cwd = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), 'patchling-docs-'));
// The disk cache example writes to the current directory.
before(() => process.chdir(scratch));
after(() => {
  process.chdir(cwd);
  rmSync(scratch, { recursive: true, force: true });
});

const patch = (path, from, to) => `\`\`\`diff\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n\`\`\``;
// The recorded proposal for each documented goal and file.
const proposals = [
  ['Change Hello to Goodbye', 'greet.py', patch('greet.py', 'print("Hello")', 'print("Goodbye")')],
  ['Translate into French', 'greeting.txt', patch('greeting.txt', 'Hello!', 'Bonjour !')],
  ['Translate into French', 'a.txt', patch('a.txt', 'Hello!', 'Bonjour !')],
  ['Rename hello to greet', 'a.py', patch('a.py', 'def hello(): pass', 'def greet(): pass')],
  ['Set the port to 8080', 'config.json', patch('config.json', '{}\n\\ No newline at end of file', '{"port": 8080}')],
];

/** A provider that knows only the documented requests. */
function provider(requests) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push(String(url));
    if (url === 'https://api.openai.com/v1/decisions') {
      return Response.json({ answers: [{ type: 'predicate', name: 'relevant', probability: 0.9 }] });
    }
    const prompt = init.body;
    // The filter allows a short answer only. Generation asks for a diff.
    if (body.max_tokens === patchling.DEFAULT_FILTER_MAX_OUTPUT_TOKENS) {
      return Response.json({ choices: [{ message: { content: prompt.includes('a.py') ? 'yes' : 'no' }, finish_reason: 'stop' }] });
    }
    const proposal = proposals.find(([goal, path]) => prompt.includes(goal) && prompt.includes(`File: ${path}`));
    assert.ok(proposal, `Unexpected request to ${url}: ${prompt.slice(-300)}`);
    if (url === 'https://api.openai.com/v1/responses') {
      return Response.json({
        id: 'resp_docs', status: 'completed',
        output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: proposal[2] }] }],
      });
    }
    return Response.json({ choices: [{ message: { content: proposal[2] }, finish_reason: 'stop' }] });
  };
}

const examples = ['README.md', 'docs/executor-contract.md'].flatMap(jsFences);

test('the documentation has JavaScript examples', () => {
  assert.ok(examples.length > 10);
  assert.ok(examples.some(({ path }) => path === 'docs/executor-contract.md'));
});

for (const [number, { path, line, code }] of examples.entries()) {
  test(`${path}:${line} runs offline`, async t => {
    const requests = [], output = [];
    t.mock.method(globalThis, 'fetch', provider(requests));
    t.mock.method(console, 'log', (...values) => output.push(values));
    for (const method of ['warn', 'error']) t.mock.method(console, method, () => {});
    process.env.OPENAI_API_KEY = 'fake-openai';
    patchling.setEnv('PATCHLING_LLM_API_KEY', 'fake-nanogpt');
    t.after(() => {
      delete process.env.OPENAI_API_KEY;
      patchling.setEnv('PATCHLING_LLM_API_KEY', undefined);
    });
    const source = code.replace(/from 'patchling(\/\w+)?'/g, (_, name = '') =>
      `from ${JSON.stringify(pathToFileURL(join(root, entries['.' + name].default)).href)}`);
    const file = join(scratch, `example-${number}.mjs`);
    writeFileSync(file, source);
    await import(pathToFileURL(file).href);

    // Simple results in a trailing comment must be what the example prints.
    const shown = [...code.matchAll(/^\s*console\.log\(.*\);(?:\s*\/\/ (.+))?$/gm)];
    for (const [index, [, comment]] of shown.entries()) {
      if (!comment || /^[A-Z][a-z]/.test(comment)) continue; // A sentence.
      const actual = output[index].map(value => (typeof value === 'object' && value
        ? JSON.stringify(value) : String(value).trimEnd())).join(' ');
      const expected = /^[[{]/.test(comment) ? JSON.stringify(Function(`return (${comment})`)())
        : comment.replace(/^'(.*)'$/, '$1');
      assert.equal(actual, expected, comment);
    }
    const calls = /\b(?:await (?:generateDiff|filterRelevant|transform)\()/.test(code);
    assert.equal(requests.length > 0, calls, `provider requests: ${requests}`);
  });
}

test('the README names every export', () => {
  const readme = read('README.md');
  assert.deepEqual(Object.keys(patchling).filter(name => !new RegExp(`\\b${name}\\b`).test(readme)), []);
});

test('the contract page lists every code and hunk reason', () => {
  const page = read('docs/executor-contract.md');
  const codes = new Set(fixture.cases.map(({ anchored }) => anchored.code).filter(Boolean));
  const reasons = new Set();
  for (const { diff, original } of fixture.cases) {
    try {
      for (const { reason } of patchling.planAnchored(diff, original).hunks) reasons.add(reason);
    } catch (error) {
      reasons.add(error.reason);
    }
  }
  for (const { hunks } of partial.cases) {
    for (const { code, reason } of hunks) if (reason !== code) reasons.add(reason);
  }
  reasons.delete(undefined);
  reasons.delete(null);
  assert.ok(codes.size && reasons.size);
  for (const name of [...codes, ...reasons]) assert.ok(page.includes(`| \`${name}\` |`), name);
});

const tracked = 'https://github.com/255BITS/patchling/blob/main/';
/** Headings as GitHub links them. */
const anchors = text => new Set([...text.matchAll(/^#+ (.+)$/gm)]
  .map(([, title]) => title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')));

for (const page of ['README.md', 'rust/README.md', 'AGENTS.md', 'docs/executor-contract.md', 'docs/alternatives.md', 'docs/use-cases.md', 'landing/llms.txt']) {
  test(`links to this repository in ${page} resolve`, () => {
    const links = [...read(page).matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1])
      .map(link => (link.startsWith(tracked) ? [link.slice(tracked.length), ''] : [link, dirname(page)]))
      .filter(([link]) => !/^[a-z]+:/.test(link));
    assert.ok(links.length);
    for (const [link, from] of links) {
      const [path, anchor] = link.split('#');
      const target = path ? join(from, path) : page;
      assert.ok(existsSync(join(root, target)), link);
      if (anchor) assert.ok(anchors(read(target)).has(anchor), link);
    }
  });
}

test('CLAUDE.md imports AGENTS.md', () => assert.equal(read('CLAUDE.md'), '@AGENTS.md\n'));

test('the paths and commands in AGENTS.md exist', () => {
  const text = read('AGENTS.md');
  const spans = [...text.replace(/^```.*?^```$/gms, '').matchAll(/`([^`]+)`/g)].map(match => match[1]);
  const [{ code }] = fences(text).filter(({ language }) => language === 'sh');
  const commands = [...code.trim().split('\n'), ...spans.filter(span => /^(?:npm|node|cargo|python) /.test(span))];
  // The one path of the other repository.
  const paths = spans.filter(span => /^[\w./*-]+$/.test(span) && /\/|\.(?:md|js|json)$/.test(span) && span !== 'tests/fixtures/');
  assert.ok(commands.length > 10 && paths.length > 20);
  for (const path of paths) assert.ok(globSync(path, { cwd: root }).length, path);
  for (const command of commands) {
    const [program, ...words] = command.split(' ');
    assert.ok(['npm', 'node', 'cargo', 'python'].includes(program), command);
    if (program === 'npm' && words[0] === 'run') assert.ok(scripts[words[1]], command);
    for (const word of words) {
      if (/^(?!\.\.)[\w./-]+\/[\w./-]+$/.test(word)) assert.ok(existsSync(join(root, word)), command);
    }
  }
});
