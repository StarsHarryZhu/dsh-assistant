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

import type { ToolsLike } from './types.ts'

/** A live fence. */
export interface ToolFence {
  /** Recompute the deny list and swap the restriction when it changed. */
  refresh(): void
  /** The tools currently denied. */
  denied(): readonly string[]
  /** Lift the restriction. */
  dispose(): void
}

/**
 * Whether a tool name matches a block list.
 * @param blocked - exact names, or prefixes ending in `*`.
 * @returns the matcher.
 */
export function blockMatcher(blocked: readonly string[]): (name: string) => boolean {
  const exact = new Set(blocked.filter(entry => !entry.endsWith('*')))
  const prefixes = blocked.filter(entry => entry.endsWith('*')).map(entry => entry.slice(0, -1))
  return name => exact.has(name) || prefixes.some(prefix => name.startsWith(prefix))
}

/**
 * Create the fence and apply it once.
 * @param tools - the preset-scoped tools service.
 * @param blocked - gives the global tools the assistant agents must not get now: exact names, or prefixes ending in `*`.
 * @returns the fence.
 */
export function createToolFence(tools: ToolsLike, blocked: () => readonly string[]): ToolFence {
  let current: readonly string[] = []
  let key = ''
  let lift: (() => void) | undefined
  let disposed = false
  const fence: ToolFence = {
    refresh() {
      // Lifting the restriction emits tools/change too; a disposed fence stays down.
      if (disposed) return
      const list = blocked()
      const matches = blockMatcher(list)
      const exact = list.filter(entry => !entry.endsWith('*'))
      const deny = [...new Set([...exact, ...tools.names().restrictable])].filter(name => name !== 'run_code' && matches(name)).sort()
      const next = deny.join('\n')
      if (next === key) return
      // restrict() and its disposer both emit tools/change synchronously, which
      // calls refresh() again: record the new key first so that call returns,
      // and put the new restriction in place before lifting the old one.
      key = next
      current = deny
      const previous = lift
      lift = deny.length === 0 ? undefined : tools.restrict({ deny })
      previous?.()
    },
    denied: () => current,
    dispose() {
      disposed = true
      key = ''
      current = []
      const previous = lift
      lift = undefined
      previous?.()
    },
  }
  fence.refresh()
  return fence
}
