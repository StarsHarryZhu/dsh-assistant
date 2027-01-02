/**
 * Files the assistant sends to a chat app with its reply: only files inside
 * its workspace (the chat inbox included) or a standard workspace it took
 * over, checked after following links, so no path or link reaches outside
 * them; each a regular, non-empty file within what im-robot sends. im-robot
 * decides how each shows by its extension.
 * @module dsh-assisstant/host/outbound
 */
import type { ImDeliveryStatus } from './types.ts';
/** Largest file sent: im-robot's limit. */
export declare const MAX_OUTBOUND_FILE_BYTES: number;
/** Most files one reply carries. */
export declare const MAX_OUTBOUND_FILES = 9;
/** How long an already-sent identical file stays blocked on automatic (non-user) turns. */
export declare const DUPLICATE_FILE_WINDOW_MS: number;
/** One requested file that was already sent or is still queued in the WeChat outbox. */
export interface DuplicateFile {
    /** Real absolute path of the requested file. */
    readonly path: string;
    /** Current state of the existing delivery. */
    readonly state: 'sent' | 'queued' | 'held' | 'awaiting-message';
    /** When it was sent, when a held item is scheduled to go, or when it entered the outbox. */
    readonly at: number;
}
/** The checked files, as absolute paths, or why none goes. */
export type OutboundFiles = {
    readonly ok: true;
    readonly paths: readonly string[];
} | {
    readonly ok: false;
    readonly message: string;
};
/**
 * Check the files a reply should carry.
 * @param root - the assistant's workspace.
 * @param files - paths relative to the workspace, or absolute inside it or a taken-over workspace.
 * @param others - the standard workspaces the assistant took over, as real folders.
 * @returns their real absolute paths, in order and without repeats, or one plain English reason for the model.
 */
export declare function outboundFiles(root: string, files: readonly string[], others?: readonly string[]): OutboundFiles;
/** @returns how a sent file is named to the model: its path in the workspace, or its full path elsewhere. */
export declare function workspaceName(root: string, path: string): string;
/** Content fingerprint matching im-robot's format (`sha256:<hex>` up to 20 MB, else `meta:<size>:<mtime>`). */
export declare function fileFingerprint(path: string): string | undefined;
/**
 * Find requested files that are already queued in WeChat's outbox or were
 * recently sent with identical content. Used to guard automatic (non-user)
 * turns against duplicate resends while still allowing retries after failures
 * and modified files with a new hash.
 */
export declare function findDuplicateFiles(paths: readonly string[], delivery: ImDeliveryStatus | undefined, now?: number): DuplicateFile[];
