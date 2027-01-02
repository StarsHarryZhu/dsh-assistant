/**
 * dsh-assisstant policy, mounted once in each hidden preset.
 *
 * `role: assistant` (the `dsh-assisstant` preset, each user's own
 * conversation):
 * - the persona its settings picked (`host/personas/<id>.md`) and
 *   assistant.md as the whole system prompt;
 * - contexts: the calendar, the workspace (who it is, profile, persona,
 *   projects), the schedule from `.assistant/schedule.json`, the balance
 *   reminder, the chat app's rules while one is connected, the permission when
 *   it is not the default, the standard workspaces it took over, and the
 *   heartbeat with the quiet hours;
 * - the standard workspaces it took over, registered as writable folders of its
 *   conversation (`host/takeover.ts`);
 * - the clock, every few minutes, in the user's own time zone;
 * - the conversation's live file policy, as selected in the composer;
 * - a turn holding the user's message sent back once when it would end
 *   without an answer (`host/answer-guard.ts`);
 * - every global tool but its block list (`DENIED_TOOLS`);
 * - the delegation tools of the assistant's own complete-subagent;
 * - the record tools, its own tools (routing a reply to the chat app, wake-ups
 *   and notes for later heartbeats, quiet hours, the brief's time, copying files
 *   out of the chat inbox `.assistant/IM/`), the `balance_check` tool, and the `/ddl`
 *   command, which prints the week view itself.
 *
 * `role: worker` (the `dsh-assisstant-worker` preset every `delegate` child
 * runs on): worker.md, the clock, the calendar and workspace contexts, the record
 * tools but the profile's and persona's, the same delegation tools, and every
 * global tool, unfiltered; a worker that starts nested workers of its own, which run on this preset one level
 * further down, is kept waiting for them.
 * @module dsh-assisstant/policy
 */
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { AssistantService } from './host/service.ts';
import type { Person, SandboxMode } from './shared/settings.ts';
import type { ImDeliveryStatus, PresentationLike } from './host/types.ts';
export declare const name = "dsh-assisstant-policy";
export declare const inject: string[];
/** Which preset this instance serves. */
export type Role = 'assistant' | 'worker';
export interface Config {
    /** `router` is the assistant's earlier name, which a profile's root file may still hold. */
    role: Role | 'router';
}
export declare const Config: z<Config>;
/**
 * The global tools each role never gets; a name ending in `*` covers every tool
 * with that prefix. Every other global tool, from any plugin, gets through, so a
 * newly installed plugin's tools work in the assistant at once (a block list,
 * the user's choice, 2026-11-30). The assistant talks, records, and delegates, so
 * it has no shell, no general file writes (office documents included), no web,
 * no other agent, and no widgets ("no IUI", 2026-11-01); some of these names
 * are preset tools on hosts that bundle the web app, listed in case a profile
 * registers them globally. A worker gets every tool (the user's choice,
 * 2026-12-01: workers filter no tool and no skill).
 */
export declare const DENIED_TOOLS: Record<Role, readonly string[]>;
/** The prompt section name of each role, which the assemble hook keys on. */
export declare const SECTION: Record<Role, string>;
/** How often the model gets the time, in milliseconds, as the host's own clock does. */
export declare const CLOCK_REFRESH_MS: number;
/**
 * Keep only this role's section: the prompt is complete, so persona or
 * instruction sections another plugin adds globally stay out.
 * @param assembly - the presentation after the downstream hooks.
 * @param role - this instance's role.
 * @returns the presentation with only this role's section.
 */
export declare function settleSections<T extends PresentationLike>(assembly: T, role: Role): T;
/** The assistant's persona section: the tone its settings picked, before its own prompt. */
export declare const PERSONA_SECTION = "dsh-assisstant:persona";
/** @returns the assistant's text for the low-balance reminder, or an empty string. */
export declare function balanceText(service: AssistantService, sessionId?: string): string;
/** @returns what the assistant must know when an assistant's permission is not the default the prompt assumes. */
export declare function permissionText(mode: SandboxMode): string;
/** @returns 1-2 factual lines of WeChat outbox and recent delivery state, or empty when nothing has been queued or sent. */
export declare function deliveryContext(delivery: ImDeliveryStatus | undefined, zone: string): string;
/** @returns the chat app's rules while one is connected, by what this turn actually received; else an empty string. */
export declare function channelText(service: AssistantService, sessionId: string, zone?: string): string;
/** What the assistant must know while the own complete-subagent's row is off. */
export declare const NO_DELEGATION = "# Background work is off\n\nThe user has switched off \u5B8C\u5168\u5B50\u4EE3\u7406 (Complete Subagent), the part of this app that does background work, so there is no `delegate` and no worker can start. Keep talking and recording as usual. When a request needs a worker, say in one plain sentence that background work is switched off and that they can switch it on in the left sidebar under \u63D2\u4EF6, on the page of \u52A9\u7406; never pretend it is under way.";
/** @returns the heartbeat and quiet hours as they stand, for the model to answer questions and tell what it may do. */
export declare function heartbeatContext(service: AssistantService, person: Person, zone: string): string;
/**
 * Apply the policy.
 * @param ctx - the preset-scoped plugin context.
 * @param config - this row's role.
 */
export declare function apply(ctx: Context, config: Config): void;
