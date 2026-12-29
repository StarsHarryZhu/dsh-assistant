import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assistantTools } from '../src/host/assistant-tools.ts'
import { IMAGE_SIZE, renderPng, weekSvg } from '../src/host/week-image.ts'
import { writeSchedule } from '../src/shared/schedule-store.ts'
import { weekLayout } from '../src/shared/week-layout.ts'
import type { DdlEntry } from '../src/shared/ddl.ts'
import { fakeAgent, fakeService, fakeSession, own } from './helpers.ts'

const ZONE = 'Asia/Shanghai'
const NOW = Date.parse('2026-12-12T02:00:00Z')
const at = (local: string): number => Date.parse(`${local}:00+08:00`)
/** Quick Look draws the picture, so only a Mac makes one. */
const onMac = process.platform === 'darwin' && existsSync('/usr/bin/qlmanage')

/** @returns a PNG's width and height. */
function pngSize(file: string): [number, number] {
  const bytes = readFileSync(file)
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG')
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
}

describe('the schedule picture', () => {
  it('draws the week as a square SVG, escaping titles and cutting long ones', () => {
    const entries = [
      { title: '<b>和"王阿姨"吃饭</b> & 带礼物', kind: '日程', done: false, start: at('2026-12-13T18:00') },
      { title: '一个非常非常非常非常非常非常非常长的日程标题', kind: '日程', done: false, start: at('2026-12-14T09:00') },
    ] as DdlEntry[]
    const svg = weekSvg(weekLayout(entries, '2026-12-12', NOW, ZONE), '日程 · 12/12 周六 – 12/18 周五')
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1200" height="1200"/u)
    expect(svg).toContain('&lt;b&gt;和&quot;王阿姨&quot;')
    expect(svg).not.toContain('<b>')
    expect(svg).toContain('…')
    expect(svg).toContain('日程 · 12/12 周六 – 12/18 周五')
  })

  it.runIf(onMac)('turns it into a PNG of the full size', async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'dsa-week-')), 'nested', 'week.png')
    await renderPng(weekSvg(weekLayout([], '2026-12-12', NOW, ZONE), '日程'), out)
    expect(pngSize(out)).toEqual([IMAGE_SIZE, IMAGE_SIZE])
  })

  it.runIf(onMac)('is saved in the assistant folder\'s temp/ by schedule_image, which says how to send it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dsa-image-'))
    writeFileSync(own(folder, 'schedule.json'), writeSchedule([{ id: 'a1b2', title: '看牙医', kind: '日程', start: at('2026-12-14T09:30'), reminders: [] }]))
    const tools = assistantTools({ canWrite: () => true, service: fakeService(), person: () => ({ id: 'mom', name: '阿福', cwd: folder, sessionId: 's' }), zone: () => ZONE, now: () => NOW }) as { name: string; execute(args: unknown, exec: unknown): Promise<{ ok: boolean; message: string }> }[]
    const tool = tools.find(entry => entry.name === 'schedule_image')
    const result = await tool?.execute({}, { agent: fakeAgent(fakeSession('s')) })
    expect(result).toMatchObject({ ok: true })
    expect(result?.message).toContain('Saved .assistant/temp/日程-2026-12-12.png: their schedule from 12/12 周六 to 12/18 周五')
    expect(result?.message).toContain('files [".assistant/temp/日程-2026-12-12.png"]')
    expect(pngSize(join(folder, '.assistant', 'temp', '日程-2026-12-12.png'))).toEqual([IMAGE_SIZE, IMAGE_SIZE])
  })
})
