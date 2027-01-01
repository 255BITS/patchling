// Batch on stdin so every runtime always receives the same cases.
import { readFileSync } from 'node:fs';
import { applyAnchored, applyPartial, PatchError, planAnchored, smartapplyDetailed, SmartApplyError } from '../src/index.js';

async function smart({ name, original, diff, refused }) {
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

// A generated case can fail in any way. Keep the stable part of each outcome.
async function outcome({ original, diff }, options) {
  const fallback = [];
  const callLlmForApply = path => {
    fallback.push(path);
    throw new Error('differential test reached the model');
  };
  try {
    const { files, results } = await smartapplyDetailed(diff, original, { ...options, callLlmForApply });
    const outcomes = Object.create(null);
    for (const { path, status, code } of results) outcomes[path] = code ?? status;
    return { files, outcomes, fallback };
  } catch (error) {
    if (error instanceof SmartApplyError) return { code: error.code, path: error.path ?? null };
    throw error;
  }
}

function anchored(run) {
  try {
    return run();
  } catch (error) {
    if (error instanceof PatchError) return { code: error.code, path: error.path };
    throw error;
  }
}

// speed.py asks for the fastest of several runs in milliseconds.
function fastest(runs, run) {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

const results = [];
for (const example of JSON.parse(readFileSync(0, 'utf8'))) {
  const { original, diff } = example;
  if (example.runs) {
    results.push(fastest(example.runs, () => applyAnchored(diff, original)));
    continue;
  }
  results.push({
    ...(example.smart && { smart: await smart(example) }),
    ...(example.generated && {
      smart: await outcome(example, {}),
      careful: await outcome(example, { anchoredContext: true }),
      local: await outcome(example, { localOnly: true }),
    }),
    applied: anchored(() => ({ files: applyAnchored(diff, original) })),
    planned: anchored(() => planAnchored(diff, original)),
    partial: applyPartial(diff, original, { accept: example.accept }),
  });
}
process.stdout.write(JSON.stringify(results));
