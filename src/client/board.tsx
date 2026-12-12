/**
 * The task board tab of an assistant conversation, kept by the assistant:
 *
 * - Schedule: a month calendar of `ddl.md`, from the first of last month for
 *   twelve months, in the user's zone (the profile's, else this computer's), with
 *   the chosen day's items below it and the undated ones after them.
 * - Tasks: `tasks.md`, the work handed to workers, by status; a finished task can
 *   be archived or deleted here, and an archived one restored or deleted.
 *
 * The files are read through the host's workspace file service, again every few
 * seconds while the tab is open; archive, restore, and delete are requests
 * through the settings form, carried out by the host.
 * @module dsh-assisstant/client/board
 */

import { useEffect, useState, type ReactNode } from 'react'
import { parseSchedule } from '../shared/schedule-store.ts'
import type { DdlEntry } from '../shared/ddl.ts'
import { CALENDAR_FILE, PROFILE_FILE, TASKS_FILE } from '../shared/files.ts'
import { addMonths, monthGrid, undatedItems } from '../shared/schedule.ts'
import type { DayItem, MonthDay } from '../shared/schedule.ts'
import { PLUGIN_ID } from '../shared/settings.ts'
import type { Person } from '../shared/settings.ts'
import { parseTasks } from '../shared/tasks.ts'
import type { Task, TaskStatus } from '../shared/tasks.ts'
import { calendarWindow, local, processZone, readProfileZone, weekdayOf } from '../shared/time.ts'
import { assistantsView, requestBoard, useForm } from './assistants.ts'
import type { ConfigFormLike, Translate, WorkspaceFilesLike } from './host.ts'
import { fallbackT } from './locales.ts'

/** How often the open board reads the files again. */
export const BOARD_REFRESH_MS = 5000

/** How many items a day's cell shows before "+N". */
const CELL_ITEMS = 3

/** Which part this browser showed last. */
const PART_KEY = `${PLUGIN_ID}:board-part`

/** What the tab reads. */
export interface BoardDeps {
  readonly form: ConfigFormLike
  /** The live `ctx.remote.workspaceFiles`. */
  files(): WorkspaceFilesLike | undefined
}

/** The board's files as last read. */
interface Files {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly schedule?: string
  readonly tasks?: string
  readonly profile?: string
  readonly reason?: string
}

/** Build the `conversation.view` component of the task board tab. */
export function createBoardView(deps: BoardDeps) {
  return function BoardView(props: { t?: Translate; sessionId?: string }): ReactNode {
    const t = props.t ?? fallbackT
    const view = assistantsView(useForm(deps.form))
    const person = view.people.find(entry => entry.sessionId !== undefined && entry.sessionId === props.sessionId)
    if (person?.sessionId === undefined) return <div className="dsa-view dsa-board-view"><p className="dsa-note">{t('im.notAssistant')}</p></div>
    return (
      <div className="dsa-view dsa-board-view">
        <Board key={person.id} person={person} sessionId={person.sessionId} deps={deps} t={t} />
      </div>
    )
  }
}

/**
 * Read one file; a missing one reads as undefined.
 * @throws Error with the service's reason when it cannot be read.
 */
async function readFile(files: WorkspaceFilesLike, sessionId: string, path: string): Promise<string | undefined> {
  const result = await files.read(sessionId, path, {})
  if (result.ok) return result.value?.text
  if (result.error?.code === 'workspace-file/not-found') return undefined
  throw new Error(result.error?.message ?? result.error?.code ?? 'unknown')
}

/** @returns the board's files, read now and again every few seconds while mounted. */
function useFiles(deps: BoardDeps, sessionId: string): Files {
  const [files, setFiles] = useState<Files>({ status: 'loading' })
  useEffect(() => {
    let live = true
    let busy = false
    const load = async (): Promise<void> => {
      const service = deps.files()
      if (busy || !live) return
      if (service === undefined) {
        setFiles(current => (current.status === 'ready' ? current : { status: 'unavailable', reason: 'workspaceFiles' }))
        return
      }
      busy = true
      try {
        const [schedule, tasks, profile] = await Promise.all([CALENDAR_FILE, TASKS_FILE, PROFILE_FILE].map(path => readFile(service, sessionId, path)))
        if (live) setFiles({ status: 'ready', ...(schedule === undefined ? {} : { schedule }), ...(tasks === undefined ? {} : { tasks }), ...(profile === undefined ? {} : { profile }) })
      } catch (error) {
        if (live) setFiles(current => (current.status === 'ready' ? current : { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) }))
      } finally {
        busy = false
      }
    }
    void load()
    const timer = setInterval(() => { void load() }, BOARD_REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [deps, sessionId])
  return files
}

/** @returns the part this browser showed last. */
function storedPart(): 'schedule' | 'tasks' {
  try {
    return localStorage.getItem(PART_KEY) === 'tasks' ? 'tasks' : 'schedule'
  } catch {
    return 'schedule'
  }
}

function Board(props: { person: Person; sessionId: string; deps: BoardDeps; t: Translate }): ReactNode {
  const { person, sessionId, deps, t } = props
  const files = useFiles(deps, sessionId)
  const [part, setPart] = useState<'schedule' | 'tasks'>(storedPart)
  const choose = (next: 'schedule' | 'tasks'): void => {
    setPart(next)
    try {
      localStorage.setItem(PART_KEY, next)
    } catch {
      // Storage can be blocked; the schedule shows first then.
    }
  }
  return (
    <div className="dsa-board">
      <div className="dsa-segments" role="tablist">
        {(['schedule', 'tasks'] as const).map(name => (
          <button key={name} type="button" role="tab" aria-selected={part === name} className={`dsa-segment${part === name ? ' dsa-segment-on' : ''}`}
            onClick={() => { choose(name) }}>{t(`board.part.${name}`)}</button>
        ))}
      </div>
      {files.status === 'loading' && <p className="dsa-note">{t('board.loading')}</p>}
      {files.status === 'unavailable' && <p className="dsa-error">{t('board.unavailable', { reason: files.reason ?? '' })}</p>}
      {files.status === 'ready' && (part === 'schedule'
        ? <Schedule text={files.schedule} zone={zoneOf(files)} t={t} />
        : <Tasks text={files.tasks} zone={zoneOf(files)} person={person} form={deps.form} t={t} />)}
    </div>
  )
}

/** @returns the user's zone: the profile's, else this computer's until one is recorded. */
function zoneOf(files: Files): string {
  return readProfileZone(files.profile) ?? processZone()
}

/** @returns the kind's mark: "📅" for an event, "📁" for a project, "📝" for a deadline. */
function mark(kind: string): string {
  if (kind === '日程') return '📅'
  if (kind === '项目') return '📁'
  return '📝'
}

/** @returns how an item reads in a list: "09:00 组会（至 12/09 10:00）". */
function itemText(item: DayItem, t: Translate): string {
  const when = item.time ?? (item.continued ? t('board.continued') : t('board.allDay'))
  const until = item.until === undefined ? '' : t('board.until', { until: item.until })
  const repeat = item.repeat === undefined ? '' : `（${item.repeat}）`
  return `${when} ${item.title}${until}${repeat}`
}

function Schedule(props: { text: string | undefined; zone: string; t: Translate }): ReactNode {
  const { zone, t } = props
  const now = Date.now()
  const window = calendarWindow(now, zone)
  const today = local(now, zone).iso
  const first = window.from.slice(0, 7)
  const last = addMonths(window.to.slice(0, 7), -1)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [chosen, setChosen] = useState(today)
  const shown = month < first ? first : month > last ? last : month
  // Only the user's schedule: the reminders on it are the assistant's, and never drawn.
  const entries: DdlEntry[] = parseSchedule(props.text)
  const weeks = monthGrid(entries, shown, window, now, zone)
  const days = weeks.flat()
  const day = days.find(entry => entry.iso === chosen && entry.inMonth) ?? days.find(entry => entry.inMonth) as MonthDay
  const go = (next: string): void => {
    setMonth(next)
    setChosen(next === today.slice(0, 7) ? today : `${next}-01`)
  }
  const undated = undatedItems(entries)
  const [year, number] = shown.split('-').map(Number) as [number, number]
  return (
    <div className="dsa-calendar">
      <div className="dsa-row dsa-calendar-head">
        <button type="button" className="dsa-button" disabled={shown <= first} aria-label={t('board.prev')} onClick={() => { go(addMonths(shown, -1)) }}>‹</button>
        <strong className="dsa-calendar-title">{t('board.month', { year, month: number })}</strong>
        <button type="button" className="dsa-button" disabled={shown >= last} aria-label={t('board.next')} onClick={() => { go(addMonths(shown, 1)) }}>›</button>
        <button type="button" className="dsa-button" disabled={shown === today.slice(0, 7) && chosen === today} onClick={() => { go(today.slice(0, 7)) }}>{t('board.today')}</button>
      </div>
      <div className="dsa-calendar-grid" role="grid">
        {t('board.weekdays').split(',').map(name => <div key={name} className="dsa-calendar-weekday">{name}</div>)}
        {days.map(cell => (
          <button key={cell.iso} type="button" role="gridcell" aria-selected={cell.iso === day.iso} aria-current={cell.today ? 'date' : undefined} disabled={!cell.inMonth}
            className={['dsa-calendar-day', cell.inMonth ? '' : 'dsa-calendar-outside', cell.today ? 'dsa-calendar-today' : '', cell.iso === day.iso ? 'dsa-calendar-chosen' : ''].filter(Boolean).join(' ')}
            onClick={() => { setChosen(cell.iso) }}>
            <span className="dsa-calendar-number">{cell.day}</span>
            {cell.inMonth && cell.items.slice(0, CELL_ITEMS).map((item, index) => (
              <span key={index} className={['dsa-chip', item.past ? 'dsa-past' : '', item.done ? 'dsa-done' : ''].filter(Boolean).join(' ')}>
                {item.time === undefined ? '' : `${item.time} `}{item.title}
              </span>
            ))}
            {cell.inMonth && cell.items.length > CELL_ITEMS && <span className="dsa-chip-more">{t('board.more', { count: cell.items.length - CELL_ITEMS })}</span>}
          </button>
        ))}
      </div>
      <section className="dsa-day">
        <h4>{t('board.day.title', { date: `${Number(day.iso.slice(5, 7))}月${day.day}日`, weekday: weekdayOf(day.iso) })}</h4>
        {day.items.length === 0
          ? <p className="dsa-note">{t('board.day.empty')}</p>
          : (
            <ul className="dsa-list">
              {day.items.map((item, index) => (
                <li key={index} className={[item.past ? 'dsa-past' : '', item.done ? 'dsa-done' : ''].filter(Boolean).join(' ')}>
                  <span aria-hidden="true">{mark(item.kind)} </span>{itemText(item, t)}
                </li>
              ))}
            </ul>
          )}
      </section>
      {undated.length > 0 && (
        <section className="dsa-day">
          <h4>{t('board.undated')}</h4>
          <ul className="dsa-list">
            {undated.map((entry, index) => (
              <li key={index} className={entry.done ? 'dsa-done' : ''}><span aria-hidden="true">{mark(entry.kind)} </span>{entry.title}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** The statuses shown, in order; archived ones fold away below. */
const GROUPS: readonly Exclude<TaskStatus, 'archived'>[] = ['working', 'todo', 'error', 'done']

/** @returns an instant as "12/07 周一 10:05" in the user's zone. */
function when(ms: number, zone: string): string {
  const at = local(ms, zone)
  return `${at.short} ${weekdayOf(at.iso)} ${at.time}`
}

function Tasks(props: { text: string | undefined; zone: string; person: Person; form: ConfigFormLike; t: Translate }): ReactNode {
  const { zone, person, form, t } = props
  const tasks = parseTasks(props.text).sort((a, b) => b.at - a.at)
  const archived = tasks.filter(task => task.status === 'archived')
  const [open, setOpen] = useState(false)
  if (tasks.length === 0) return <p className="dsa-note">{t('board.tasks.empty')}</p>
  const act = (task: Task, action: 'archive' | 'unarchive' | 'delete'): void => { void requestBoard(form, person.id, action, task.id) }
  return (
    <div className="dsa-tasks">
      {GROUPS.map((status) => {
        const group = tasks.filter(task => task.status === status)
        return (
          <section key={status} className="dsa-task-group">
            <h4>{t(`board.tasks.${status}`)} <span className="dsa-note">{group.length}</span></h4>
            {group.length === 0
              ? <p className="dsa-note">{t('board.tasks.none')}</p>
              : group.map(task => <TaskCard key={task.id} task={task} zone={zone} act={act} t={t} />)}
          </section>
        )
      })}
      {archived.length > 0 && (
        <section className="dsa-task-group">
          <button type="button" className="dsa-button dsa-fold" aria-expanded={open} onClick={() => { setOpen(!open) }}>
            {t('board.tasks.archived', { count: archived.length })}
          </button>
          {open && archived.map(task => <TaskCard key={task.id} task={task} zone={zone} act={act} t={t} />)}
        </section>
      )}
    </div>
  )
}

function TaskCard(props: { task: Task; zone: string; act: (task: Task, action: 'archive' | 'unarchive' | 'delete') => void; t: Translate }): ReactNode {
  const { task, zone, act, t } = props
  const [confirming, setConfirming] = useState(false)
  const finished = task.status === 'done' || task.status === 'error' || task.status === 'archived'
  const failed = task.status === 'error' || task.failed === true
  const badge = task.status === 'working' ? 'dsa-badge-ok' : task.status === 'error' ? 'dsa-badge-error' : 'dsa-badge-idle'
  return (
    <article className={`dsa-task dsa-task-${task.status}`}>
      <div className="dsa-row">
        <strong className="dsa-task-title">{task.title}</strong>
        <span className={`dsa-badge ${badge}`}>{t(`board.status.${task.status}`)}</span>
      </div>
      {task.detail !== '' && <p className="dsa-task-detail">{task.detail}</p>}
      <p className="dsa-note">
        {[task.worker === undefined ? '' : t('board.tasks.worker', { id: task.worker.length > 14 ? `${task.worker.slice(0, 14)}…` : task.worker }),
          t(failed ? 'board.tasks.failed' : finished ? 'board.tasks.finished' : 'board.tasks.updated', { when: when(task.at, zone) })].filter(Boolean).join(' · ')}
      </p>
      {finished && (confirming
        ? (
          <div className="dsa-row dsa-confirm">
            <p>{t('board.delete.confirm', { title: task.title })}</p>
            <button type="button" className="dsa-button dsa-danger" onClick={() => { act(task, 'delete') }}>{t('board.delete')}</button>
            <button type="button" className="dsa-button" onClick={() => { setConfirming(false) }}>{t('form.cancel')}</button>
          </div>
        )
        : (
          <div className="dsa-row">
            {task.status !== 'archived'
              ? <button type="button" className="dsa-button" onClick={() => { act(task, 'archive') }}>{t('board.archive')}</button>
              : <button type="button" className="dsa-button" onClick={() => { act(task, 'unarchive') }}>{t('board.unarchive')}</button>}
            <button type="button" className="dsa-button dsa-danger" onClick={() => { setConfirming(true) }}>{t('board.delete')}</button>
          </div>
        ))}
    </article>
  )
}
