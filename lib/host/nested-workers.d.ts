/**
 * Workers that start nested workers of their own (complete-subagent's `maxDepth: 2`,
 * which the user kept, 2026-12-01). The host settles a subagent as soon as its
 * turn ends, live children or not, so a worker whose turn would close while its
 * nested workers still work is sent back to wait for them with `wait_agent`.
 * @module dsh-assisstant/host/nested-workers
 */
/** The inbox wait tool a worker waits for its nested workers with. */
export declare const WAIT_TOOL = "wait_agent";
/** How often a worker whose turn would close while nested workers work is sent back to wait before it is let be. */
export declare const MAX_KEEPER_NUDGES = 3;
/**
 * @param nested workers - the nested workers still working.
 * @returns the note that sends a worker back to wait for its nested workers.
 */
export declare function keeperNote(nested: readonly string[]): string;
