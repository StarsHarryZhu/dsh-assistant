/**
 * The file helpers the host modules share: reading a file that may be absent,
 * reading a JSON state file, replacing a file through a temporary one so a
 * crash never leaves half of it, and whether a path is a folder or inside it.
 * @module dsh-assisstant/host/files
 */
/** @returns a file's text, or undefined when it cannot be read (absent, a folder, no permission). */
export declare function readText(path: string): string | undefined;
/** Only absence permits creating a record. An unreadable file must never become an empty one. */
export declare function readOptionalText(path: string): string | undefined;
/** @returns a JSON file's value, or undefined when it cannot be read or is not JSON. */
export declare function readJson(path: string): unknown;
/**
 * Replace a file, creating its folder. The text goes to a temporary file beside
 * it first, named after this process, and is then renamed over it.
 * @throws when the folder or the file cannot be written.
 */
export declare function writeText(path: string, text: string): void;
/** Replace a JSON file with a value, two-space indented and ending in a newline, as {@link writeText} does. */
export declare function writeJson(path: string, value: unknown): void;
/** @returns whether a path is the folder or inside it, by their spelling. */
export declare function within(folder: string, path: string): boolean;
/** Preserve existing user text and never append through a symbolic or hard link. */
export declare function appendNotice(path: string, notice: string): void;
