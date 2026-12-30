/**
 * How `schedule_image` reads in the conversation: its title, and once the
 * picture is drawn, the picture itself, read from the workspace and opened in the
 * host's file preview on a click.
 * @module dsh-assisstant/client/image-row
 */

import { useEffect, useState, type ReactNode } from 'react'
import { recordToolTitle } from '../shared/record-tools.ts'
import { workspacePath, type WorkspaceFilesLike } from './host.ts'
import { TEMP_FOLDER, inAssistantFolder } from '../shared/files.ts'

/** The picture's path in the tool's result: ".assistant/temp/日程-2026-12-12.png", or "exports/日程-2026-12-12.png" before 0.3.6. */
const PICTURE = /(?:\.assistant\/temp|exports)\/[^\s"'`:,]+\.png/u

/** Where an earlier version's pictures moved: from `exports/` into the assistant folder's `temp/`. */
const OLD_PICTURES = 'exports/'

/** What the row reads from the host's `tool.call.toolview` props. */
export interface ImageRowProps {
  readonly toolName: string
  readonly phase?: string
  readonly cwd?: string | undefined
  readonly openFile?: (path: string) => void
  readonly block: { readonly isError?: boolean; readonly content?: readonly unknown[] }
}

/** What the row needs from the page. */
export interface ImageRowDeps {
  /** The live `ctx.remote.workspaceFiles`. */
  files(): WorkspaceFilesLike | undefined
  /** The assistant conversation on screen. */
  sessionId(): string | undefined
  folderFor(sessionId: string): string | undefined
}

/** @returns the picture's workspace path in a result's text, if it names one. */
export function picturePath(content: readonly unknown[] | undefined): string | undefined {
  for (const block of content ?? []) {
    const text = (block as { text?: unknown } | null)?.text
    const found = typeof text === 'string' ? PICTURE.exec(text) : null
    if (found === null) continue
    return found[0].startsWith(OLD_PICTURES) ? inAssistantFolder(`${TEMP_FOLDER}/${found[0].slice(OLD_PICTURES.length)}`) : found[0]
  }
  return undefined
}

/** Build the row. */
export function createImageRow(deps: ImageRowDeps) {
  return function ImageRow(props: ImageRowProps): ReactNode {
    const sessionId = deps.sessionId()
    const relative = props.phase === 'result' && props.block.isError !== true ? picturePath(props.block.content) : undefined
    const cwd = props.cwd ?? (sessionId && deps.folderFor(sessionId))
    const path = relative === undefined ? undefined : workspacePath(cwd, relative)
    const [url, setUrl] = useState<string>()
    useEffect(() => {
      const files = deps.files()
      setUrl(undefined)
      if (path === undefined || files?.readBytes === undefined || sessionId === undefined) return
      const abort = new AbortController()
      let made: string | undefined
      files.readBytes(sessionId, { path }, {}, abort.signal).then((result) => {
        if (!result.ok || result.value === undefined || abort.signal.aborted) return
        const { data } = result.value
        const blob = data.type === 'image/png' ? data : data.slice(0, data.size, 'image/png')
        made = URL.createObjectURL(blob)
        setUrl(made)
      }).catch(() => {
        // The picture was cleared away or cannot be read: the title stays.
      })
      return () => {
        abort.abort()
        if (made !== undefined) URL.revokeObjectURL(made)
      }
    }, [path, sessionId])
    const open = (): void => {
      if (path !== undefined) props.openFile?.(path)
    }
    return (
      <div className="dsa-record-row dsa-image-row">
        <span>{recordToolTitle('schedule_image', {})}</span>
        {url !== undefined && (
          <button type="button" className="dsa-image-button" onClick={open}>
            <img className="dsa-image" src={url} alt={relative} />
          </button>
        )}
      </div>
    )
  }
}
