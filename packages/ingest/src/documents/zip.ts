// Just enough of the zip format for OOXML packages, on top of `node:zlib`. Entry names are only
// ever used as map keys, never as file system paths.
import { crc32, createInflateRaw } from 'node:zlib';
import type { Budget } from './budget.js';
import { DocumentError } from './errors.js';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;
/** Unpacked and checked at a time: well under a millisecond, while a whole video takes 100 ms. */
const STEP_BYTES = 256 * 1024;

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  /** Compressed bytes, as stored. */
  body: Buffer;
  /** Uncompressed size, verified by `unpackEntry`. */
  size: number;
}

const corrupted = (why: string, cause?: unknown) =>
  new DocumentError('corrupted', `damaged presentation: ${why}`, { cause });

/** Entries of the central directory, in order. Zip64 and multi-disk archives are refused. */
export function readZip(data: Buffer, maxEntries: number): Map<string, ZipEntry> {
  let end = data.length - 22;
  const lowest = Math.max(0, end - 0xffff);
  while (end >= lowest && data.readUInt32LE(end) !== EOCD) end -= 1;
  if (end < lowest || end < 0) throw corrupted('not a zip archive');
  const count = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw corrupted('zip64 is not supported');
  if (count > maxEntries) {
    throw new DocumentError('unpacked_too_large', 'the presentation has too many parts');
  }

  const entries = new Map<string, ZipEntry>();
  try {
    for (let i = 0; i < count; i += 1) {
      if (data.readUInt32LE(offset) !== CENTRAL) throw corrupted('bad central directory');
      const flags = data.readUInt16LE(offset + 8);
      const method = data.readUInt16LE(offset + 10);
      const crc = data.readUInt32LE(offset + 16);
      const packed = data.readUInt32LE(offset + 20);
      const size = data.readUInt32LE(offset + 24);
      const nameLength = data.readUInt16LE(offset + 28);
      const skip = data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
      const local = data.readUInt32LE(offset + 42);
      const name = data.toString('utf8', offset + 46, offset + 46 + nameLength);
      offset += 46 + nameLength + skip;

      if (flags & 1) throw new DocumentError('encrypted', 'the presentation is password protected');
      if (method !== STORED && method !== DEFLATED) throw corrupted('unknown compression');
      if (data.readUInt32LE(local) !== LOCAL) throw corrupted('bad local header');
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      if (start + packed > data.length) throw corrupted('truncated entry');
      if (entries.has(name)) throw corrupted('duplicate entry');
      entries.set(name, { name, method, crc, size, body: data.subarray(start, start + packed) });
    }
  } catch (error) {
    if (error instanceof RangeError) throw corrupted('truncated directory', error);
    throw error;
  }
  return entries;
}

async function* rawParts(entry: ZipEntry): AsyncGenerator<Buffer, void> {
  if (entry.method === STORED) {
    for (let at = 0; at < entry.body.length; at += STEP_BYTES) {
      yield entry.body.subarray(at, at + STEP_BYTES);
    }
    return;
  }
  const inflate = createInflateRaw({ chunkSize: STEP_BYTES });
  inflate.end(entry.body);
  try {
    for await (const part of inflate) yield part as Buffer;
  } catch (error) {
    throw corrupted('bad compressed data', error);
  }
}

/**
 * The content of an entry in small parts, refusing to produce more than `maxBytes` whatever the
 * header claims. Size and checksum are known to be right only after the last part.
 */
async function* unpackedParts(
  entry: ZipEntry,
  maxBytes: number,
  budget: Budget,
): AsyncGenerator<Buffer, void> {
  const tooLarge = () =>
    new DocumentError('unpacked_too_large', 'the presentation unpacks to too much data');
  if (entry.size > maxBytes) throw tooLarge();
  let size = 0;
  let crc = 0;
  for await (const part of rawParts(entry)) {
    size += part.length;
    if (size > maxBytes) throw tooLarge();
    await budget.breathe();
    crc = crc32(part, crc);
    yield part;
  }
  if (size !== entry.size || crc !== entry.crc) throw corrupted('checksum mismatch');
}

/** Unpack one entry. For parts of a modest size: joining a very large one takes long. */
export async function unpackEntry(
  entry: ZipEntry,
  maxBytes: number,
  budget: Budget,
): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of unpackedParts(entry, maxBytes, budget)) parts.push(part);
  return Buffer.concat(parts);
}

/** Check every entry against one shared size budget. Nothing unpacked is kept. */
export async function verifyZip(
  entries: ReadonlyMap<string, ZipEntry>,
  maxBytes: number,
  budget: Budget,
): Promise<void> {
  let left = maxBytes;
  for (const entry of entries.values()) {
    await budget.breathe();
    for await (const part of unpackedParts(entry, left, budget)) left -= part.length;
  }
}

export function storedEntry(name: string, content: Buffer): ZipEntry {
  return { name, method: STORED, crc: crc32(content), size: content.length, body: content };
}

/** Serialize entries without recompressing them. */
export function writeZip(entries: Iterable<ZipEntry>): Buffer {
  const chunks: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let count = 0;
  for (const { name, method, crc, size, body } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, nameBytes, body);
    directory.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
    count += 1;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(
    directory.reduce((sum, part) => sum + part.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...directory, end]);
}
