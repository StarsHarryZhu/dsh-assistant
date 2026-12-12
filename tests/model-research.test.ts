import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ModelResearch, RETRY_MS, RUN_LIMIT_MS, STALE_DAYS, fingerprintOf, researchPrompt } from '../src/host/model-research.ts'
import type { NoteDate, ResearchStart } from '../src/host/model-research.ts'

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-12-11T12:00:00Z')
const FLASH = { provider: 'deepseek-account', model: 'deepseek-flash' }
const PRO = { provider: 'deepseek-account', model: 'deepseek-pro' }

/** A research over a fake world: the ticked models, their notes and descriptions, the hour, and the starts. */
function world(options: { notes?: NoteDate[]; peak?: boolean; file?: string } = {}) {
  const state = {
    now: NOW,
    models: [FLASH, PRO],
    notes: options.notes ?? [] as NoteDate[] | undefined,
    prints: { 'deepseek-account/deepseek-flash': 'flash-1', 'deepseek-account/deepseek-pro': 'pro-1' } as Record<string, string | undefined>,
    peak: options.peak ?? false,
    starts: [] as { preferred: string | undefined; run: ResearchStart; models: readonly string[] }[],
    warnings: [] as string[],
    refuse: false,
  }
  const file = options.file ?? join(mkdtempSync(join(tmpdir(), 'dsa-research-')), 'model-research.json')
  const make = () => new ModelResearch({
    file,
    now: () => state.now,
    warn: (message) => { state.warnings.push(message) },
    models: () => state.models,
    notes: () => state.notes,
    fingerprint: async model => state.prints[`${model.provider}/${model.model}`],
    offPeak: () => !state.peak,
    start: async (preferred, run, models) => {
      if (state.refuse) return undefined
      state.starts.push({ preferred, run, models })
      return `w${state.starts.length}`
    },
  })
  return { state, file, research: make(), again: make }
}

const today = (at: number): string => new Date(at).toISOString().slice(0, 10)

describe('the host\'s model research', () => {
  it('looks up models without notes at once, even in the peak hours, with one worker for all of them', async () => {
    const { state, research } = world({ peak: true })
    await research.check()
    expect(state.starts).toHaveLength(1)
    expect(state.starts[0]?.models).toEqual(['deepseek-account/deepseek-flash', 'deepseek-account/deepseek-pro'])
    expect(research.worker).toBe('w1')
    // One at a time.
    await research.check()
    expect(state.starts).toHaveLength(1)
  })

  it('the first time, writes down how the noted models look instead of researching them', async () => {
    const { state, research, file } = world({ notes: [{ model: 'deepseek-account/deepseek-flash', checked: '2026-12-01' }] })
    await research.check()
    expect(state.starts.map(start => start.models)).toEqual([['deepseek-account/deepseek-pro']])
    expect(JSON.parse(readFileSync(file, 'utf8')).fingerprints).toEqual({ 'deepseek-account/deepseek-flash': 'flash-1' })
  })

  it('looks a model up again when the host describes it differently', async () => {
    const notes = [{ model: 'deepseek-account/deepseek-flash', checked: '2026-12-01' }, { model: 'deepseek-account/deepseek-pro', checked: '2026-12-01' }]
    const { state, research } = world({ notes, peak: true })
    await research.check()
    expect(state.starts).toEqual([])
    state.prints['deepseek-account/deepseek-pro'] = 'pro-2'
    await research.check()
    expect(state.starts.map(start => start.models)).toEqual([['deepseek-account/deepseek-pro']])
  })

  it('leaves notes that only grew old for the off-peak hours', async () => {
    const old = today(NOW - (STALE_DAYS + 1) * DAY_MS)
    const { state, research } = world({ notes: [{ model: 'deepseek-account/deepseek-flash', checked: old }, { model: 'deepseek-account/deepseek-pro', checked: today(NOW) }], peak: true })
    await research.check()
    expect(state.starts).toEqual([])
    state.peak = false
    await research.check()
    expect(state.starts.map(start => start.models)).toEqual([['deepseek-account/deepseek-flash']])
  })

  it('finishes when its worker settles: what was recorded counts, the rest waits a day', async () => {
    const { state, research, again, file } = world()
    await research.check()
    expect(research.settled('someone-else', { status: 'done' })).toBe(false)
    // Blocked (which it should never be) keeps it running.
    expect(research.settled('w1', { status: 'working' })).toBe(true)
    expect(research.worker).toBe('w1')
    state.notes = [{ model: 'deepseek-account/deepseek-flash', checked: today(NOW) }]
    expect(research.settled('w1', { status: 'done' })).toBe(true)
    expect(research.worker).toBeUndefined()
    const kept = JSON.parse(readFileSync(file, 'utf8'))
    expect(kept.fingerprints).toEqual({ 'deepseek-account/deepseek-flash': 'flash-1' })
    expect(Object.keys(kept.failed)).toEqual(['deepseek-account/deepseek-pro'])
    await research.check()
    expect(state.starts).toHaveLength(1)
    // A day later, and from the file after a restart.
    state.now += RETRY_MS + 1
    const later = again()
    await later.check()
    expect(state.starts.map(start => start.models).at(-1)).toEqual(['deepseek-account/deepseek-pro'])
  })

  it('counts a worker that never reports as lost after a while', async () => {
    const { state, research } = world()
    await research.check()
    state.now += RUN_LIMIT_MS + 1
    await research.check()
    expect(state.warnings.join('\n')).toContain('w1 was lost')
    expect(state.starts).toHaveLength(1)
    expect(research.worker).toBeUndefined()
  })

  it('files the research under the assistant used last, and starts nothing while the copy is off or no assistant can take it', async () => {
    const { state, research } = world()
    state.notes = undefined
    await research.check()
    expect(state.starts).toEqual([])
    state.notes = []
    state.refuse = true
    await research.check()
    expect(research.worker).toBeUndefined()
    state.refuse = false
    research.used('mom')
    await research.check()
    expect(state.starts[0]?.preferred).toBe('mom')
  })

  it('asks the worker to search, record each model itself, and report without involving the user', () => {
    const prompt = researchPrompt([FLASH, PRO])
    expect(prompt).toContain('- deepseek-account/deepseek-flash\n- deepseek-account/deepseek-pro')
    expect(prompt).toContain('record it with `model_notes_set`')
    expect(prompt).toContain('light, normal, and hard work')
    expect(prompt).toContain('nothing goes to the user')
    expect(prompt).toContain('`Status: done`')
  })

  it('fingerprints a model by its name, context window, and efforts', () => {
    const base = { name: 'DeepSeek Flash', context: { contextWindow: 128000 }, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }
    expect(fingerprintOf(base)).toBe(fingerprintOf({ ...base }))
    expect(fingerprintOf({ ...base, context: { contextWindow: 1000000 } })).not.toBe(fingerprintOf(base))
    expect(fingerprintOf({ ...base, reasoning: { efforts: [{ id: 'low' }] } })).not.toBe(fingerprintOf(base))
    expect(fingerprintOf({})).toBe('["",0,[]]')
  })
})
