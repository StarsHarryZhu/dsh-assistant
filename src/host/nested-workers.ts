/**
 * Workers that start nested workers of their own (complete-subagent's `maxDepth: 2`,
 * which the user kept, 2026-12-01). From 0.2.2-rc.2 the host settles a subagent
 * as soon as its turn ends, so a worker whose turn would close while its nested workers
 * still work is sent back to wait for them; hosts without `wait_agent` keep a
 * subagent with live children from settling, and there it ends its turn on purpose.
 * @module dsh-assisstant/host/nested-workers
 */

import { SYSTEM_PREFIX } from './watchdog.ts'

/** The inbox wait tool a worker waits for its nested workers with, on hosts that have it. */
export const WAIT_TOOL = 'wait_agent'

/** How often a worker whose turn would close while nested workers work is sent back to wait before it is let be. */
export const MAX_KEEPER_NUDGES = 3

/**
 * @param nested workers - the nested workers still working.
 * @returns the note that sends a worker back to wait for its nested workers.
 */
export function keeperNote(nested: readonly string[]): string {
  return `${SYSTEM_PREFIX} The workers you started, ${nested.join(', ')}, are still working. Do not write your report yet: call ${WAIT_TOOL} until every one of them has reported, then finish.`
}
