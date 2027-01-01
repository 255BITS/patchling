const outcomes = ['pass', 'fail', 'refused', 'wrong_edit', 'no_diff', 'error'];
const headings = ['Passed', 'Failed', 'Refused', 'Wrong edit', 'No diff', 'Error'];

/** 95% Wilson interval. It stays honest for a dozen tasks, unlike a plain percentage. */
export function interval(passed, count) {
  if (!count) return [0, 1];
  const z = 1.96, rate = passed / count, scale = 1 + z * z / count;
  const middle = (rate + z * z / (2 * count)) / scale;
  const half = z * Math.sqrt(rate * (1 - rate) / count + z * z / (4 * count * count)) / scale;
  return [Math.max(0, middle - half), Math.min(1, middle + half)];
}

const percent = value => Math.round(value * 100) + '%';

/** Turn a journal into a table. Every planned task counts, so a run that stopped early cannot look better. */
export function report(rows) {
  const [header, ...rest] = rows;
  if (header?.type !== 'run' || header.schema !== 1) throw new Error('This is not a run journal.');
  const trials = rest.filter(row => row.type === 'trial');
  const end = rest.find(row => row.type === 'end');
  const table = cells => `| ${cells.join(' | ')} |`;
  const lines = [
    `Patchling ${header.patchling} (${header.revision.slice(0, 10)}), ${header.kind} run, ${header.startedAt.slice(0, 10)}, ${header.tasks.length} tasks`, '',
    table(['Model', 'Mode', ...headings, 'Pass rate (95% interval)', 'Repair calls', 'Tokens in / out', 'List price']),
    table(Array(11).fill('---')),
  ];
  for (const model of header.models) {
    for (const mode of header.modes) {
      const group = trials.filter(row => row.model === model && row.mode === mode);
      if (new Set(group.map(row => row.task)).size !== group.length) throw new Error(`Duplicate trial for ${model} ${mode}.`);
      const counts = Object.fromEntries(outcomes.map(outcome => [outcome, group.filter(row => row.outcome === outcome).length]));
      counts.error += header.tasks.length - group.length;
      const [low, high] = interval(counts.pass, header.tasks.length);
      const sum = field => group.reduce((total, row) => total + row[field], 0);
      lines.push(table([model, mode, ...outcomes.map(outcome => counts[outcome]),
        `${percent(counts.pass / header.tasks.length)} (${percent(low)} to ${percent(high)})`, sum('repairs'),
        `${sum('inputTokens')} / ${sum('outputTokens')}`, group.some(row => row.usd === null) ? 'unknown' : `$${sum('usd').toFixed(4)}`]));
    }
  }
  const disagree = [...new Set(trials.filter(row => row.disagrees).map(row => `${row.model} ${row.task}`))];
  if (disagree.length) lines.push('', `The modes made different edits from the same diff: ${disagree.join(', ')}.`);
  const adapted = trials.filter(row => row.edit === 'adapted').map(row => `${row.model} ${row.mode} ${row.task} (${row.outcome})`);
  if (adapted.length) lines.push('', `Check by hand, some changed lines differ from the diff: ${adapted.join(', ')}.`);
  if (!end?.complete) lines.push('', `Incomplete run${end?.reason ? `: ${end.reason.replace(/\.$/, '')}` : ''}. Missing trials count as errors.`);
  return lines.join('\n');
}
