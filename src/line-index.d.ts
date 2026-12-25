/** Line lookup for one immutable file. Each map is built on first use. */
export declare class LineIndex {
    lines: string[];
    /** @type {Map<string, number[]> | null} */
    positions: Map<string, number[]> | null;
    /** @type {Map<string, string[]> | null} */
    bodies: Map<string, string[]> | null;
    /** @type {Map<string, number> | null} */
    labels: Map<string, number> | null;
    /** @param {string[]} lines */
    constructor(lines: string[]);
    /** Rows holding each distinct line, in ascending order. */
    get rows(): Map<string, number[]>;
    /** @param {string | null} text @returns {number[]} */
    at(text: string | null): number[];
    /** The distinct lines which equal `text` apart from leading blanks. @param {string} text */
    reindented(text: string): string[];
    /** The only row whose trimmed text is `label`, or -1. @param {string} label */
    labelRow(label: string): number;
    /**
     * Ascending starts of `block` allowed by its rarest line. The caller compares
     * the other lines. Lines after the first two may sit up to `slack` rows lower.
     * @param {string[]} block
     * @param {number} [slack]
     */
    starts(block: string[], slack?: number): Generator<number, void, unknown>;
}
/** Building an index costs more than about a dozen searches. @param {unknown[]} hunks */
export declare const worthIndexing: (hunks: unknown[]) => boolean;
/**
 * Ascending sites of `block` at or after `from` and before `to`. The line which
 * failed last is tried first, so repetitive content is not compared in full at
 * every row.
 * @param {string[]} lines
 * @param {string[]} block
 * @param {number} [from]
 * @param {number} [to]
 */
export declare function blockSites(lines: string[], block: string[], from?: number, to?: number): Generator<number, void, unknown>;
/**
 * The same sites, found through an index.
 * @param {LineIndex} index
 * @param {string[]} block
 * @param {number} from
 */
export declare function indexedSites(index: LineIndex, block: string[], from: number): Generator<number, void, unknown>;
