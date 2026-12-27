/**
 * dsh-assisstant browser half:
 *
 * - the「助理」row in the left sidebar and its page in the main area (both
 *   under the id `dsh-assisstant`, registered and removed together): the row
 *   opens an assistant's conversation, and the page holds the form that
 *   creates one;
 * - a pointer to the assistant settings on the Plugins screen;
 * - plain titles for the record tools' calls in the conversation;
 * - assistant conversations left out of the host's session lists;
 * - while the host's conversation view shows an assistant conversation: the header
 *   menu that switches assistants or creates one, the task board, the IM tab,
 *   and the assistant's own settings tab among its view tabs, and a root attribute
 *   that hides the composer's permission picker (the host pins it anyway);
 * - the task board's tasks in place of Subagents in the assistant's Session panel.
 *
 * Assistant conversations use the host's own conversation view, so plugins that
 * change that view reach them too; the tools stay isolated on the host side.
 * Each contribution is an effect of this plugin's context and is skipped
 * (logged) if its host seat is missing.
 * @module dsh-assisstant/client
 */

import { RECORD_TOOLS } from '../shared/record-tools.ts'
import { PACKAGE_NAME, PANEL_ID, PLUGIN_ID, PRESET_ID, WORKER_PRESET_ID, readPeople } from '../shared/settings.ts'
import type {
  ClientContextLike,
  ConfigFormLike,
  ConfigFormsLike,
  LayoutLike,
  LocaleLike,
  ModelDirectoriesLike,
  PanelActivitiesLike,
  RemoteModelsLike,
  SessionsLike,
  SlotsLike,
  UiWorkspaceLike,
  WorkspaceFilesLike,
  WorkspacesLike,
} from './host.ts'
import { rememberAssistant } from './assistants.ts'
import { BoardFiles } from './board-files.ts'
import { createBoardView } from './board.tsx'
import { hideSessionRows, hideWorkspaceMembers } from './hidden-sessions.ts'
import type { SnapshotStoreLike, WorkspaceListLike } from './hidden-sessions.ts'
import { createImView } from './im.tsx'
import { en, fallbackT, zh } from './locales.ts'
import { createMainPage, type PageRequest } from './page.tsx'
import { createImageRow } from './image-row.tsx'
import { RecordRow } from './record-row.tsx'
import { createAssistantSettings, SettingsNotice } from './settings.tsx'
import { watchSilentTurns } from './silent-turns.ts'
import { createSwitcher } from './switcher.tsx'
import { registerTaskActivity } from './task-activity.ts'
import css from './styles.css'

declare const require: (request: string) => unknown

export const name = PACKAGE_NAME
export const inject = ['slots', 'locale']

/** Root attribute present while the conversation view shows an assistant conversation. */
export const ASSISTANT_ATTRIBUTE = 'data-dsh-assisstant-session'

/** Ids of the view tabs added to assistant conversations. */
export const VIEW_IDS = { board: 'dsh-assisstant-board', im: 'dsh-assisstant-im', settings: 'dsh-assisstant-settings' } as const

/** Their places among the view tabs: Chat is 0, Trajectory 10, plugin tabs from 20 (Context 20, Stats 40). */
export const VIEW_ORDER = { board: 11, im: 12, settings: 13 } as const

/** Id of the header menu and its place among the header's actions, ahead of the preset label (-10). */
export const SWITCHER = { id: 'dsh-assisstant-switcher', order: -20 } as const

// Reuse the Plugins page image at the size reserved by the sidebar.
function AssistantIcon(props: { size?: number }) {
  const size = props.size ?? 16
  const react = require('react') as typeof import('react')
  return react.createElement('img', {
    src: require('./icon.png') as string, alt: '', 'aria-hidden': true, draggable: false, width: size, height: size,
  })
}

/**
 * Follow which assistant conversation, if any, the host's conversation view holds.
 * @param deps - the session retain info and the form with the assistant list.
 * @param onChange - called with the held assistant session id, or undefined, whenever that changes.
 * @returns the cleanup.
 */
export function watchAssistantView(deps: { sessions: SessionsLike; form: ConfigFormLike }, onChange: (sessionId: string | undefined) => void): () => void {
  let subscriptions: (() => void)[] = []
  let shown: string | undefined
  const check = (): void => {
    const held = readPeople(deps.form.getSnapshot().value?.people)
      .map(person => person.sessionId)
      .find(sessionId => sessionId !== undefined && (deps.sessions.retainInfo(sessionId).getSnapshot().retainedBy.mainView ?? 0) > 0)
    if (held === shown) return
    shown = held
    onChange(held)
  }
  const watchPeople = (): void => {
    for (const dispose of subscriptions) dispose()
    subscriptions = readPeople(deps.form.getSnapshot().value?.people)
      .filter(person => person.sessionId !== undefined)
      .map(person => deps.sessions.retainInfo(person.sessionId as string).subscribe(check))
    check()
  }
  const disposeForm = deps.form.subscribe(watchPeople)
  watchPeople()
  return () => {
    disposeForm()
    for (const dispose of subscriptions) dispose()
    if (shown !== undefined) onChange(undefined)
  }
}

/**
 * Register the browser contributions.
 * @param ctx - the plugin's client context.
 */
export function apply(ctx: ClientContextLike): void {
  const slots = ctx.get?.('slots') as SlotsLike | undefined
  const locale = ctx.get?.('locale') as LocaleLike | undefined
  if (slots === undefined) {
    console.error(`${PLUGIN_ID}: the slots service is missing, so the assistant page cannot render`)
    return
  }
  let models: RemoteModelsLike | undefined

  guard('dictionaries', () => {
    if (locale !== undefined) ctx.effect?.(() => locale.register(PACKAGE_NAME, { zh, en }), `${PACKAGE_NAME}: dictionaries`)
  })
  guard('styles', () => {
    ctx.effect?.(() => mountStyles(css), `${PLUGIN_ID}: styles`)
  })
  let files: WorkspaceFilesLike | undefined
  let assistantFolder: ((session: string) => string | undefined) | undefined
  guard('record rows', () => {
    const ImageRow = createImageRow({
      files: () => files,
      folderFor: session => assistantFolder?.(session),
      sessionId: () => (typeof document === 'undefined' ? undefined : document.documentElement.getAttribute(ASSISTANT_ATTRIBUTE) ?? undefined),
    })
    slots.inject('tool.call.toolview', () => {
      const disposers = RECORD_TOOLS.map(key => slots.register({ name: 'tool.call.toolview', key, locale: PACKAGE_NAME }, key === 'schedule_image' ? ImageRow : RecordRow))
      return () => { for (const dispose of disposers) dispose() }
    })
  })
  let directories: ModelDirectoriesLike | undefined
  /** The host's standard workspaces, for the settings tab's takeover list. */
  let workspaceList: SnapshotStoreLike<WorkspaceListLike> | undefined
  guard('model directories', () => {
    ctx.inject?.(['modelDirectories'], (scope) => {
      const service = scope.get?.('modelDirectories') as ModelDirectoriesLike | undefined
      directories = service
      scope.effect?.(() => () => { if (directories === service) directories = undefined }, `${PLUGIN_ID}: model directories`)
    })
  })
  guard('model catalog', () => {
    ctx.inject?.(['remote', 'remote:models'], (scope) => {
      const service = (scope.get?.('remote') as { models?: RemoteModelsLike } | undefined)?.models
      models = service
      scope.effect?.(() => () => { if (models === service) models = undefined }, `${PLUGIN_ID}: model catalog`)
    })
  })
  guard('standard workspaces', () => {
    ctx.inject?.(['workspaces'], (scope) => {
      const list = (scope.get?.('workspaces') as WorkspacesLike | undefined)?.list
      workspaceList = list
      scope.effect?.(() => () => { if (workspaceList === list) workspaceList = undefined }, `${PLUGIN_ID}: standard workspaces`)
    })
  })
  guard('workspace files', () => {
    // Each remote namespace is its own service: reading one without its inject throws.
    ctx.inject?.(['remote', 'remote:workspaceFiles'], (scope) => {
      const service = (scope.get?.('remote') as { workspaceFiles?: WorkspaceFilesLike } | undefined)?.workspaceFiles
      files = service
      scope.effect?.(() => () => { if (files === service) files = undefined }, `${PLUGIN_ID}: workspace files`)
    })
  })
  guard('pages', () => {
    ctx.inject?.(['configForms'], (scope) => {
      const forms = scope.get?.('configForms') as ConfigFormsLike | undefined
      const scopedSlots = (scope.get?.('slots') as SlotsLike | undefined) ?? slots
      if (forms === undefined) return
      const form = forms.get(PLUGIN_ID)
      scopedSlots.inject('plugins.bundle.config', () => scopedSlots.register(
        { name: 'plugins.bundle.config', key: PACKAGE_NAME, locale: PACKAGE_NAME },
        SettingsNotice,
      ))
      const workspace = (): UiWorkspaceLike | undefined => ctx.get?.('uiWorkspace') as UiWorkspaceLike | undefined
      const openPage = (): void => {
        try {
          (ctx.get?.('layout') as LayoutLike | undefined)?.selectPanel(PANEL_ID)
        } catch {
          // The page is not registered (yet); nothing to show.
        }
      }
      let pageRequest: PageRequest | undefined
      const MainPage = createMainPage({
        form,
        workspace,
        takePageRequest: () => {
          const requested = pageRequest
          pageRequest = undefined
          return requested
        },
      })
      // Nested as dsh-mnemon does: the icon exists only while the page does.
      scopedSlots.inject('main', () => {
        const disposePage = scopedSlots.register({ name: 'main', key: PANEL_ID, locale: PACKAGE_NAME }, MainPage)
        const disposeIcon = scopedSlots.inject('sidebar.panellist', () => scopedSlots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 2, locale: PACKAGE_NAME, label: () => fallbackT('panel') },
          AssistantIcon,
        ))
        return () => {
          if (typeof disposeIcon === 'function') (disposeIcon as () => void)()
          disposePage()
        }
      })

      const folderFor = (session: string) => readPeople(form.getSnapshot().value?.people).find(person => person.sessionId === session)?.cwd
      assistantFolder = folderFor
      scope.effect?.(() => () => { if (assistantFolder === folderFor) assistantFolder = undefined }, `${PLUGIN_ID}: assistant folders`)
      const boardFiles = new BoardFiles(() => files, folderFor)
      let hub: PanelActivitiesLike | undefined
      guard('session panel tasks', () => {
        scope.inject?.(['sessionPanelActivities'], (inner) => {
          const activities = inner.get?.('sessionPanelActivities') as PanelActivitiesLike | undefined
          if (activities !== undefined) inner.effect?.(() => {
            hub = activities
            const stop = registerTaskActivity(activities, { files: boardFiles })
            return () => {
              if (hub === activities) hub = undefined
              stop()
            }
          }, `${PLUGIN_ID}: session panel tasks`)
        })
      })

      const BoardView = createBoardView({ form, files: boardFiles, activities: () => hub })
      const ImView = createImView({ form, directories: () => directories })
      const SettingsView = createAssistantSettings({
        form,
        workspace,
        openPage,
        models: () => models,
        workspaces: () => workspaceList,
      })
      const Switcher = createSwitcher({ form, workspace, showPage: (request) => { pageRequest = request; openPage() } })
      const registerViews = (): (() => void) => {
        const disposeViews = scopedSlots.inject('conversation.view', () => {
          const board = scopedSlots.register({
            name: 'conversation.view',
            id: VIEW_IDS.board,
            order: VIEW_ORDER.board,
            locale: PACKAGE_NAME,
            label: () => fallbackT('view.board'),
            inject: (sessionId: string) => ({ sessionId }),
          }, BoardView)
          const im = scopedSlots.register({
            name: 'conversation.view',
            id: VIEW_IDS.im,
            order: VIEW_ORDER.im,
            locale: PACKAGE_NAME,
            label: () => fallbackT('view.im'),
            inject: (sessionId: string) => ({ sessionId }),
          }, ImView)
          const settings = scopedSlots.register({
            name: 'conversation.view',
            id: VIEW_IDS.settings,
            order: VIEW_ORDER.settings,
            locale: PACKAGE_NAME,
            label: () => fallbackT('view.settings'),
            inject: (sessionId: string) => ({ sessionId }),
          }, SettingsView)
          return () => { settings(); im(); board() }
        })
        const disposeSwitcher = scopedSlots.inject('conversation.session.header.actions', () => scopedSlots.register({
          name: 'conversation.session.header.actions',
          id: SWITCHER.id,
          order: SWITCHER.order,
          locale: PACKAGE_NAME,
          inject: (sessionId: string) => ({ sessionId }),
        }, Switcher))
        return () => {
          if (typeof disposeSwitcher === 'function') (disposeSwitcher as () => void)()
          if (typeof disposeViews === 'function') (disposeViews as () => void)()
        }
      }
      scope.inject?.(['sessions'], (inner) => {
        const sessions = inner.get?.('sessions') as SessionsLike | undefined
        if (sessions === undefined) return
        guard('session lists', () => {
          const list = sessions.list
          if (list === undefined) return
          const ids = (): ReadonlySet<string> => new Set(readPeople(form.getSnapshot().value?.people).flatMap(person => person.sessionId ?? []))
          const hidden = hideSessionRows(list, { ids, presets: [PRESET_ID, WORKER_PRESET_ID] })
          inner.effect?.(() => hidden.restore, `${PLUGIN_ID}: session lists`)
          inner.effect?.(() => {
            let known = hidden.version()
            hidden.refresh()
            return form.subscribe(() => {
              if (hidden.version() === known) return
              known = hidden.version()
              hidden.refresh()
            })
          }, `${PLUGIN_ID}: hidden sessions follow the assistant list`)
          inner.inject?.(['workspaces'], (members) => {
            const workspaces = (members.get?.('workspaces') as WorkspacesLike | undefined)?.list
            if (workspaces !== undefined) members.effect?.(() => hideWorkspaceMembers(workspaces, hidden), `${PLUGIN_ID}: workspace members`)
          })
        })
        inner.effect?.(() => {
          let disposeViews: (() => void) | undefined
          let disposeSilent: (() => void) | undefined
          const stop = watchAssistantView({ sessions, form }, (sessionId) => {
            const root = typeof document === 'undefined' ? undefined : document.documentElement
            if (sessionId === undefined) {
              root?.removeAttribute(ASSISTANT_ATTRIBUTE)
              disposeViews?.()
              disposeViews = undefined
              disposeSilent?.()
              disposeSilent = undefined
              return
            }
            rememberAssistant(sessionId)
            root?.setAttribute(ASSISTANT_ATTRIBUTE, sessionId)
            disposeViews ??= registerViews()
            if (root !== undefined) disposeSilent ??= watchSilentTurns(root)
          })
          return () => {
            stop()
            disposeViews?.()
            disposeSilent?.()
          }
        }, `${PLUGIN_ID}: assistant conversation tabs`)
      })
    })
  })
}

/** Run one contribution, logging instead of throwing: a throw here fails the page's boot. */
function guard(label: string, run: () => void): void {
  try {
    run()
  } catch (error) {
    console.error(`${PLUGIN_ID}: the ${label} could not be registered`, error)
  }
}

/**
 * Add the plugin's stylesheet, tagged with the plugin id.
 * @param text - the stylesheet.
 * @returns the cleanup that removes it.
 */
function mountStyles(text: string): () => void {
  if (typeof document === 'undefined') return () => undefined
  const style = document.createElement('style')
  style.setAttribute('data-plugin', PACKAGE_NAME)
  style.setAttribute('data-plugin-css', `${PACKAGE_NAME}/styles.css`)
  style.textContent = text
  document.head.appendChild(style)
  return () => { style.remove() }
}
