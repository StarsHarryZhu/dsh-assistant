import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSISTANT_SUBFOLDERS, FolderLayout, assistantFolder, ensureAssistantFolder, moveIntoAssistantFolder } from '../src/host/assistant-folder.ts'
import { inAssistantFolder } from '../src/shared/files.ts'

const workspace = (): string => mkdtempSync(join(tmpdir(), 'dsa-folder-'))
const put = (root: string, path: string, text = path): void => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}

describe('the assistant folder', () => {
  it('is made with its subfolders, and made again, silently, when it was deleted', () => {
    const root = workspace()
    expect(ensureAssistantFolder(root)).toBe(true)
    for (const folder of ASSISTANT_SUBFOLDERS) expect(existsSync(join(root, '.assistant', folder))).toBe(true)
    expect(ensureAssistantFolder(root)).toBe(false)
    rmSync(assistantFolder(root), { recursive: true })
    expect(ensureAssistantFolder(root)).toBe(true)
    expect(existsSync(join(root, '.assistant', 'IM', 'WeChat'))).toBe(true)
    expect(ensureAssistantFolder(join(root, 'gone'))).toBe(false)
    expect(existsSync(join(root, 'gone'))).toBe(false)
  })

  it('names its files from the workspace', () => {
    expect(inAssistantFolder('schedule.json')).toBe('.assistant/schedule.json')
  })
})

describe('moving an earlier version\'s files in', () => {
  it('moves the records, the inbox, and the pictures, and leaves the user\'s own files and the workers\' folders', () => {
    const root = workspace()
    for (const name of ['schedule.json', 'tasks.md', 'profile.md', 'persona.md', 'memo.md', 'ddl.md.migrated']) put(root, name)
    put(root, 'lists/买菜.md')
    put(root, 'logs/体重.md')
    put(root, 'projects/装修.md')
    put(root, 'projects/装修/报价单.xlsx')
    put(root, 'IM/WeChat/20261113-204943-image.jpg', 'jpg')
    put(root, 'IM/WeChat/.DS_Store', 'finder')
    put(root, 'exports/日程-2026-12-12.png', 'png')
    put(root, 'temp/20261105-213502-image.jpg', 'old')
    put(root, 'flm101-final-project.md', 'mine')
    put(root, 'files/Expenses.pdf', 'mine')
    put(root, 'lists/notes.txt', 'mine')

    const { moved, kept } = moveIntoAssistantFolder(root)
    expect(kept).toEqual([])
    expect(moved).toHaveLength(12)
    for (const name of ['schedule.json', 'tasks.md', 'profile.md', 'persona.md', 'memo.md', 'ddl.md.migrated', 'lists/买菜.md', 'logs/体重.md', 'projects/装修.md']) {
      expect(readFileSync(join(root, '.assistant', name), 'utf8')).toBe(name)
      expect(existsSync(join(root, name))).toBe(false)
    }
    expect(readFileSync(join(root, '.assistant', 'IM', 'WeChat', '20261113-204943-image.jpg'), 'utf8')).toBe('jpg')
    expect(readFileSync(join(root, '.assistant', 'temp', '日程-2026-12-12.png'), 'utf8')).toBe('png')
    expect(readFileSync(join(root, '.assistant', 'temp', '20261105-213502-image.jpg'), 'utf8')).toBe('old')
    // What is left of the old layout: the user's files, the workers' folders, and a list folder holding something else.
    expect(readdirSync(root).sort()).toEqual(['.assistant', 'files', 'flm101-final-project.md', 'lists', 'projects'])
    expect(readdirSync(join(root, 'projects'))).toEqual(['装修'])
    expect(readdirSync(join(root, 'lists'))).toEqual(['notes.txt'])
  })

  it('never overwrites what the assistant folder holds already, and leaves that file where it was', () => {
    const root = workspace()
    put(root, 'memo.md', 'old')
    put(root, '.assistant/memo.md', 'new')
    put(root, 'IM/WeChat/a.jpg', 'old')
    put(root, '.assistant/IM/WeChat/a.jpg', 'new')
    const { moved, kept } = moveIntoAssistantFolder(root)
    expect(moved).toEqual([])
    expect(kept).toEqual(['memo.md', join('IM', 'WeChat', 'a.jpg')])
    expect(readFileSync(join(root, 'memo.md'), 'utf8')).toBe('old')
    expect(readFileSync(join(root, '.assistant', 'memo.md'), 'utf8')).toBe('new')
    expect(readFileSync(join(root, 'IM', 'WeChat', 'a.jpg'), 'utf8')).toBe('old')
  })

  it('does nothing in a workspace without an earlier version\'s files', () => {
    const root = workspace()
    put(root, 'notes.md', 'mine')
    expect(moveIntoAssistantFolder(root)).toEqual({ moved: [], kept: [] })
    expect(readdirSync(root)).toEqual(['notes.md'])
  })

  it('happens once per assistant, remembered across restarts', () => {
    const file = join(workspace(), 'data', 'layout.json')
    const first = new FolderLayout(file)
    expect(first.pending('mom')).toBe(true)
    first.mark('mom')
    first.mark('mom')
    expect(first.pending('mom')).toBe(false)
    const again = new FolderLayout(file)
    expect(again.pending('mom')).toBe(false)
    expect(again.pending('dad')).toBe(true)
    writeFileSync(file, 'not json')
    expect(new FolderLayout(file).pending('mom')).toBe(true)
  })
})
