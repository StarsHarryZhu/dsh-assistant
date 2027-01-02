import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assistantTools } from '../src/host/assistant-tools.ts'
import { systemFontCandidates } from '../src/host/png-raster.ts'
import { IMAGE_SIZE, rasterizeSvgToPng, renderPng, weekSvg } from '../src/host/week-image.ts'
import { writeSchedule } from '../src/shared/schedule-store.ts'
import { weekLayout } from '../src/shared/week-layout.ts'
import type { DdlEntry } from '../src/shared/ddl.ts'
import { fakeAgent, fakeService, fakeSession, own } from './helpers.ts'

const ZONE = 'Asia/Shanghai'
const NOW = Date.parse('2026-12-12T02:00:00Z')
const at = (local: string): number => Date.parse(`${local}:00+08:00`)

/** @returns a PNG's width and height. */
function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
}

describe('the schedule picture', () => {
  it('draws the week as a square SVG, escaping titles and cutting long ones', () => {
    const entries = [
      { title: '<b>和"王阿姨"吃饭</b> & 带礼物', kind: '日程', done: false, start: at('2026-12-13T18:00') },
      { title: '一个非常非常非常非常非常非常非常长的日程标题', kind: '日程', done: false, start: at('2026-12-14T09:00') },
    ] as DdlEntry[]
    const svg = weekSvg(weekLayout(entries, '2026-12-12', NOW, ZONE), '日程 · 12/12 周六 – 12/18 周五')
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="1200"/u)
    expect(svg).toContain('&lt;b&gt;和&quot;王阿姨&quot;')
    expect(svg).not.toContain('<b>')
    expect(svg).toContain('…')
    expect(svg).toContain('日程 · 12/12 周六 – 12/18 周五')
  })

  it('turns the SVG into a 1200x1200 PNG independently on every platform', async () => {
    const out = join(mkdtempSync(join(tmpdir(), 'dsa-week-')), 'nested', 'week.png')
    const entries = [
      { title: '看牙医', kind: '日程', done: false, start: at('2026-12-14T09:30'), end: at('2026-12-14T10:30') },
      { title: '提交材料', kind: 'DDL', done: false, start: at('2026-12-15T18:00') },
      { title: '跨天项目冲刺', kind: '项目', done: false, start: at('2026-12-12T00:00'), end: at('2026-12-14T23:59'), allDay: true },
    ] as DdlEntry[]
    await renderPng(weekSvg(weekLayout(entries, '2026-12-12', NOW, ZONE), '日程 · 12/12 周六 – 12/18 周五'), out)
    const bytes = readFileSync(out)
    expect(pngSize(bytes)).toEqual([IMAGE_SIZE, IMAGE_SIZE])
    // Richly drawn calendar with glyphs and blocks is well above a blank white frame.
    expect(bytes.length).toBeGreaterThan(15_000)
  })

  it('still renders a valid PNG with the built-in fallback when no system TrueType fonts are available', () => {
    const svg = weekSvg(weekLayout([], '2026-12-12', NOW, ZONE), 'Schedule 12/12 - 12/18')
    const bytes = rasterizeSvgToPng(svg, { regular: [], bold: [] })
    expect(pngSize(bytes)).toEqual([IMAGE_SIZE, IMAGE_SIZE])
    expect(bytes.length).toBeGreaterThan(5_000)
  })

  it('resolves platform-appropriate TrueType font candidates for macOS, Windows, and Linux', () => {
    expect(systemFontCandidates('darwin', {}).regular.some(path => path.includes('STHeiti'))).toBe(true)
    expect(systemFontCandidates('win32', { WINDIR: 'D:\\Windows' }).regular.some(path => path.includes('msyh'))).toBe(true)
    expect(systemFontCandidates('linux', {}).regular.some(path => path.includes('NotoSans') || path.includes('wqy'))).toBe(true)
  })

  it('is saved in the assistant folder\'s temp/ by schedule_image, which says how to send it', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'dsa-image-'))
    writeFileSync(own(folder, 'schedule.json'), writeSchedule([{ id: 'a1b2', title: '看牙医', kind: '日程', start: at('2026-12-14T09:30'), reminders: [] }]))
    const tools = assistantTools({ canWrite: () => true, service: fakeService(), person: () => ({ id: 'mom', name: '阿福', cwd: folder, sessionId: 's' }), zone: () => ZONE, now: () => NOW }) as { name: string; execute(args: unknown, exec: unknown): Promise<{ ok: boolean; message: string }> }[]
    const tool = tools.find(entry => entry.name === 'schedule_image')
    const result = await tool?.execute({}, { agent: fakeAgent(fakeSession('s')) })
    expect(result).toMatchObject({ ok: true })
    expect(result?.message).toContain('Saved .assistant/temp/日程-2026-12-12.png: their schedule from 12/12 周六 to 12/18 周五')
    expect(result?.message).toContain('files [".assistant/temp/日程-2026-12-12.png"]')
    expect(pngSize(readFileSync(join(folder, '.assistant', 'temp', '日程-2026-12-12.png')))).toEqual([IMAGE_SIZE, IMAGE_SIZE])
  })
})
