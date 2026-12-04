// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { SILENT_ATTRIBUTE, markSilentTurns, watchSilentTurns } from '../src/client/silent-turns.ts'

/**
 * A conversation's rows, as the host draws them: each `[kind, turn, reply?]`.
 * A string reply is drawn in the step's Markdown body, as 0.2.2 does; `true`
 * marks the answer the way older hosts did.
 */
function rows(items: readonly (readonly [string, string, (string | boolean)?])[]): HTMLElement {
  const root = document.createElement('div')
  for (const [kind, turn, reply] of items) {
    const row = document.createElement('div')
    row.setAttribute('data-chat-flow-kind', kind)
    row.setAttribute('data-chat-turn', turn)
    if (reply === true) row.setAttribute('data-turn-process-answer', 'true')
    if (typeof reply === 'string') {
      const body = document.createElement('div')
      body.setAttribute('data-text-interaction-source', '')
      body.textContent = reply
      row.appendChild(body)
    } else {
      // Thinking is drawn outside the Markdown body.
      row.textContent = '思考 nothing due'
    }
    root.appendChild(row)
  }
  return root
}
const marked = (root: Element) => [...root.querySelectorAll(`[${SILENT_ATTRIBUTE}]`)].map(row => `${row.getAttribute('data-chat-turn')}:${row.getAttribute('data-chat-flow-kind')}`)

describe('silent turns', () => {
  it('are a host note\'s turns with nothing said or done: only thinking, or the silent reply', () => {
    const root = rows([
      ['turn-trigger', '5'], ['turn-process', '5'], ['assistant-step', '5'], ['turn-tail', '5'],
      ['turn-trigger', '6'], ['assistant-step', '6'], ['assistant-step', '6', ' [silent] '], ['turn-tail', '6'],
    ])
    markSilentTurns(root)
    expect(marked(root)).toEqual(['5:turn-trigger', '5:turn-process', '5:assistant-step', '5:turn-tail', '6:turn-trigger', '6:assistant-step', '6:assistant-step', '6:turn-tail'])
  })

  it('include a host note\'s turn whose model request was retried before it went on', () => {
    const root = rows([
      ['turn-trigger', '88'], ['turn-process', '88'], ['model-retry', '88'], ['assistant-step', '88'], ['assistant-step', '88', '\n\n[silent]'], ['turn-tail', '88'],
      ['turn-trigger', '89'], ['turn-process', '89'], ['model-retry', '89'], ['turn-error', '89'], ['turn-tail', '89'],
    ])
    markSilentTurns(root)
    expect(marked(root)).toEqual(['88:turn-trigger', '88:turn-process', '88:model-retry', '88:assistant-step', '88:assistant-step', '88:turn-tail'])
  })

  it('include a worker\'s report answered with the silent reply, context rows such as the clock included', () => {
    const root = rows([
      ['turn-trigger', '11'], ['turn-process', '11'], ['assistant-step', '11', '[silent]'], ['context', '11'], ['assistant-step', '11', '[silent]'], ['turn-tail', '11'],
      ['turn-trigger', '13'], ['turn-process', '13'], ['tool-call', '13'], ['context', '13'], ['assistant-step', '13', '小帮手查到了你要的票价。'], ['turn-tail', '13'],
    ])
    markSilentTurns(root)
    expect(marked(root)).toEqual(['11:turn-trigger', '11:turn-process', '11:assistant-step', '11:context', '11:assistant-step', '11:turn-tail'])
  })

  it('include the oldest turn on screen, whose trigger row is above the loaded page', () => {
    const root = rows([['turn-process', '81'], ['assistant-step', '81'], ['assistant-step', '81', '[silent]'], ['turn-tail', '81'], ['user', '82'], ['turn-process', '82'], ['assistant-step', '82', '好的'], ['turn-tail', '82']])
    markSilentTurns(root)
    expect(marked(root)).toEqual(['81:turn-process', '81:assistant-step', '81:assistant-step', '81:turn-tail'])
  })

  it('include a silent answer as 0.2.1-rc.5 draws it: an answer row holding the text with no reply body', () => {
    const root = rows([['turn-trigger', '21'], ['turn-process', '21'], ['turn-tail', '21'], ['turn-trigger', '22'], ['turn-process', '22'], ['turn-tail', '22']])
    for (const [turn, text] of [['21', ' [silent] '], ['22', '到点了，该喝水啦。']]) {
      const answer = document.createElement('div')
      answer.setAttribute('data-chat-flow-kind', 'assistant-step')
      answer.setAttribute('data-chat-turn', turn)
      answer.setAttribute('data-turn-process-answer', 'true')
      answer.textContent = text
      root.querySelector(`[data-chat-turn='${turn}'][data-chat-flow-kind='turn-tail']`)!.before(answer)
    }
    markSilentTurns(root)
    expect(marked(root)).toEqual(['21:turn-trigger', '21:turn-process', '21:assistant-step', '21:turn-tail'])
  })

  it('that did something keep it in view, and lose only the row saying nothing but the silent reply', () => {
    const root = rows([
      ['turn-trigger', '31'], ['turn-process', '31'], ['assistant-step', '31'], ['tool-call', '31'], ['assistant-step', '31', '[silent]'], ['turn-tail', '31'],
      ['user', '32'], ['turn-process', '32'], ['tool-call', '32'], ['assistant-step', '32', '[silent]'], ['turn-tail', '32'],
    ])
    markSilentTurns(root)
    expect(marked(root)).toEqual(['31:assistant-step'])
    expect(root.querySelector(`[${SILENT_ATTRIBUTE}]`)?.textContent).toBe('[silent]')
  })

  it('keep a heartbeat\'s reminder in view', () => {
    const root = rows([['turn-trigger', '7'], ['turn-process', '7'], ['assistant-step', '7'], ['assistant-step', '7', '到点了，该喝水啦。'], ['turn-tail', '7']])
    markSilentTurns(root)
    expect(marked(root)).toEqual([])
  })

  it('leave out the turn that answered, acted, failed, or that a person started', () => {
    const root = rows([
      ['turn-trigger', '1'], ['turn-process', '1'], ['assistant-step', '1', true], ['turn-tail', '1'],
      ['turn-trigger', '2'], ['turn-process', '2'], ['tool-call', '2'], ['turn-tail', '2'],
      ['turn-trigger', '3'], ['turn-process', '3'], ['turn-error', '3'], ['turn-tail', '3'],
      ['user', '4'], ['turn-process', '4'], ['turn-tail', '4'],
    ])
    markSilentTurns(root)
    expect(marked(root)).toEqual([])
  })

  it('come back into view when the turn turns out to say something', () => {
    const root = rows([['turn-trigger', '5'], ['turn-process', '5']])
    markSilentTurns(root)
    expect(marked(root)).toHaveLength(2)
    const answer = document.createElement('div')
    answer.setAttribute('data-chat-flow-kind', 'assistant-step')
    answer.setAttribute('data-chat-turn', '5')
    answer.setAttribute('data-turn-process-answer', 'true')
    root.appendChild(answer)
    markSilentTurns(root)
    expect(marked(root)).toEqual([])
  })

  it('follow a streamed reply whose last piece only changes its text', async () => {
    const root = rows([['turn-trigger', '9'], ['turn-process', '9'], ['assistant-step', '9', '[sil'], ['turn-tail', '9']])
    const stop = watchSilentTurns(root)
    expect(marked(root)).toEqual([])
    const text = root.querySelector('[data-text-interaction-source]')!.firstChild as Text
    text.data = '[silent]'
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(marked(root)).toHaveLength(4)
    stop()
  })

  it('are followed as the conversation changes, until the watch ends', async () => {
    const root = rows([['turn-trigger', '5'], ['turn-process', '5']])
    const stop = watchSilentTurns(root)
    expect(marked(root)).toHaveLength(2)
    const more = rows([['turn-trigger', '6'], ['turn-process', '6']])
    root.append(...more.children)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(marked(root)).toHaveLength(4)
    stop()
  })
})
