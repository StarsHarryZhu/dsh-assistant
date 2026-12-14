/**
 * The personas an assistant can talk in: each is a tone of conversation, picked
 * per assistant in its settings tab (the user's request, 2026-12-13). This is
 * the interface more personas will come through; for now `assistant` is the
 * only one. A persona's text is `host/personas/<id>.md`, which the assistant's
 * system prompt opens with; the persona file the model keeps for itself
 * (`persona.md`) is laid over it.
 *
 * Adding one: a Markdown file in `src/host/personas/` and an entry here.
 * @module dsh-assisstant/shared/personas
 */
/** Every persona, in the order the settings tab lists them. */
export const PERSONAS = [
    { id: 'assistant', label: '助理', description: '温和、耐心、简短，用大白话' },
];
/** The persona an assistant talks in until another is picked. */
export const DEFAULT_PERSONA = 'assistant';
/**
 * @param value - a stored persona id.
 * @returns the persona it names, or the default when it names none (one removed, or never set).
 */
export function personaOf(value) {
    return PERSONAS.find(persona => persona.id === value) ?? PERSONAS.find(persona => persona.id === DEFAULT_PERSONA);
}
