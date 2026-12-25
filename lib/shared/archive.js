function record(value) {
    return value !== null && typeof value === 'object' ? value : undefined;
}
export function readArchiveRequest(value) {
    const data = record(value);
    if (data === undefined)
        return;
    const { nonce, folder, action, file, personId } = data;
    if (typeof nonce !== 'string' || !/^[a-z0-9]{12}$/iu.test(nonce) || typeof folder !== 'string' || !folder)
        return;
    if (action === 'import' && typeof file === 'string' && file)
        return { action, nonce, folder, file };
    if (action === 'export' && typeof personId === 'string' && personId)
        return { action, nonce, folder, personId };
}
export function readArchiveResult(value) {
    const data = record(value);
    if (data === undefined || typeof data.nonce !== 'string')
        return;
    const { nonce, personId, file, error } = data;
    if (typeof personId === 'string')
        return { nonce, personId };
    if (typeof file === 'string')
        return { nonce, file };
    if (typeof error === 'string')
        return { nonce, error };
}
