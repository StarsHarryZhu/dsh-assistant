export interface ArchiveIdentity {
    readonly name: string;
    readonly address?: string;
}
export declare function exportWorkspace(cwd: string, folder: string, identity: ArchiveIdentity): Promise<string>;
export declare function importWorkspace(archive: string, cwd: string, beforeMerge?: () => void): Promise<ArchiveIdentity>;
