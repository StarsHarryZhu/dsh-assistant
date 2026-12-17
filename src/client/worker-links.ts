/** Native child conversation links shared by the board and the Session panel. */
import type { PanelActivitiesLike, PanelActivityItem, PanelGotoAction } from './host.ts'

export type WorkerLinks = ReadonlyMap<string, PanelGotoAction>

/** The hub also reports our own task rows. Only native link changes matter. */
export function watchWorkerLinks(items: NonNullable<PanelActivitiesLike['items']>, sessionId: string, notify: (links: WorkerLinks) => void): () => void {
  let current: WorkerLinks = new Map()
  let previous: readonly Pick<PanelActivityItem, 'id' | 'action'>[] | undefined
  const update = (): void => {
    const rows = items.getSnapshot().get(sessionId)?.get('subagents')
    if (rows === previous) return
    previous = rows
    const links = new Map<string, PanelGotoAction>()
    for (const row of rows ?? []) {
      if (row.action?.kind === 'goto') links.set(row.id, row.action)
    }
    // Running workers update their timings and usage without changing the handler.
    if (links.size === current.size && [...links].every(([id, action]) => current.get(id)?.onClick === action.onClick)) return
    current = links
    notify(links)
  }
  const stop = items.subscribe(update)
  update()
  return stop
}
