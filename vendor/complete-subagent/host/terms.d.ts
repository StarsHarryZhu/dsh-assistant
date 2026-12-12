/**
 * What a copy calls the agents it starts, in every text a model reads.
 *
 * Texts are written once, in the standalone wording ("subagent", "child",
 * "parent"). A package that carries its own copy may name the roles its own
 * way; the copy then rewords each text where it leaves the plugin: tool names,
 * descriptions, and parameters, tool results and errors, runtime contexts, and
 * the messages it sends to agents. Without terms nothing is reworded.
 * @module complete-subagent/host/terms
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
/** The words a copy uses instead of the standalone ones. */
export interface Terms {
    /** An agent the copy starts, as running text names it: "worker". */
    readonly agent: string;
    /** Its plural: "workers". */
    readonly agents: string;
    /** A top-level agent that starts them, with its article: "the assistant". */
    readonly lead: string;
    /** The model-switch tool's name: "switch_worker_model". */
    readonly switchTool: string;
}
/** Rewords one text; `nested` when its reader was started by an agent the copy started. */
export type Words = (text: string, nested?: boolean) => string;
/** No rewording: the standalone wording. */
export declare const SAME_WORDS: Words;
/**
 * Reword one text.
 * @param text - a text in the standalone wording.
 * @param terms - the copy's words.
 * @param nested - its reader was started by an agent the copy started, so "your parent" is that agent.
 * @returns the text in the copy's words.
 */
export declare function reword(text: string, terms: Terms, nested?: boolean): string;
/**
 * The rewording a copy applies.
 * @param terms - its words, or undefined for the standalone wording.
 * @returns the rewording function.
 */
export declare function wordsFor(terms: Terms | undefined): Words;
/**
 * A tool's name in a copy's words.
 * @param name - its standalone name.
 * @param terms - the copy's words.
 * @returns the name the copy registers.
 */
export declare function toolName(name: string, terms: Terms | undefined): string;
/**
 * A tool definition in a copy's words: its name, its description (read live,
 * as the delegation tools' is), its parameter descriptions, and the content
 * of every result, failures included, go through the rewording. Built once per
 * registration, so the registered definition never changes afterwards.
 * @param definition - the definition in the standalone wording.
 * @param terms - the copy's words, or undefined to keep the definition as it is.
 * @returns the definition to register.
 */
export declare function localize(definition: ToolDefinition, terms: Terms | undefined): ToolDefinition;
