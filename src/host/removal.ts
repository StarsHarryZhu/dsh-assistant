/** Only an explicit deletion from the assistant's settings can clear workspace records. */
import { lstatSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { ASSISTANT_FOLDER, CALENDAR_FILE, INBOX_FOLDER, OLD_CALENDAR_FILE, OLD_TASKS_FILE, PROFILE_FILE, TASKS_FILE } from '../shared/files.ts'
import type { Person, RemovalRequest } from '../shared/settings.ts'
import { appendNotice } from './files.ts'
import { folderConflicts } from './takeover.ts'

const RECORDS = [
  PROFILE_FILE, CALENDAR_FILE, TASKS_FILE, OLD_TASKS_FILE,
  OLD_CALENDAR_FILE + '.migrated', OLD_TASKS_FILE + '.migrated',
]
const NOTICE = [
  '# 助理保留的资料',
  '',
  '删除助理后，部分资料仍保存在当前目录的隐藏文件夹 `.assistant/` 中，例如人设、备忘、清单、日志和项目记录。',
  '',
  '在 macOS 的访达中按 Command + Shift + . 可以显示隐藏文件。也可以在文件管理器的地址栏中输入 `.assistant` 打开该文件夹。',
  '',
  '如果在这个工作区重新创建助理，新助理可以读取和更新这些资料。',
  '',
].join('\n')

/** Resolve paths from the host's current list only. Check again after any asynchronous unbinding. */
export function removalWorkspace(people: readonly Person[], request: RemovalRequest): string {
  const person = people.find(entry => entry.id === request.personId)
  if (!person?.cwd || !isAbsolute(person.cwd) || person.sessionId !== request.sessionId) {
    throw new Error('助理或工作区已变更，请重新打开设置。')
  }
  if (folderConflicts(people)[person.id]) throw new Error('工作区与其他助理重叠，无法安全清理。')
  const cwd = realpathSync(person.cwd)
  const root = join(cwd, ASSISTANT_FOLDER)
  const check = (path: string, folder: boolean): void => {
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (entry && !(folder ? entry.isDirectory() : entry.isFile())) throw new Error('无法安全清理，请检查文件或链接：' + path)
  }
  check(root, true)
  check(join(root, INBOX_FOLDER), true)
  for (const name of RECORDS) check(join(root, name), false)
  check(join(cwd, 'assistant-readme.md'), false)
  return cwd
}

/** No await between validation and cleanup. Missing entries make partial failures retryable. */
export function clearAssistantRecords(people: readonly Person[], request: RemovalRequest, expected: string): void {
  const cwd = removalWorkspace(people, request)
  if (cwd !== expected) throw new Error('工作区已变更，请重新打开设置。')
  appendNotice(join(cwd, 'assistant-readme.md'), NOTICE)
  const root = join(cwd, ASSISTANT_FOLDER)
  for (const name of RECORDS) {
    const path = join(root, name)
    if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path)
  }
  rmSync(join(root, INBOX_FOLDER), { recursive: true, force: true })
}
