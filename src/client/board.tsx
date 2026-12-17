/**
 * The task board tab of an assistant conversation, kept by the assistant:
 *
 * - Schedule: a month calendar of `schedule.json`, from the first of last month for
 *   twelve months, in the user's zone (the profile's, else this computer's), with
 *   the chosen day's items below it and the undated ones after them.
 * - Tasks: `tasks.md`, the work handed to workers, by status; a finished task can
 *   open its worker's conversation. Older archives can still be restored.
 *
 * The files are read through the host's workspace file service, again every few
 * seconds while the tab is open; ignore, restore, and delete are requests
 * through the settings form, carried out by the host.
 * @module dsh-assisstant/client/board
 */

import { useEffect, useState, type ReactNode } from 'react'
import { parseSchedule } from '../shared/schedule-store.ts'
import type { DdlEntry } from '../shared/ddl.ts'
import { CALENDAR_FILE, PROFILE_FILE, TASKS_FILE, inAssistantFolder } from '../shared/files.ts'
import { addMonths, monthGrid, undatedItems } from '../shared/schedule.ts'
import type { DayItem, MonthDay } from '../shared/schedule.ts'
import { PLUGIN_ID } from '../shared/settings.ts'
import type { BoardRequest, Person } from '../shared/settings.ts'
import { parseTasks } from '../shared/tasks.ts'
import type { Task, TaskStatus } from '../shared/tasks.ts'
import { addDays, calendarWindow, local, processZone, readProfileZone, weekdayOf } from '../shared/time.ts'
import { weekLayout, weekStart } from '../shared/week-layout.ts'
import type { WeekLayout } from '../shared/week-layout.ts'
import { assistantsView, requestBoard, useForm } from './assistants.ts'
import type { ConfigFormLike, PanelActivitiesLike, Translate, WorkspaceFilesLike } from './host.ts'
import { watchWorkerLinks, type WorkerLinks } from './worker-links.ts'
import { fallbackT } from './locales.ts'

/** How often the open board reads the files again. */
export const BOARD_REFRESH_MS = 5000

/** How many items a day's cell shows before "+N". */
const CELL_ITEMS = 3

/** Which part this browser showed last. */
const PART_KEY = `${PLUGIN_ID}:board-part`

/** Which scale of the calendar this browser showed last. */
const SCALE_KEY = `${PLUGIN_ID}:board-scale`

/** How tall an hour of the week view is, in pixels. */
const HOUR_PX = 40

/** The least height of a block that shows its title and time on lines of their own. */
const TWO_LINES_PX = 30

/** The calendar's two scales. */
type Scale = 'week' | 'month'

/** What the tab reads. */
export interface BoardDeps {
  readonly form: ConfigFormLike
  activities(): PanelActivitiesLike | undefined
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
    if (person?.sessionId === undefined) return <div className="dsa-view"><p className="dsa-note">{t('im.notAssistant')}</p></div>
    return (
      <div className="dsa-view">
        <Board key={person.id} person={person} sessionId={person.sessionId} deps={deps} t={t} />
      </div>
    )
  }
}

/**
 * Read one file; a missing one reads as undefined.
 * @throws Error with the service's reason when it cannot be read.
 */
export async function readFile(files: WorkspaceFilesLike, sessionId: string, path: string): Promise<string | undefined> {
  const result = await files.read(sessionId, path, {})
  if (result.ok) return result.value?.text
  if (result.error?.code === 'workspace-file/not-found') return undefined
  throw new Error(result.error?.message ?? result.error?.code ?? 'unknown')
}

/** @returns the board's files, read now and again every few seconds while mounted. */
function useFiles(deps: BoardDeps, sessionId: string, revision: number): Files {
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
        const [schedule, tasks, profile] = await Promise.all([CALENDAR_FILE, TASKS_FILE, PROFILE_FILE].map(name => readFile(service, sessionId, inAssistantFolder(name))))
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
  }, [deps, sessionId, revision])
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
  const [revision, refresh] = useState(0)
  const files = useFiles(deps, sessionId, revision)
  const act = (task: Task, action: BoardRequest['action']): void => {
    void requestBoard(deps.form, person.id, action, task.id).then(saved => {
      if (saved) refresh(value => value + 1)
    })
  }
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
        : <Tasks sessionId={sessionId} activities={deps.activities()} text={files.tasks} zone={zoneOf(files)} act={act} t={t} />)}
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

/** @returns how an item reads in a list: "09:00 组会（至 12/09 10:00）", "14:00–15:30 钢琴课（每周二，12/20 止）". */
function itemText(item: DayItem, t: Translate): string {
  const when = item.time === undefined ? (item.continued ? t('board.continued') : t('board.allDay')) : item.end === undefined ? item.time : `${item.time}–${item.end}`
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
  const firstWeek = weekStart(window.from)
  const lastWeek = weekStart(addDays(window.to, -1))
  const [scale, setScale] = useState<Scale>(storedScale)
  const [month, setMonth] = useState(today.slice(0, 7))
  const [week, setWeek] = useState(weekStart(today))
  const [chosen, setChosen] = useState(today)
  const shown = month < first ? first : month > last ? last : month
  const shownWeek = week < firstWeek ? firstWeek : week > lastWeek ? lastWeek : week
  // Only the user's schedule: the reminders on it are the assistant's, and never drawn.
  const entries: DdlEntry[] = parseSchedule(props.text)
  const inWindow = (iso: string): string => (iso < window.from ? window.from : iso)
  const pick = (next: Scale): void => {
    setScale(next)
    if (next === 'week') setWeek(weekStart(chosen))
    else setMonth(chosen.slice(0, 7))
    try {
      localStorage.setItem(SCALE_KEY, next)
    } catch {
      // Storage can be blocked; the month shows first then.
    }
  }
  const go = (next: string): void => {
    setMonth(next)
    setChosen(next === today.slice(0, 7) ? today : `${next}-01`)
  }
  const goWeek = (next: string): void => {
    setWeek(next)
    setChosen(next === weekStart(today) ? today : inWindow(next))
  }
  const dayOf = (iso: string): MonthDay | undefined => monthGrid(entries, iso.slice(0, 7), window, now, zone).flat().find(entry => entry.iso === iso && entry.inMonth)
  let day: MonthDay
  let grid: ReactNode
  let head: ReactNode
  if (scale === 'month') {
    const weeks = monthGrid(entries, shown, window, now, zone)
    const days = weeks.flat()
    day = days.find(entry => entry.iso === chosen && entry.inMonth) ?? days.find(entry => entry.inMonth) as MonthDay
    const [year, number] = shown.split('-').map(Number) as [number, number]
    head = (
      <>
        <button type="button" className="dsa-button" disabled={shown <= first} aria-label={t('board.prev')} onClick={() => { go(addMonths(shown, -1)) }}>‹</button>
        <strong className="dsa-calendar-title">{t('board.month', { year, month: number })}</strong>
        <button type="button" className="dsa-button" disabled={shown >= last} aria-label={t('board.next')} onClick={() => { go(addMonths(shown, 1)) }}>›</button>
        <button type="button" className="dsa-button" disabled={shown === today.slice(0, 7) && chosen === today} onClick={() => { go(today.slice(0, 7)) }}>{t('board.today')}</button>
      </>
    )
    grid = (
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
    )
  } else {
    const layout = weekLayout(entries, shownWeek, now, zone)
    const pickedIso = layout.days.some(entry => entry.iso === chosen) ? chosen : inWindow(shownWeek)
    day = dayOf(pickedIso) ?? { iso: pickedIso, day: Number(pickedIso.slice(8)), inMonth: true, today: pickedIso === today, items: [] }
    head = (
      <>
        <button type="button" className="dsa-button" disabled={shownWeek <= firstWeek} aria-label={t('board.prevWeek')} onClick={() => { goWeek(addDays(shownWeek, -7)) }}>‹</button>
        <strong className="dsa-calendar-title">{t('board.week', { from: dateText(shownWeek), to: dateText(addDays(shownWeek, 6)) })}</strong>
        <button type="button" className="dsa-button" disabled={shownWeek >= lastWeek} aria-label={t('board.nextWeek')} onClick={() => { goWeek(addDays(shownWeek, 7)) }}>›</button>
        <button type="button" className="dsa-button" disabled={shownWeek === weekStart(today) && chosen === today} onClick={() => { goWeek(weekStart(today)) }}>{t('board.today')}</button>
      </>
    )
    grid = <Week layout={layout} chosen={day.iso} from={window.from} choose={setChosen} t={t} />
  }
  const undated = undatedItems(entries)
  return (
    <div className="dsa-calendar">
      <div className="dsa-row dsa-calendar-head">
        <div className="dsa-segments" role="tablist">
          {(['week', 'month'] as const).map(name => (
            <button key={name} type="button" role="tab" aria-selected={scale === name} className={`dsa-segment${scale === name ? ' dsa-segment-on' : ''}`}
              onClick={() => { pick(name) }}>{t(`board.scale.${name}`)}</button>
          ))}
        </div>
        {head}
      </div>
      {grid}
      <section className="dsa-day">
        <h4>{t('board.day.title', { date: `${Number(day.iso.slice(5, 7))}月${day.day}日`, weekday: weekdayOf(day.iso) })}</h4>
        {day.items.length === 0
          ? <p className="dsa-note">{t('board.day.empty')}</p>
          : (
            <ul className="dsa-list">
              {day.items.map((item, index) => (
                <li key={index} className={[item.past ? 'dsa-past' : '', item.done ? 'dsa-done' : ''].filter(Boolean).join(' ')}>
                  <span aria-hidden="true">{mark(item.kind)} </span>{itemText(item, t)}
                  {item.description !== undefined && <span className="dsa-item-description">{item.description}</span>}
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
              <li key={index} className={entry.done ? 'dsa-done' : ''}>
                <span aria-hidden="true">{mark(entry.kind)} </span>{entry.title}
                {entry.description !== undefined && <span className="dsa-item-description">{entry.description}</span>}
              </li>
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

type TaskAction = (task: Task, action: BoardRequest['action']) => void

function Tasks(props: { sessionId: string; activities: PanelActivitiesLike | undefined; text: string | undefined; zone: string; act: TaskAction; t: Translate }): ReactNode {
  const { zone, act, t } = props
  const [links, setLinks] = useState<WorkerLinks>(new Map())
  const { activities, sessionId } = props
  useEffect(() => {
    if (activities?.items === undefined) return
    const release = activities.hold?.(sessionId)
    const stop = watchWorkerLinks(activities.items, sessionId, setLinks)
    return () => { stop(); release?.() }
  }, [activities, sessionId])
  const tasks = parseTasks(props.text).sort((a, b) => b.at - a.at)
  const archived = tasks.filter(task => task.status === 'archived')
  const [open, setOpen] = useState(false)
  if (tasks.length === 0) return <p className="dsa-note">{t('board.tasks.empty')}</p>
  return (
    <div className="dsa-tasks">
      {GROUPS.map((status) => {
        const group = tasks.filter(task => task.status === status)
        return (
          <section key={status} className="dsa-task-group">
            <h4>{t(`board.tasks.${status}`)} <span className="dsa-note">{group.length}</span></h4>
            {group.length === 0
              ? <p className="dsa-note">{t('board.tasks.none')}</p>
              : group.map(task => <TaskCard key={task.id} links={links} task={task} zone={zone} act={act} t={t} />)}
          </section>
        )
      })}
      {archived.length > 0 && (
        <section className="dsa-task-group">
          <button type="button" className="dsa-button dsa-fold" aria-expanded={open} onClick={() => { setOpen(!open) }}>
            {t('board.tasks.archived', { count: archived.length })}
          </button>
          {open && archived.map(task => <TaskCard key={task.id} links={links} task={task} zone={zone} act={act} t={t} />)}
        </section>
      )}
    </div>
  )
}

function TaskCard(props: { links: WorkerLinks; task: Task; zone: string; act: TaskAction; t: Translate }): ReactNode {
  const { task, zone, act, t } = props
  const [confirming, setConfirming] = useState(false)
  const action = task.worker === undefined ? undefined : props.links.get(task.worker)
  const finished = task.status === 'done' || task.status === 'error' || task.status === 'archived'
  const failed = task.status === 'error' || task.failed === true
  const badge = task.status === 'working' ? 'dsa-badge-ok' : task.status === 'error' ? 'dsa-badge-error' : 'dsa-badge-idle'
  return (
    <article className={`dsa-task dsa-task-${task.status}${action === undefined ? '' : ' dsa-task-linked'}`}
      onClick={action === undefined ? undefined : event => {
        if ((event.target as Element).closest('button') !== null || event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return
        action.onClick()
      }}>
      <div className="dsa-row">
        {action === undefined
          ? <strong className="dsa-task-title">{task.title}</strong>
          : <button type="button" className="dsa-task-title" aria-label={t('board.openWorker', { title: task.title })}
              onClick={() => { action.onClick() }}>{task.title}</button>}
        <span className={`dsa-badge ${badge}`}>{t(task.ignored && task.status === 'done' ? 'board.status.ignored' : `board.status.${task.status}`)}</span>
      </div>
      {task.detail !== '' && <p className="dsa-task-detail">{task.detail}</p>}
      <p className="dsa-note">
        {[task.worker === undefined ? '' : t('board.tasks.worker', { id: task.worker.length > 14 ? `${task.worker.slice(0, 14)}…` : task.worker }),
          t(task.ignored ? 'board.tasks.ignored' : failed ? 'board.tasks.failed' : finished ? 'board.tasks.finished' : 'board.tasks.updated', { when: when(task.at, zone) })].filter(Boolean).join(' · ')}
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
            {task.status === 'error' && <button type="button" className="dsa-button" onClick={() => { act(task, 'ignore') }}>{t('board.ignore')}</button>}
            {task.status === 'archived' && <button type="button" className="dsa-button" onClick={() => { act(task, 'unarchive') }}>{t('board.unarchive')}</button>}
            <button type="button" className="dsa-button dsa-danger" onClick={() => { setConfirming(true) }}>{t('board.delete')}</button>
          </div>
        ))}
    </article>
  )
}

/** @returns the scale this browser showed last; the month until one is chosen. */
function storedScale(): Scale {
  try {
    return localStorage.getItem(SCALE_KEY) === 'week' ? 'week' : 'month'
  } catch {
    return 'month'
  }
}

/** @returns "12月8日". */
function dateText(iso: string): string {
  return `${Number(iso.slice(5, 7))}月${Number(iso.slice(8))}日`
}

/** @returns the class of a kind's colour. */
function kindClass(kind: string): string {
  if (kind === '日程') return 'dsa-kind-event'
  if (kind === '项目') return 'dsa-kind-project'
  return 'dsa-kind-deadline'
}

/** The week: dates across, the user's time down, whole-day items in a row above. */
function Week(props: { layout: WeekLayout; chosen: string; from: string; choose(iso: string): void; t: Translate }): ReactNode {
  const { layout, chosen, from, choose } = props
  const hours = Array.from({ length: layout.endHour - layout.startHour }, (_, index) => layout.startHour + index)
  const top = (minutes: number): number => (minutes / 60 - layout.startHour) * HOUR_PX
  return (
    <div className="dsa-week" role="grid">
      <div className="dsa-week-row">
        <div className="dsa-week-axis-cell" />
        {layout.days.map(day => (
          <button key={day.iso} type="button" role="columnheader" aria-selected={day.iso === chosen} aria-current={day.today ? 'date' : undefined} disabled={day.iso < from}
            className={['dsa-week-day', day.today ? 'dsa-calendar-today' : '', day.iso === chosen ? 'dsa-calendar-chosen' : ''].filter(Boolean).join(' ')}
            onClick={() => { choose(day.iso) }}>
            <span className="dsa-week-weekday">{day.weekday}</span>
            <span className="dsa-calendar-number">{day.label}</span>
          </button>
        ))}
      </div>
      {layout.bars.length > 0 && (
        <div className="dsa-week-row dsa-week-bars">
          {layout.bars.map((bar, index) => (
            <span key={index} title={`${bar.label} ${bar.title}`.trim()} style={{ gridColumn: `${bar.from + 2} / ${bar.to + 3}` }}
              className={['dsa-week-bar', kindClass(bar.kind), bar.past ? 'dsa-past' : ''].filter(Boolean).join(' ')}>
              {bar.label === '' ? '' : `${bar.label} `}{bar.title}
            </span>
          ))}
        </div>
      )}
      <div className="dsa-week-row dsa-week-body" style={{ height: `${hours.length * HOUR_PX}px` }}>
        <div className="dsa-week-axis">
          {hours.map(hour => <span key={hour} style={{ top: `${(hour - layout.startHour) * HOUR_PX}px` }}>{`${String(hour).padStart(2, '0')}:00`}</span>)}
        </div>
        {layout.days.map((day, column) => (
          <div key={day.iso} className={['dsa-week-column', day.today ? 'dsa-week-column-today' : ''].filter(Boolean).join(' ')} style={{ backgroundSize: `100% ${HOUR_PX}px` }}
            onClick={() => { if (day.iso >= from) choose(day.iso) }}>
            {layout.blocks.filter(block => block.day === column).map((block, index) => {
              const height = Math.max(top(block.end) - top(block.start) - 2, 18)
              return (
                <span key={index} title={`${block.label} ${block.title}`}
                  className={['dsa-week-block', kindClass(block.kind), block.deadline ? 'dsa-week-deadline' : '', block.past ? 'dsa-past' : ''].filter(Boolean).join(' ')}
                  style={{ top: `${top(block.start)}px`, height: `${height}px`, left: `${(block.lane / block.lanes) * 100}%`, width: `calc(${100 / block.lanes}% - 2px)` }}>
                  {height < TWO_LINES_PX
                    ? <span className="dsa-week-line">{block.title} <span className="dsa-week-time">{block.label}</span></span>
                    : <><span className="dsa-week-line dsa-week-title">{block.title}</span><span className="dsa-week-line dsa-week-time">{block.label}</span></>}
                </span>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
