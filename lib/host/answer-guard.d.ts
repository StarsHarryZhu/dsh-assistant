/**
 * The current assistant turn, from inbox claim through delivery. Claims arrive
 * before prompt assembly. Only committed inputs count for permissions. A
 * missing answer and a missing worker-result destination are different cases:
 * the latter only asks the model to choose, never sends on its behalf.
 * @module dsh-assisstant/host/answer-guard
 */
import type { InputChannel } from './service.ts';
export declare const ANSWER_NOTE = "[assistant-system] This turn holds a message from the user, and you have not answered it: answer it now, in words. [silent] is never a reply to the user.";
export declare const ROUTE_NOTE = "[assistant-system] The worker result above is already written in the app. No WeChat message entered this turn, so it will NOT go to WeChat by itself. Call only im_route once now: send true if they should receive that answer there, false to keep it in the app. Do not repeat or rewrite the answer, update the board or do more work. If another step is required after the call, reply exactly [silent].";
interface OpenTurn {
    input?: InputChannel;
    fromUser?: boolean;
    throughQuiet?: boolean;
    report?: 'claimed' | 'received';
    otherNote?: boolean;
    answered?: boolean;
    final?: boolean;
    sentBack?: boolean;
    routed?: boolean;
    routeAsked?: boolean;
    choosing?: boolean;
    launched?: Set<string>;
    pending?: Set<Set<string>>;
}
export declare class AnswerGuard {
    private readonly turns;
    private readonly siblings;
    current(sessionId: string): Readonly<OpenTurn> | undefined;
    close(sessionId: string): void;
    /** Stop waiting for a settled worker or one started by the host itself. */
    removeWorker(session: object, child: string): Set<string> | undefined;
    /** Preview this step's inputs, never messages still queued for a later turn. */
    claim(sessionId: string, message: unknown, bindingId?: string): void;
    /** Follow authoritative events. Previewing a claim alone cannot grant a quiet-hours exception. */
    follow(sessionId: string, event: {
        type: string;
        data?: unknown;
    }, bindingId?: string, session?: object): void;
    /** Mark only a successful decision (including app-only and deferred delivery). */
    routed(sessionId: string): void;
    /** Ask once per unanswered user input, including a new message in the same turn. */
    sendBack(sessionId: string, fromUser: boolean): boolean;
    /** Only a final, standalone worker result can need a destination check. */
    askRoute(sessionId: string): boolean;
}
export {};
