/**
 * The coming week of the user's schedule as a picture (the user's request,
 * 2026-12-11), for the assistant to send them: the week layout drawn as a
 * square SVG and turned into a PNG by macOS's own Quick Look (`qlmanage`), since
 * the host runs as Node and has no browser to draw with. Reminders are not drawn.
 * @module dsh-assisstant/host/week-image
 */

import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { WeekBar, WeekBlock, WeekLayout } from '../shared/week-layout.ts'

/** How many days a picture stays in the assistant folder's `temp/`. */
export const TEMP_DAYS = 7

/** The picture's side, in pixels. Quick Look draws a square SVG at exactly this size. */
export const IMAGE_SIZE = 1200

const MARGIN = 40
const AXIS = 70
const HEAD_TOP = 96
const HEAD_HEIGHT = 56
const BAR_HEIGHT = 30
const BAR_GAP = 6
const MAX_BAR_ROWS = 4
const FONT = 'PingFang SC, Helvetica Neue, sans-serif'
const COLUMN = (IMAGE_SIZE - MARGIN * 2 - AXIS) / 7

/** Fill and text colours by kind. */
const COLOURS: Record<string, { fill: string; text: string }> = {
  日程: { fill: '#e3e9ff', text: '#1d3bd6' },
  DDL: { fill: '#ffe9d6', text: '#b4520a' },
  项目: { fill: '#dcf5e3', text: '#17723a' },
}

/** @returns the text with XML's special characters escaped. */
function escape(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')
}

/** @returns the text cut to fit a width at a font size, with "…" when cut. */
function fit(text: string, width: number, size: number): string {
  let used = 0
  let kept = ''
  for (const char of text) {
    used += /[\u0000-ÿ]/u.test(char) ? size * 0.58 : size
    if (used > width) return `${kept.slice(0, -1)}…`
    kept += char
  }
  return kept
}

/** @returns the bars placed in rows, none overlapping another in its row. */
function barRows(bars: readonly WeekBar[]): WeekBar[][] {
  const rows: WeekBar[][] = []
  for (const bar of bars) {
    const row = rows.find(placed => placed.every(other => other.to < bar.from || other.from > bar.to))
    if (row === undefined) rows.push([bar])
    else row.push(bar)
  }
  return rows
}

/**
 * Draw the week.
 * @param layout - the week, from today.
 * @param heading - the title line, in the user's language.
 * @returns the SVG's text.
 */
export function weekSvg(layout: WeekLayout, heading: string): string {
  const parts: string[] = []
  const left = MARGIN + AXIS
  const x = (day: number): number => left + day * COLUMN
  parts.push(`<rect width="${IMAGE_SIZE}" height="${IMAGE_SIZE}" fill="#ffffff"/>`)
  parts.push(`<text x="${MARGIN}" y="66" font-family="${FONT}" font-size="34" font-weight="600" fill="#111">${escape(heading)}</text>`)
  const rows = barRows(layout.bars)
  const shownRows = rows.slice(0, MAX_BAR_ROWS)
  const barsTop = HEAD_TOP + HEAD_HEIGHT + 8
  const gridTop = barsTop + shownRows.length * (BAR_HEIGHT + BAR_GAP) + (rows.length > MAX_BAR_ROWS ? 24 : 0) + 10
  const gridBottom = IMAGE_SIZE - MARGIN
  const perMinute = (gridBottom - gridTop) / ((layout.endHour - layout.startHour) * 60)
  for (const [index, day] of layout.days.entries()) {
    if (day.today) parts.push(`<rect x="${x(index)}" y="${HEAD_TOP}" width="${COLUMN}" height="${gridBottom - HEAD_TOP}" fill="#f2f5ff"/>`)
    const colour = day.today ? '#4d6bfe' : '#333'
    parts.push(`<text x="${x(index) + COLUMN / 2}" y="${HEAD_TOP + 24}" text-anchor="middle" font-family="${FONT}" font-size="20" fill="${colour}">${escape(day.weekday)}</text>`)
    parts.push(`<text x="${x(index) + COLUMN / 2}" y="${HEAD_TOP + 50}" text-anchor="middle" font-family="${FONT}" font-size="22" font-weight="600" fill="${colour}">${escape(day.label)}</text>`)
  }
  for (const [rowIndex, row] of shownRows.entries()) {
    const y = barsTop + rowIndex * (BAR_HEIGHT + BAR_GAP)
    for (const bar of row) {
      const colour = COLOURS[bar.kind] ?? (COLOURS['DDL'] as { fill: string; text: string })
      const width = (bar.to - bar.from + 1) * COLUMN - 6
      const text = fit(`${bar.label === '' ? '' : `${bar.label} `}${bar.title}`, width - 16, 18)
      parts.push(`<g opacity="${bar.past ? 0.45 : 1}"><rect x="${x(bar.from) + 3}" y="${y}" width="${width}" height="${BAR_HEIGHT}" rx="6" fill="${colour.fill}"/><text x="${x(bar.from) + 11}" y="${y + 21}" font-family="${FONT}" font-size="18" fill="${colour.text}">${escape(text)}</text></g>`)
    }
  }
  if (rows.length > MAX_BAR_ROWS) {
    const more = rows.slice(MAX_BAR_ROWS).reduce((count, row) => count + row.length, 0)
    parts.push(`<text x="${left + 3}" y="${barsTop + shownRows.length * (BAR_HEIGHT + BAR_GAP) + 16}" font-family="${FONT}" font-size="16" fill="#666">还有 ${more} 项全天安排</text>`)
  }
  for (let hour = layout.startHour; hour <= layout.endHour; hour += 1) {
    const y = gridTop + (hour - layout.startHour) * 60 * perMinute
    parts.push(`<line x1="${left}" y1="${y}" x2="${IMAGE_SIZE - MARGIN}" y2="${y}" stroke="#e6e6e6" stroke-width="1"/>`)
    if (hour < layout.endHour) parts.push(`<text x="${left - 10}" y="${y + 6}" text-anchor="end" font-family="${FONT}" font-size="16" fill="#888">${String(hour).padStart(2, '0')}:00</text>`)
  }
  for (let day = 0; day <= 7; day += 1) parts.push(`<line x1="${x(day)}" y1="${HEAD_TOP}" x2="${x(day)}" y2="${gridBottom}" stroke="#eeeeee" stroke-width="1"/>`)
  for (const block of layout.blocks) parts.push(blockSvg(block, layout.startHour, gridTop, perMinute, x))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${IMAGE_SIZE}" height="${IMAGE_SIZE}" viewBox="0 0 ${IMAGE_SIZE} ${IMAGE_SIZE}">${parts.join('')}</svg>\n`
}

/** @returns one timed item, drawn in its lane. */
function blockSvg(block: WeekBlock, startHour: number, gridTop: number, perMinute: number, x: (day: number) => number): string {
  const colour = COLOURS[block.kind] ?? (COLOURS['DDL'] as { fill: string; text: string })
  const width = COLUMN / block.lanes - 4
  const left = x(block.day) + 2 + block.lane * (COLUMN / block.lanes)
  const top = gridTop + (block.start - startHour * 60) * perMinute
  const height = Math.max((block.end - block.start) * perMinute - 2, 22)
  const size = block.lanes > 2 ? 14 : 16
  const lines = [`<text x="${left + 6}" y="${top + size + 2}" font-family="${FONT}" font-size="${size}" fill="${colour.text}">${escape(fit(block.label, width - 10, size))}</text>`]
  if (height >= size * 2 + 8) lines.push(`<text x="${left + 6}" y="${top + size * 2 + 6}" font-family="${FONT}" font-size="${size}" font-weight="600" fill="${colour.text}">${escape(fit(block.title, width - 10, size))}</text>`)
  else lines[0] = `<text x="${left + 6}" y="${top + size + 2}" font-family="${FONT}" font-size="${size}" fill="${colour.text}">${escape(fit(`${block.label} ${block.title}`, width - 10, size))}</text>`
  const edge = block.deadline ? `<rect x="${left}" y="${top}" width="4" height="${height}" fill="${colour.text}"/>` : ''
  return `<g opacity="${block.past ? 0.45 : 1}"><rect x="${left}" y="${top}" width="${width}" height="${height}" rx="6" fill="${colour.fill}"/>${edge}${lines.join('')}</g>`
}

/**
 * Turn the SVG into a PNG with Quick Look.
 * @param svg - a square SVG of {@link IMAGE_SIZE}.
 * @param out - where the PNG goes; its folder is created.
 */
export async function renderPng(svg: string, out: string): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'dsa-week-'))
  try {
    const source = join(folder, 'week.svg')
    writeFileSync(source, svg)
    await new Promise<void>((resolve, reject) => {
      execFile('/usr/bin/qlmanage', ['-t', '-s', String(IMAGE_SIZE), '-o', folder, source], { timeout: 30_000 }, (error) => { if (error === null) resolve(); else reject(error) })
    })
    mkdirSync(dirname(out), { recursive: true })
    copyFileSync(join(folder, 'week.svg.png'), out)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
