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
import { SWITCH_TOOL } from "./types.js";
/** No rewording: the standalone wording. */
export const SAME_WORDS = text => text;
/** A word with its first letter capitalized. */
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
/** A replacement in the case of the word it replaces. */
const cased = (match, word) => (/^[A-Z]/u.test(match) ? capital(word) : word);
/**
 * Reword one text.
 * @param text - a text in the standalone wording.
 * @param terms - the copy's words.
 * @param nested - its reader was started by an agent the copy started, so "your parent" is that agent.
 * @returns the text in the copy's words.
 */
export function reword(text, terms, nested = false) {
    const starter = nested ? `the ${terms.agent} that started you` : terms.lead;
    return text
        .replace(/\bswitch_child_model\b/gu, terms.switchTool)
        .replace(/\bYour parent is a confined subagent\b/gu, `The ${terms.agent} that started you is confined`)
        .replace(/\bthe agent above you\b/gu, `the ${terms.agent} that started you`)
        .replace(/\b[Pp]arent's\b/gu, match => `${cased(match, starter)}'s`)
        .replace(/\b[Yy]our parent(?: agent)?\b/gu, match => cased(match, starter))
        .replace(/\b[Ss]ubagents\b/gu, match => cased(match, terms.agents))
        .replace(/\b[Ss]ubagent\b/gu, match => cased(match, terms.agent))
        .replace(/\b[Cc]hildren\b/gu, match => cased(match, terms.agents))
        .replace(/\b[Cc]hild\b/gu, match => cased(match, terms.agent));
}
/**
 * The rewording a copy applies.
 * @param terms - its words, or undefined for the standalone wording.
 * @returns the rewording function.
 */
export function wordsFor(terms) {
    return terms === undefined ? SAME_WORDS : (text, nested) => reword(text, terms, nested);
}
/**
 * A tool's name in a copy's words.
 * @param name - its standalone name.
 * @param terms - the copy's words.
 * @returns the name the copy registers.
 */
export function toolName(name, terms) {
    return terms !== undefined && name === SWITCH_TOOL ? terms.switchTool : name;
}
/** Reword every `description` in a JSON schema, leaving its keys alone. */
function rewordSchema(node, words) {
    if (Array.isArray(node))
        return node.map(item => rewordSchema(item, words));
    if (node === null || typeof node !== 'object')
        return node;
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [
        key,
        key === 'description' && typeof value === 'string' ? words(value) : rewordSchema(value, words),
    ]));
}
/**
 * A tool definition in a copy's words: its name, its description (read live,
 * as the delegation tools' is), its parameter descriptions, and the content
 * of every result, failures included, go through the rewording. Built once per
 * registration, so the registered definition never changes afterwards.
 * @param definition - the definition in the standalone wording.
 * @param terms - the copy's words, or undefined to keep the definition as it is.
 * @returns the definition to register.
 */
export function localize(definition, terms) {
    if (terms === undefined)
        return definition;
    const words = wordsFor(terms);
    const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(definition));
    const finalize = definition.finalizeContent?.bind(definition);
    Object.defineProperties(copy, {
        name: { value: toolName(definition.name, terms), enumerable: true, configurable: true },
        description: { get: () => words(definition.description), enumerable: true, configurable: true },
        parameters: { value: rewordSchema(definition.parameters, words), enumerable: true, configurable: true },
        finalizeContent: {
            value: ((exec, result) => {
                try {
                    const content = finalize?.(exec, result) ?? result.content;
                    return content.map(block => (block.type === 'text' ? { ...block, text: words(block.text) } : block));
                }
                catch {
                    return undefined;
                }
            }),
            enumerable: true,
            configurable: true,
            writable: true,
        },
    });
    return copy;
}
