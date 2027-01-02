/**
 * The coming week of the user's schedule as a picture (the user's request,
 * 2026-12-11), for the assistant to send them: the week layout drawn as a
 * square SVG and rasterized directly to PNG in pure Node (no macOS Quick Look
 * or external browser required, so macOS, Windows, and Linux all work).
 * Reminders are not drawn.
 * @module dsh-assisstant/host/week-image
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { WeekBar, WeekBlock, WeekLayout } from '../shared/week-layout.ts'
import { Canvas2D, loadSystemFonts, parseColor, type FontChain } from './png-raster.ts'

/** How many days a picture stays in the assistant folder's `temp/`. */
export const TEMP_DAYS = 7

/** The picture's side, in pixels. */
export const IMAGE_SIZE = 1200

const MARGIN = 40
const AXIS = 70
const HEAD_TOP = 96
const HEAD_HEIGHT = 56
const BAR_HEIGHT = 30
const BAR_GAP = 6
const MAX_BAR_ROWS = 4
const FONT = 'PingFang SC, Microsoft YaHei, Noto Sans CJK SC, STHeiti, Helvetica Neue, Arial, sans-serif'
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

/** @returns the text with XML entities decoded back to characters. */
function unescape(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/gu, (_, entity: string) => {
    if (entity === 'amp') return '&'
    if (entity === 'lt') return '<'
    if (entity === 'gt') return '>'
    if (entity === 'quot') return '"'
    if (entity === 'apos') return "'"
    if (entity.startsWith('#x') || entity.startsWith('#X')) return String.fromCodePoint(parseInt(entity.slice(2), 16))
    return String.fromCodePoint(parseInt(entity.slice(1), 10))
  })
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

/** Parse XML attributes on one SVG opening tag. */
function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of raw.matchAll(/([a-zA-Z_:][\w:.-]*)="([^"]*)"/gu)) {
    attrs[match[1] as string] = unescape(match[2] as string)
  }
  return attrs
}

/** Read a numeric SVG attribute, falling back to `fallback`. */
function numAttr(attrs: Record<string, string>, name: string, fallback = 0): number {
  const raw = attrs[name]
  if (raw === undefined) return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}

/**
 * Rasterize a week-schedule SVG into a PNG buffer using pure-Node 2D + TrueType
 * rendering, with no OS-specific helper.
 * @param svg - a square SVG generated by {@link weekSvg} (or compatible `<rect>`/`<line>`/`<text>`/`<g>` subset).
 * @param fonts - optional font chain override (defaults to platform system TrueType fonts).
 * @returns encoded PNG bytes.
 */
export function rasterizeSvgToPng(svg: string, fonts: FontChain = loadSystemFonts()): Buffer {
  const rootMatch = /<svg\b([^>]*)>/u.exec(svg)
  const rootAttrs = rootMatch?.[1] ? parseAttrs(rootMatch[1]) : {}
  const width = Math.max(1, Math.round(numAttr(rootAttrs, 'width', IMAGE_SIZE)))
  const height = Math.max(1, Math.round(numAttr(rootAttrs, 'height', IMAGE_SIZE)))
  const canvas = new Canvas2D(width, height, fonts)
  const opacities = [1]
  const currentOpacity = (attrs: Record<string, string>): number => (opacities[opacities.length - 1] as number) * numAttr(attrs, 'opacity', 1)

  const token = /<\/?(?:g|rect|line|text)\b[^>]*>/gu
  let match: RegExpExecArray | null
  while ((match = token.exec(svg)) !== null) {
    const tag = match[0]
    if (tag.startsWith('</g')) {
      if (opacities.length > 1) opacities.pop()
      continue
    }
    if (tag.startsWith('<g')) {
      const attrs = parseAttrs(tag.slice(2, -1))
      opacities.push((opacities[opacities.length - 1] as number) * numAttr(attrs, 'opacity', 1))
      continue
    }
    if (tag.startsWith('<rect')) {
      const attrs = parseAttrs(tag.slice(5, tag.endsWith('/>') ? -2 : -1))
      const fill = attrs.fill
      if (fill !== undefined && fill !== 'none') {
        canvas.fillRoundRect(
          numAttr(attrs, 'x', 0),
          numAttr(attrs, 'y', 0),
          numAttr(attrs, 'width', width),
          numAttr(attrs, 'height', height),
          numAttr(attrs, 'rx', 0),
          parseColor(fill),
          currentOpacity(attrs),
        )
      }
      continue
    }
    if (tag.startsWith('<line')) {
      const attrs = parseAttrs(tag.slice(5, tag.endsWith('/>') ? -2 : -1))
      const stroke = attrs.stroke
      if (stroke !== undefined && stroke !== 'none') {
        canvas.drawLine(
          numAttr(attrs, 'x1', 0),
          numAttr(attrs, 'y1', 0),
          numAttr(attrs, 'x2', 0),
          numAttr(attrs, 'y2', 0),
          numAttr(attrs, 'stroke-width', 1),
          parseColor(stroke),
          currentOpacity(attrs),
        )
      }
      continue
    }
    if (tag.startsWith('<text')) {
      const attrs = parseAttrs(tag.slice(5, -1))
      const closeIdx = svg.indexOf('</text>', token.lastIndex)
      if (closeIdx < 0) continue
      const body = unescape(svg.slice(token.lastIndex, closeIdx))
      token.lastIndex = closeIdx + 7
      const fill = attrs.fill
      if (fill !== undefined && fill !== 'none' && body !== '') {
        const anchor = attrs['text-anchor'] === 'middle' || attrs['text-anchor'] === 'end' ? attrs['text-anchor'] : 'start'
        const weight = Number(attrs['font-weight'] ?? '400')
        const bold = attrs['font-weight'] === 'bold' || (Number.isFinite(weight) && weight >= 600)
        canvas.drawText(
          body,
          numAttr(attrs, 'x', 0),
          numAttr(attrs, 'y', 0),
          numAttr(attrs, 'font-size', 16),
          parseColor(fill),
          { anchor, bold, opacity: currentOpacity(attrs) },
        )
      }
    }
  }
  return canvas.encodePng()
}

/**
 * Turn the SVG into a PNG directly in Node, with no platform-specific tool.
 * @param svg - a square SVG of {@link IMAGE_SIZE}.
 * @param out - where the PNG goes; its folder is created.
 */
export async function renderPng(svg: string, out: string): Promise<void> {
  const png = rasterizeSvgToPng(svg)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, png)
}
