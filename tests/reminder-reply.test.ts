/**
 * A due reminder answered as the assistant's reply, without the model: which
 * requests it answers, and the stream it answers with.
 */
import { describe, expect, it } from 'vitest'
import { REMINDER_PREFIX, reminderNote, reminderReply, replyStream } from '../src/host/reminder-reply.ts'

const user = (text: string, kind: string) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind } })
const reply = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }], source: { kind: 'model' } })
const CONTEXT = user('Current runtime context.', 'runtime-context')

describe('a reminder\'s reply', () => {
  it('is the reminders\' text when they are all the request brings since the last reply', () => {
    const note = reminderNote(['半小时后看牙医。', '<keep>1. 带卡\n2. 带病历</keep>'])
    expect(note.startsWith(`${REMINDER_PREFIX} `)).toBe(true)
    expect(reminderReply([user('早', 'user'), reply('早上好'), user(note, 'host-note'), CONTEXT])).toBe('半小时后看牙医。\n\n<keep>1. 带卡\n2. 带病历</keep>')
    expect(reminderReply([user(reminderNote(['a']), 'host-note'), user(reminderNote(['b']), 'host-note')])).toBe('a\n\nb')
  })

  it('ignores the injected clock together with runtime context but never a real input or worker', () => {
    const note = user(reminderNote(['该出发了。']), 'host-note')
    const clock = user('Time', 'dsh-assisstant-clock')
    expect(reminderReply([reply('好'), note, clock, CONTEXT])).toBe('该出发了。')
    for (const kind of ['user', 'subagent-settled', 'agent-message']) {
      expect(reminderReply([note, user('More', kind), clock, CONTEXT])).toBeUndefined()
    }
  })

  it('is left to the model when anything else came with it, or nothing did', () => {
    const note = user(reminderNote(['半小时后看牙医。']), 'host-note')
    expect(reminderReply([reply('好'), note, user('帮我查下天气', 'user')])).toBeUndefined()
    expect(reminderReply([reply('好'), note, user('[assistant-system] Heartbeat 3.', 'host-note')])).toBeUndefined()
    expect(reminderReply([note, reply('半小时后看牙医。')])).toBeUndefined()
    expect(reminderReply([reply('好'), CONTEXT])).toBeUndefined()
    expect(reminderReply([user(reminderNote(['x']), 'user')])).toBeUndefined()
  })

  it('streams as one text block that stops, with no usage', async () => {
    const chunks: unknown[] = []
    for await (const chunk of replyStream('半小时后看牙医。')) chunks.push(chunk)
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '半小时后看牙医。' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '半小时后看牙医。' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })
})
