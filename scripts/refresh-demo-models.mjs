// Manual, public metadata only. Lists of IDs live in the two test fixtures.
// Run from this repository. Pass another fixture path to refresh the examples.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const file = process.argv[2] || 'test/fixtures/demo-models.json';
const fixture = JSON.parse(await readFile(file));
const sources = {
  text: 'https://nano-gpt.com/api/v1/models?detailed=true',
  images: 'https://nano-gpt.com/api/v1/image-models',
};
const next = { verifiedOn: new Date().toISOString().slice(0, 10), sources: {}, catalogSha256: {} };
for (const [kind, url] of Object.entries(sources)) {
  if (!fixture[kind]) continue;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  const raw = await response.text();
  const { data } = JSON.parse(raw);
  next.sources[kind] = url;
  const name = kind === 'text' ? 'nanogpt-models.json' : 'nanogpt-image-models.json';
  next.catalogSha256[name] = createHash('sha256').update(raw).digest('hex');
  next[kind] = {};
  for (const id of Object.keys(fixture[kind])) {
    const entry = data.find(row => row.id === id && row.available !== false);
    if (!entry) throw new Error(`Missing or paused model ${id}`);
    const { created, context_length, max_output_tokens, architecture, capabilities,
      reasoning_efforts, pricing, supported_parameters } = entry;
    if (pricing?.currency !== 'USD') throw new Error(`Unknown price units for ${id}`);
    next[kind][id] = kind === 'text'
      ? { created, context_length, max_output_tokens, architecture, capabilities, reasoning_efforts, pricing }
      : { created, capabilities, pricing, resolutions: supported_parameters.resolutions,
          ratios: supported_parameters.aspect_ratio ?? undefined,
          input_image_constraints: supported_parameters.input_image_constraints ?? undefined,
          max_prompt_characters: supported_parameters.max_prompt_characters ?? undefined };
  }
}
await writeFile(file, JSON.stringify(next, null, 2) + '\n');
