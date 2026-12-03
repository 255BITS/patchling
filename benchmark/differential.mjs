// Batch on stdin so both runtimes always receive the same cases.
import { readFileSync } from 'node:fs';
import { smartapplyDetailed, SmartApplyError } from '../src/index.js';

async function run({ name, original, diff, refused }) {
  const fallback = [];
  const stop = 'differential test reached the model';
  try {
    const { files, results } = await smartapplyDetailed(diff, original, {
      callLlmForApply(path) {
        fallback.push(path);
        throw new Error(stop);
      },
    });
    const outcomes = Object.create(null);
    for (const { path, status, error } of results) {
      if (status === 'failed' && error !== stop && !refused) {
        throw new Error(`${name}: ${path}: ${error}`);
      }
      outcomes[path] = status;
    }
    return { files, outcomes, fallback };
  } catch (error) {
    if (refused && error instanceof SmartApplyError) return { refused: true, fallback };
    throw error;
  }
}

const results = [];
for (const example of JSON.parse(readFileSync(0, 'utf8'))) {
  results.push(await run(example));
}
process.stdout.write(JSON.stringify(results));
