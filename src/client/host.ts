/**
 * The slice of host slot props and client services the browser half reads,
 * as structural types. The browser half imports no harness package, not even
 * for types; fields are optional where an older host or another composition
 * may leave them out, and the page degrades instead of throwing.
 * @module dsh-assisstant/client/host
 */

/** Bound translator for this plugin's namespace. */
import type { SessionListLike, SnapshotStoreLike, WorkspaceListLike } from './hidden-sessions.ts'

export type Translate = (key: string, params?: Record<string, unknown>) => string

/** An observable snapshot (`ObservableSnapshot` of `@deepseek-ai/dsh-client-store`). */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** A settings path edit (`SettingsPathOpView`). */
export type PathOp = { op: 'set'; path: string[]; value: unknown } | { op: 'unset'; path: string[] }

/** One snapshot of a settings form (`ConfigFormSnapshot`). */
export interface FormSnapshotLike {
  readonly status?: 'loading' | 'ready' | 'unavailable'
  readonly value?: Record<string, unknown>
  readonly revision?: number
  readonly writable?: boolean
}

/** One settings form (`ConfigForm`). */
export interface ConfigFormLike extends Observable<FormSnapshotLike> {
  mutate(ops: readonly PathOp[], expectedRevision?: number): Promise<boolean>
}

/** The settings forms service. */
export interface ConfigFormsLike {
  get(entryId: string): ConfigFormLike
}

/** A remote call result (`RemoteResult`). */
export interface RemoteResultLike<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly code?: string; readonly message?: string }
}

/** One model of the catalog (`ModelCatalogModel`). */
export interface CatalogModel {
  readonly id: string
  readonly name?: string
  readonly reasoning?: {
    readonly efforts: readonly { readonly id: string; readonly name: string }[]
    readonly defaultEffort?: string
  }
}

/** One provider group of the catalog. */
export interface CatalogGroup {
  readonly id: string
  readonly name?: string
  readonly models: readonly CatalogModel[]
}

/** One conversation's model, effort included. */
export interface ModelSelectionLike {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** One conversation's model choice, shared with its composer (`ModelDirectory` of `@deepseek-ai/dsh-client-ui-model-selection`). */
export interface ModelDirectoryLike {
  readonly store: Observable<{ readonly current: ModelSelectionLike | null; readonly groups: readonly CatalogGroup[] }>
  load(): Promise<unknown>
  select(selection: ModelSelectionLike): Promise<{ readonly ok: boolean }>
}

/** `ctx.modelDirectories`. */
export interface ModelDirectoriesLike {
  directoryFor(sessionId: string): ModelDirectoryLike
}

/** One page of a workspace file (`WorkspaceFileText`). */
export interface WorkspaceFileTextLike {
  readonly text: string
  readonly eof?: boolean
  readonly offset?: number
  readonly lines?: number
  readonly version?: string
}

/** Desktop assistants use local folders. RC1 selects the local host when hostId is omitted. */
export interface WorkspaceLocation {
  readonly path: string
}

/** Join a workspace-relative record or picture name without using Node in the browser. */
export function workspacePath(cwd: string | undefined, relative: string): string | undefined {
  if (!cwd || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/u.test(cwd)) return undefined
  if (relative.split(/[\\/]/u).some(part => !part || part === '.' || part === '..')) return undefined
  const windows = !cwd.startsWith('/') && cwd.includes('\\')
  const root = cwd.replace(/[\\/]+$/u, '')
  return windows ? `${root}\\${relative.replaceAll('/', '\\')}` : `${root}/${relative}`
}

/** `ctx.remote.workspaceFiles`, reduced to reading a file of a session's workspace. */
export interface WorkspaceFilesLike {
  /** The location contains an absolute path. The range counts lines from 1. */
  read(sessionId: string, location: WorkspaceLocation, range: { readonly offset?: number; readonly limit?: number }, signal?: AbortSignal): Promise<RemoteResultLike<WorkspaceFileTextLike>>
  /** A whole file's bytes, for the schedule picture. */
  readBytes?(sessionId: string, location: WorkspaceLocation, options: Record<string, never>, signal?: AbortSignal): Promise<RemoteResultLike<{ readonly data: ArrayLike<number> }>>
}

/** The model catalog shared with the host's composer in 0.4.0. */
export interface RemoteModelsLike {
  catalog(): Promise<RemoteResultLike<{ groups: readonly CatalogGroup[] }>>
}

/** `ctx.sessions` (`ISessions`), reduced to who retains a session. */
export interface SessionsLike {
  retainInfo(id: string): Observable<{ readonly retainedBy: Readonly<Record<string, number | undefined>> }>
  /** The session list the host's sidebar draws. */
  readonly list?: SnapshotStoreLike<SessionListLike>
}

/** `ctx.workspaces` (`WorkspaceController`). */
export interface WorkspacesLike {
  readonly list?: SnapshotStoreLike<WorkspaceListLike>
}

/** `ctx.layout` (`LayoutService`). */
export interface LayoutLike {
  readonly panelInfo: Observable<{ readonly activePanelId: string | null }>
  selectPanel(panelId: string | null): void
}

/** `ctx.uiWorkspace` (`UiWorkspace`). */
export interface UiWorkspaceLike {
  /** The host's folder chooser; null when the user cancels it. */
  pickDirectory(): Promise<string | null>
  archiveSession(sessionId: string): Promise<void>
  /** Show the session in the host's conversation view and return the main area to it. */
  openSession(sessionId: string): void
}

/** The client context services the browser half uses. */
export interface ClientContextLike {
  get?(name: string): unknown
  effect?(execute: () => (() => void) | void, label?: string): unknown
  inject?(deps: string[], callback: (scope: ClientContextLike) => void): unknown
}

/** The slot registry service. */
export interface SlotsLike {
  inject(name: string, callback: () => (() => void) | void): unknown
  register(options: Record<string, unknown>, component: unknown): () => void
}

/** Where an item of a Session panel activity is in its life (`SessionPanelActivityItemStatus`). */
export type PanelActivityStatus = 'running' | 'attention' | 'waiting' | 'done' | 'failed' | 'canceled' | 'inactive'

/** The panel renders a goto as a button and closes the overlay after navigating. */
export interface PanelGotoAction {
  readonly kind: 'goto'
  readonly onClick: () => void
}

/** One row of a Session panel activity (`SessionPanelActivityItem`, the fields this plugin uses). */
export interface PanelActivityItem {
  readonly id: string
  readonly status: PanelActivityStatus
  readonly text: string
  readonly action?: PanelGotoAction | { readonly kind: 'expand' }
  /** Epoch ms the item entered its status, or null for no time. */
  readonly time?: number | null
  /** The hover card: title, the status word, and lines under it. */
  readonly details?: { readonly title?: string; readonly statusText?: string; readonly description?: readonly string[] }
}

/** `ctx.sessionPanelActivities` of the host's Session panel. */
export interface PanelActivitiesLike {
  /** Keep native worker rows available while the Session panel is closed. */
  hold?(sessionId: string): () => void
  /** Desktop's live activity rows, keyed first by session, then by section. */
  readonly items?: Observable<ReadonlyMap<string, ReadonlyMap<string, readonly Pick<PanelActivityItem, 'id' | 'action'>[]>>>
  register(activity: {
    readonly id: string
    readonly title: () => string
    readonly order?: number
    readonly showOnIsland?: boolean
    readonly observe: (sessionId: string) => Observable<readonly PanelActivityItem[]>
  }): () => void
}

/** The locale service. */
export interface LocaleLike {
  register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void
}
