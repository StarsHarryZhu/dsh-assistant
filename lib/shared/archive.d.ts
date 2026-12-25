/** The settings row carries paths and results for workspace ZIP operations. */
export type ArchiveRequest = {
    readonly action: 'import';
    readonly nonce: string;
    readonly folder: string;
    readonly file: string;
} | {
    readonly action: 'export';
    readonly nonce: string;
    readonly folder: string;
    readonly personId: string;
};
export type ArchiveResult = {
    readonly nonce: string;
    readonly personId: string;
} | {
    readonly nonce: string;
    readonly file: string;
} | {
    readonly nonce: string;
    readonly error: string;
};
export declare function readArchiveRequest(value: unknown): ArchiveRequest | undefined;
export declare function readArchiveResult(value: unknown): ArchiveResult | undefined;
