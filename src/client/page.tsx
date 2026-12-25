/**
 * The main-area page behind the sidebar row. It is only a way into a
 * conversation: the row opens the assistant last shown here, in the host's
 * own conversation view. The page itself shows the form that creates an
 * assistant (when none exists, or when the header's menu asked for it) and any
 * assistant whose conversation is not ready yet. The form requires a workspace
 * folder. Every control is inline: the desktop shell has no `window.prompt`.
 * @module dsh-assisstant/client/page
 */

import { useEffect, useState, type ReactNode } from 'react'
import { readArchiveResult } from '../shared/archive.ts'
import type { ArchiveRequest } from '../shared/archive.ts'
import type { Person } from '../shared/settings.ts'
import { foldersOverlap } from '../shared/files.ts'
import { conflictingOwner, addPerson, assistantToOpen, assistantsView, newId, removePerson, useForm } from './assistants.ts'
import type { AssistantsView } from './assistants.ts'
import type { ConfigFormLike, Translate, UiWorkspaceLike } from './host.ts'
import { fallbackT } from './locales.ts'

export type PageRequest = 'create' | 'import' | { readonly exportId: string }

/** What the page reads, injected once at registration. */
export interface PageDeps {
  readonly form: ConfigFormLike
  workspace(): UiWorkspaceLike | undefined
  /** What this opening of the page should show; reading it clears the request. */
  takePageRequest(): PageRequest | undefined
}

/** The local desktop shell's folder chooser, which the host prefers over its own when present. */
interface DesktopPicker {
  pick(): Promise<string | null>
}

/** @returns the folder the user chose, or null when they cancelled. */
function pickFolder(workspace: UiWorkspaceLike | undefined): Promise<string | null> {
  const desktop = (globalThis as { __DSH_DIRECTORY_PICKER__?: DesktopPicker }).__DSH_DIRECTORY_PICKER__
  if (desktop !== undefined) return desktop.pick()
  return workspace === undefined ? Promise.reject(new Error('no folder chooser')) : workspace.pickDirectory()
}

/** How often, and how many more times, the page asks for the conversation while it stays on screen. */
const OPEN_RETRY_MS = 400
const OPEN_RETRIES = 5

/** Build the `main` entry component. */
export function createMainPage(deps: PageDeps) {
  return function MainPage(props: { t?: Translate }): ReactNode {
    const t = props.t ?? fallbackT
    const view = assistantsView(useForm(deps.form))
    const [mode, setMode] = useState(() => deps.takePageRequest())
    const [returnToCreate, setReturnToCreate] = useState(false)
    // A new assistant opens as soon as the host has created its conversation.
    const [opening, setOpening] = useState<string | undefined>()
    const created = view.people.find(person => person.id === opening)?.sessionId
    useEffect(() => {
      if (opening === undefined || created === undefined) return
      setOpening(undefined)
      deps.workspace()?.openSession(created)
    }, [opening, created])

    const pending = view.people.filter(person => person.sessionId === undefined)
    const showForm = mode !== undefined || view.people.length === 0
    const target = view.ready && !showForm && opening === undefined && pending.length === 0 ? assistantToOpen(view.people)?.sessionId : undefined
    useEffect(() => {
      if (target === undefined) return
      // The host may still be switching to this panel when the page first draws, and
      // then shows the panel over the conversation; while the page stays up, ask again.
      const open = (): void => { deps.workspace()?.openSession(target) }
      let tries = 0
      const first = setTimeout(open, 0)
      const again = setInterval(() => {
        tries += 1
        if (tries > OPEN_RETRIES) clearInterval(again)
        else open()
      }, OPEN_RETRY_MS)
      return () => {
        clearTimeout(first)
        clearInterval(again)
      }
    }, [target])

    if (!view.ready) return <div className="dsa-page"><p className="dsa-note">{t('page.loading')}</p></div>
    if (showForm) {
      const done = (id?: string): void => { setMode(undefined); setOpening(id) }
      const exporting = typeof mode === 'object' ? view.people.find(person => person.id === mode.exportId) : undefined
      return (
        <div className="dsa-page">
          {(mode === 'import' || typeof mode === 'object') ? (
            <ArchiveForm view={view} deps={deps} t={t} exporting={exporting} isExport={typeof mode === 'object'}
              onDone={done} onCancel={() => { setMode(returnToCreate || view.people.length === 0 ? 'create' : undefined) }} />
          ) : (
            <CreateForm view={view} deps={deps} t={t} cancellable={view.people.length > 0}
              onDone={done} onImport={() => { setReturnToCreate(true); setMode('import') }} />
          )}
        </div>
      )
    }
    return (
      <div className="dsa-page">
        {pending.length === 0 && <p className="dsa-note">{t('page.opening')}</p>}
        {pending.map(person => (
          <div key={person.id} className="dsa-row">
            <strong>{person.name}</strong>
            {conflictingOwner(view, person)
              ? <span className="dsa-error">{t('form.folder.overlap', { name: conflictingOwner(view, person)?.name })}</span>
              : <span className="dsa-note">{t('page.preparing')}</span>}
            <button type="button" className="dsa-button dsa-danger" onClick={() => { void removePerson(deps.form, view, person.id) }}>{t('settings.delete')}</button>
          </div>
        ))}
      </div>
    )
  }
}

/** The form that creates an assistant; it cannot be sent without a workspace folder. */
function CreateForm(props: { view: AssistantsView; deps: PageDeps; t: Translate; cancellable: boolean; onDone: (id?: string) => void; onImport: () => void }): ReactNode {
  const { t, view } = props
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [zoneHint, setZoneHint] = useState('')
  const [folder, setFolder] = useState<string | undefined>()
  const [pickFailed, setPickFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const owner = view.people.find(person => person.cwd !== undefined && folder !== undefined && foldersOverlap(person.cwd, folder))
  const ready = name.trim() !== '' && folder !== undefined && owner === undefined && !busy && view.writable
  const submit = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setFailed(false)
    const id = await addPerson(props.deps.form, view, { name, address }, folder, zoneHint)
    setBusy(false)
    if (id === undefined) setFailed(true)
    else props.onDone(id)
  }
  return (
    <form className="dsa-create" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <h2>{t('empty.title')}</h2>
      <p className="dsa-note">{t('empty.hint')}</p>
      <label className="dsa-field">
        <span>{t('form.name')}</span>
        <input className="dsa-text" value={name} placeholder={t('form.name.placeholder')} autoFocus
          onChange={(event) => { setName(event.target.value) }} />
      </label>
      <label className="dsa-field">
        <span>{t('form.address')}</span>
        <input className="dsa-text" value={address} placeholder={t('form.address.placeholder')}
          onChange={(event) => { setAddress(event.target.value) }} />
      </label>
      <label className="dsa-field">
        <span>{t('form.zone')}</span>
        <input className="dsa-text" value={zoneHint} placeholder={t('form.zone.placeholder')}
          onChange={(event) => { setZoneHint(event.target.value) }} />
      </label>
      <div className="dsa-field">
        <span>{t('form.folder')}</span>
        <span className="dsa-note">{folder ?? t('form.folder.none')}</span>
        <span className="dsa-row">
          <button type="button" className="dsa-button" onClick={() => {
            setPickFailed(false)
            pickFolder(props.deps.workspace()).then((picked) => { if (picked !== null) setFolder(picked) }, () => { setPickFailed(true) })
          }}>{t('form.folder.pick')}</button>
        </span>
        {pickFailed && <span className="dsa-note dsa-error">{t('form.folder.failed')}</span>}
        {owner !== undefined && <span className="dsa-note dsa-error">{t(owner.cwd === folder ? 'form.folder.taken' : 'form.folder.overlap', { name: owner.name })}</span>}
      </div>
      {failed && <p className="dsa-note dsa-error">{t('settings.failed')}</p>}
      {!view.writable && <p className="dsa-note dsa-error">{t('settings.readonly')}</p>}
      <div className="dsa-row">
        <button type="submit" className="dsa-button dsa-primary" disabled={!ready}>{busy ? t('form.creating') : t('form.create')}</button>
        {props.cancellable && <button type="button" className="dsa-button" onClick={() => { props.onDone() }}>{t('form.cancel')}</button>}
      </div>
      <button type="button" className="dsa-button" onClick={props.onImport}>{t('archive.import')}</button>
    </form>
  )
}


interface DesktopHostPaths {
  pathFor(file: File): string
}

function ArchiveForm(props: {
  view: AssistantsView
  deps: PageDeps
  t: Translate
  isExport: boolean
  exporting: Person | undefined
  onDone: (id: string) => void
  onCancel: () => void
}): ReactNode {
  const { view, deps, t, isExport, exporting, onDone } = props
  const [file, setFile] = useState<string | undefined>()
  const [folder, setFolder] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [nonce, setNonce] = useState<string | undefined>()
  const [output, setOutput] = useState<string | undefined>()
  const result = readArchiveResult(view.value.archiveResult)
  const resultNonce = result?.nonce
  const personId = result && 'personId' in result ? result.personId : undefined
  const resultFile = result && 'file' in result ? result.file : undefined
  const resultError = result && 'error' in result ? result.error : undefined
  useEffect(() => {
    if (nonce === undefined || nonce !== resultNonce) return
    setNonce(undefined)
    if (personId !== undefined) onDone(personId)
    else if (resultFile !== undefined) setOutput(resultFile)
    else if (resultError !== undefined) setError(t('archive.failed', { reason: resultError }))
  }, [nonce, resultNonce, personId, resultFile, resultError, onDone, t])

  const busy = nonce !== undefined
  const owner = !isExport && view.people.find(person => person.cwd !== undefined && folder !== undefined && foldersOverlap(person.cwd, folder))
  const cannotExport = isExport && exporting?.cwd === undefined
  const submit = async (): Promise<void> => {
    if (busy || folder === undefined || owner || cannotExport || !view.writable) return
    const id = newId()
    let request: ArchiveRequest
    if (isExport && exporting !== undefined) request = { action: 'export', nonce: id, folder, personId: exporting.id }
    else if (!isExport && file !== undefined) request = { action: 'import', nonce: id, folder, file }
    else return
    setError(undefined)
    setOutput(undefined)
    setNonce(id)
    try {
      if (await deps.form.mutate([{ op: 'set', path: ['archiveRequest'], value: { ...request } }])) return
      setError(t('settings.failed'))
    } catch (failure) {
      setError(t('archive.failed', { reason: String(failure) }))
    }
    setNonce(undefined)
  }

  return (
    <form className="dsa-create dsa-archive" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <h2>{t(isExport ? 'archive.export' : 'archive.import')}</h2>
      {isExport && exporting !== undefined && <p className="dsa-note">{t('archive.scope', { name: exporting.name })}</p>}
      {!isExport && (
        <label className="dsa-field">
          <span>{t('archive.zip')}</span>
          <input type="file" accept=".zip,application/zip" disabled={busy} onChange={(event) => {
            const selected = event.currentTarget.files?.[0]
            setError(undefined)
            setFile(undefined)
            if (selected === undefined) return
            try {
              const host = (globalThis as { __DSH_HOST_PATHS__?: DesktopHostPaths }).__DSH_HOST_PATHS__
              const path = host?.pathFor(selected)
              if (path) setFile(path)
              else setError(t('archive.fileUnavailable'))
            } catch {
              setError(t('archive.fileUnavailable'))
            }
          }} />
        </label>
      )}
      <div className="dsa-field">
        <span>{t(isExport ? 'archive.destination' : 'form.folder')}</span>
        <span className="dsa-row">
          <button type="button" className="dsa-button" disabled={busy} onClick={() => {
            setError(undefined)
            pickFolder(deps.workspace()).then((picked) => { if (picked !== null) setFolder(picked) }, () => { setError(t('form.folder.failed')) })
          }}>{t('form.folder.pick')}</button>
        </span>
        <span className="dsa-note dsa-archive-path" title={folder}>{folder ?? t('archive.chooseFolder')}</span>
      </div>
      {!isExport && <p className="dsa-note">{t('archive.overwrite')}</p>}
      <div className="dsa-row">
        <button type="submit" className="dsa-button dsa-primary"
          disabled={busy || !view.writable || folder === undefined || !!owner || cannotExport || (!isExport && file === undefined)}>
          {t(busy ? 'archive.working' : isExport ? 'archive.export' : 'archive.import')}
        </button>
        <button type="button" className="dsa-button" disabled={busy} onClick={props.onCancel}>{t('archive.back')}</button>
      </div>
      {owner && <p className="dsa-note dsa-error">{t('form.folder.overlap', { name: owner.name })}</p>}
      {cannotExport && <p className="dsa-note dsa-error">{t('archive.missingWorkspace')}</p>}
      {error && <p className="dsa-note dsa-error" role="alert">{error}</p>}
      {output && <p className="dsa-note" role="status">{t('archive.saved', { path: output })}</p>}
      {!view.writable && <p className="dsa-note dsa-error">{t('settings.readonly')}</p>}
    </form>
  )
}
