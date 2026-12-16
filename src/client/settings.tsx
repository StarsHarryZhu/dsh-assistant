/**
 * The settings pages, laid out alike: the settings every assistant shares on
 * the Plugins screen (worker models, compaction, the balance reminder, persona
 * and profile limits, and DeepSeek's peak hours), and each assistant's own in its conversation's settings
 * tab (its name, form of address, and persona, its permission, the standard workspaces it takes over, schedule, heartbeat, quiet hours, watchdog, WeChat, and removing it). Each saves a change on its own
 * through the host's settings form of the row, and offers to put its settings
 * back to the defaults.
 * @module dsh-assisstant/client/settings
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { COMPACT_RATIO_RANGE, DEFAULTS, MAX_BALANCE_CHECK_MINUTES, MAX_HEARTBEAT_MINUTES, MIN_HEARTBEAT_MINUTES, MAX_WECHAT_MEDIA_DAYS, MIN_WATCHDOG_MINUTES, MIN_WECHAT_REPLY_CHARS, TAKEOVER_MODES, assistantSettings, readWorkerModels } from '../shared/settings.ts'
import type { Person, WorkerModel } from '../shared/settings.ts'
import type { SnapshotStoreLike, WorkspaceListLike } from './hidden-sessions.ts'
import { formatPeakHours, parsePeakHours } from '../shared/peak.ts'
import { PERSONAS } from '../shared/personas.ts'
import { assistantsView, clearTemporaryQuiet, hasOwnSettings, patchAssistant, removePerson, resetAssistant, useForm } from './assistants.ts'
import type { AssistantPatch, AssistantsView } from './assistants.ts'
import type { CatalogGroup, ConfigFormLike, PathOp, RemoteModelsLike, Translate, UiWorkspaceLike } from './host.ts'
import { fallbackT } from './locales.ts'
import { PermissionSetting } from './im.tsx'
import { Dropdown } from './menu.tsx'

/** How one field is edited. */
type FieldKind = 'text' | 'textarea' | 'number' | 'percent' | 'boolean' | 'time' | 'hours' | 'select'

/** One editable setting. */
interface Field {
  readonly key: string
  readonly kind: FieldKind
  readonly group: string
  readonly min?: number
  readonly max?: number
  /** A number that may have decimals; the others are whole numbers, as the host's schema requires. */
  readonly decimal?: boolean
  /** 0 is allowed below `min`, and means off. */
  readonly zeroIsOff?: boolean
  /** For a choice: what may be chosen, each with a few words under it when chosen. */
  readonly options?: readonly { readonly value: string; readonly label: string; readonly description?: string }[]
}

/** The settings every assistant shares, in display order. The worker models have their own picker. */
export const FIELDS: readonly Field[] = [
  { key: 'compactRatio', kind: 'percent', group: 'compact', min: COMPACT_RATIO_RANGE.min * 100, max: COMPACT_RATIO_RANGE.max * 100 },
  { key: 'balanceThreshold', kind: 'number', group: 'balance', min: 0, decimal: true },
  { key: 'balanceCheckMinutes', kind: 'number', group: 'balance', min: 1, max: MAX_BALANCE_CHECK_MINUTES },
  { key: 'balanceReminder', kind: 'textarea', group: 'balance' },
  { key: 'personaSelfCorrect', kind: 'boolean', group: 'persona' },
  { key: 'personaCooldownHours', kind: 'number', group: 'persona', min: 0 },
  { key: 'personaMaxChars', kind: 'number', group: 'persona', min: 200 },
  { key: 'profileMaxChars', kind: 'number', group: 'persona', min: 500 },
  { key: 'offPeakWork', kind: 'boolean', group: 'offPeak' },
  { key: 'peakHours', kind: 'hours', group: 'offPeak' },
]

const SHARED_COLUMNS = [['model', 'compact', 'balance'], ['persona', 'offPeak']]

/** The settings each assistant has for itself, in display order; those of the `assistant` group follow its name and folder. */
export const ASSISTANT_FIELDS: readonly Field[] = [
  { key: 'persona', kind: 'select', group: 'assistant', options: PERSONAS.map(persona => ({ value: persona.id, label: persona.label, description: persona.description })) },
  { key: 'reminderLeadMinutes', kind: 'number', group: 'schedule', min: 0 },
  { key: 'dailyBriefTime', kind: 'time', group: 'schedule' },
  { key: 'heartbeatMinutes', kind: 'number', group: 'heartbeat', min: MIN_HEARTBEAT_MINUTES, max: MAX_HEARTBEAT_MINUTES, zeroIsOff: true },
  { key: 'heartbeatIdleWake', kind: 'boolean', group: 'heartbeat' },
  { key: 'quietStart', kind: 'time', group: 'quiet' },
  { key: 'quietEnd', kind: 'time', group: 'quiet' },
  { key: 'watchdogStallMinutes', kind: 'number', group: 'watchdog', min: MIN_WATCHDOG_MINUTES },
  { key: 'wechatEnabled', kind: 'boolean', group: 'wechat' },
  { key: 'wechatReplyMaxChars', kind: 'number', group: 'wechat', min: MIN_WECHAT_REPLY_CHARS },
  { key: 'wechatMediaDays', kind: 'number', group: 'wechat', min: 0, max: MAX_WECHAT_MEDIA_DAYS },
]

const ASSISTANT_GROUPS = ['schedule', 'heartbeat', 'quiet', 'watchdog', 'wechat']

/** One field's value. */
type Value = string | number | boolean

/** The edited values of the shared settings. */
export type Values = Record<string, Value | readonly WorkerModel[]>

/**
 * Read the stored shared settings with defaults.
 * @param value - the form's accepted section.
 * @returns one value per field, plus the worker models.
 */
export function readValues(value: Record<string, unknown> | undefined): Values {
  const values: Values = { workerModels: readWorkerModels(value?.workerModels) }
  for (const key of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) {
    const stored = value?.[key]
    const fallback = DEFAULTS[key]
    values[key] = typeof stored === typeof fallback ? stored as Value : fallback
  }
  return values
}

/** @returns one `set` per value. */
function setOps(values: Readonly<Record<string, unknown>>): PathOp[] {
  return Object.entries(values).map(([key, value]) => ({ op: 'set', path: [key], value }))
}

/** How long the page waits after the last change before saving, so a word typed is one write. */
export const SAVE_DELAY_MS = 600

/** How long it waits before trying a refused write once more, by then over the latest stored values. */
const RETRY_MS = 500

type SaveStatus = 'idle' | 'saving' | 'saved' | 'restored' | 'failed'

/** @returns whether two values are the same setting. */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** @returns whether the write went through, trying a refused one once more. */
async function retried(write: () => Promise<boolean>): Promise<boolean> {
  if (await write()) return true
  await new Promise(resolve => setTimeout(resolve, RETRY_MS))
  return write()
}

/** A settings page's values as shown, and the ways to change them. */
interface AutoSave<V> {
  /** The stored values with the user's edits over them. */
  readonly values: Readonly<Record<string, V>>
  readonly status: SaveStatus
  /** Edit one value; one that is not `ready` (a number half typed, an empty name) waits until it is. */
  change(key: string, value: V, ready?: boolean): void
  /** Drop an edit, showing the stored value again. */
  discard(key: string): void
  /** Drop every edit and run the write that puts the defaults back. */
  restore(write: () => Promise<boolean>): void
}

/**
 * The edits over the stored values, saved on their own a moment after the
 * last change (the user's choice, 2026-11-30, replacing the Save button). Only
 * what the user changed is held and written, so a value stored meanwhile by
 * the host (a time the assistant set from the chat) shows at once and is not
 * written over. Writes run one at a time, a refused one is tried once more,
 * and leaving the page saves what is still waiting.
 * @param stored - the stored values.
 * @param write - saves the changed values, reading what is stored at that moment; resolves false when refused.
 * @param enabled - false while the profile cannot be written.
 * @returns the values to show and the ways to change them.
 */
function useAutoSave<V>(stored: Readonly<Record<string, V>>, write: (changed: Readonly<Record<string, V>>) => Promise<boolean>, enabled: boolean): AutoSave<V> {
  const [edits, setEdits] = useState<Readonly<Record<string, V>>>({})
  const [status, setStatus] = useState<SaveStatus>('idle')
  const latest = useRef({ edits, stored, write, enabled })
  latest.current = { edits, stored, write, enabled }
  const waiting = useRef(new Set<string>())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const mounted = useRef(true)
  const report = (next: SaveStatus): void => {
    if (mounted.current) setStatus(next)
  }
  const run = (task: () => Promise<void>): void => {
    queue.current = queue.current.then(task, task)
  }
  const save = async (): Promise<void> => {
    const { edits: pending, stored: current, enabled: writable } = latest.current
    const changed = Object.fromEntries(Object.entries(pending).filter(([key, value]) => !waiting.current.has(key) && !same(value, current[key])))
    if (!writable || Object.keys(changed).length === 0) return
    report('saving')
    report(await retried(() => latest.current.write(changed)) ? 'saved' : 'failed')
  }
  const flush = (): void => {
    clearTimeout(timer.current)
    timer.current = undefined
    run(save)
  }
  // An edit leaves once the stored value has caught up with it, so a later change by the host shows.
  const storedKey = JSON.stringify(stored)
  useEffect(() => {
    setEdits(now => Object.fromEntries(Object.entries(now).filter(([key, value]) => waiting.current.has(key) || !same(value, stored[key]))))
  }, [storedKey])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current !== undefined) flush()
    }
  }, [])
  return {
    values: { ...stored, ...edits },
    status,
    change(key, value, ready = true) {
      if (ready) waiting.current.delete(key)
      else waiting.current.add(key)
      setStatus('idle')
      setEdits(now => ({ ...now, [key]: value }))
      clearTimeout(timer.current)
      timer.current = setTimeout(flush, SAVE_DELAY_MS)
    },
    discard(key) {
      waiting.current.delete(key)
      setEdits(({ [key]: _dropped, ...rest }) => rest)
    },
    restore(reset) {
      clearTimeout(timer.current)
      timer.current = undefined
      waiting.current.clear()
      setEdits({})
      run(async () => {
        report('saving')
        report(await retried(reset) ? 'restored' : 'failed')
      })
    },
  }
}

/** The way back to the defaults, asked once more before it happens, and what became of the latest write. */
function RestoreRow(props: { disabled: boolean; status: SaveStatus; confirm: string; onRestore: () => void; t: Translate }): ReactNode {
  const { t, status } = props
  const [asking, setAsking] = useState(false)
  if (asking) {
    return (
      <div className="dsa-row dsa-confirm">
        <p>{props.confirm}</p>
        <button type="button" className="dsa-button dsa-primary" onClick={() => { setAsking(false); props.onRestore() }}>{t('settings.restore')}</button>
        <button type="button" className="dsa-button" onClick={() => { setAsking(false) }}>{t('form.cancel')}</button>
      </div>
    )
  }
  const note = { idle: 'settings.autosave', saving: 'settings.saving', saved: 'settings.saved', restored: 'settings.restored', failed: 'settings.failed' }[status]
  return (
    <div className="dsa-row">
      <button type="button" className="dsa-button dsa-primary" disabled={props.disabled || status === 'saving'} onClick={() => { setAsking(true) }}>{t('settings.restore')}</button>
      <span className={status === 'failed' ? 'dsa-note dsa-error' : 'dsa-note'}>{t(note)}</span>
    </div>
  )
}

/**
 * Build the Plugins screen's settings component over the form and the model catalog.
 * @param form - the settings form of the row.
 * @param getModels - the live `ctx.remote.models`, for the model catalog.
 * @returns the `plugins.bundle.config` entry.
 */
export function createSettings(form: ConfigFormLike, getModels: () => RemoteModelsLike | undefined) {
  return function SharedSettings(props: { view?: 'summary' | 'page'; t?: Translate }): ReactNode {
    const t = props.t ?? fallbackT
    const snapshot = useForm(form)
    const stored = readValues(snapshot.value)
    if (props.view === 'summary') {
      return t('settings.summary', { ratio: Math.round(Number(stored.compactRatio) * 100) })
    }
    if (snapshot.status !== 'ready') return <p className="dsa-note">{t('settings.loading')}</p>
    return <SettingsPage form={form} stored={stored} writable={snapshot.writable !== false} getModels={getModels} t={t} />
  }
}

function SettingsPage(props: {
  form: ConfigFormLike
  stored: Values
  writable: boolean
  getModels: () => RemoteModelsLike | undefined
  t: Translate
}): ReactNode {
  const { t, form } = props
  // Each value is its own field of the row, so a write needs no revision: it changes only what it names.
  const auto = useAutoSave(props.stored, changed => form.mutate(setOps(changed)), props.writable)
  const values = auto.values
  const [attempt, setAttempt] = useState(0)
  const groups = useCatalog(props.getModels, attempt)

  return (
    <div className="dsa-settings">
      {!props.writable && <p className="dsa-note dsa-error">{t('settings.readonly')}</p>}
      <div className="dsa-settings-grid">
        {SHARED_COLUMNS.map(column => (
          <div className="dsa-settings-column" key={column[0]}>
            {column.map(group => (
              <section key={group} className="dsa-group">
                <h3>{t(`settings.group.${group}`)}</h3>
                {group === 'model' && (
                  <WorkerModels label={t('settings.workerModels')} hint={t('settings.workerModels.hint')}
                    selected={values.workerModels as readonly WorkerModel[]} groups={groups ?? []}
                    onChange={(models) => { auto.change('workerModels', models) }} />
                )}
                {group === 'model' && groups === null && (
                  <div className="dsa-row">
                    <span className="dsa-note dsa-error">{t('settings.workerModels.catalogFailed')}</span>
                    <button type="button" className="dsa-button" onClick={() => { setAttempt(attempt + 1) }}>{t('settings.retry')}</button>
                  </div>
                )}
                {FIELDS.filter(field => field.group === group).map(field => (
                  <FieldInput key={field.key} field={field} value={values[field.key] as Value} label={t(`settings.${field.key}`)}
                    onChange={(value, ready) => { auto.change(field.key, value, ready) }} />
                ))}
              </section>
            ))}
          </div>
        ))}
      </div>
      <RestoreRow disabled={same(props.stored, SHARED_DEFAULTS) || !props.writable} status={auto.status} confirm={t('settings.restore.shared')}
        onRestore={() => { auto.restore(() => form.mutate(setOps(SHARED_DEFAULTS))) }} t={t} />
    </div>
  )
}

/**
 * The host's model catalog.
 * @param getModels - the same namespace the host's model picker reads.
 * @param attempt - changes when the user retries a failed read.
 * @returns undefined while it loads, null when it cannot be read, else its provider groups.
 */
function useCatalog(getModels: () => RemoteModelsLike | undefined, attempt: number): readonly CatalogGroup[] | undefined | null {
  const [groups, setGroups] = useState<readonly CatalogGroup[] | undefined | null>(undefined)
  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      // An unavailable remote may throw before returning a promise. Keep the rest of the form usable.
      const result = await getModels()?.catalog()
      if (alive) setGroups(result?.ok && result.value !== undefined ? result.value.groups : null)
    }
    void load().catch(() => { if (alive) setGroups(null) })
    return () => { alive = false }
  }, [getModels, attempt])
  return groups
}

/** The shared settings as a fresh install has them. */
const SHARED_DEFAULTS: Values = readValues(undefined)

/** What an assistant's settings tab reads and does. */
export interface AssistantSettingsDeps {
  readonly form: ConfigFormLike
  workspace(): UiWorkspaceLike | undefined
  /** Leave a deleted assistant's conversation for the next assistant or the form. */
  openPage(): void
  /** The same form as on the Plugins screen. */
  SharedSettings: ReturnType<typeof createSettings>
  /** The host's standard workspaces, once the page has them. */
  workspaces?(): SnapshotStoreLike<WorkspaceListLike> | undefined
}

/** Build the `conversation.view` component of the settings tab. */
export function createAssistantSettings(deps: AssistantSettingsDeps) {
  return function AssistantSettingsView(props: { t?: Translate; sessionId?: string }): ReactNode {
    const t = props.t ?? fallbackT
    const view = assistantsView(useForm(deps.form))
    const person = view.people.find(entry => entry.sessionId !== undefined && entry.sessionId === props.sessionId)
    if (person === undefined) return <div className="dsa-view"><p className="dsa-note">{t('im.notAssistant')}</p></div>
    return <SettingsView key={person.id} view={view} person={person} deps={deps} t={t} />
  }
}

interface AssistantPageProps {
  view: AssistantsView
  person: Person
  deps: AssistantSettingsDeps
  t: Translate
}

/** Each scope has its own save queue and restore action. Switching flushes pending edits. */
function SettingsView(props: AssistantPageProps): ReactNode {
  const { t, deps } = props
  const [shared, setShared] = useState(false)
  return (
    <div className="dsa-view dsa-settings-view">
      <div className="dsa-settings-head">
        <div className="dsa-segments" role="group" aria-label={t('view.settings')}>
          <button type="button" className="dsa-segment" aria-pressed={!shared} onClick={() => { setShared(false) }}>{t('settings.current')}</button>
          <button type="button" className="dsa-segment" aria-pressed={shared} onClick={() => { setShared(true) }}>{t('settings.shared')}</button>
        </div>
        <span className="dsa-note">{t('settings.shared.hint')}</span>
      </div>
      {shared ? <deps.SharedSettings view="page" t={t} /> : <AssistantPage {...props} />}
    </div>
  )
}

/** @returns the stored name, form of address, and settings of one assistant, as the tab shows them; the ticked workspaces have their own list. */
function assistantValues(person: Person): Record<string, Value> {
  const settings = Object.entries(assistantSettings(person)).filter((entry): entry is [string, Value] => ['string', 'number', 'boolean'].includes(typeof entry[1]))
  return { name: person.name, address: person.address ?? '', ...Object.fromEntries(settings) }
}

function AssistantPage(props: AssistantPageProps): ReactNode {
  const { view, person, deps, t } = props
  // The assistant list is one field, so each write rebuilds it from what is stored at that moment.
  const auto = useAutoSave(assistantValues(person), (changed) => {
    const { name, address, ...settings } = changed
    return patchAssistant(deps.form, assistantsView(deps.form.getSnapshot()), person.id, {
      ...(name === undefined ? {} : { name: String(name) }),
      ...(address === undefined ? {} : { address: String(address) }),
      settings: settings as AssistantPatch['settings'],
    })
  }, view.writable)
  const values = auto.values
  const [confirming, setConfirming] = useState(false)
  const name = String(values.name)
  const remove = async (): Promise<void> => {
    if (person.sessionId !== undefined) {
      try {
        await deps.workspace()?.archiveSession(person.sessionId)
      } catch {
        // A session outside every workspace cannot be archived; it stays ungrouped.
      }
    }
    await removePerson(deps.form, view, person.id)
    deps.openPage()
  }
  return (
    <div className="dsa-settings">
      {!view.writable && <p className="dsa-note dsa-error">{t('settings.readonly')}</p>}
      <div className="dsa-settings-grid">
        <div className="dsa-settings-column">
          <section className="dsa-group">
            <h3>{t('settings.group.assistant')}</h3>
            <label className="dsa-field">
              <span>{t('form.name')}</span>
              {/* An assistant always has a name: an emptied one is not saved, and leaving the field brings the stored one back. */}
              <input className="dsa-text" value={name}
                onChange={(event) => { auto.change('name', event.target.value, event.target.value.trim() !== '') }}
                onBlur={() => { if (name.trim() === '') auto.discard('name') }} />
            </label>
            <label className="dsa-field">
              <span>{t('form.address')}</span>
              <input className="dsa-text" value={String(values.address)} placeholder={t('form.address.placeholder')} onChange={(event) => { auto.change('address', event.target.value) }} />
            </label>
            <label className="dsa-field">
              <span>{t('form.folder')}</span>
              <input className="dsa-text" value={person.cwd ?? ''} title={person.cwd} disabled />
            </label>
            {ASSISTANT_FIELDS.filter(field => field.group === 'assistant').map(field => (
              <FieldInput key={field.key} field={field} value={values[field.key] as Value} label={t(`settings.${field.key}`)}
                onChange={(value, ready) => { auto.change(field.key, value, ready) }} />
            ))}
          </section>
          <section className="dsa-group">
            <h3>{t('settings.group.permission')}</h3>
            <PermissionSetting view={view} person={person} form={deps.form} t={t} />
          </section>
          <section className="dsa-group">
            <h3>{t('settings.group.takeover')}</h3>
            <TakeoverSetting view={view} person={person} mode={String(values.takeover)} store={deps.workspaces?.()} form={deps.form} t={t}
              onMode={(mode) => { auto.change('takeover', mode) }} />
          </section>
        </div>
        <div className="dsa-settings-column">
          {ASSISTANT_GROUPS.map(group => (
            <section key={group} className={group === 'quiet' ? 'dsa-group dsa-quiet' : 'dsa-group'}>
              <h3>{t(`settings.group.${group}`)}</h3>
              {ASSISTANT_FIELDS.filter(field => field.group === group).map(field => (
                <FieldInput key={field.key} field={field} value={values[field.key] as Value} label={t(`settings.${field.key}`)}
                  onChange={(value, ready) => { auto.change(field.key, value, ready) }} />
              ))}
              {group === 'quiet' && <TemporaryQuiet view={view} person={person} form={deps.form} t={t} />}
            </section>
          ))}
        </div>
      </div>
      <div className="dsa-settings-actions">
        <RestoreRow disabled={!hasOwnSettings(person) || !view.writable} status={auto.status} confirm={t('settings.restore.assistant', { name: person.name })}
          onRestore={() => { auto.restore(() => resetAssistant(deps.form, assistantsView(deps.form.getSnapshot()), person.id)) }} t={t} />
        {confirming
          ? (
            <div className="dsa-row dsa-confirm">
              <p>{t('delete.confirm', { name: person.name })}</p>
              <button type="button" className="dsa-button dsa-danger" onClick={() => { void remove() }}>{t('settings.delete')}</button>
              <button type="button" className="dsa-button" onClick={() => { setConfirming(false) }}>{t('form.cancel')}</button>
            </div>
          )
          : <div className="dsa-row"><button type="button" className="dsa-button dsa-danger" onClick={() => { setConfirming(true) }}>{t('settings.delete.assistant')}</button></div>}
      </div>
    </div>
  )
}

/** Never changes: for a store the page does not have yet. */
const NO_LISTENER = (): (() => void) => () => {}

/** @returns whether a folder is the given one or inside it, by its spelling. */
function holds(folder: string, path: string): boolean {
  return path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
}

/**
 * Which of the host's standard workspaces the assistant's workers may work in:
 * none, the ones ticked here, or all. The list is always drawn, whatever is
 * chosen, so nothing below it moves; a tick is saved at once.
 */
function TakeoverSetting(props: {
  view: AssistantsView
  person: Person
  mode: string
  store: SnapshotStoreLike<WorkspaceListLike> | undefined
  form: ConfigFormLike
  onMode: (mode: string) => void
  t: Translate
}): ReactNode {
  const { view, person, mode, store, form, t } = props
  const snapshot = useSyncExternalStore(store?.subscribe === undefined ? NO_LISTENER : listener => store.subscribe!(listener), () => store?.getSnapshot())
  const [failed, setFailed] = useState(false)
  // The list folds away; it opens on its own when the user picks the mode that needs ticking.
  const [open, setOpen] = useState(false)
  const ticked = new Set(assistantSettings(person).takeoverPaths ?? [])
  const workspaces = (snapshot?.items ?? []).flatMap((item) => {
    if (typeof item.path !== 'string') return []
    const path = item.path
    // A workspace holding an assistant's folder would hand that assistant's records to workers.
    const blocked = view.people.some(entry => entry.cwd !== undefined && holds(path, entry.cwd))
    return [{ path, title: item.title ?? path, blocked, checked: !blocked && (mode === 'all' || (mode === 'some' && ticked.has(path))) }]
  })
  const taken = workspaces.filter(workspace => workspace.checked).length
  const toggle = (path: string, on: boolean): void => {
    setFailed(false)
    // Over what is stored at this moment, so two quick ticks both stay.
    const current = assistantsView(form.getSnapshot())
    const paths = new Set(assistantSettings(current.people.find(entry => entry.id === person.id)).takeoverPaths ?? [])
    if (on) paths.add(path)
    else paths.delete(path)
    patchAssistant(form, current, person.id, { settings: { takeoverPaths: paths.size === 0 ? undefined : [...paths] } })
      .then((ok) => { setFailed(!ok) }, () => { setFailed(true) })
  }
  const field: Field = {
    key: 'takeover',
    kind: 'select',
    group: 'takeover',
    options: TAKEOVER_MODES.map(value => ({ value, label: t(`settings.takeover.${value}`), description: t(`settings.takeover.${value}.hint`) })),
  }
  return (
    <>
      <FieldInput field={field} value={mode} label={t('settings.takeover')} onChange={(value) => {
        if (value === 'some') setOpen(true)
        props.onMode(String(value))
      }} />
      {workspaces.length === 0
        ? <p className="dsa-note">{t('settings.takeover.empty')}</p>
        : (
          <>
            <button type="button" className="dsa-disclosure" aria-expanded={open} onClick={() => { setOpen(!open) }}>
              {t('settings.takeover.list', { taken, total: workspaces.length })}
            </button>
            {open && (
              <div className="dsa-takeover-list">
                {workspaces.map(workspace => (
                  <label key={workspace.path} className="dsa-check" title={workspace.path}>
                    <input type="checkbox" checked={workspace.checked} disabled={workspace.blocked || mode !== 'some' || !view.writable}
                      onChange={(event) => { toggle(workspace.path, event.target.checked) }} />
                    <span>{workspace.title}</span>
                    <span className="dsa-takeover-path">{workspace.blocked ? t('settings.takeover.holdsAssistant') : workspace.path}</span>
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      <p className="dsa-note">{t('settings.takeover.note')}</p>
      {failed && <p className="dsa-error">{t('im.failed')}</p>}
    </>
  )
}

/** The temporary quiet hours the assistant set when asked, while they last, and the way to end them. */
function TemporaryQuiet(props: { view: AssistantsView; person: Person; form: ConfigFormLike; t: Translate }): ReactNode {
  const { view, person, t } = props
  const until = assistantSettings(person).tempQuietUntil
  if (until === undefined || until <= Date.now()) return null
  return (
    <div className="dsa-row">
      <span className="dsa-note">{t('settings.tempQuiet', { until: new Date(until).toLocaleString() })}</span>
      <button type="button" className="dsa-button" onClick={() => { void clearTemporaryQuiet(props.form, view, person.id) }}>{t('settings.tempQuiet.clear')}</button>
    </div>
  )
}

/** The display name of a model, from the catalog when it lists it. */
function modelName(entry: WorkerModel, groups: readonly CatalogGroup[]): string {
  return groups.find(group => group.id === entry.provider)?.models.find(model => model.id === entry.model)?.name ?? entry.model
}

/**
 * The models workers may run, as a menu of checkboxes. A stored model the
 * catalog does not list stays listed, and the last one cannot be unchecked:
 * a worker must run something.
 */
function WorkerModels(props: {
  label: string
  hint: string
  selected: readonly WorkerModel[]
  groups: readonly CatalogGroup[]
  onChange: (models: readonly WorkerModel[]) => void
}): ReactNode {
  const { selected, groups } = props
  const isChosen = (provider: string, model: string): boolean => selected.some(entry => entry.provider === provider && entry.model === model)
  const row = (provider: string, model: string, name: string): ReactNode => {
    const chosen = isChosen(provider, model)
    return (
      <label key={`${provider}/${model}`} className="dsa-menu-item" role="menuitemcheckbox" aria-checked={chosen}>
        <input type="checkbox" checked={chosen} disabled={chosen && selected.length === 1} onChange={() => {
          props.onChange(chosen ? selected.filter(entry => entry.provider !== provider || entry.model !== model) : [...selected, { provider, model }])
        }} />
        <span className="dsa-menu-name">{name}</span>
      </label>
    )
  }
  const unlisted = selected.filter(entry => !groups.some(group => group.id === entry.provider && group.models.some(model => model.id === entry.model)))
  return (
    <div className="dsa-field">
      <span>{props.label}</span>
      <Dropdown className="dsa-text dsa-multi" ariaLabel={props.label} label={selected.map(entry => modelName(entry, groups)).join('、')}>
        {() => (
          <>
            {groups.map(group => (
              <div key={group.id} role="group" className="dsa-menu-group">
                <div className="dsa-menu-heading">{group.name ?? group.id}</div>
                {group.models.map(model => row(group.id, model.id, model.name ?? model.id))}
              </div>
            ))}
            {unlisted.map(entry => row(entry.provider, entry.model, `${entry.provider}/${entry.model}`))}
          </>
        )}
      </Dropdown>
      <span className="dsa-note">{props.hint}</span>
    </div>
  )
}

/** @returns what a typed number becomes: nothing readable keeps the fallback, a whole-number field rounds, and anything out of range goes to the nearest bound. */
function correctedNumber(text: string, field: Field, fallback: string): string {
  const number = Number(text)
  if (text.trim() === '' || !Number.isFinite(number)) return fallback
  const rounded = field.decimal === true ? number : Math.round(number)
  if (field.zeroIsOff === true && rounded <= 0) return '0'
  return String(Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, rounded)))
}

/** @returns typed peak hours written the way they are stored, empty for none, or the fallback when they are not peak hours. */
function correctedHours(text: string, fallback: string): string {
  const windows = parsePeakHours(text)
  return windows === undefined ? fallback : formatPeakHours(windows)
}

/** @returns what a typed clock time becomes: empty stays empty (off), 8, 8:00, and 0800 read as 08:00, and anything else keeps the fallback. */
function correctedTime(text: string, fallback: string): string {
  const trimmed = text.trim()
  if (trimmed === '') return ''
  const match = /^(\d{1,2})(?:[:：.]?(\d{2}))?$/u.exec(trimmed)
  const hour = Number(match?.[1])
  const minute = Number(match?.[2] ?? 0)
  if (match === null || hour > 23 || minute > 59) return fallback
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * An input that shows what is typed, an empty box included, and corrects it
 * when the field is left. While typing it reports the corrected value as not
 * ready, so the page saves it only once the field is left (or Enter is
 * pressed): a number half typed is never stored.
 */
export function CorrectedInput(props: {
  label: string
  value: string
  type: 'number' | 'text'
  min?: number | undefined
  max?: number | undefined
  correct: (text: string, fallback: string) => string
  onChange: (value: string, ready: boolean) => void
}): ReactNode {
  const [text, setText] = useState(props.value)
  const [before, setBefore] = useState<string | undefined>()
  useEffect(() => { if (before === undefined) setText(props.value) }, [props.value, before])
  const fallback = before ?? props.value
  const finish = (): void => {
    const corrected = props.correct(text, fallback)
    setBefore(undefined)
    setText(corrected)
    props.onChange(corrected, true)
  }
  return (
    <label className="dsa-field">
      <span>{props.label}</span>
      <input className="dsa-text" type={props.type} min={props.min} max={props.max} value={text}
        onFocus={() => { setBefore(props.value) }}
        onChange={(event) => {
          setText(event.target.value)
          props.onChange(props.correct(event.target.value, fallback), false)
        }}
        onBlur={finish}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
    </label>
  )
}

function FieldInput(props: { field: Field; value: Value; label: string; onChange: (value: Value, ready?: boolean) => void }): ReactNode {
  const { field, value } = props
  if (field.kind === 'boolean') {
    return (
      <label className="dsa-check">
        <input type="checkbox" checked={value === true} onChange={(event) => { props.onChange(event.target.checked) }} />
        <span>{props.label}</span>
      </label>
    )
  }
  if (field.kind === 'select') {
    const chosen = field.options?.find(option => option.value === value)
    return (
      <>
        <label className="dsa-field">
          <span>{props.label}</span>
          <select className="dsa-text" value={String(value)} onChange={(event) => { props.onChange(event.target.value) }}>
            {field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        {/* The line under a choice always holds room for its words, so nothing below moves when another is chosen. */}
        <p className="dsa-note">{chosen?.description ?? '\u00a0'}</p>
      </>
    )
  }
  if (field.kind === 'textarea') {
    return (
      <label className="dsa-field">
        <span>{props.label}</span>
        <textarea className="dsa-text" rows={3} value={String(value)} onChange={(event) => { props.onChange(event.target.value) }} />
      </label>
    )
  }
  if (field.kind === 'text') {
    return (
      <label className="dsa-field">
        <span>{props.label}</span>
        <input className="dsa-text" value={String(value)} onChange={(event) => { props.onChange(event.target.value) }} />
      </label>
    )
  }
  if (field.kind === 'time') {
    return <CorrectedInput label={props.label} type="text" value={String(value)} correct={correctedTime} onChange={props.onChange} />
  }
  if (field.kind === 'hours') {
    return <CorrectedInput label={props.label} type="text" value={String(value)} correct={correctedHours} onChange={props.onChange} />
  }
  const percent = field.kind === 'percent'
  return (
    <CorrectedInput label={props.label} type="number" min={field.min} max={field.max}
      value={String(percent ? Math.round(Number(value) * 100) : Number(value))}
      correct={(text, fallback) => correctedNumber(text, field, fallback)}
      onChange={(text, ready) => { props.onChange(percent ? Number(text) / 100 : Number(text), ready) }} />
  )
}
