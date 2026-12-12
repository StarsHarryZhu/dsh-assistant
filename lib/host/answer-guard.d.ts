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
/** What the assistant is told when it would leave the user's message unanswered. */
export declare const ANSWER_NOTE = "[assistant-system] This turn holds a message from the user, and you have not answered it: answer it now, in words. [silent] is never a reply to the user.";
/** Follows the turns of assistant conversations. */
export declare class AnswerGuard {
    private readonly turns;
    /**
     * Take one session event of an assistant conversation.
     * @param sessionId - the conversation.
     * @param event - its type and data.
     */
    follow(sessionId: string, event: {
        type: string;
        data?: unknown;
    }): void;
    /**
     * Whether a turn about to stop must be sent back to answer; true at most once a turn.
     * @param sessionId - the conversation.
     * @param fromUser - its running turn holds a message from the user.
     * @returns true when it holds one, has no answer yet, and was not sent back already.
     */
    sendBack(sessionId: string, fromUser: boolean): boolean;
}
