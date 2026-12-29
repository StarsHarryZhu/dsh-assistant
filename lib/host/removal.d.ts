import type { Person, RemovalRequest } from '../shared/settings.ts';
/** Resolve paths from the host's current list only. Check again after any asynchronous unbinding. */
export declare function removalWorkspace(people: readonly Person[], request: RemovalRequest): string;
/** No await between validation and cleanup. Missing entries make partial failures retryable. */
export declare function clearAssistantRecords(people: readonly Person[], request: RemovalRequest, expected: string): void;
