/**
 * The assistant's complete-subagent row: delegation, the workers' models, and the
 * review of their write access, from the copy in `vendor/complete-subagent`.
 *
 * It is a row of its own so the Plugins page lists it and can switch it off; the
 * settings row does the work (`host/own-subagents.ts`), since it knows the
 * assistants. It is never an installed complete-subagent, and while it is off none
 * stands in for it.
 * @module dsh-assisstant/complete-subagent
 */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "dsh-assisstant-subagents";
export declare const inject: string[];
/**
 * Run the copy until this row ends.
 * @param ctx - the row's context.
 */
export declare function apply(ctx: Context): void;
