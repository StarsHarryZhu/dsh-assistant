/**
 * The record tools end to end over real files: what each writes, how it reports,
 * and what it refuses.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RecordStore } from '../src/host/records/store.ts'
import { datesPassed, pruneRecords, tidyView } from '../src/host/records/tidy.ts'
import { ASSISTANT_ONLY_TOOLS, recordTools } from '../src/host/records/tools.ts'
import { DEFAULTS } from '../src/shared/settings.ts'
import type { SharedSettings } from '../src/host/service.ts'

const NOW = Date.parse('2026-11-02T12:00:00Z')
const ZONE = 'America/New_York'

type Tool = { name: string; execute(args: unknown, exec: unknown): Promise<{ ok: boolean; message: string }>; presentCall?(args: unknown): { title: string } | undefined }

function setup(options: { role?: 'assistant' | 'worker'; settings?: Partial<SharedSettings>; quiet?: { quietStart: string; quietEnd: string } } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsa-records-'))
  const tools = recordTools(options.role ?? 'assistant', {
    target: () => ({ store: new RecordStore(root), zone: ZONE, assistant: { reminderLeadMinutes: 30, quietStart: '', quietEnd: '', ...options.quiet } }),
    settings: () => ({ ...DEFAULTS, ...options.settings }) as SharedSettings,
  }) as Tool[]
  const call = (name: string, args: Record<string, unknown>) => (tools.find(tool => tool.name === name) as Tool).execute(args, {})
  const file = (path: string) => readFileSync(join(root, path), 'utf8')
  return { root, tools, call, file }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }) })
afterEach(() => { vi.useRealTimers() })

describe('calendar_add', () => {
  it('stores a local time as UTC and says when the reminder will come', async () => {
    const { call, file } = setup()
    const result = await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('11/05 周四 14:30 · 日程 · 看牙医')
    expect(result.message).toContain('A reminder will come 30 minutes before, at 14:00.')
    expect(file('ddl.md')).toContain('- [ ] 2026-11-05T19:30Z · 日程 · 看牙医')
  })

  it('applies the default times and promises no reminder without a clock time', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '交水电费', kind: 'DDL', date: '2026-11-06' })
    await call('calendar_add', { title: '回老家', kind: '日程', date: '2026-11-07' })
    await call('calendar_add', { title: '买新眼镜', kind: 'DDL' })
    const text = file('ddl.md')
    expect(text).toContain('- [ ] 2026-11-07T04:59Z · DDL · 交水电费')
    expect(text).toContain('- [ ] 2026-11-07T05:00Z – 2026-11-08T04:59Z · 日程 · 回老家')
    expect(text).toContain('- [ ] 无日期 · DDL · 买新眼镜')
    expect(text.indexOf('交水电费')).toBeLessThan(text.indexOf('回老家'))
    expect(text.indexOf('回老家')).toBeLessThan(text.indexOf('买新眼镜'))
  })

  it('refuses a past time and malformed input without writing', async () => {
    const { call, root } = setup()
    expect((await call('calendar_add', { title: 'x', kind: 'DDL', date: '2020-01-01' })).ok).toBe(false)
    expect((await call('calendar_add', { title: 'x', kind: 'DDL', date: '2026-13-40' })).ok).toBe(false)
    expect((await call('calendar_add', { title: 'x', kind: 'DDL', date: '2026-11-05', time: '25:00' })).ok).toBe(false)
    expect((await call('calendar_add', { title: 'x', kind: 'DDL', time: '10:00' })).ok).toBe(false)
    expect(readdirSync(root)).toEqual([])
  })

  it('says so when it is too late for the lead time', async () => {
    const soon = setup()
    const result = await soon.call('calendar_add', { title: '开会', kind: '日程', date: '2026-11-02', time: '07:10' })
    expect(result.ok).toBe(true)
    expect(result.message).toContain('no reminder will come')
  })

  it('leaves out the reminder when asked, and marks that in the file', async () => {
    const { call, file } = setup()
    const result = await call('calendar_add', { title: '开会', kind: '日程', date: '2026-11-05', time: '10:00', remind: false })
    expect(result.message).not.toContain('reminder')
    expect(file('ddl.md')).toContain('· 日程 · 开会（不提醒）')
    await call('calendar_update', { match: '开会', action: 'change', time: '11:00' })
    expect(file('ddl.md')).toContain('· 日程 · 开会（不提醒）')
    const again = await call('calendar_update', { match: '开会', action: 'change', remind: true })
    expect(again.message).toContain('A reminder will come')
    expect(file('ddl.md')).not.toContain('不提醒')
  })

  it('says where quiet hours move a reminder', async () => {
    const { call } = setup({ quiet: { quietStart: '22:00', quietEnd: '08:00' } })
    const morning = await call('calendar_add', { title: '早会', kind: '日程', date: '2026-11-05', time: '08:15' })
    expect(morning.message).toContain('it will come at 11/05 08:00 instead')
    const night = await call('calendar_add', { title: '夜班', kind: '日程', date: '2026-11-05', time: '23:30' })
    expect(night.message).toContain('it will come at 11/05 21:59 instead')
  })

  it('reads a time in another zone when told, showing it in theirs', async () => {
    const { call, file } = setup()
    const result = await call('calendar_add', { title: '东京开会', kind: '日程', date: '2026-11-05', time: '15:00', time_zone: 'Asia/Tokyo' })
    expect(result.ok).toBe(true)
    expect(file('ddl.md')).toContain('2026-11-05T06:00Z · 日程 · 东京开会')
    expect(result.message).toContain('11/05 周四 01:00')
    expect((await call('calendar_add', { title: 'x', kind: '日程', date: '2026-11-05', time: '15:00', time_zone: '东京' })).ok).toBe(false)
  })

  it('records each kind of repeat in local time', async () => {
    const { call, file } = setup()
    const first = await call('calendar_add', { title: '吃药', kind: '日程', repeat: 'daily', time: '08:00' })
    expect(first.message).toContain('A reminder will come 30 minutes before each time')
    await call('calendar_add', { title: '钢琴课', kind: '日程', repeat: 'weekly', date: '2026-11-04', time: '19:00' })
    await call('calendar_add', { title: '健身', kind: '日程', repeat: 'weekly', weekdays: [5, 1, 3], time: '00:10' })
    await call('calendar_add', { title: '交房租', kind: 'DDL', repeat: 'monthly', date: '2026-12-05', time: '09:00' })
    await call('calendar_add', { title: '妈妈生日', kind: '日程', repeat: 'yearly', date: '2027-03-05' })
    const text = file('ddl.md')
    expect(text).toContain('- 每天 08:00 · 日程 · 吃药')
    expect(text).toContain('- 每周三 19:00 · 日程 · 钢琴课')
    expect(text).toContain('- 每周一三五 00:10 · 日程 · 健身')
    expect(text).toContain('- 每月5日 09:00 · DDL · 交房租')
    expect(text).toContain('- 每年3月5日 · 日程 · 妈妈生日')
    expect(text.indexOf('## 重复')).toBeLessThan(text.indexOf('## 待完成'))
  })

  it('needs a date for a repeat that has no other anchor', async () => {
    const { call } = setup()
    expect((await call('calendar_add', { title: '交房租', kind: 'DDL', repeat: 'monthly' })).ok).toBe(false)
  })

  it('keeps hand-written lines and adds the section an older file lacks', async () => {
    const { call, root, file } = setup()
    writeFileSync(join(root, 'ddl.md'), '# DDL 与行程\n\n我自己写的一句话\n\n## 待完成\n\n- [ ] 2026-11-05T19:30Z · 日程 · 看牙医\n- [ ] 2026-01-01T00:00Z · DDL · 早过去了\n\n## 已完成\n')
    await call('calendar_add', { title: '吃药', kind: '日程', repeat: 'daily', time: '08:00' })
    await call('calendar_add', { title: '开会', kind: '日程', date: '2026-11-04', time: '10:00' })
    const text = file('ddl.md')
    expect(text).toContain('我自己写的一句话')
    expect(text).not.toContain('早过去了')
    expect(text.indexOf('## 重复')).toBeLessThan(text.indexOf('## 待完成'))
    expect(text.indexOf('开会')).toBeLessThan(text.indexOf('看牙医'))
  })
})

describe('calendar_update', () => {
  it('moves an item, keeping what was not changed', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    const byDate = await call('calendar_update', { match: '牙医', action: 'change', date: '2026-11-06' })
    expect(byDate.message).toContain('11/06 周五 14:30')
    expect(file('ddl.md')).toContain('2026-11-06T19:30Z · 日程 · 看牙医')
    const byTime = await call('calendar_update', { match: '看牙医', action: 'change', time: '16:00' })
    expect(byTime.ok).toBe(true)
    expect(file('ddl.md')).toContain('2026-11-06T21:00Z · 日程 · 看牙医')
    expect(byTime.message).toContain('A reminder will come 30 minutes before, at 15:30.')
  })

  it('keeps a span\'s length when it moves', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '开会', kind: '日程', date: '2026-11-05', time: '10:00', end_time: '11:30' })
    await call('calendar_add', { title: '回老家', kind: '日程', date: '2026-11-07', end_date: '2026-11-09' })
    await call('calendar_update', { match: '开会', action: 'change', date: '2026-11-06' })
    await call('calendar_update', { match: '回老家', action: 'change', date: '2026-11-14' })
    const text = file('ddl.md')
    expect(text).toContain('2026-11-06T15:00Z – 2026-11-06T16:30Z · 日程 · 开会')
    expect(text).toContain('2026-11-14T05:00Z – 2026-11-17T04:59Z · 日程 · 回老家')
  })

  it('finishes, reopens, and removes', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    await call('calendar_update', { match: '看牙医', action: 'done' })
    let text = file('ddl.md')
    expect(text.indexOf('- [x] 2026-11-05T19:30Z · 日程 · 看牙医（完成 2026-11-02T12:00Z）')).toBeGreaterThan(text.indexOf('## 已完成'))
    await call('calendar_update', { match: '看牙医', action: 'reopen' })
    text = file('ddl.md')
    expect(text).toContain('- [ ] 2026-11-05T19:30Z · 日程 · 看牙医\n')
    await call('calendar_update', { match: '看牙医', action: 'remove' })
    expect(file('ddl.md')).not.toContain('看牙医')
  })

  it('tells same-named items apart by date', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-12', time: '14:30' })
    const ambiguous = await call('calendar_update', { match: '看牙医', action: 'remove' })
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.message).toContain('11/05 周四')
    expect(ambiguous.message).toContain('11/12 周四')
    const result = await call('calendar_update', { match: '看牙医', on: '2026-11-12', action: 'remove' })
    expect(result.ok).toBe(true)
    expect(file('ddl.md')).toContain('2026-11-05T19:30Z')
    expect(file('ddl.md')).not.toContain('2026-11-12')
  })

  it('lists what exists when nothing matches', async () => {
    const { call } = setup()
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    const result = await call('calendar_update', { match: '理发', action: 'remove' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('看牙医')
  })

  it('changes a repeating item, and does not tick it', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '吃药', kind: '日程', repeat: 'daily', time: '08:00' })
    await call('calendar_update', { match: '吃药', action: 'change', time: '09:00' })
    expect(file('ddl.md')).toContain('- 每天 09:00 · 日程 · 吃药')
    await call('calendar_update', { match: '吃药', action: 'change', repeat: 'weekly', weekdays: [1, 2] })
    expect(file('ddl.md')).toContain('- 每周一二 09:00 · 日程 · 吃药')
    expect((await call('calendar_update', { match: '吃药', action: 'done' })).ok).toBe(false)
    expect((await call('calendar_update', { match: '吃药', action: 'remove' })).ok).toBe(true)
  })

  it('keeps a note when the title changes, and can change the note', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', note: '带病历' })
    await call('calendar_update', { match: '看牙医', action: 'change', title: '洗牙' })
    expect(file('ddl.md')).toContain('洗牙（带病历）')
    await call('calendar_update', { match: '洗牙', action: 'change', note: '带医保卡' })
    expect(file('ddl.md')).toContain('洗牙（带医保卡）')
  })
})

describe('list_update', () => {
  it('creates, adds, ticks, unticks, and removes, and reports the open items', async () => {
    const { call, file } = setup()
    const added = await call('list_update', { list: '买菜', add: ['牛奶', '鸡蛋', '青菜'] })
    expect(added.message).toContain('has 3 open')
    expect(file('lists/买菜.md')).toContain('# 买菜')
    await call('list_update', { list: '买菜', check: ['牛奶'], remove: ['青菜'] })
    let text = file('lists/买菜.md')
    expect(text).toContain('- [x] 牛奶（完成 2026-11-02）')
    expect(text).not.toContain('青菜')
    await call('list_update', { list: '买菜', uncheck: ['牛奶'] })
    text = file('lists/买菜.md')
    expect(text).toContain('- [ ] 牛奶\n')
  })

  it('opens a ticked item again instead of adding it twice, and reports what it could not find', async () => {
    const { call, file } = setup()
    await call('list_update', { list: '买菜', add: ['牛奶'] })
    await call('list_update', { list: '买菜', check: ['牛奶'] })
    const result = await call('list_update', { list: '买菜', add: ['牛奶'], check: ['西瓜'] })
    expect(file('lists/买菜.md').match(/牛奶/gu)).toHaveLength(1)
    expect(file('lists/买菜.md')).toContain('- [ ] 牛奶')
    expect(result.message).toContain('Not found: 西瓜')
  })

  it('drops items ticked over a week ago', async () => {
    const { call, root, file } = setup()
    const path = join(root, 'lists')
    await call('list_update', { list: '买菜', add: ['牛奶'] })
    writeFileSync(join(path, '买菜.md'), '# 买菜\n\n- [x] 旧东西（完成 2026-10-01）\n- [x] 新东西（完成 2026-10-30）\n')
    await call('list_update', { list: '买菜', add: ['鸡蛋'] })
    expect(file('lists/买菜.md')).not.toContain('旧东西')
    expect(file('lists/买菜.md')).toContain('新东西')
  })

  it('stays inside the workspace whatever the name says', async () => {
    const { call, root } = setup()
    await call('list_update', { list: '../../evil', add: ['x'] })
    await call('log_add', { log: '../evil', text: 'x' })
    await call('project_update', { project: '..', status: 'x' })
    expect(readdirSync(root).sort()).toEqual(['lists', 'logs', 'projects'])
    expect(readdirSync(join(root, 'lists'))).toEqual(['..-..-evil.md'])
    expect(readdirSync(join(root, 'logs'))).toEqual(['..-evil.md'])
    expect(readdirSync(join(root, 'projects'))).toEqual(['untitled.md'])
  })
})

describe('memo_set', () => {
  it('adds, replaces, and deletes by name', async () => {
    const { call, file } = setup()
    await call('memo_set', { key: '备用钥匙', value: '鞋柜第二层' })
    await call('memo_set', { key: '王阿姨电话', value: '138' })
    expect(file('memo.md')).toContain('- 备用钥匙：鞋柜第二层（2026-11-02）')
    expect((await call('memo_set', { key: '备用钥匙', value: '抽屉里' })).message).toContain('Updated')
    expect(file('memo.md').match(/备用钥匙/gu)).toHaveLength(1)
    expect(file('memo.md')).toContain('抽屉里')
    expect((await call('memo_set', { key: '备用钥匙', value: '' })).message).toContain('Deleted')
    expect(file('memo.md')).not.toContain('备用钥匙')
    expect(file('memo.md')).toContain('王阿姨电话')
    expect((await call('memo_set', { key: '没有的', value: '' })).ok).toBe(false)
  })

  it('refuses an overlong value', async () => {
    const { call } = setup()
    expect((await call('memo_set', { key: 'a', value: 'x'.repeat(1001) })).ok).toBe(false)
  })
})

describe('log_add', () => {
  it('stamps the current local time, keeps time order, and replaces the latest', async () => {
    const { call, file } = setup()
    await call('log_add', { log: '血压', text: '135/85' })
    expect(file('logs/血压.md')).toContain('- 2026-11-02 07:00 · 135/85')
    await call('log_add', { log: '血压', text: '130/80', date: '2026-11-01', time: '20:00' })
    const text = file('logs/血压.md')
    expect(text.indexOf('130/80')).toBeLessThan(text.indexOf('135/85'))
    await call('log_add', { log: '血压', text: '125/80', replace_last: true })
    expect(file('logs/血压.md')).not.toContain('135/85')
    expect(file('logs/血压.md')).toContain('125/80')
    expect(file('logs/血压.md')).toContain('130/80')
  })
})

describe('project_update', () => {
  it('creates the file and edits its fields, to-dos, and notes', async () => {
    const { call, file } = setup()
    await call('project_update', { project: '装修', goal: 'move in by year end', status: 'choosing materials', add_todo: ['measure', 'order tiles'], note: 'the builder is Mr. Li' })
    let text = file('projects/装修.md')
    expect(text).toContain('- Goal: move in by year end')
    expect(text).toContain('- Status: choosing materials')
    expect(text).toContain('- [ ] measure')
    expect(text).toContain('- 2026-11-02: the builder is Mr. Li')
    const result = await call('project_update', { project: '装修', status: 'started', check_todo: ['measure', '没有这项'] })
    text = file('projects/装修.md')
    expect(text).toContain('- Status: started')
    expect(text).toContain('- [x] measure')
    expect(text).not.toContain('choosing materials')
    expect(result.message).toContain('Not found: 没有这项')
  })

  it('takes out to-dos and notes that no longer matter, each from its own section', async () => {
    const { call, file } = setup()
    await call('project_update', { project: '装修', add_todo: ['measure', 'order tiles'], note: 'measure twice' })
    await call('project_update', { project: '装修', check_todo: ['measure'], note: 'tiles are out of stock' })
    const result = await call('project_update', { project: '装修', remove_todo: ['measure'], remove_note: ['out of stock', 'nothing like this'] })
    const text = file('projects/装修.md')
    expect(text).not.toContain('[x] measure')
    expect(text).toContain('- [ ] order tiles')
    expect(text).toContain('measure twice')
    expect(text).not.toContain('out of stock')
    expect(result.message).toContain('Not found: nothing like this')
  })
})

describe('record_delete', () => {
  it('deletes a whole list, log, or project record, and leaves the project\'s folder', async () => {
    const { call, root } = setup()
    await call('list_update', { list: '买菜', add: ['牛奶'] })
    await call('log_add', { log: '吃药', text: '一片' })
    await call('project_update', { project: '装修', status: 'done' })
    mkdirSync(join(root, 'projects', '装修'))
    for (const [kind, name] of [['list', '买菜'], ['log', '吃药'], ['project', '装修']]) expect((await call('record_delete', { kind, name })).ok).toBe(true)
    expect(existsSync(join(root, 'lists', '买菜.md'))).toBe(false)
    expect(existsSync(join(root, 'logs', '吃药.md'))).toBe(false)
    expect(existsSync(join(root, 'projects', '装修.md'))).toBe(false)
    expect(existsSync(join(root, 'projects', '装修'))).toBe(true)
  })

  it('names what there is when nothing has that name', async () => {
    const { call } = setup()
    await call('list_update', { list: '买菜', add: ['牛奶'] })
    expect(await call('record_delete', { kind: 'list', name: '菜' })).toEqual({ ok: false, message: 'No list is named "菜". There are: 买菜.' })
    expect((await call('record_delete', { kind: 'log', name: '血压' })).ok).toBe(false)
  })
})

describe('removing a schedule item', () => {
  it('takes an open one first, and a done one when no open one is named so', async () => {
    const { call, file } = setup()
    await call('calendar_add', { title: '买新眼镜', kind: 'DDL' })
    await call('calendar_update', { match: '买新眼镜', action: 'done' })
    await call('calendar_add', { title: '买新眼镜', kind: 'DDL', date: '2026-11-20' })
    await call('calendar_update', { match: '买新眼镜', action: 'remove' })
    expect(file('ddl.md')).toContain('- [x] 无日期 · DDL · 买新眼镜')
    expect(file('ddl.md')).not.toContain('- [ ]')
    expect((await call('calendar_update', { match: '买新眼镜', action: 'remove' })).ok).toBe(true)
    expect(file('ddl.md')).not.toContain('买新眼镜')
    expect((await call('calendar_update', { match: '买新眼镜', action: 'remove' })).ok).toBe(false)
  })
})

describe('what is over', () => {
  it('is deleted by its date without the model, leaving files with nothing over untouched', () => {
    const { root, file } = setup()
    const store = new RecordStore(root)
    // 10/01 00:00 in New York is 04:00Z: the calendar shows last month, so what ended before that goes.
    store.write('ddl.md', '# DDL 与行程\n\n## 待完成\n\n- [ ] 2026-10-01T03:59Z · 日程 · 上上个月的\n- [ ] 2026-10-01T04:00Z · 日程 · 上个月初的\n- [x] 2026-10-20T10:00Z · DDL · 上个月做完的（完成 2026-10-19T10:00Z）\n- [ ] 2026-11-01T10:00Z · 日程 · 过去的\n- [ ] 2026-11-09T10:00Z · 日程 · 以后的\n\n## 已完成\n\n- [x] 无日期 · DDL · 早做完的（完成 2026-10-20T10:00Z）\n')
    store.write('lists/买菜.md', '# 买菜\n\n- [x] 旧东西（完成 2026-10-01）\n- [ ] 牛奶\n')
    store.write('lists/行李.md', '# 行李\n\n\n\n- [ ] 充电器\n')
    pruneRecords(store, ZONE, NOW)
    expect(file('ddl.md')).not.toContain('上上个月的')
    expect(file('ddl.md')).toContain('上个月初的')
    expect(file('ddl.md')).toContain('上个月做完的')
    expect(file('ddl.md')).toContain('过去的')
    expect(file('ddl.md')).not.toContain('早做完的')
    expect(file('ddl.md')).toContain('以后的')
    expect(file('lists/买菜.md')).not.toContain('旧东西')
    expect(file('lists/买菜.md')).toContain('牛奶')
    expect(file('lists/行李.md')).toBe('# 行李\n\n\n\n- [ ] 充电器\n')
  })

  it('needs no schedule file to be there', () => {
    const { root } = setup()
    pruneRecords(new RecordStore(root), ZONE, NOW)
    expect(readdirSync(root)).toEqual([])
  })

  it('is shown to the model with everything only judgment can call over', async () => {
    const { root, call } = setup()
    const store = new RecordStore(root)
    expect(tidyView(store, ZONE, NOW)).toBeUndefined()
    await call('calendar_add', { title: '看牙医', kind: '日程', date: '2026-11-05', time: '14:30' })
    expect(tidyView(store, ZONE, NOW)).toBeUndefined()
    await call('calendar_add', { title: '吃药', kind: '日程', time: '21:00', repeat: 'daily' })
    await call('calendar_add', { title: '买新眼镜', kind: 'DDL' })
    await call('list_update', { list: '买菜', add: ['牛奶'] })
    await call('list_update', { list: '买菜', check: ['牛奶'] })
    await call('list_update', { list: '行李', add: Array.from({ length: 10 }, (_, index) => `东西${index}`) })
    await call('memo_set', { key: '钥匙', value: '鞋柜' })
    await call('project_update', { project: '装修', goal: 'move in', status: 'finished', add_todo: ['clean'] })
    await call('log_add', { log: '血压', text: '135/85' })
    const view = tidyView(store, ZONE, NOW) as string
    expect(view).toContain('- 每天 21:00 · 日程 · 吃药')
    expect(view).toContain('- 未定日期 · DDL · 买新眼镜')
    expect(view).not.toContain('看牙医')
    expect(view).toContain('- 买菜: nothing open, so it is over, last changed ')
    expect(view).toContain('东西7, and 2 more')
    expect(view).toContain('- 钥匙: 鞋柜 (recorded 2026-11-02)')
    expect(view).toContain('- 装修: goal move in; status finished; 1 open to-dos, last changed ')
    expect(view).toContain('- 血压: 1 entries, 2026-11-02 to 2026-11-02')
  })

  it('is shown first what names only dates that have passed', () => {
    const { root } = setup()
    const store = new RecordStore(root)
    store.write('memo.md', '# Memos\n\n- 酒店：10/25–10/28 纽约（2026-10-22）\n- 课表：1/25–5/19 每周一 17:00（2026-10-30）\n- 计划：10/29 交稿，11/16 考试（2026-10-30）\n- 地址：1243 Road, NY 11755（2026-10-30）\n')
    store.write('projects/论文.md', '# 论文\n\n- Goal: rewrite it over 2026-10-24 and 2026-10-25\n- Status: planned\n\n## To-do\n\n## Notes\n')
    store.write('projects/搬家.md', '# 搬家\n\n- Goal: move on 2026-10-25\n- Status:\n\n## To-do\n\n- [ ] clean\n\n## Notes\n')
    const view = tidyView(store, ZONE, NOW) as string
    expect(view.startsWith('Every date these name has passed, so each is over unless part of it still holds:\n- the memo 酒店\n- the project 论文\n\nMemos:\n')).toBe(true)
  })

  it('reads the dates people write, and takes nothing else for one', () => {
    const past = (text: string, written = '2026-11-01') => datesPassed(text, written, '2026-12-03')
    for (const text of ['11/25', '11/25–28 纽约', '11月25日到11月28日', '2026-11-25', '2026/11/25 14:00', '12/2 08:25', '11/25–11/28', '2025年12月20日']) expect(past(text), text).toBe(true)
    for (const text of ['12/3', '11/28–12/4', '12/1–7', '2026-12-16', '12月14日生日', '11/25 和 12/16', '1/25', '2027年1月2日', '鞋柜', '08:25', '11755', '1.5 升', '3-5 个', '16/9', '135/85']) expect(past(text), text).toBe(false)
    // Written in January about December: the year after it, which is never taken for the past too early.
    expect(datesPassed('12/20', '2027-01-05', '2027-01-06')).toBe(false)
  })

  it('is cut when there is very much of it', () => {
    const { root } = setup()
    const store = new RecordStore(root)
    store.write('memo.md', `# Memos\n\n${Array.from({ length: 300 }, (_, index) => `- 备忘${index}：${'字'.repeat(40)}（2026-11-02）`).join('\n')}\n`)
    expect((tidyView(store, ZONE, NOW) as string).endsWith('look up the rest with recall)')).toBe(true)
  })
})

describe('profile_set', () => {
  it('adds to a field, replaces it, and holds to the length limit', async () => {
    const { call, file } = setup({ settings: { profileMaxChars: 200 } })
    await call('profile_set', { field: 'Likes', value: 'tea' })
    await call('profile_set', { field: 'Likes', value: 'walks' })
    await call('profile_set', { field: 'Likes', value: 'tea' })
    expect(file('profile.md')).toContain('# Profile')
    expect(file('profile.md')).toContain('- Likes: tea; walks')
    await call('profile_set', { field: 'Likes', value: 'opera', mode: 'replace' })
    expect(file('profile.md')).toContain('- Likes: opera\n')
    const before = file('profile.md')
    expect((await call('profile_set', { field: 'Other', value: 'x'.repeat(200) })).ok).toBe(false)
    expect(file('profile.md')).toBe(before)
  })

  it('rejects a field outside the list', async () => {
    const { call, file } = setup()
    await expect(call('profile_set', { field: 'Bank card', value: 'x' })).rejects.toThrow()
    await expect(call('profile_set', { field: 'Passport', value: 'x' })).rejects.toThrow()
    await call('profile_set', { field: 'Likes', value: 'tea' })
    expect(file('profile.md')).not.toMatch(/passport/iu)
    expect(file('profile.md')).toContain('- Form of address:')
    expect(file('profile.md')).not.toMatch(/[\u4e00-\u9fff]/u)
  })
})

describe('persona_set', () => {
  const change = { field: 'Tone', value: 'more relaxed', evidence: 'she said not so formal' }

  it('changes an adjustable line, logs it, and leaves the core alone', async () => {
    const { call, file } = setup()
    expect((await call('persona_set', change)).ok).toBe(true)
    const text = file('persona.md')
    expect(text).toContain('- Tone: more relaxed')
    expect(text).toContain('- 2026-11-02: Tone changed to "more relaxed" (evidence: she said not so formal)')
    expect(text).toContain('## Core (fixed)')
    expect(text).not.toMatch(/[\u4e00-\u9fff]/u)
    await expect(call('persona_set', { ...change, field: 'Core' })).rejects.toThrow()
  })

  it('holds back its own changes during the cooldown, but not what they asked for', async () => {
    const { call, file, root } = setup({ settings: { personaCooldownHours: 24 } })
    await call('persona_set', change)
    const path = join(root, 'persona.md')
    utimesSync(path, new Date(NOW - 3_600_000), new Date(NOW - 3_600_000))
    const held = await call('persona_set', { ...change, value: 'even more relaxed' })
    expect(held.ok).toBe(false)
    expect(file('persona.md')).not.toContain('even more relaxed')
    expect((await call('persona_set', { ...change, value: 'even more relaxed', requested: true })).ok).toBe(true)
    utimesSync(path, new Date(NOW - 25 * 3_600_000), new Date(NOW - 25 * 3_600_000))
    expect((await call('persona_set', { ...change, value: 'a bit formal' })).ok).toBe(true)
  })

  it('changes nothing when self-correction is off', async () => {
    const { call, root } = setup({ settings: { personaSelfCorrect: false } })
    expect((await call('persona_set', { ...change, requested: true })).ok).toBe(false)
    expect(existsSync(join(root, 'persona.md'))).toBe(false)
  })

  it('forgets the oldest log lines to stay under the limit', async () => {
    const { call, file } = setup({ settings: { personaMaxChars: 520 } })
    for (let round = 0; round < 12; round += 1) expect((await call('persona_set', { ...change, value: `round ${round}`, requested: true })).ok).toBe(true)
    const text = file('persona.md')
    expect(text.length).toBeLessThanOrEqual(520)
    expect(text).toContain('round 11')
    expect(text).not.toContain('changed to "round 0"')
  })
})

describe('recall', () => {
  it('searches every kind by keywords, with schedule times in local time', async () => {
    const { call } = setup()
    await call('calendar_add', { title: '和王阿姨吃饭', kind: '日程', date: '2026-11-05', time: '18:00' })
    await call('memo_set', { key: '王阿姨电话', value: '138' })
    await call('list_update', { list: '要带的', add: ['给王阿姨的礼物'] })
    await call('log_add', { log: '记账', text: '王阿姨的礼物 200' })
    await call('project_update', { project: '聚会', note: '王阿姨也来' })
    await call('memo_set', { key: '备用钥匙', value: '鞋柜' })
    const { message } = await call('recall', { query: '王阿姨' })
    expect(message).toContain('11/05 周四 18:00 · 日程 · 和王阿姨吃饭')
    expect(message).toContain('王阿姨电话: 138')
    expect(message).toContain('要带的: 给王阿姨的礼物')
    expect(message).toContain('记账: 2026-11-02 07:00 王阿姨的礼物 200')
    expect(message).toContain('王阿姨也来')
    expect(message).not.toContain('备用钥匙')
    expect((await call('recall', { query: '不存在的' })).message).toContain('Nothing in the records matches')
  })

  it('narrows by kind, name, and dates', async () => {
    const { call } = setup()
    await call('calendar_add', { title: '近的', kind: '日程', date: '2026-11-05', time: '18:00' })
    await call('calendar_add', { title: '远的', kind: '日程', date: '2026-12-25', time: '18:00' })
    await call('calendar_add', { title: '每周的', kind: '日程', repeat: 'weekly', date: '2026-11-04' })
    await call('calendar_add', { title: '每年的', kind: '日程', repeat: 'yearly', date: '2027-03-05' })
    const december = (await call('recall', { kind: 'calendar', from: '2026-12-01', to: '2026-12-31' })).message
    expect(december).toContain('远的')
    expect(december).toContain('每周的')
    expect(december).not.toContain('近的')
    expect(december).not.toContain('每年的')
    await call('list_update', { list: '买菜', add: ['牛奶'] })
    await call('list_update', { list: '要带的', add: ['雨伞'] })
    const one = (await call('recall', { kind: 'list', name: '买菜' })).message
    expect(one).toContain('牛奶')
    expect(one).not.toContain('雨伞')
    expect((await call('recall', { from: 'soon' })).ok).toBe(false)
  })

  it('marks schedule items whose time has passed, which stay until last month is over', async () => {
    const { root, call } = setup()
    new RecordStore(root).write('ddl.md', '# DDL 与行程\n\n## 待完成\n\n- [ ] 2026-10-20T14:00Z · 日程 · 上个月的体检\n- [ ] 2026-11-05T14:00Z · 日程 · 下周的体检\n')
    const message = (await call('recall', { query: '体检' })).message
    expect(message).toContain('上个月的体检 (past)')
    expect(message).not.toContain('下周的体检 (past)')
  })

  it('shows a long log\'s latest entries and cuts an overlong result', async () => {
    const { call } = setup()
    for (let round = 0; round < 35; round += 1) await call('log_add', { log: '血压', text: `第${round}次`, date: '2026-11-01', time: `${String(round % 24).padStart(2, '0')}:${String(round).padStart(2, '0')}` })
    expect((await call('recall', { kind: 'log', name: '血压' })).message).toContain('5 earlier entries not shown')
    for (let round = 0; round < 30; round += 1) await call('memo_set', { key: `k${round}`, value: 'x'.repeat(400) })
    expect((await call('recall', { kind: 'memo' })).message).toContain('the result is too long')
  })
})

describe('the two roles', () => {
  it('gives workers everything but deleting whole records, the profile, the persona, and the task board', () => {
    const assistant = setup().tools.map(tool => tool.name)
    const worker = setup({ role: 'worker' }).tools.map(tool => tool.name)
    expect(assistant).toHaveLength(11)
    expect(assistant.filter(name => !worker.includes(name))).toEqual([...ASSISTANT_ONLY_TOOLS])
  })

  it('shows a plain title on every call card', () => {
    const { tools } = setup()
    const args: Record<string, Record<string, unknown>> = {
      calendar_add: { title: '看牙医', kind: '日程' },
      calendar_update: { match: '看牙医', action: 'done' },
      list_update: { list: '买菜' },
      memo_set: { key: '钥匙', value: '鞋柜' },
      log_add: { log: '血压', text: '135/85' },
      project_update: { project: '装修' },
      recall: {},
      record_delete: { kind: 'list', name: '买菜' },
      profile_set: { field: 'Likes', value: 'tea' },
      persona_set: { field: 'Tone', value: 'relaxed', evidence: 'she said so' },
      task_set: { action: 'add', title: '查机票' },
    }
    for (const tool of tools) expect(tool.presentCall?.(args[tool.name])?.title, tool.name).toMatch(/\p{Script=Han}/u)
    expect(tools[0]?.presentCall?.(args.calendar_add)?.title).toBe('记日程：看牙医')
  })
})
