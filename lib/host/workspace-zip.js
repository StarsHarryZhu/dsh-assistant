/** Workspace archives contain only relative workspace entries and an optional identity comment. */
import { constants, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { ASSISTANT_FOLDER, INBOX_FOLDER } from "../shared/files.js";
import { ASSISTANT_SUBFOLDERS } from "./assistant-folder.js";
import { within } from "./files.js";
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const MAX_SIZE = 0xfffffffe;
const MAX_ENTRIES = 0xfffe;
const UTF8 = 0x800;
const COMMENT_PREFIX = 'dsh-assistant:1\n';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function validate(condition, message = 'Invalid or damaged ZIP archive.') {
    if (!condition)
        throw new Error(message);
}
async function readBytes(file, offset, length) {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await file.read(buffer, 0, length, offset);
    validate(bytesRead === length);
    return buffer;
}
function checkSize(size) {
    validate(size <= MAX_SIZE, 'Workspace exceeds the standard ZIP size limit.');
}
function safePart(part) {
    if (part === '' || part === '.' || part === '..' || /[\\\u0000]/u.test(part))
        return false;
    if (process.platform !== 'win32')
        return true;
    return !/[<>:"|?*\u0000-\u001f]/u.test(part)
        && !/[. ]$/u.test(part)
        && !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(part);
}
function localHeader(entry) {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(entry.flags, 6);
    header.writeUInt16LE(33, 12); // 1980-01-01, the earliest ZIP timestamp.
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(entry.compressed, 18);
    header.writeUInt32LE(entry.size, 22);
    header.writeUInt16LE(entry.name.length, 26);
    return header;
}
function centralHeader(entry) {
    const local = localHeader(entry);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL);
    central.writeUInt16LE(0x314, 4); // Unix file attributes.
    local.copy(central, 6, 4, 28);
    const mode = (entry.directory ? 0o040000 : 0o100000) | entry.mode;
    central.writeUInt32LE(((mode << 16) | (entry.directory ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(entry.offset, 42);
    return central;
}
async function writeZip(file, root, identity) {
    let position = 0;
    const entries = [];
    const write = async (data, offset = position) => {
        checkSize(offset + data.length);
        const { bytesWritten } = await file.write(data, 0, data.length, offset);
        validate(bytesWritten === data.length, 'Could not write the full ZIP archive.');
        position = Math.max(position, offset + data.length);
    };
    const walk = async (folder, prefix) => {
        for (const child of await readdir(folder)) {
            validate(safePart(child), `Cannot archive the filename ${child}.`);
            validate(entries.length < MAX_ENTRIES, 'Workspace contains too many ZIP entries.');
            const path = join(folder, child);
            const info = await lstat(path);
            const directory = info.isDirectory();
            validate(!directory || prefix !== '' || !/^[a-z]:$/iu.test(child), `Cannot archive the root directory name ${child}.`);
            validate(directory || info.isFile(), `Cannot archive a symbolic link or special file: ${prefix}${child}`);
            const name = Buffer.from(prefix + child + (directory ? '/' : ''));
            validate(name.length <= 0xffff, 'A workspace path is too long for ZIP.');
            const entry = { name, method: 0, flags: UTF8, crc: 0, size: 0, compressed: 0, offset: position, directory, mode: info.mode & 0o777 };
            await write(localHeader(entry));
            await write(name);
            if (!directory) {
                const input = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    validate((await input.stat()).isFile(), `Workspace file changed during export: ${prefix}${child}`);
                    for await (const chunk of input.createReadStream({ autoClose: false })) {
                        await write(chunk);
                        entry.crc = crc32(chunk, entry.crc);
                        entry.size += chunk.length;
                    }
                }
                finally {
                    await input.close();
                }
                entry.compressed = entry.size;
                await write(localHeader(entry), entry.offset);
            }
            entries.push(entry);
            if (directory)
                await walk(path, prefix + child + '/');
        }
    };
    await walk(root, '');
    const start = position;
    for (const entry of entries) {
        await write(centralHeader(entry));
        await write(entry.name);
    }
    const comment = Buffer.from(COMMENT_PREFIX + JSON.stringify({ name: identity.name, address: identity.address }));
    validate(comment.length <= 0xffff, 'The assistant name or form of address is too long.');
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(position - start, 12);
    end.writeUInt32LE(start, 16);
    end.writeUInt16LE(comment.length, 20);
    await write(end);
    await write(comment);
}
export async function exportWorkspace(cwd, folder, identity) {
    const [root, destination] = await Promise.all([realpath(cwd), realpath(folder)]);
    validate(!within(root, destination), 'Choose an export folder outside the assistant workspace.');
    const name = Array.from(identity.name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')).slice(0, 60).join('').trim().replace(/[. ]+$/u, '');
    const target = join(destination, `${name && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(name) ? name : 'Assistant'}.zip`);
    const temporary = await mkdtemp(join(destination, '.assistant-export-'));
    try {
        const archive = join(temporary, 'workspace.zip');
        const file = await open(archive, 'wx', 0o600);
        try {
            await writeZip(file, root, identity);
        }
        finally {
            await file.close();
        }
        try {
            await link(archive, target); // Publish atomically and refuse to overwrite an existing file.
        }
        catch (error) {
            if (error.code === 'EEXIST')
                throw new Error(`The selected folder already contains ${basename(target)}. Choose a different folder.`);
            throw error;
        }
        return target;
    }
    finally {
        await rm(temporary, { recursive: true, force: true });
    }
}
function zipIdentity(comment, archivePath) {
    const text = comment.toString('utf8');
    if (text.startsWith(COMMENT_PREFIX)) {
        try {
            const data = JSON.parse(text.slice(COMMENT_PREFIX.length));
            if (typeof data === 'object' && data !== null && 'name' in data && typeof data.name === 'string' && data.name.trim()) {
                const address = 'address' in data && typeof data.address === 'string' ? data.address.trim() : '';
                return { name: data.name.trim(), ...(address === '' ? {} : { address }) };
            }
        }
        catch {
            // Ordinary ZIP comments carry no assistant settings.
        }
    }
    return { name: basename(archivePath).replace(/\.zip$/iu, '').trim() || 'Assistant' };
}
async function directoryOf(file, size) {
    validate(size >= 22 && size <= MAX_SIZE, 'Invalid ZIP size or ZIP64 archive.');
    const tailStart = Math.max(0, size - 22 - 0xffff);
    const tail = await readBytes(file, tailStart, size - tailStart);
    for (let end = tail.length - 22; end >= 0; end--) {
        if (tail.readUInt32LE(end) !== END || end + 22 + tail.readUInt16LE(end + 20) !== tail.length)
            continue;
        const start = tail.readUInt32LE(end + 16);
        const count = tail.readUInt16LE(end + 10);
        validate(tail.readUInt32LE(end + 4) === 0 && tail.readUInt16LE(end + 8) === count && count <= MAX_ENTRIES, 'Split ZIP and ZIP64 archives are unsupported.');
        validate(start + tail.readUInt32LE(end + 12) === tailStart + end);
        return { start, count, end: tailStart + end, comment: tail.subarray(end + 22) };
    }
    throw new Error('Missing ZIP central directory.');
}
function entryFrom(header, name) {
    validate(header.readUInt32LE() === CENTRAL);
    const flags = header.readUInt16LE(8);
    const method = header.readUInt16LE(10);
    validate((flags & ~(UTF8 | 0x0e)) === 0 && (method === 0 || method === 8), 'Unsupported ZIP compression or encryption.');
    const external = header.readUInt32LE(38);
    const mode = external >>> 16;
    const type = mode & 0o170000;
    const directory = name.at(-1) === 47 || (external & 0x10) !== 0 || type === 0o040000;
    validate(type === 0 || type === (directory ? 0o040000 : 0o100000), 'ZIP contains a symbolic link or special file.');
    const size = header.readUInt32LE(24);
    const compressed = header.readUInt32LE(20);
    validate(size <= MAX_SIZE && compressed <= MAX_SIZE && header.readUInt16LE(34) === 0);
    validate(method !== 0 || compressed === size);
    validate(!directory || size === 0);
    return { name, method, flags, crc: header.readUInt32LE(16), size, compressed, offset: header.readUInt32LE(42), directory, mode: mode & 0o777 };
}
function pathParts(entry) {
    // Known ZIP producers can put "./" before otherwise relative names.
    const path = utf8.decode(entry.name).replace(/^\.\//u, '');
    validate(!/^[a-z]:\//iu.test(path), 'ZIP contains an unsafe path.');
    const parts = (entry.directory ? path.replace(/\/$/u, '') : path).split('/');
    if (path === '' && entry.directory)
        return [];
    validate(parts.length <= 256 && parts.every(safePart), 'ZIP contains an unsafe path.');
    return parts;
}
async function unpackEntry(file, entry, end, destination) {
    validate(entry.offset + 30 <= end);
    const header = await readBytes(file, entry.offset, 30);
    validate(header.readUInt32LE() === LOCAL && header.readUInt16LE(6) === entry.flags && header.readUInt16LE(8) === entry.method);
    validate(header.readUInt16LE(26) === entry.name.length);
    const start = entry.offset + 30 + entry.name.length + header.readUInt16LE(28);
    validate(start + entry.compressed <= end);
    validate(entry.name.equals(await readBytes(file, entry.offset + 30, entry.name.length)));
    if ((entry.flags & 8) === 0) {
        validate(header.readUInt32LE(14) === entry.crc && header.readUInt32LE(18) === entry.compressed && header.readUInt32LE(22) === entry.size);
    }
    let size = 0;
    let checksum = 0;
    const verify = new Transform({
        transform(chunk, _encoding, callback) {
            size += chunk.length;
            checksum = crc32(chunk, checksum);
            callback(size <= entry.size ? undefined : new Error('ZIP entry exceeds its declared size.'), chunk);
        },
        flush(callback) {
            callback(size === entry.size && checksum === entry.crc ? undefined : new Error('ZIP entry failed its size or checksum check.'));
        },
    });
    const source = entry.compressed === 0
        ? []
        : file.createReadStream({ start, end: start + entry.compressed - 1, autoClose: false });
    const sink = entry.directory
        ? new Transform({ transform(_chunk, _encoding, callback) { callback(); } })
        : createWriteStream(destination, { flags: 'wx', mode: 0o600 });
    if (entry.method === 8)
        await pipeline(source, createInflateRaw(), verify, sink);
    else
        await pipeline(source, verify, sink);
    if (!entry.directory)
        await chmod(destination, 0o600 | (entry.mode & 0o155));
}
async function extract(file, root) {
    const archive = await file.stat();
    validate(archive.isFile(), 'Choose a regular ZIP file.');
    const directory = await directoryOf(file, archive.size);
    const paths = new Map();
    let cursor = directory.start;
    let expanded = 0;
    for (let index = 0; index < directory.count; index++) {
        validate(cursor + 46 <= directory.end);
        const header = await readBytes(file, cursor, 46);
        const length = header.readUInt16LE(28);
        const next = cursor + 46 + length + header.readUInt16LE(30) + header.readUInt16LE(32);
        validate(length > 0 && next <= directory.end);
        const entry = entryFrom(header, await readBytes(file, cursor + 46, length));
        cursor = next;
        expanded += entry.size;
        checkSize(expanded);
        const parts = pathParts(entry);
        let relative = '';
        for (const [index, part] of parts.entries()) {
            relative += '/' + part;
            const key = relative.normalize('NFC').toLowerCase();
            const leaf = index === parts.length - 1;
            const isDir = !leaf || entry.directory;
            const found = paths.get(key);
            validate(found === undefined || (found.name === relative && found.directory && isDir && !(found.explicit && leaf)), 'ZIP contains conflicting paths.');
            paths.set(key, { name: relative, directory: isDir, explicit: leaf || found?.explicit === true });
        }
        const path = join(root, ...parts);
        await mkdir(entry.directory ? path : join(root, ...parts.slice(0, -1)), { recursive: true, mode: 0o700 });
        await unpackEntry(file, entry, directory.start, path);
    }
    validate(cursor === directory.end);
    return directory.comment;
}
/** Preflight the entire merge before replacing anything, including conflicting path types. */
function mergePlan(source, target, temporary) {
    const actions = [];
    const visit = (src, dst) => {
        for (const name of readdirSync(src)) {
            const from = join(src, name);
            const to = join(dst, name);
            let existing;
            try {
                existing = lstatSync(to);
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
            validate(existing === undefined || existing.isDirectory() || existing.isFile(), `Workspace path is a symbolic link or special file: ${to}`);
            validate(existing === undefined || realpathSync(to) !== temporary, 'ZIP path conflicts with the import staging folder.');
            const directory = lstatSync(from).isDirectory();
            validate(existing === undefined || existing.isDirectory() === directory, `ZIP entry conflicts with a different workspace file type: ${to}`);
            if (existing?.isDirectory())
                visit(from, to);
            else
                actions.push({ source: from, target: to, existing: existing !== undefined });
        }
    };
    visit(source, target);
    return actions;
}
function applyMerge(actions, backupRoot) {
    mkdirSync(backupRoot, { mode: 0o700 });
    const undo = [];
    try {
        for (const [index, { source, target, existing }] of actions.entries()) {
            if (existing) {
                const backup = join(backupRoot, String(index));
                renameSync(target, backup);
                undo.push(() => { renameSync(backup, target); });
            }
            renameSync(source, target);
            undo.push(() => { renameSync(target, source); });
        }
    }
    catch (error) {
        const recoveryErrors = [];
        for (const revert of undo.reverse()) {
            try {
                revert();
            }
            catch (failure) {
                recoveryErrors.push(failure);
            }
        }
        if (recoveryErrors.length > 0) {
            throw new ArchiveRecoveryError(`Import rollback failed. Originals may be recovered from ${backupRoot}. ${[error, ...recoveryErrors].join(' ')}`);
        }
        throw error;
    }
}
class ArchiveRecoveryError extends Error {
}
export async function importWorkspace(archive, cwd, beforeMerge = () => { }) {
    const root = await realpath(cwd);
    validate((await stat(root)).isDirectory(), 'Choose a workspace folder.');
    const temporary = await mkdtemp(join(root, '.assistant-import-'));
    let keepTemporary = false;
    try {
        const payload = join(temporary, 'contents');
        mkdirSync(payload, { mode: 0o700 });
        const file = await open(archive, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        let comment;
        try {
            comment = await extract(file, payload);
        }
        finally {
            await file.close();
        }
        for (const folder of [ASSISTANT_FOLDER, join(ASSISTANT_FOLDER, INBOX_FOLDER), ...ASSISTANT_SUBFOLDERS.map(name => join(ASSISTANT_FOLDER, name))]) {
            for (const base of [root, payload]) {
                const info = lstatSync(join(base, folder), { throwIfNoEntry: false });
                validate(info === undefined || info.isDirectory(), `Expected an assistant records directory at ${folder}.`);
            }
        }
        const actions = mergePlan(payload, root, temporary);
        beforeMerge();
        applyMerge(actions, join(temporary, 'originals'));
        return zipIdentity(comment, archive);
    }
    catch (error) {
        keepTemporary = error instanceof ArchiveRecoveryError;
        throw error;
    }
    finally {
        if (!keepTemporary && existsSync(temporary))
            rmSync(temporary, { recursive: true, force: true });
    }
}
