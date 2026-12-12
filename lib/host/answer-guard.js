/**
 * A turn that holds a message from the user ends with an answer in words, never
 * with only the silent reply (the user's rule, 2026-12-11). The policy follows
 * each assistant conversation's messages and, when such a turn is about to stop
 * without an answer, steers it back once (`agent/turn-stopping`, which the host
 * awaits before a turn closes and which it skips for a turn that failed or was
 * stopped). A turn that answered and then ended on the silent reply, as one does
 * when a worker's request came in after the answer, is left alone: the answer
 * stands, and im-robot sends it to WeChat.
 * @module dsh-assisstant/host/answer-guard
 */
import { SILENT_REPLY } from "../shared/silent.js";
import { SYSTEM_PREFIX } from "./watchdog.js";
/** What the assistant is told when it would leave the user's message unanswered. */
export const ANSWER_NOTE = `${SYSTEM_PREFIX} This turn holds a message from the user, and you have not answered it: answer it now, in words. ${SILENT_REPLY} is never a reply to the user.`;
/** The text of a message's text blocks. */
function textOf(message) {
    const content = message?.content;
    if (!Array.isArray(content))
        return '';
    let text = '';
    for (const block of content) {
        const part = block;
        if (part?.type === 'text' && typeof part.text === 'string')
            text += part.text;
    }
    return text;
}
/** Follows the turns of assistant conversations. */
export class AnswerGuard {
    turns = new Map();
    /**
     * Take one session event of an assistant conversation.
     * @param sessionId - the conversation.
     * @param event - its type and data.
     */
    follow(sessionId, event) {
        if (event.type === 'turn/start') {
            this.turns.set(sessionId, { answered: false, sentBack: false });
            return;
        }
        if (event.type === 'turn/end') {
            this.turns.delete(sessionId);
            return;
        }
        if (event.type !== 'assistant/message')
            return;
        const data = event.data;
        if (data?.interrupted === true)
            return;
        const text = textOf(data?.message).trim();
        if (text === '' || text === SILENT_REPLY)
            return;
        const turn = this.turns.get(sessionId);
        if (turn !== undefined)
            turn.answered = true;
    }
    /**
     * Whether a turn about to stop must be sent back to answer; true at most once a turn.
     * @param sessionId - the conversation.
     * @param fromUser - its running turn holds a message from the user.
     * @returns true when it holds one, has no answer yet, and was not sent back already.
     */
    sendBack(sessionId, fromUser) {
        const turn = this.turns.get(sessionId);
        if (!fromUser || turn === undefined || turn.answered || turn.sentBack)
            return false;
        turn.sentBack = true;
        return true;
    }
}
