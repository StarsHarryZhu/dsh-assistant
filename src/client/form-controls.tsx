/** Common form inputs and the debounced save queue for Settings and IM. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Translate } from './host.ts'

export type Value = string | number | boolean

/** Native focus, keyboard activation and form state with the DSH switch geometry. */
export function Switch(props: { label: string; checked: boolean; disabled?: boolean; onChange?: (checked: boolean) => void }): ReactNode {
  return <input className="dsa-switch" type="checkbox" role="switch" aria-label={props.label}
    checked={props.checked} disabled={props.disabled || !props.onChange} onChange={event => props.onChange?.(event.target.checked)} />
}

export function SwitchRow(props: { label: string; checked: boolean; disabled?: boolean; onChange?: (checked: boolean) => void; hint?: string }): ReactNode {
  return <label className="dsa-check">
    <span>{props.label}{props.hint && <span className="dsa-note">{props.hint}</span>}</span>
    <Switch {...props} />
  </label>
}

/** How one field is edited. */
type FieldKind = 'textarea' | 'number' | 'percent' | 'boolean' | 'time' | 'select'

/** One editable setting. */
export interface Field {
  readonly key: string
  readonly kind: FieldKind
  readonly group: string
  readonly min?: number
  readonly max?: number
  /** A number that may have decimals; the others are whole numbers, as the host's schema requires. */
  readonly decimal?: boolean
  /** 0 is allowed below `min`, and means off. */
  readonly zeroIsOff?: boolean
  /** Older numeric and time preferences encode "off" as zero or an empty string. */
  readonly toggle?: { label: string; initial: number | string }
  /** For a choice: what may be chosen, each with a few words under it when chosen. */
  readonly options?: readonly { readonly value: string; readonly label: string; readonly description?: string }[]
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
export function useAutoSave<V>(stored: Readonly<Record<string, V>>, write: (changed: Readonly<Record<string, V>>) => Promise<boolean>, enabled: boolean): AutoSave<V> {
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
export function RestoreRow(props: { disabled: boolean; status: SaveStatus; confirm: string; onRestore: () => void; t: Translate }): ReactNode {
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

/** @returns what a typed number becomes: nothing readable keeps the fallback, a whole-number field rounds, and anything out of range goes to the nearest bound. */
function correctedNumber(text: string, field: Field, fallback: string): string {
  const number = Number(text)
  if (text.trim() === '' || !Number.isFinite(number)) return fallback
  const rounded = field.decimal === true ? number : Math.round(number)
  if (field.zeroIsOff === true && rounded <= 0) return '0'
  return String(Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, rounded)))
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
function CorrectedInput(props: {
  label: string
  value: string
  type: 'number' | 'text'
  min?: number | undefined
  max?: number | undefined
  disabled?: boolean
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
      <input className="dsa-text" type={props.type} disabled={props.disabled && before === undefined} min={props.min} max={props.max} value={text}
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

export function FieldInput(props: { field: Field; value: Value; label: string; disabled?: boolean; onChange: (value: Value, ready?: boolean) => void }): ReactNode {
  const { field, value } = props
  const remembered = useRef<Value | undefined>(undefined)
  if (field.kind === 'boolean') {
    return <SwitchRow label={props.label} checked={value === true} disabled={props.disabled} onChange={props.onChange} />
  }
  if (field.toggle) {
    const { toggle, ...control } = field
    const off = typeof toggle.initial === 'string' ? '' : 0
    const checked = value !== off
    return <>
      <SwitchRow label={toggle.label} checked={checked} disabled={props.disabled} onChange={enabled => {
        if (!enabled) remembered.current = value
        props.onChange(enabled ? remembered.current ?? toggle.initial : off)
      }} />
      <FieldInput {...props} field={control} disabled={props.disabled || !checked} />
    </>
  }
  if (field.kind === 'select') {
    const chosen = field.options?.find(option => option.value === value)
    return (
      <>
        <label className="dsa-field">
          <span>{props.label}</span>
          <select className="dsa-text" disabled={props.disabled} value={String(value)} onChange={(event) => { props.onChange(event.target.value) }}>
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
        <textarea className="dsa-text" disabled={props.disabled} rows={3} value={String(value)} onChange={(event) => { props.onChange(event.target.value) }} />
      </label>
    )
  }
  if (field.kind === 'time') {
    return <CorrectedInput disabled={props.disabled} label={props.label} type="text" value={String(value)} correct={correctedTime} onChange={props.onChange} />
  }
  const percent = field.kind === 'percent'
  return (
    <CorrectedInput disabled={props.disabled} label={props.label} type="number" min={field.min} max={field.max}
      value={String(percent ? Math.round(Number(value) * 100) : Number(value))}
      correct={(text, fallback) => correctedNumber(text, field, fallback)}
      onChange={(text, ready) => { props.onChange(percent ? Number(text) / 100 : Number(text), ready) }} />
  )
}
