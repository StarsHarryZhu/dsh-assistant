/**
 * The conversation's own failed turns. When a turn ends in an error (the model
 * service refused, the network broke), the host shows the error in the app, but
 * the model is never told: its next turn would not know that the last one came
 * to nothing, what was lost with it, or why. So the error is kept, word for word,
 * until a turn ends without one, and stands in the context meanwhile.
 *
 * A worker's error is complete-subagent's to pass on (`vendor/`).
 * @module dsh-assisstant/host/failure
 */
/** Failed turns of one conversation, with none between them that went well. */
export interface OwnFailure {
    /** How many in a row. */
    readonly turns: number;
    /** When the last one ended, epoch milliseconds. */
    readonly at: number;
    /** The last one's error: its code, its HTTP status, and its own words. */
    readonly error: string;
}
/** Keeps each conversation's failed turns until one goes well. In memory only, one entry per assistant conversation at most. */
export declare class OwnFailures {
    private readonly failures;
    /**
     * Note how a conversation's turn ended.
     * @param sessionId - the conversation.
     * @param data - the `turn/end` event's data.
     * @param at - epoch milliseconds.
     */
    ended(sessionId: string, data: unknown, at: number): void;
    /** @returns the conversation's failed turns since one went well, if any. */
    get(sessionId: string): OwnFailure | undefined;
}
/**
 * The conversation's context about its own failed turns.
 * @param failure - what failed, if anything did.
 * @param zone - the user's time zone.
 * @returns the text, or '' when the last turn went well.
 */
export declare function ownFailureText(failure: OwnFailure | undefined, zone: string): string;
