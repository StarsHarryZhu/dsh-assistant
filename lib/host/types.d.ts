/**
 * Structural mirrors of the host services this plugin reads.
 *
 * At runtime the host half imports only `@deepseek-ai/cordis`,
 * `@deepseek-ai/schemastery`, `@deepseek-ai/dsh-tools`, Node built-ins, and this
 * package's own `vendor/`. These types mirror only the fields it uses; each names
 * its source.
 * @module dsh-assisstant/host/types
 */
import type { ImRobotService } from '../../vendor/im-robot/types.js';
/** `SessionHeader` of `@deepseek-ai/dsh-session`. */
export interface SessionHeaderLike {
    readonly id: string;
    readonly cwd?: string;
    readonly parentSession?: string;
    readonly origin?: 'subagent';
}
/** `Session` of `@deepseek-ai/dsh-session`. */
export interface SessionLike {
    readonly id: string;
    readonly header: SessionHeaderLike;
    /** Append one durable event (`sandbox/mode`, `approval/policy`, …). */
    append(type: string, data: unknown): unknown;
}
/** `Agent` of `@deepseek-ai/dsh-agent`. */
export interface AgentLike {
    readonly id: string;
    readonly session: SessionLike;
    /** `running` while a turn runs. */
    readonly status?: string;
    /** Queue one message as a turn of its own, and wake the agent. */
    followup(message: unknown): unknown;
    /** Queue one message for the running turn's next step. */
    steer?(message: unknown): unknown;
}
/** `ctx.agents` (`AgentRegistry`). */
export interface AgentsLike {
    get(id: string): AgentLike | undefined;
    list(): Iterable<AgentLike>;
}
/** One row of `AgentPresetRegistry.list()`. */
export interface PresetRowLike {
    readonly id: string;
}
/** `ctx.agentPresets` (`AgentPresetRegistry` of `@deepseek-ai/dsh-agent-preset-registry`). */
export interface AgentPresetsLike {
    presetForSession(session: SessionLike): string | null;
    list(): Promise<readonly PresetRowLike[]>;
}
/** One user content part of `SessionPromptRequest`. */
export interface PromptTextPart {
    readonly type: 'text';
    readonly text: string;
}
/** A message from the host, not a person (`UserMessage` of `@deepseek-ai/dsh-llm`, under a source kind of its own). */
export interface HostNoteLike {
    readonly id: string;
    readonly role: 'user';
    readonly content: readonly PromptTextPart[];
    readonly source: {
        readonly kind: 'host-note';
        readonly plugin: string;
    };
}
/** `ctx.sessionController` (`ApiSessionController` of `@deepseek-ai/dsh-api-session-controller`). */
export interface SessionControllerLike {
    create(request: {
        cwd?: string;
        agentPreset?: string;
        sessionId?: string;
    }): Promise<{
        readonly sessionId: string;
    }>;
    /** The session's agent; a cold session is resumed. */
    resolveAgent(sessionId: string): Promise<{
        readonly agent: AgentLike;
    } | {
        readonly error: unknown;
    }>;
    /** Stop the session's running turn. */
    cancel(request: {
        sessionId: string;
    }): unknown;
}
/** One settings form as `ctx.settings.describe()` reports it. */
export interface SettingsFormLike {
    readonly ns: string;
}
/** `ctx.settings` (the settings service of `@deepseek-ai/dsh-settings`). */
export interface SettingsLike {
    describe(options?: {
        redactSecrets?: boolean;
    }): readonly SettingsFormLike[];
    mutate(ns: string, ops: readonly {
        op: 'set';
        path: readonly string[];
        value: unknown;
    }[]): Promise<unknown>;
}
/** A resolved credential (`CredentialHit` of `@deepseek-ai/dsh-credentials`). */
export interface CredentialHitLike {
    readonly value: string;
    readonly source?: string;
}
/** `ctx.credentials` (`CredentialsService`); references are branded strings at runtime. */
export interface CredentialsLike {
    resolve(ref: string): Promise<CredentialHitLike | undefined>;
}
/** `AccountWallet` of `@deepseek-ai/dsh-deepseek-account`. */
export interface AccountWalletLike {
    readonly currency: string;
    readonly balance: string;
}
/** `AccountDetails['balance']`. */
export type AccountBalanceLike = {
    readonly status: 'ready';
    readonly value: readonly AccountWalletLike[];
    readonly bonusWallets: readonly AccountWalletLike[];
} | {
    readonly status: 'failed';
};
/** `ctx.deepseekAccount` (`DeepseekAccountService`). */
export interface DeepseekAccountLike {
    getBalance(client: {
        version: string;
        locale: string;
        timezoneOffsetSeconds: number;
    }): Promise<AccountBalanceLike | null>;
}
/** `ctx.tools` (`ToolsService` of `@deepseek-ai/dsh-tools`). */
export interface ToolsLike {
    register(definition: unknown): () => void;
    /** Mask global tools for the calling scope; the scope's own tools stay visible. */
    restrict(filter: {
        allow?: readonly string[];
        deny?: readonly string[];
    }): () => void;
    /** Called without a scope: the global tools' names (`restrictable`), before any restriction. */
    names(): {
        readonly restrictable: ReadonlySet<string> | readonly string[];
        readonly known: ReadonlySet<string> | readonly string[];
    };
    /** The tool of that name as the scope (an agent) sees it. */
    get?(name: string, scope?: object): unknown;
}
/** `AssembleContext` fields the prompt providers read. */
export interface AssemblyLike {
    readonly agent?: AgentLike;
}
/** One prompt section of an assembled system prompt. */
export interface SectionLike {
    readonly name: string;
}
/** The assembled presentation the `system-prompt/assemble` hook passes through. */
export interface PresentationLike {
    readonly sections: readonly SectionLike[];
}
/** `ctx.systemPrompt` (`SystemPromptService`). */
export interface SystemPromptLike {
    /** A section's text may be given per assembly, from the agent it is for. */
    section(entry: {
        name: string;
        order: number;
        text: string | ((assembly: AssemblyLike | undefined) => string);
        interpolate: false;
    }): () => void;
    context(entry: {
        name: string;
        order: number;
        required?: boolean;
        interpolate: false;
        text: (assembly: AssemblyLike | undefined) => string;
    }): () => void;
}
/** `ctx.commands` (`CommandsService`). */
export interface CommandsLike {
    register(command: {
        name: string;
        description: string;
        handler: (input: {
            agent: AgentLike;
        }) => {
            kind: 'success';
            text: string;
        } | Promise<{
            kind: 'success';
            text: string;
        }>;
    }): () => void;
}
/** A session projection registration (`ProjectionHandle`). */
export interface ProjectionHandleLike<S> {
    stateOf(session: SessionLike): S;
}
/** `ctx.sessionProjections` (`SessionProjections`); a registration lives as long as the registering context. */
export interface SessionProjectionsLike {
    register<S>(definition: unknown): Promise<ProjectionHandleLike<S>> | ProjectionHandleLike<S>;
}
/** A session's context pressure; fields stay absent until the host has recorded them. */
export interface PressureLike {
    readonly pressureTokens?: number | undefined;
    readonly contextWindow?: number | undefined;
}
/** `ctx.tokenMeter`. */
export interface TokenMeterLike {
    contextPressure(session: SessionLike): PressureLike;
}
/** `ctx.compaction` inside the preset's compaction group. */
export interface CompactionLike {
    compactNow(agent: AgentLike, signal: AbortSignal): Promise<unknown>;
}
/** `ctx.sandboxPolicy` (`SandboxPolicyService` of `@deepseek-ai/dsh-sandbox-policy`). */
export interface SandboxPolicyLike {
    /**
     * Let one live session's `workspace-write` calls also modify a folder.
     * @returns the disposer of this registration alone; registrations are not saved and end with the registering context.
     */
    registerWritableRoot(session: SessionLike, directory: string): () => void;
}
/** One registered workspace (`Workspace` of `@deepseek-ai/dsh-workspace`). */
export interface WorkspaceRecordLike {
    /** Canonical folder: the real path given when it was registered. */
    readonly path: string;
    readonly title: string;
}
/** `ctx.workspaceRegistry` (`WorkspaceRegistry` of `@deepseek-ai/dsh-workspace`): the host's standard workspaces. */
export interface WorkspaceRegistryLike {
    /** The registered workspaces, in the sidebar's order. */
    list(): readonly WorkspaceRecordLike[];
}
/** What the assistant's own im-robot (`own-wechat.ts`) reports and takes; its types come from the vendored copy. */
export type { BindingStatus as ImBindingStatus, LoginState as ImLoginState } from '../../vendor/im-robot/types.js';
/** The calls this package makes to its own im-robot. */
export type ImRobotLike = Pick<ImRobotService, 'login' | 'bind' | 'unbind' | 'status' | 'setBindingOptions' | 'send' | 'route' | 'reconnect' | 'diagnose'>;
/** A stored automation task (`ScheduleRecord` of `@deepseek-ai/dsh-schedule`). */
export interface ReminderRecordLike {
    readonly id: string;
    readonly target?: {
        readonly kind: string;
        readonly sessionId?: string;
    };
}
/**
 * `ctx.schedule` (`ScheduleService` of `@deepseek-ai/dsh-schedule`): only to remove what earlier versions left there.
 * It lists every task (`catalog`), stops a session's active ones (`stopSessionTasks`), and deletes through `edit`.
 */
export interface ScheduleLike {
    catalog(): Promise<readonly ReminderRecordLike[]>;
    /** Declared private by the host's types, though present at run time; skipped when missing. */
    stopSessionTasks?(sessionId: string): Promise<void>;
    /** The acting session hears of no change it made itself. */
    edit(request: {
        id: string;
        action: 'delete';
    }, actorSessionId?: string): Promise<unknown>;
}
/** `ctx.sessionTitle` (`SessionTitleService` of `@deepseek-ai/dsh-session-title`). */
export interface SessionTitleLike {
    get(session: SessionLike): {
        readonly title: string;
        readonly source: {
            readonly kind: string;
        };
    } | undefined;
    /** Accept a user title, which pins it against automatic titling; the session must be live. */
    rename(session: SessionLike, title: string): {
        readonly title: string;
    };
}
