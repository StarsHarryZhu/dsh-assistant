/**
 * Reminders shown as the assistant's own reply, without the model (the user's
 * request, 2026-12-11). The heartbeat hands a due reminder to the conversation
 * as a host note; the host then asks the model for a reply, and this answers
 * that request itself, on the host's `llm/stream` waterfall, with the
 * reminder's text, word for word. The conversation records it as an ordinary
 * assistant message, so it shows like a reply and the model reads it later.
 * Any other input in the same request (the user's message, a worker's report)
 * leaves it to the model, which the note tells to reply with the text as written.
 * @module dsh-assisstant/host/reminder-reply
 */

/** Clock snapshots are metadata, just like the host's runtime context. */
export const CLOCK_SOURCE = 'dsh-assisstant-clock'

/** How a reminder note starts. In English: only the model reads it, if at all. */
export const REMINDER_PREFIX = '[assistant-reminder]'

/** What comes before the reminders' text in their note. */
const NOTE_HEAD = `${REMINDER_PREFIX} A reminder you set is due. Your whole reply is exactly the text below, word for word:\n\n`

/**
 * @param texts - the reminders due, as written.
 * @returns the note that hands them to the conversation.
 */
export function reminderNote(texts: readonly string[]): string {
  return `${NOTE_HEAD}${texts.join('\n\n')}`
}

/** A message of a model request, as far as this reads it. */
interface MessageLike {
  readonly role?: unknown
  readonly content?: unknown
  readonly source?: { readonly kind?: unknown }
}

/** @returns a message's text blocks joined. */
function textOf(message: MessageLike): string {
  return Array.isArray(message.content)
    ? message.content.map(block => (block !== null && typeof block === 'object' && (block as { type?: unknown }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : '')).join('')
    : ''
}

/**
 * The reply a request is owed when all it brings since the last reply is reminders.
 * @param messages - the request's messages.
 * @returns the reminders' text, or undefined when the model has to answer.
 */
export function reminderReply(messages: readonly unknown[]): string | undefined {
  let last = messages.length - 1
  while (last >= 0 && (messages[last] as MessageLike | undefined)?.role !== 'assistant') last -= 1
  const texts: string[] = []
  for (const message of messages.slice(last + 1) as MessageLike[]) {
    if (message?.role !== 'user') continue
    const kind = message.source?.kind
    if (kind === 'runtime-context' || kind === CLOCK_SOURCE) continue
    const text = textOf(message)
    if (kind !== 'host-note' || !text.startsWith(NOTE_HEAD)) return undefined
    texts.push(text.slice(NOTE_HEAD.length))
  }
  return texts.length === 0 ? undefined : texts.join('\n\n')
}

/**
 * @param text - the reply.
 * @returns a model's stream that says it and stops: one text block, no usage, so token counts stay as they were.
 */
export async function* replyStream(text: string): AsyncIterable<unknown> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}
