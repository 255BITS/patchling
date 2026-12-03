// The G05 paid cohort, chosen from public provenance and input size before grading.
// Usage: node benchmark/compare/sample.js benchmark/rescued/corpus.json > subset.json
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const cases = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const sources = new Map();
for (const item of cases) {
  const bytes = Object.values(item.original).reduce((sum, file) => sum + Buffer.byteLength(file),
    Buffer.byteLength(item.patch));
  if (bytes > 4096) continue;
  const source = item.provenance.source;
  if (!sources.has(source)) sources.set(source, [[], []]);
  const rank = createHash('sha256').update(item.id).digest('hex');
  sources.get(source)[Number(bytes > 1024)].push({ item, rank });
}
const groups = [...sources.keys()].sort().map((key) => sources.get(key));
for (const bands of groups) {
  for (const band of bands) band.sort((a, b) => a.rank.localeCompare(b.rank));
}
const sample = [];
for (let round = 0; sample.length < 6; round++) {
  const previous = sample.length;
  for (const bands of groups) {
    const candidate = bands[round % 2].shift() ?? bands[(round + 1) % 2].shift();
    if (candidate) sample.push(candidate.item);
    if (sample.length === 6) break;
  }
  if (previous === sample.length) break;
}
if (!sample.length) throw new Error('No eligible cases');
console.log(JSON.stringify(sample, null, 2));
