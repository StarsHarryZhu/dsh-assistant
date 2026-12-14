/**
 * Keep the global tools the assistant must not have out of its agents.
 *
 * The policy plugin is mounted once for the preset, and a restriction in its
 * scope applies to every agent composed from the preset. It is a deny list of
 * the global tools that match the role's block list (exact names, or prefixes
 * written with a trailing `*`); every other global tool, from any plugin, gets
 * through, so a newly installed plugin works in the assistant at once (the
 * user's choice, 2026-11-30, replacing an allow list). The list is recomputed
 * whenever the tool registry changes, since plugins register tools late. The
 * global names come from `names()`; an exact name on the block list is denied
 * even before a plugin registers it, which the host allows, so no late tool
 * slips through between its registration and the next refresh. `restrict`
 * refuses to name `run_code`, so it is never denied. Tools registered by the
 * preset's own rows are not global and never reach the list.
 * @module dsh-assisstant/host/tool-fence
 */
import type { ToolsLike } from './types.ts';
/** A live fence. */
export interface ToolFence {
    /** Recompute the deny list and swap the restriction when it changed. */
    refresh(): void;
    /** The tools currently denied. */
    denied(): readonly string[];
    /** Lift the restriction. */
    dispose(): void;
}
/**
 * Whether a tool name matches a block list.
 * @param blocked - exact names, or prefixes ending in `*`.
 * @returns the matcher.
 */
export declare function blockMatcher(blocked: readonly string[]): (name: string) => boolean;
/**
 * Create the fence and apply it once.
 * @param tools - the preset-scoped tools service.
 * @param blocked - gives the global tools the assistant agents must not get now: exact names, or prefixes ending in `*`.
 * @returns the fence.
 */
export declare function createToolFence(tools: ToolsLike, blocked: () => readonly string[]): ToolFence;
