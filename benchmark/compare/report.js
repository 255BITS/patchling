// Summarize published case rows or a finished runner JSONL without making calls.
import { readFileSync } from 'node:fs';
import { table } from './methods.js';

const rows = [];
const ids = new Set();
for (const path of process.argv.slice(2)) {
  const records = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  if (records.at(-1)?.event !== 'complete') throw new Error(`Incomplete run file: ${path}`);
  for (const row of records.filter((record) => record.event === 'case')) {
    const key = JSON.stringify([row.method, row.id]);
    if (ids.has(key)) throw new Error(`Duplicate case measurement: ${key}`);
    ids.add(key);
    rows.push(row);
  }
}
if (!rows.length) throw new Error('Supply one or more JSONL files containing case measurements');
console.log(table(rows));
