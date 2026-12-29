/**
 * The settings of a single assistant. One edit queue spans all categories.
 * @module dsh-assisstant/client/settings
 */

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { COMPACT_RATIO_RANGE, MAX_BALANCE_CHECK_MINUTES, MAX_HEARTBEAT_MINUTES, MIN_HEARTBEAT_MINUTES, MIN_WATCHDOG_MINUTES, TAKEOVER_MODES, assistantSettings } from '../shared/settings.ts'
import type { Person, WorkerModel } from '../shared/settings.ts'
import type { SnapshotStoreLike, WorkspaceListLike } from './hidden-sessions.ts'
import { PERSONAS } from '../shared/personas.ts'
import { containsFolder, ASSISTANT_FOLDER } from '../shared/files.ts'
import { conflictingOwner, assistantsView, clearTemporaryQuiet, hasOwnSettings, patchAssistant, requestRemoval, resetAssistant, useForm } from './assistants.ts'
import type { AssistantPatch, AssistantsView } from './assistants.ts'
import type { CatalogGroup, ConfigFormLike, RemoteModelsLike, Translate, UiWorkspaceLike } from './host.ts'
import { heartbeatSlots } from '../shared/time.ts'
import { fallbackT } from './locales.ts'
import { FieldInput, RestoreRow, useAutoSave, type Field, type Value } from './form-controls.tsx'
import { PermissionSetting } from './im.tsx'
import { Dropdown } from './menu.tsx'

/** Fields in display order within each group. The worker models have their own picker. */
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
  { key: 'persona', kind: 'select', group: 'tone', options: PERSONAS.map(persona => ({ value: persona.id, label: persona.label, description: persona.description })) },
  { key: 'reminderLeadMinutes', kind: 'number', group: 'schedule', min: 0 },
  { key: 'dailyBriefTime', kind: 'time', group: 'schedule' },
  { key: 'completedTaskDays', kind: 'number', group: 'tasks', min: 0 },
  { key: 'heartbeatMinutes', kind: 'number', group: 'heartbeat', min: MIN_HEARTBEAT_MINUTES, max: MAX_HEARTBEAT_MINUTES, zeroIsOff: true },
  { key: 'heartbeatIdleWake', kind: 'boolean', group: 'heartbeat' },
  { key: 'quietStart', kind: 'time', group: 'quiet' },
  { key: 'quietEnd', kind: 'time', group: 'quiet' },
  { key: 'watchdogStallMinutes', kind: 'number', group: 'watchdog', min: MIN_WATCHDOG_MINUTES },
]

const TABS = {
  basic: [['assistant'], ['permission', 'takeover']],
  models: [['model', 'compact', 'offPeak'], ['balance']],
  schedule: [['schedule', 'quiet', 'tasks'], ['heartbeat', 'watchdog']],
  persona: [['tone'], ['persona']],
} as const
type Tab = keyof typeof TABS
const TAB_ORDER = Object.keys(TABS) as Tab[]
type Values = Record<string, Value | readonly WorkerModel[]>

/** The Plugins page directs users to the assistant that owns the preferences. */
export function SettingsNotice(props: { t?: Translate }): ReactNode {
  return (props.t ?? fallbackT)('settings.notice')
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

/** What an assistant's settings tab reads and does. */
export interface AssistantSettingsDeps {
  readonly form: ConfigFormLike
  workspace(): UiWorkspaceLike | undefined
  /** Leave a deleted assistant's conversation for the next assistant or the form. */
  openPage(request?: { exportId: string }): void
  models(): RemoteModelsLike | undefined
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
    return <div className="dsa-view dsa-settings-view"><AssistantPage key={person.id} view={view} person={person} deps={deps} t={t} /></div>
  }
}

interface AssistantPageProps {
  view: AssistantsView
  person: Person
  deps: AssistantSettingsDeps
  t: Translate
}

/** Workspace checkboxes and temporary quiet hours have their own immediate actions. */
function assistantValues(person: Person): Values {
  const { takeoverPaths: _paths, tempQuietFrom: _from, tempQuietUntil: _until, ...values } = assistantSettings(person)
  return { name: person.name, address: person.address ?? '', ...values }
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
  const [tab, setTab] = useState<Tab>('basic')
  const selectTab = (next: Tab): void => {
    if (!removing) setConfirming(false)
    setTab(next)
  }
  const [confirming, setConfirming] = useState(false)
  const owner = conflictingOwner(view, person)
  const name = String(values.name)
  const interval = Number(values.heartbeatMinutes)
  const blocked = interval > 0 && heartbeatSlots({ heartbeatMinutes: interval, quietStart: String(values.quietStart), quietEnd: String(values.quietEnd) }).length === 0
  const [removing, setRemoving] = useState(false)
  const [failure, setFailure] = useState('')
  const remove = async (): Promise<void> => {
    if (!person.sessionId || removing) return
    setRemoving(true)
    setFailure('')
    try {
      await requestRemoval(deps.form, person.id, person.sessionId)
    } catch (error) {
      setFailure(t('delete.failed', { reason: error instanceof Error ? error.message : String(error) }))
      setRemoving(false)
      return
    }
    try {
      await deps.workspace()?.archiveSession(person.sessionId)
    } catch (error) {
      // An ungrouped session may no longer belong to a registered workspace.
      console.warn('Could not archive the removed assistant conversation', error)
    }
    deps.openPage()
  }
  return (
    <div className="dsa-settings">
      <div className="dsa-settings-head" role="tablist" aria-label={t('view.settings')}>
        {TAB_ORDER.map((key, index) => (
          <button type="button" className="dsa-setting-tab" key={key} id={`dsa-tab-${person.id}-${key}`}
            role="tab" aria-selected={key === tab} aria-controls={`dsa-pane-${person.id}`} tabIndex={key === tab ? 0 : -1}
            onClick={() => { selectTab(key) }}
            onKeyDown={event => {
              const next = event.key === 'ArrowRight' ? (index + 1) % TAB_ORDER.length
                : event.key === 'ArrowLeft' ? (index + TAB_ORDER.length - 1) % TAB_ORDER.length
                  : event.key === 'Home' ? 0 : event.key === 'End' ? TAB_ORDER.length - 1 : undefined
              if (next === undefined) return
              event.preventDefault()
              selectTab(TAB_ORDER[next])
              event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
            }}>{t(`settings.tab.${key}`)}</button>
        ))}
      </div>
      {!view.writable && <p className="dsa-note dsa-error">{t('settings.readonly')}</p>}
      <div className="dsa-settings-grid" role="tabpanel" id={`dsa-pane-${person.id}`} aria-labelledby={`dsa-tab-${person.id}-${tab}`}>
        {TABS[tab].map(column => (
          <div className="dsa-settings-column" key={column[0]}>
            {column.map(group => (
              <section key={group} className={group === 'quiet' ? 'dsa-group dsa-quiet' : 'dsa-group'}>
                <h3>{t(`settings.group.${group}`)}</h3>
                {group === 'assistant' && (
                  <>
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
                      {owner && <span className="dsa-error">{t('settings.folder.overlap', { name: owner.name })}</span>}
                    </label>
                  </>
                )}
                {group === 'permission' && <PermissionSetting view={view} person={person} form={deps.form} t={t} />}
                {group === 'takeover' && (
                  <TakeoverSetting view={view} person={person} mode={String(values.takeover)} store={deps.workspaces?.()} form={deps.form} t={t}
                    onMode={(mode) => { auto.change('takeover', mode) }} />
                )}
                {group === 'model' && <ModelSetting getModels={deps.models} selected={values.workerModels as readonly WorkerModel[]}
                  onChange={models => { auto.change('workerModels', models) }} t={t} />}
                {FIELDS.filter(field => field.group === group).map(field => (
                  <FieldInput key={field.key} field={field} value={values[field.key] as Value} label={t(`settings.${field.key}`)}
                    onChange={(value, ready) => { auto.change(field.key, value, ready) }} />
                ))}
                {group === 'heartbeat' && <p className={blocked ? 'dsa-note dsa-error' : 'dsa-note'} aria-live="polite">
                  {t(blocked ? 'settings.heartbeat.blocked' : 'settings.heartbeat.note')}
                </p>}
                {group === 'quiet' && <TemporaryQuiet view={view} person={person} form={deps.form} t={t} />}
              </section>
            ))}
          </div>
        ))}
      </div>
      <div className="dsa-settings-actions">
        <RestoreRow disabled={!hasOwnSettings(person) || !view.writable} status={auto.status} confirm={t('settings.restore.assistant', { name: person.name })}
          onRestore={() => { auto.restore(() => resetAssistant(deps.form, assistantsView(deps.form.getSnapshot()), person.id)) }} t={t} />
        {tab === 'basic' && (
          <div className="dsa-row">
            <button type="button" className="dsa-button" disabled={!person.cwd || removing}
              onClick={() => { deps.openPage({ exportId: person.id }) }}>{t('archive.export')}</button>
            <button type="button" className="dsa-button dsa-danger" disabled={!view.writable || removing || confirming}
              onClick={() => { setFailure(''); setConfirming(true) }}>{t('settings.delete.assistant')}</button>
          </div>
        )}
      </div>
      {tab === 'basic' && (confirming || removing) && (
        <div className="dsa-row dsa-confirm">
          <p>{t('delete.confirm', { name: person.name })}</p>
          <button type="button" className="dsa-button dsa-danger" disabled={!view.writable || removing} onClick={() => { void remove() }}>{t('settings.delete')}</button>
          <button type="button" className="dsa-button" disabled={removing} onClick={() => { setConfirming(false) }}>{t('form.cancel')}</button>
          {removing && <span role="status">{t('delete.pending')}</span>}
          {failure && <p role="alert" className="dsa-error">{failure}</p>}
        </div>
      )}
    </div>
  )
}

/** Fetch only while the model tab is open. A retry preserves the current selection. */
function ModelSetting(props: {
  getModels: () => RemoteModelsLike | undefined
  selected: readonly WorkerModel[]
  onChange: (models: readonly WorkerModel[]) => void
  t: Translate
}): ReactNode {
  const { t } = props
  const [attempt, setAttempt] = useState(0)
  const groups = useCatalog(props.getModels, attempt)
  return (
    <>
      <WorkerModels label={t('settings.workerModels')} hint={t('settings.workerModels.hint')}
        selected={props.selected} groups={groups ?? []} onChange={props.onChange} />
      {groups === null && (
        <div className="dsa-row">
          <span className="dsa-note dsa-error">{t('settings.workerModels.catalogFailed')}</span>
          <button type="button" className="dsa-button" onClick={() => { setAttempt(attempt + 1) }}>{t('settings.retry')}</button>
        </div>
      )}
    </>
  )
}

/** Never changes: for a store the page does not have yet. */
const NO_LISTENER = (): (() => void) => () => {}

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
  // Multiple default environments can share one main directory. A tick grants that path once.
  const seen = new Set<string>()
  const workspaces = (snapshot?.items ?? []).flatMap((item) => {
    if (typeof item.path !== 'string' || seen.has(item.path)) return []
    const path = item.path
    seen.add(path)
    // A workspace holding an assistant's folder would hand that assistant's records to workers.
    const blocked = view.people.some(entry => entry.cwd !== undefined && (containsFolder(path, entry.cwd) || containsFolder(`${entry.cwd}/${ASSISTANT_FOLDER}`, path)))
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
