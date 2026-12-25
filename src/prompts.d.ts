export declare const diffToolPrompt: string;
export declare const applySystemPrompt: string;
export declare const applyRegionPrompt: string;
export declare const applyReminder: string;
/**
 * Repeat the system instructions for the listed model families and their variants.
 * @param {string | undefined} model
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @returns {string}
 */
export declare function modelUserPrompt(model: string | undefined, systemPrompt: string, userPrompt: string): string;
