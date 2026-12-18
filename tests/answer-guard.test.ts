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

  it('previews a claim for the prompt without treating it as a committed worker report or quiet-hours pass', () => {
    const guard = new AnswerGuard()
    guard.follow('s', { type: 'turn/start' })
    guard.claim('s', { source: { kind: 'subagent-settled', senderSessionId: 'w' } })
    guard.claim('s', { source: { kind: 'host-note', plugin: 'dsh-assisstant', throughQuiet: true } })
    expect(guard.current('s')?.report).toBe('claimed')
    expect(guard.current('s')?.throughQuiet).toBeFalsy()
    guard.follow('s', said('Answer to unrelated work'))
    expect(guard.askRoute('s')).toBe(false)
  })

  it('does not wait for model research or unrelated work when the requested batch is complete', () => {
    const guard = new AnswerGuard()
    const session = {}
    const event = (type: string, data?: unknown) => guard.follow('s', { type, data }, 'mom', session)
    event('turn/start')
    event('subagent/catalog', { childId: 'unrelated' })
    event('turn/end')
    event('turn/start')
    event('subagent/catalog', { childId: 'w' })
    event('subagent/catalog', { childId: 'research' })
    guard.removeWorker(session, 'research')
    event('turn/end')
    event('turn/start')
    event('user/message', { source: { kind: 'subagent-settled', senderSessionId: 'w' } })
    guard.follow('s', said('Done.'))
    expect(guard.askRoute('s')).toBe(true)
    expect(guard.askRoute('s')).toBe(false)
  })

  it('never treats an internal update or maintenance as a result to route', () => {
    const guard = new AnswerGuard()
    for (const kind of ['host-note', 'agent-message', 'schedule', 'runtime-context']) {
      guard.follow('s', { type: 'turn/start' })
      guard.follow('s', { type: 'user/message', data: { source: { kind, senderSessionId: 'w' } } })
      guard.follow('s', said('Internal.'))
      expect(guard.askRoute('s')).toBe(false)
      guard.follow('s', { type: 'turn/end' })
    }
  })

  it('tells the assistant in English that the silent reply is never an answer to the user', () => {
    expect(ANSWER_NOTE).toMatch(/^\[assistant-system\] This turn holds a message from the user/u)
    expect(ANSWER_NOTE).toContain('[silent] is never a reply to the user.')
  })
})
