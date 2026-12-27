/** Share polling across board views and the sidebar, released with the last subscriber. */
import { inAssistantFolder } from '../shared/files.ts'
import { workspacePath, type WorkspaceFilesLike } from './host.ts'

export interface FileSnapshot {
  text?: string
  error?: string
}

type Listener = (value: FileSnapshot) => void
interface Reader {
  listeners: Set<Listener>
  value?: FileSnapshot
  timer?: ReturnType<typeof setInterval>
  pending?: boolean
  again?: boolean
}

/** The host returns whole lines without the final newline. Never publish a partial or mixed-version file. */
async function readWorkspaceText(service: WorkspaceFilesLike, session: string, path: string, reader: Reader): Promise<string | undefined> {
  const pages: string[] = []
  let offset = 1
  let version: string | undefined
  while (reader.listeners.size) {
    const result = await service.read(session, { path }, offset === 1 ? {} : { offset })
    if (!result.ok || !result.value) {
      if (offset === 1 && result.error?.code === 'workspace-file/not-found') return undefined
      throw new Error(result.error?.message ?? result.error?.code ?? 'workspace-file/read-failed')
    }
    const page = result.value
    if (offset === 1) version = page.version
    if (page.version !== version || (page.offset !== undefined && page.offset !== offset)) {
      throw new Error('workspace-file/page-changed')
    }
    pages.push(page.text)
    if (page.eof !== false) return pages.join('\n')
    const count = page.lines ?? (page.text ? page.text.split('\n').length : 0)
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('workspace-file/empty-page')
    offset += count
  }
  return undefined
}

export class BoardFiles {
  private readonly readers = new Map<string, Reader>()

  constructor(private readonly service: () => WorkspaceFilesLike | undefined,
    private readonly folderFor: (session: string) => string | undefined) {}

  private async read(session: string, path: string, reader: Reader): Promise<void> {
    if (reader.pending) return
    reader.pending = true
    let next: FileSnapshot
    try {
      const service = this.service()
      const absolute = workspacePath(this.folderFor(session), inAssistantFolder(path))
      if (absolute === undefined) next = {}
      else if (!service) next = { error: 'workspaceFiles' }
      else next = { text: await readWorkspaceText(service, session, absolute, reader) }
    } catch (error) {
      next = { text: reader.value?.text, error: error instanceof Error ? error.message : String(error) }
    } finally {
      reader.pending = false
    }
    if (reader.value === undefined || reader.value.text !== next.text || reader.value.error !== next.error) {
      reader.value = next
      for (const notify of reader.listeners) notify(next)
    }
    if (reader.again && reader.listeners.size) {
      reader.again = false
      void this.read(session, path, reader)
    }
  }

  watch(session: string, path: string, notify: Listener): () => void {
    const key = JSON.stringify([session, path])
    const reader: Reader = this.readers.get(key) ?? { listeners: new Set() }
    reader.listeners.add(notify)
    if (!reader.timer) {
      this.readers.set(key, reader)
      reader.timer = setInterval(() => { void this.read(session, path, reader) }, 5000)
      void this.read(session, path, reader)
    } else if (reader.value) notify(reader.value)
    return () => {
      reader.listeners.delete(notify)
      if (reader.listeners.size) return
      clearInterval(reader.timer)
      this.readers.delete(key)
    }
  }

  refresh(session: string, path: string): void {
    const reader = this.readers.get(JSON.stringify([session, path]))
    if (!reader) return
    if (reader.pending) reader.again = true
    else void this.read(session, path, reader)
  }
}
