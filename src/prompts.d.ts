/**
 * Repeat the system instructions for the listed model families and their variants.
 * @param {string | undefined} model
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @returns {string}
 */
export function modelUserPrompt(model: string | undefined, systemPrompt: string, userPrompt: string): string;
export const diffToolPrompt: string;
export const applySystemPrompt: string;
export const applyRegionPrompt: string;
export const applyReminder: string;
