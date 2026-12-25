import contract from './parity/prompts.json' with { type: 'json' };

export const diffToolPrompt = contract.diffToolPrompt;
export const applySystemPrompt = contract.applySystemPrompt;
export const applyRegionPrompt = contract.applyRegionPrompt;
export const applyReminder = contract.applyReminder;

/**
 * Repeat the system instructions for the listed model families and their variants.
 * @param {string | undefined} model
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @returns {string}
 */
export function modelUserPrompt(model, systemPrompt, userPrompt) {
  const repeat = contract.modelCapabilities.repeatSystemInUser.some(
    (family) => model === family || model?.startsWith(family + '-'),
  );
  return repeat ? systemPrompt + '\n' + userPrompt : userPrompt;
}
