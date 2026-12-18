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
export declare const CLOCK_SOURCE = "dsh-assisstant-clock";
/** How a reminder note starts. In English: only the model reads it, if at all. */
export declare const REMINDER_PREFIX = "[assistant-reminder]";
/**
 * @param texts - the reminders due, as written.
 * @returns the note that hands them to the conversation.
 */
export declare function reminderNote(texts: readonly string[]): string;
/**
 * The reply a request is owed when all it brings since the last reply is reminders.
 * @param messages - the request's messages.
 * @returns the reminders' text, or undefined when the model has to answer.
 */
export declare function reminderReply(messages: readonly unknown[]): string | undefined;
/**
 * @param text - the reply.
 * @returns a model's stream that says it and stops: one text block, no usage, so token counts stay as they were.
 */
export declare function replyStream(text: string): AsyncIterable<unknown>;
