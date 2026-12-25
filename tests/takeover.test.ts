import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { within } from '../src/host/files.ts'
import { WritableRoots, takenOverWorkspaces, takeoverText } from '../src/host/takeover.ts'
import type { SessionLike } from '../src/host/types.ts'
import { ASSISTANT_DEFAULTS, readAssistantSettings } from '../src/shared/settings.ts'
import { fakeSession } from './helpers.ts'

/** Desktop exposes workspace metadata and environment directories through separate services. */
function workspaceRegistry(entries: { path: string; title: string }[]) {
  return {
    list: () => entries.map(({ title }, i) => ({ title, defaultEnvironmentId: `env-${i}` })),
    environments: {
      mainDirectory(id: string) {
        const entry = entries.find((_, i) => id === `env-${i}`)
        if (!entry) throw new Error(`Unknown environment ${id}`)
        return entry.path
      },
    },
  }
}

/** A home with a few standard workspaces, an assistant's folder, and the registry listing them. */
function home() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsa-takeover-')))
  const folder = (...parts: string[]): string => {
    const path = join(root, ...parts)
    mkdirSync(path, { recursive: true })
    return path
  }
  const course = folder('SBU', 'CSE220')
  const site = folder('projects', 'site')
  const documents = folder('Documents')
  const assistant = folder('Documents', 'assistant')
  const gone = join(root, 'gone')
  const entries = [
    { path: course, title: 'CSE220' },
    { path: site, title: 'site' },
    { path: documents, title: 'Documents' },
    { path: gone, title: 'gone' },
  ]
  return { root, course, site, documents, assistant, gone, entries, registry: workspaceRegistry(entries) }
}

describe('the standard workspaces an assistant takes over', () => {
  it('takes none by default, the ticked ones, or all, leaving out what is gone or holds an assistant', () => {
    const { course, site, assistant, entries, registry } = home()
    expect(ASSISTANT_DEFAULTS.takeover).toBe('none')
    expect(takenOverWorkspaces({ takeover: 'none', takeoverPaths: [course] }, registry, [assistant])).toEqual([])
    expect(takenOverWorkspaces({ takeover: 'some', takeoverPaths: [site] }, registry, [assistant])).toEqual([{ path: site, title: 'site' }])
    expect(takenOverWorkspaces({ takeover: 'some' }, registry, [assistant])).toEqual([])
    // Documents holds the assistant's own folder, and gone is gone.
    expect(takenOverWorkspaces({ takeover: 'all' }, registry, [assistant])).toEqual([{ path: course, title: 'CSE220' }, { path: site, title: 'site' }])
    // One registered later counts at once.
    const later = join(course, '..', 'AMS310')
    mkdirSync(later)
    entries.push({ path: later, title: '' })
    expect(takenOverWorkspaces({ takeover: 'all' }, registry, [assistant]).at(-1)).toEqual({ path: join(course, '..', 'AMS310'), title: 'AMS310' })
  })

  it('keeps selections bound to folders when the main directory changes', () => {
    const { course, site, assistant, entries, registry } = home()
    const selected = { takeover: 'some' as const, takeoverPaths: [course] }
    expect(takenOverWorkspaces(selected, registry, [assistant])).toEqual([{ path: course, title: 'CSE220' }])
    entries[0].path = site
    expect(takenOverWorkspaces(selected, registry, [assistant])).toEqual([])
    expect(takenOverWorkspaces({ takeover: 'all' }, registry, [assistant])).toEqual([{ path: site, title: 'CSE220' }])
  })

  it('reports a missing environment and skips only that workspace, ignoring any stale path', () => {
    const { course, site, assistant, registry } = home()
    const stale = { title: 'old', defaultEnvironmentId: 'missing', path: course }
    const mixed = { ...registry, list: () => [stale, registry.list()[1]] }
    const warnings: string[] = []
    expect(takenOverWorkspaces({ takeover: 'all' }, mixed, [assistant], message => warnings.push(message)))
      .toEqual([{ path: site, title: 'site' }])
    expect(warnings).toEqual([expect.stringContaining('Unknown environment missing')])
  })

  it('is none without a registry or when it fails, and goes by the real folder', () => {
    const { root, course, assistant } = home()
    expect(takenOverWorkspaces({ takeover: 'all' }, undefined, [assistant])).toEqual([])
    const warnings: string[] = []
    const closed = { ...workspaceRegistry([]), list: () => { throw new Error('closed') } }
    expect(takenOverWorkspaces({ takeover: 'all' }, closed, [assistant], message => warnings.push(message))).toEqual([])
    expect(warnings).toEqual([expect.stringContaining('closed')])
    const link = join(root, 'link')
    symlinkSync(course, link)
    const registry = workspaceRegistry([{ path: link, title: 'link' }, { path: course, title: 'CSE220' }, { path: 'relative/path', title: 'x' }])
    expect(takenOverWorkspaces({ takeover: 'all' }, registry, [assistant])).toEqual([{ path: course, title: 'link' }])
    expect(takenOverWorkspaces({ takeover: 'some', takeoverPaths: [link] }, registry, [assistant])).toEqual([{ path: course, title: 'link' }])
    // A workspace that is an assistant's folder itself is never taken over.
    expect(takenOverWorkspaces({ takeover: 'all' }, registry, [course])).toEqual([])
    rmSync(root, { recursive: true })
  })

  it('reads its settings: the three modes, and ticked folders as absolute paths without repeats', () => {
    expect(readAssistantSettings({ takeover: 'all' })).toEqual({ takeover: 'all' })
    expect(readAssistantSettings({ takeover: 'every' })).toBeUndefined()
    expect(readAssistantSettings({ takeoverPaths: ['/a', ' /b ', '/a', 'c', '', 3, 'C:\\work'] })).toEqual({ takeoverPaths: ['/a', '/b', 'C:\\work'] })
    expect(readAssistantSettings({ takeoverPaths: ['relative'] })).toBeUndefined()
  })

  it('tells the assistant where they are and how to use them, or nothing', () => {
    expect(takeoverText([], 'workspace-write')).toBe('')
    const text = takeoverText([{ path: '/u/SBU/CSE220', title: 'CSE220' }], 'workspace-write')
    expect(text).toMatch(/^# Standard workspaces you took over\n/u)
    expect(text).toContain('\n- CSE220: /u/SBU/CSE220\n')
    expect(text).toContain('as `cwd`')
    expect(text).toContain('never delete, move, or reorganize')
    expect(text).not.toContain('read-only')
    expect(takeoverText([{ path: '/u/x', title: 'x' }], 'read-only')).toContain('This assistant is read-only now')
  })

  it('knows what is inside a folder by whole names', () => {
    expect(within('/u/a', '/u/a')).toBe(true)
    expect(within('/u/a', '/u/a/b')).toBe(true)
    expect(within('/u/a', '/u/ab')).toBe(false)
  })
})

describe('the writable folders of an assistant conversation', () => {
  /** A sandbox policy that records registrations. */
  function policy() {
    const live = new Map<symbol, { session: SessionLike; folder: string }>()
    return {
      live,
      folders: (session: SessionLike) => [...live.values()].filter(entry => entry.session === session).map(entry => entry.folder).sort(),
      registerWritableRoot(session: SessionLike, folder: string) {
        if (!folder.startsWith('/')) throw new Error('relative')
        const key = Symbol(folder)
        live.set(key, { session, folder })
        return () => { live.delete(key) }
      },
    }
  }

  it('registers what is wanted, releases what is not, and starts over for a restored session', () => {
    const host = policy()
    const warnings: string[] = []
    const roots = new WritableRoots(() => host, message => warnings.push(message))
    const session = fakeSession('r1')
    roots.sync(session, ['/u/a', '/u/b'])
    expect(host.folders(session)).toEqual(['/u/a', '/u/b'])
    roots.sync(session, ['/u/b', '/u/c', 'bad'])
    expect(host.folders(session)).toEqual(['/u/b', '/u/c'])
    expect(warnings).toEqual([expect.stringContaining('bad could not be made writable for r1')])
    expect(roots.folders('r1')).toEqual(['/u/b', '/u/c'])
    // The conversation's next agent has a new session object; an old one ending afterwards takes nothing with it.
    const restored = fakeSession('r1')
    roots.sync(restored, ['/u/c'])
    expect(host.folders(session)).toEqual([])
    expect(host.folders(restored)).toEqual(['/u/c'])
    roots.forget(session)
    expect(host.folders(restored)).toEqual(['/u/c'])
    roots.forget(restored)
    expect(host.live.size).toBe(0)
    roots.sync(session, ['/u/a'])
    roots.sync(session, [])
    expect(host.live.size).toBe(0)
    roots.sync(session, ['/u/a'])
    roots.dispose()
    expect(host.live.size).toBe(0)
  })

  it('does nothing without the host\'s sandbox policy, and tries again later', () => {
    let host: ReturnType<typeof policy> | undefined
    const roots = new WritableRoots(() => host, () => undefined)
    const session = fakeSession('r1')
    roots.sync(session, ['/u/a'])
    expect(roots.folders('r1')).toEqual([])
    host = policy()
    roots.sync(session, ['/u/a'])
    expect(host.folders(session)).toEqual(['/u/a'])
  })
})
