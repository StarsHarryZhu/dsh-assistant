/**
 * The names of the assistant conversation's own tools and the plain titles their
 * calls show under: the user reads these in the conversation, never a tool's name. Shared by the
 * host's call presentation and the browser half's conversation row.
 * @module dsh-assisstant/shared/record-tools
 */

/** The longest text a title shows of what it touches. */
const MAX_TITLE_VALUE = 60

/** Each record tool, with its label and the argument that names what it touches. */
const TITLES = {
  add_schedule: ['记日程', 'title'],
  delete_schedule: ['删日程', 'match'],
  add_schedule_reminder: ['设提醒', 'schedule'],
  update_schedule_reminder: ['改提醒', undefined],
  delete_schedule_reminder: ['删提醒', undefined],
  list_update: ['改清单', 'list'],
  memo_set: ['记备忘', 'key'],
  log_add: ['记流水', 'log'],
  project_update: ['改项目', 'project'],
  recall: ['查记录', undefined],
  profile_set: ['记下你的信息', undefined],
  persona_set: ['调整说话方式', undefined],
  record_delete: ['删除记录', 'name'],
  im_route: ['回复也发到微信', undefined],
  wake_after: ['稍后再看', 'reason'],
  heartbeat_note: ['安排后面要做的事', 'note'],
  wake_cancel: ['取消稍后再看', 'match'],
  quiet_set: ['改勿扰时间', undefined],
  brief_set: ['改早上提示时间', 'time'],
  media_copy: ['复制微信发来的文件', 'file'],
  schedule_image: ['画一周日程', undefined],
  task_set: ['更新任务看板', 'title'],
} as const satisfies Record<string, readonly [string, string | undefined]>

/** A record tool's name. */
export type RecordToolName = keyof typeof TITLES

/** Every record tool. */
export const RECORD_TOOLS = Object.keys(TITLES) as RecordToolName[]

/**
 * @param tool - a record tool's name.
 * @param args - its arguments so far; they may be incomplete while it prepares.
 * @returns the plain title: "记日程：看牙医".
 */
export function recordToolTitle(tool: RecordToolName, args: Readonly<Record<string, unknown>>): string {
  if (tool === 'im_route' && args.send === false) return '回复只留在这里'
  if (tool === 'im_route' && Array.isArray(args.files) && args.files.length > 0) return filesTitle(args.files)
  const [label, field] = TITLES[tool]
  // A task changed without a new title is named by what found it.
  const value = field === undefined ? undefined : tool === 'task_set' && typeof args.title !== 'string' ? args.match : args[field]
  if (typeof value !== 'string' || value.trim() === '') return label
  const shown = (field === 'file' ? value.split(/[/\\]/u).at(-1) ?? value : value).trim()
  const chars = [...shown]
  return `${label}：${chars.length > MAX_TITLE_VALUE ? `${chars.slice(0, MAX_TITLE_VALUE).join('')}…` : shown}`
}

/** @returns the title of a reply sent with files: "发到微信：报告.pdf、照片.jpg". */
function filesTitle(files: readonly unknown[]): string {
  const names = files.filter((file): file is string => typeof file === 'string' && file.trim() !== '').map(file => file.trim().split(/[/\\]/u).at(-1) ?? file)
  if (names.length === 0) return '回复也发到微信'
  const shown = names.join('、')
  const chars = [...shown]
  return `发到微信：${chars.length > MAX_TITLE_VALUE ? `${chars.slice(0, MAX_TITLE_VALUE).join('')}…` : shown}`
}
