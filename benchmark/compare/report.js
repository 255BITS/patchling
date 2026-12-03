// Summarize published case rows or a finished runner JSONL without making calls.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { table } from './methods.js';

const rows = [];
const ids = new Set();
const { values, positionals } = parseArgs({ options: { paired: { type: 'boolean' } }, allowPositionals: true });
for (const path of positionals) {
  const records = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const cases = records.filter((record) => record.event === 'case');
  const end = records.at(-1);
  if (end?.event !== 'complete' || end.rows !== cases.length) throw new Error(`Incomplete run file: ${path}`);
  for (const row of cases) {
    const key = JSON.stringify([row.method, row.id]);
    if (ids.has(key)) throw new Error(`Duplicate case measurement: ${key}`);
    ids.add(key);
    rows.push(row);
  }
}
if (!rows.length) throw new Error('Supply one or more JSONL files containing case measurements');
let selected = rows;
if (values.paired) {
  const methods = new Set(rows.map((row) => row.method));
  selected = rows.filter((row) => [...methods].every((method) => ids.has(JSON.stringify([method, row.id]))));
  if (!selected.length) throw new Error('There are no cases in common across all methods');
}
console.log(table(selected));
