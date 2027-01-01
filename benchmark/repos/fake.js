import { applyPatchToFile } from '../../src/index.js';

/** A diff that applies and changes nothing useful. */
function wrongDiff(task, source) {
  const path = task.visible[0];
  const [first, second, third] = source.visible[path].split('\n');
  const comment = (task.language === 'python' ? '#' : '//') + ' Unrelated change.';
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,4 @@\n ${first}\n+${comment}\n ${second}\n ${third}\n`;
}

/** The reference diff as if it came from an older copy: shifted line numbers and one stale context line per hunk. */
function staleDiff(source) {
  let pending = false;
  return source.patch.split('\n').map(line => {
    if (line.startsWith('@@')) {
      pending = true;
      return line.replace(/^@@ -(\d+)(.*?)\+(\d+)/, (_, from, middle, to) => `@@ -${+from + 7}${middle}+${+to + 7}`);
    }
    if (!pending || !/^ .*\w/.test(line)) return line;
    pending = false;
    return line + ' older text';
  }).join('\n');
}

/** Answer a repair request with the reference edit. */
function repaired(source, message) {
  const path = /^File: (.*)$/m.exec(message)[1];
  const [, kind, content] = /\n(File contents|Excerpt):\n```\n(.*?)\n```\n\nDiff to apply:/s.exec(message);
  if (kind === 'File contents') return source.after[path];
  const changes = text => text.split('\n').filter(line => /^[+-]/.test(line)).join('\n');
  const asked = changes(/\nDiff to apply:\n```diff\n(.*?)\n```\n/s.exec(message)[1]);
  const [, ...hunks] = source.patch.slice(source.patch.indexOf(`+++ b/${path}`)).split(/^diff --git /m)[0].split(/^(?=@@)/m);
  return applyPatchToFile(content, hunks.find(hunk => changes(hunk) === asked)) ?? content;
}

const fence = diff => 'Here is the change.\n\n```diff\n' + diff + '```\n';

/** Scripted models. `expected` lists the outcomes that show the runner works. */
export const scripts = {
  reference: { expected: ['pass'], reply: (task, source) => fence(source.patch) },
  wrong: { expected: ['fail'], reply: (task, source) => fence(wrongDiff(task, source)) },
  stale: { expected: ['pass', 'refused'], reply: (task, source) => fence(staleDiff(source)) },
  refusal: { expected: ['no_diff'], reply: () => 'I cannot help with this request.' },
  cut: { expected: ['no_diff'], reply: (task, source) => fence(source.patch).slice(0, 120), finish: 'length' },
};

/** Stands in for fetch, below the budget and the recorder, so a check covers both. */
export function fakeSend(name, sources) {
  const { reply, finish = 'stop' } = scripts[name];
  return async (url, init, { task, stage }) => {
    const source = sources.get(task.id);
    const { messages } = JSON.parse(init.body);
    const content = stage === 'repair' ? repaired(source, messages.at(-1).content) : reply(task, source);
    return Response.json({
      choices: [{ message: { role: 'assistant', content }, finish_reason: finish }],
      usage: { prompt_tokens: Math.ceil(JSON.stringify(messages).length / 4), completion_tokens: Math.ceil(content.length / 4) },
    });
  };
}
