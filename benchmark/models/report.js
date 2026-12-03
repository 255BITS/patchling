import { models, tasks, suiteSha256 } from './suite.js';

export function renderReport(manifest, trials, format = 'markdown') {
  const modelIds = manifest.roster.map(m => m.id);
  if (manifest.schema !== 1 || manifest.suiteSha256 !== suiteSha256 ||
      modelIds.length !== models.length || !models.every((id, i) => modelIds[i] === id)) {
    throw new Error('Run the report from the matching benchmark revision.');
  }
  const taskIds = new Set(tasks.map(task => task.id));
  const expected = modelIds.length * taskIds.size;
  const seen = new Set();
  for (const row of trials) {
    const key = row.model + ':' + row.task;
    if (!modelIds.includes(row.model) || !taskIds.has(row.task) || seen.has(key)) {
      throw new Error('Unknown or duplicate model/task pair: ' + key);
    }
    seen.add(key);
  }
  if (seen.size !== expected) throw new Error('Incomplete run: ' + seen.size + '/' + expected + ' trials');

  const headers = ['NanoGPT model', 'Applied and correct', 'Repair calls', 'Billed USD', 'List-price USD¹', 'Median time²'];
  const results = manifest.roster.map(({ id, prompt, completion }) => {
    const group = trials.filter(t => t.model === id);
    const correct = group.filter(t => t.outcome === 'correct').length;
    const calls = group.flatMap(t => t.calls);
    const repairs = calls.filter(c => c.stage === 'repair').length;
    const valid = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
    const billed = calls.every(c => valid(c.billedUsd))
      ? '$' + calls.reduce((sum, c) => sum + c.billedUsd, 0).toFixed(5) : 'unknown';
    const list = calls.every(c => valid(c.input) && valid(c.output))
      ? '$' + (calls.reduce((sum, c) => sum + c.input * prompt + c.output * completion, 0) / 1e6).toFixed(5)
      : 'unknown';
    const times = group.map(t => t.latencyMs).sort((a, b) => a - b);
    const mid = Math.floor(times.length / 2);
    const medianSeconds = (times[mid - 1] + times[mid]) / 2000; // fixed 30 per model
    return { correct, cells: [id, correct + '/' + group.length + ' (' + (correct / group.length * 100).toFixed(1) + '%)',
      String(repairs), billed, list, medianSeconds.toFixed(2) + ' s'] };
  }).sort((a, b) => b.correct - a.correct || a.cells[0].localeCompare(b.cells[0]));

  const date = new Date(manifest.startedAt).toISOString().slice(0, 10);
  const title = 'Patchling JS · NanoGPT transformations · ' + date + ' UTC';
  const note = '¹ Total for 30 tasks, including repairs. List price uses reported tokens and catalog rates. Unknown means at least one call lacked data. ² End-to-end median over all 30 attempts, including failures.';
  if (format === 'html') {
    // All cell strings come from the pinned roster, numeric metrics and fixed labels.
    const tableRow = (cells, tag) => '<tr>' + cells.map(c => '<' + tag + '>' + c + '</' + tag + '>').join('') + '</tr>';
    return '<table>\n<caption>' + title + '</caption>\n<thead>' + tableRow(headers, 'th') +
      '</thead>\n<tbody>\n' + results.map(r => tableRow(r.cells, 'td')).join('\n') + '\n</tbody>\n</table>\n<p>' + note + '</p>';
  }
  if (format !== 'markdown') throw new Error('Expected markdown or html.');
  const tableRow = cells => '| ' + cells.join(' | ') + ' |';
  return [title, '', tableRow(headers), tableRow(headers.map(() => '---')), ...results.map(r => tableRow(r.cells)), '', note].join('\n');
}
