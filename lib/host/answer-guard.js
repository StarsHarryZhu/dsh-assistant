/**
 * The current assistant turn, from inbox claim through delivery. Claims arrive
 * before prompt assembly. Only committed inputs count for permissions. A
 * missing answer and a missing worker-result destination are different cases:
 * the latter only asks the model to choose, never sends on its behalf.
 * @module dsh-assisstant/host/answer-guard
 */
import { PLUGIN_ID } from "../shared/settings.js";
import { SILENT_REPLY } from "../shared/silent.js";
import { bindingOfRequest } from "./own-wechat.js";
import { SYSTEM_PREFIX } from "./watchdog.js";
export const ANSWER_NOTE = `${SYSTEM_PREFIX} This turn holds a message from the user, and you have not answered it: answer it now, in words. ${SILENT_REPLY} is never a reply to the user.`;
export const ROUTE_NOTE = `${SYSTEM_PREFIX} The worker result above is already written in the app. No WeChat message entered this turn, so it will NOT go to WeChat by itself. Call only im_route once now: send true if they should receive that answer there, false to keep it in the app. Do not repeat or rewrite the answer, update the board or do more work. If another step is required after the call, reply exactly ${SILENT_REPLY}.`;
/** A tool preamble, interrupted stream or silent marker is never the final answer. */
function isAnswer(data) {
    const message = data;
    const content = message?.message?.content;
    if (message?.interrupted || !Array.isArray(content))
        return false;
    let text = '';
    for (const block of content) {
        if (block?.type === 'tool-call' || block?.type === 'toolCall')
            return false;
        if (block?.type === 'text' && typeof block.text === 'string')
            text += block.text;
    }
    return text.trim() !== '' && text.trim() !== SILENT_REPLY;
}
export class AnswerGuard {
    turns = new Map();
    // Only siblings launched in one turn wait for each other. Unrelated work
    // running in the same conversation must not silence a finished request.
    siblings = new WeakMap();
    current(sessionId) {
        return this.turns.get(sessionId);
    }
    close(sessionId) {
        this.turns.delete(sessionId);
    }
    /** Stop waiting for a settled worker or one started by the host itself. */
    removeWorker(session, child) {
        const workers = this.siblings.get(session);
        const batch = workers?.get(child);
        batch?.delete(child);
        workers?.delete(child);
        return batch;
    }
    /** Preview this step's inputs, never messages still queued for a later turn. */
    claim(sessionId, message, bindingId) {
        const turn = this.turns.get(sessionId);
        const source = message?.source;
        if (!turn || !source)
            return;
        if (source.kind === 'user') {
            // im-robot replies when ANY message in this turn came from its binding.
            if (bindingId && bindingOfRequest(source.rpcId) === bindingId)
                turn.input = 'wechat';
            else
                turn.input ??= 'web';
            turn.choosing = false;
        }
        else if (source.kind === 'subagent-settled' && source.senderSessionId) {
            turn.choosing = false;
            turn.report ??= 'claimed';
        }
    }
    /** Follow authoritative events. Previewing a claim alone cannot grant a quiet-hours exception. */
    follow(sessionId, event, bindingId, session) {
        if (event.type === 'turn/start') {
            this.turns.set(sessionId, {});
            return;
        }
        if (event.type === 'turn/end') {
            this.close(sessionId);
            return;
        }
        const turn = this.turns.get(sessionId);
        if (!turn)
            return;
        if (event.type === 'subagent/catalog' && session) {
            const child = event.data?.childId;
            if (!child)
                return;
            const batch = turn.launched ??= new Set();
            batch.add(child);
            const workers = this.siblings.get(session) ?? new Map();
            workers.set(child, batch);
            this.siblings.set(session, workers);
        }
        else if (event.type === 'user/message') {
            this.claim(sessionId, event.data, bindingId);
            const source = event.data?.source;
            if (source?.kind === 'user') {
                turn.fromUser = true;
                turn.answered = turn.sentBack = false;
            }
            else if (source?.kind === 'host-note' || source?.kind === 'schedule') {
                turn.otherNote = true;
                if (source.kind === 'host-note' && source.plugin === PLUGIN_ID && source.throughQuiet)
                    turn.throughQuiet = true;
            }
            else if (source?.kind === 'subagent-settled' && source.senderSessionId) {
                turn.report = 'received';
                turn.final = false;
                const siblings = session && this.removeWorker(session, source.senderSessionId);
                if (siblings?.size) {
                    turn.pending ??= new Set();
                    turn.pending.add(siblings);
                }
            }
        }
        else if (event.type === 'assistant/message') {
            turn.final = isAnswer(event.data);
            if (turn.final)
                turn.answered = true;
        }
    }
    /** Mark only a successful decision (including app-only and deferred delivery). */
    routed(sessionId) {
        const turn = this.turns.get(sessionId);
        if (turn)
            turn.routed = true;
    }
    /** Ask once per unanswered user input, including a new message in the same turn. */
    sendBack(sessionId, fromUser) {
        const turn = this.turns.get(sessionId);
        if (!fromUser || !turn || turn.answered || turn.sentBack)
            return false;
        turn.sentBack = true;
        return true;
    }
    /** Only a final, standalone worker result can need a destination check. */
    askRoute(sessionId) {
        const turn = this.turns.get(sessionId);
        if (turn?.report !== 'received' || turn.input || turn.otherNote || !turn.final || turn.routed || turn.routeAsked
            || turn.launched?.size)
            return false;
        for (const batch of turn.pending ?? [])
            if (batch.size)
                return false;
        turn.routeAsked = turn.choosing = true;
        return true;
    }
}
