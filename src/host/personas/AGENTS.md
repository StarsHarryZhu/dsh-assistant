# AGENTS.md

## 1. Role

The personas the assistant can talk in, one Markdown file each: the tone of its conversation, picked per assistant in its settings tab. The policy reads every file next to its module and puts the one the assistant's settings name into its system prompt, ahead of `assistant.md`; the build copies them into `lib/host/personas/`. This is the interface for more personas (the user's request, 2026-12-13): for now `assistant` is the only one.

## 2. Constraints

- Each file is named after its persona's id in `src/shared/personas.ts`, and opens with `# Persona: <id> (<name>)`; a file without an entry there, or an entry without a file, is a mistake `tests/policy.test.ts` catches.
- English, since only the model reads it; it says how to talk, never what to do: the assistant's work, tools, and rules stay in `assistant.md`, the same for every persona.
- A persona is laid under the assistant's own `persona.md`, which fine-tunes it as the assistant learns how its user likes to be spoken to and never replaces it.
- Workers have no persona: they never talk with the user.

## 3. Contents

- `assistant.md` — the default persona: warm, patient, and brief, in plain Chinese unless the user writes in another language (moved out of `assistant.md`'s opening, unchanged in meaning).

## 4. Progress

- Done (2026-12-13, user request): the persona interface with its one persona, `assistant`, chosen in each assistant's settings tab.
- Open: nothing.
- Goal later: more personas, each a different tone, as the user defines them.
