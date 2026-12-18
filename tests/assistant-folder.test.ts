import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSISTANT_SUBFOLDERS, FolderLayout, assistantFolder, ensureAssistantFolder, moveIntoAssistantFolder } from '../src/host/assistant-folder.ts'
import { migrateSchedule, WorkspaceMigration } from '../src/host/migration.ts'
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
    const records = {
      'schedule.json': '{"version":1,"items":[]}',
      'tasks.md': '# 任务\n\n> 助理维护：交给员工的工作。',
      'profile.md': '# Profile\n\n- Time zone: UTC',
      'persona.md': '# Persona\n\n## Adjustable',
      'memo.md': '# Memos\n',
      'ddl.md.migrated': '# DDL\n\n## 待完成\n',
      'lists/买菜.md': '# 买菜\n- [ ] 水果',
      'logs/体重.md': '# 体重\n- 2026-12-18 08:00 · 60',
      'projects/装修.md': '# 装修\n\n- Goal:\n- Status:\n\n## To-do\n\n## Notes\n',
    }
    for (const [name, text] of Object.entries(records)) put(root, name, text)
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
    for (const [name, text] of Object.entries(records)) {
      expect(readFileSync(join(root, '.assistant', name), 'utf8')).toBe(text)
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

describe('safe workspace upgrades', () => {
  const legacy = '# DDL\n\n## 待完成\n\n- [ ] 2030-01-01T10:00Z · 日程 · 出发\n'

  it('does not claim loosely named personal files or move an unrecognized download', () => {
    const cwd = workspace()
    const user = ['tasks.md', 'schedule.json', 'profile.md', 'projects/notes.md', 'IM/WeChat/photo.jpg', 'exports/report.csv', 'temp/20261218-150000-report.csv']
    for (const file of user) put(cwd, file, 'mine')
    expect(moveIntoAssistantFolder(cwd).moved).toEqual([])
    for (const file of user) expect(readFileSync(join(cwd, file), 'utf8')).toBe('mine')
  })

  it('leaves a valid backup and any new ddl in place', () => {
    const cwd = workspace()
    put(cwd, '.assistant/ddl.md.migrated', 'backup')
    put(cwd, 'ddl.md', legacy)
    expect(migrateSchedule(cwd)).toBe(false)
    expect(readFileSync(join(cwd, '.assistant/ddl.md.migrated'), 'utf8')).toBe('backup')
    expect(readFileSync(join(cwd, 'ddl.md'), 'utf8')).toBe(legacy)
  })

  it('keeps the old schedule retryable if the reminder request cannot be saved', () => {
    const cwd = workspace()
    const file = join(cwd, 'layout.json')
    const migration = new WorkspaceMigration(file, () => {}, () => { throw new Error('disk full') })
    put(cwd, 'ddl.md', legacy)
    expect(() => migration.prepare({ id: 'p', sessionId: 's', name: 'p', cwd })).toThrow('disk full')
    expect(readFileSync(join(cwd, 'ddl.md'), 'utf8')).toBe(legacy)
    expect(existsSync(join(cwd, '.assistant/schedule.json'))).toBe(false)
    expect(new FolderLayout(file).pending('p')).toBe(true)
  })

  it('retries an incomplete migration without duplicating an item already written', () => {
    const cwd = workspace()
    const file = join(cwd, 'layout.json')
    const migration = new WorkspaceMigration(file, () => {}, () => {})
    const person = { id: 'p', sessionId: 's', name: 'p', cwd }
    put(cwd, 'ddl.md', legacy)
    put(cwd, '.assistant/schedule.json', '{')
    expect(() => migration.prepare(person)).toThrow('schedule.json')
    expect(new FolderLayout(file).pending('p')).toBe(true)
    expect(readFileSync(join(cwd, '.assistant/schedule.json'), 'utf8')).toBe('{')
    put(cwd, '.assistant/schedule.json', JSON.stringify({ version: 1, items: [
      { id: 'old1', title: '出发', kind: '日程', start: Date.parse('2030-01-01T10:00Z'), reminders: [] },
    ] }))
    migration.prepare(person)
    expect(new FolderLayout(file).pending('p')).toBe(false)
    expect(JSON.parse(readFileSync(join(cwd, '.assistant/schedule.json'), 'utf8')).items).toHaveLength(1)
    expect(readFileSync(join(cwd, '.assistant/ddl.md.migrated'), 'utf8')).toBe(legacy)
  })
})
