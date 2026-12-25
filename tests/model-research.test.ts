import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ModelResearch, RETENTION_MS, RETRY_MS, RUN_LIMIT_MS, STALE_DAYS, fingerprintOf, researchPrompt } from '../src/host/model-research.ts'
import type { NoteDate, ResearchStart } from '../src/host/model-research.ts'

const DAY_MS = 86_400_000
const NOW = Date.parse('2026-12-11T12:00:00Z')
const FLASH = { provider: 'deepseek-account', model: 'deepseek-flash' }
const PRO = { provider: 'deepseek-account', model: 'deepseek-pro' }
const FLASH_KEY = 'deepseek-account/deepseek-flash'
const PRO_KEY = 'deepseek-account/deepseek-pro'

/** A research over a fake world: the ticked models, their notes and descriptions, the hour, and the starts. */
function world(options: { notes?: NoteDate[]; peak?: boolean; file?: string; owners?: { id: string; models: typeof FLASH[] }[] } = {}) {
  const state = {
    now: NOW,
    models: [FLASH, PRO],
    listed: new Set([FLASH.model, PRO.model]),
    catalogError: false,
    lookups: [] as string[],
    removals: [] as string[][],
    catalogs: [] as string[],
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
    ...(options.owners === undefined ? {} : { owners: () => options.owners! }),
    listed: async provider => {
      state.catalogs.push(provider)
      if (state.catalogError) throw new Error('catalog offline')
      return state.listed
    },
    notes: () => state.notes,
    removeNotes: keys => {
      state.removals.push([...keys])
      state.notes = state.notes?.filter(note => !keys.includes(note.model))
    },
    fingerprint: async model => {
      state.lookups.push(model.model)
      return state.prints[`${model.provider}/${model.model}`]
    },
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
  it('batches only models allowed under the current owner and checks the rest after settlement', async () => {
    const { state, research } = world({ owners: [{ id: 'one', models: [FLASH] }, { id: 'two', models: [PRO] }] })
    research.used('two')
    await research.check()
    expect(state.starts).toMatchObject([{ preferred: 'two', models: [PRO_KEY], run: { inheritModel: true } }])
    state.notes = [{ model: PRO_KEY, checked: today(NOW) }]
    expect(research.settled('w1', { status: 'done' })).toBe(true)
    await vi.waitFor(() => expect(state.starts[1]).toMatchObject({ preferred: 'one', models: [FLASH_KEY], run: { inheritModel: true } }))
    expect(state.removals).toEqual([])
  })

  it('starts retention at the first absence, even for an old note, and removes just that entry after 90 days across restarts', async () => {
    const notes = [{ model: FLASH_KEY, checked: '2024-01-01' }, { model: PRO_KEY, checked: today(NOW) }]
    const { state, research, file, again } = world({ notes, peak: true })
    writeFileSync(file, JSON.stringify({ version: 1, fingerprints: { [FLASH_KEY]: 'old' }, failed: { [FLASH_KEY]: NOW - DAY_MS } }))
    state.listed.delete(FLASH.model)
    await research.check()
    expect(state.lookups).toEqual([PRO.model])
    expect(state.catalogs).toEqual([PRO.provider])
    expect(JSON.parse(readFileSync(file, 'utf8')).inactiveSince).toEqual({ [FLASH_KEY]: NOW })
    state.now += 90 * DAY_MS - 1
    state.models = [PRO]
    state.listed.add(FLASH.model)
    const restarted = again()
    await restarted.check()
    expect(state.removals).toEqual([])
    expect(state.notes).toEqual(notes)
    state.now++
    await restarted.check()
    await restarted.check()
    expect(state.removals).toEqual([[FLASH_KEY]])
    expect(state.notes).toEqual([notes[1]])
    expect(state.starts).toEqual([])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ fingerprints: { [PRO_KEY]: 'pro-1' }, failed: {}, inactiveSince: {} })
    state.models = [FLASH, PRO]
    await restarted.check()
    expect(state.starts[0]?.models).toEqual([FLASH_KEY])
  })

  it('reuses notes on re-selection and resets the countdown before a second absence', async () => {
    const { state, research, again, file } = world({ notes: [FLASH_KEY, PRO_KEY].map(model => ({ model, checked: today(NOW) })) })
    await research.check()
    state.models = [FLASH]
    await research.check()
    state.now += 55 * DAY_MS
    state.models = [FLASH, PRO]
    await research.check()
    expect(JSON.parse(readFileSync(file, 'utf8')).inactiveSince).toEqual({})
    state.models = [FLASH]
    await research.check()
    state.now += 36 * DAY_MS
    state.peak = true
    await again().check()
    expect(state.starts).toHaveLength(0)
    expect(state.removals).toEqual([])
    expect(state.notes).toHaveLength(2)
  })

  it('omits absent models from the research and leaves the route to the conversation', async () => {
    const { state, research } = world()
    state.listed.delete(FLASH.model)
    await research.check()
    expect(state.lookups).toEqual([PRO.model])
    expect(state.starts[0]).toMatchObject({ models: [PRO_KEY], run: { inheritModel: true } })
    expect(state.starts[0]?.run).not.toHaveProperty('model')
    expect(state.starts[0]?.run).not.toHaveProperty('reasoningEffort')
    expect(state.starts[0]?.run.prompt).not.toContain(FLASH_KEY)
  })

  it('does not treat a catalog failure as absence or remove notes without confirmation', async () => {
    const { state, research } = world({ notes: [{ model: FLASH_KEY, checked: '2024-01-01' }] })
    state.models = [FLASH]
    state.catalogError = true
    await research.check()
    state.now += RETENTION_MS
    state.catalogError = false
    state.listed.clear()
    await research.check()
    expect(state.notes).toHaveLength(1)
    state.now += RETENTION_MS
    state.catalogError = true
    await research.check()
    expect(state.removals).toEqual([])
    expect(state.warnings.join(' ')).toContain('catalog offline')
    state.catalogError = false
    await research.check()
    expect(state.removals).toEqual([[FLASH_KEY]])
    expect(state.lookups).toEqual([])
    expect(state.starts).toEqual([])
  })

  it('rechecks changes during discovery and tracks a withdrawal while a worker is running', async () => {
    const { state, research, file } = world()
    const checking = research.check()
    state.models = [FLASH]
    await research.check()
    await checking
    expect(state.starts.map(entry => entry.models)).toEqual([[FLASH_KEY]])
    state.models = [PRO]
    await research.check()
    expect(JSON.parse(readFileSync(file, 'utf8')).inactiveSince).toEqual({ [FLASH_KEY]: NOW })
    research.settled('w1', { status: 'error' })
    expect(JSON.parse(readFileSync(file, 'utf8')).failed).toEqual({})
  })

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
