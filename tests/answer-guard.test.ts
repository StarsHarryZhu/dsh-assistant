import { describe, expect, it } from 'vitest'

import { ANSWER_NOTE, AnswerGuard } from '../src/host/answer-guard.ts'

const said = (text: string, extra: Record<string, unknown> = {}) => ({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] }, ...extra } })

describe('the answer guard', () => {
  it('sends back, once, a turn holding the user\'s message that has only the silent reply or no text', () => {
    const guard = new AnswerGuard()
    guard.follow('s1', { type: 'turn/start' })
    guard.follow('s1', said('[silent]'))
    expect(guard.sendBack('s1', true)).toBe(true)
    expect(guard.sendBack('s1', true)).toBe(false)
    guard.follow('s1', { type: 'turn/end' })
    guard.follow('s1', { type: 'turn/start' })
    guard.follow('s1', { type: 'assistant/message', data: { message: { content: [{ type: 'toolCall', name: 'memo_set' }] } } })
    expect(guard.sendBack('s1', true)).toBe(true)
  })

  it('leaves alone a turn that answered, even when it then ended silent, and a turn without the user\'s message', () => {
    const guard = new AnswerGuard()
    guard.follow('s1', { type: 'turn/start' })
    guard.follow('s1', said('好的，记下了。'))
    guard.follow('s1', said('[silent]'))
    expect(guard.sendBack('s1', true)).toBe(false)
    guard.follow('s2', { type: 'turn/start' })
    guard.follow('s2', said('[silent]'))
    expect(guard.sendBack('s2', false)).toBe(false)
    // An interrupted message is no answer; a session with no open turn is never sent back.
    guard.follow('s3', { type: 'turn/start' })
    guard.follow('s3', said('好的', { interrupted: true }))
    expect(guard.sendBack('s3', true)).toBe(true)
    expect(guard.sendBack('nowhere', true)).toBe(false)
  })

  it('tells the assistant in English that the silent reply is never an answer to the user', () => {
    expect(ANSWER_NOTE).toMatch(/^\[assistant-system\] This turn holds a message from the user/u)
    expect(ANSWER_NOTE).toContain('[silent] is never a reply to the user.')
  })
})
