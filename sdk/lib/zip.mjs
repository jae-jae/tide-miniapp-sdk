import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const DOS_TIME = 0x0000; // 00:00:00
const DOS_DATE = 0x0021; // 1980-01-01
const UTF8_FLAG = 0x0800;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

/**
 * Validates a raw archive entry path per SPEC.md before normalization.
 * Returns { ignored: boolean, path: string } or throws ZipError on invalid paths.
 */
export function classifyArchivePath(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) {
    throw new ZipError('invalid_path', 'Archive contains an empty entry path.');
  }
  if (rawName.includes('\0')) {
    throw new ZipError('invalid_path', `Invalid NUL byte in path: ${rawName}`);
  }
  if (rawName.includes('\\')) {
    throw new ZipError('invalid_path', `Backslash is not allowed in path: ${rawName}`);
  }
  if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName)) {
    throw new ZipError('invalid_path', `Absolute path is not allowed: ${rawName}`);
  }
  const clean = rawName.endsWith('/') ? rawName.slice(0, -1) : rawName;
  const segments = clean.split('/');
  if (segments.includes('..')) {
    throw new ZipError('invalid_path', `Parent directory traversal ".." is not allowed: ${rawName}`);
  }
  if (clean === '__MACOSX' || segments[0] === '__MACOSX') {
    return { ignored: true, path: clean };
  }
  if (segments.some(seg => seg.startsWith('.'))) {
    return { ignored: true, path: clean };
  }
  return { ignored: false, path: clean };
}

/**
 * Creates a deterministic ZIP archive buffer from a Map or Record of { path: Buffer | Uint8Array | string }.
 */
export function writeZip(entriesInput) {
  const entries = entriesInput instanceof Map
    ? [...entriesInput.entries()]
    : Object.entries(entriesInput);

  // Deterministic code-unit sort
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, rawData] of entries) {
    const check = classifyArchivePath(name);
    if (check.ignored) continue;

    const data = Buffer.isBuffer(rawData)
      ? rawData
      : typeof rawData === 'string'
        ? Buffer.from(rawData, 'utf8')
        : Buffer.from(rawData);

    const nameBuf = Buffer.from(check.path, 'utf8');
    const crc = crc32(data) >>> 0;
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : data;

    // Local file header (30 bytes + filename)
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra len
    nameBuf.copy(local, 30);

    localParts.push(local, payload);

    // Central directory header (46 bytes + filename)
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(SIG_CENTRAL, 0);
    central.writeUInt16LE(0x0314, 4); // version made by: Unix (3), 2.0 (20)
    central.writeUInt16LE(20, 6); // version needed: 2.0
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs: regular file 0644
    central.writeUInt32LE(offset >>> 0, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4); // disk
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(centralParts.length, 8);
  eocd.writeUInt16LE(centralParts.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Reads and validates a ZIP buffer, returning a Map<string, Buffer> of non-ignored files.
 */
export function readZip(buffer, options = {}) {
  const maxFiles = options.maxFiles ?? 500;
  const maxFileBytes = options.maxFileBytes ?? 8 * 1024 * 1024;
  const maxTotalBytes = options.maxTotalBytes ?? 32 * 1024 * 1024;

  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) {
    throw new ZipError('invalid_zip', 'File is too small to be a ZIP archive.');
  }

  // Locate EOCD
  const minPos = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new ZipError('invalid_zip', 'End of Central Directory record not found.');
  }

  const disk = buf.readUInt16LE(eocdPos + 4);
  const cdDisk = buf.readUInt16LE(eocdPos + 6);
  const entryCount = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  if (disk !== 0 || cdDisk !== 0 || entryCount === 0xffff || cdOffset === 0xffffffff) {
    throw new ZipError('unsupported_zip', 'Multi-disk or ZIP64 archives are not supported.');
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new ZipError('invalid_zip', 'Central directory extends past End of Central Directory.');
  }

  const files = new Map();
  const seenAll = new Set();
  let totalBytes = 0;
  let ptr = cdOffset;

  for (let idx = 0; idx < entryCount; idx++) {
    if (ptr + 46 > cdOffset + cdSize || buf.readUInt32LE(ptr) !== SIG_CENTRAL) {
      throw new ZipError('invalid_zip', 'Corrupt Central Directory entry.');
    }

    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const expectedCrc = buf.readUInt32LE(ptr + 16);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const externalAttrs = buf.readUInt32LE(ptr + 38);
    const localOffset = buf.readUInt32LE(ptr + 42);

    const nameEnd = ptr + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new ZipError('invalid_zip', 'Central Directory entry exceeds bounds.');
    }

    const rawName = buf.toString((flags & UTF8_FLAG) ? 'utf8' : 'latin1', ptr + 46, nameEnd);
    ptr = nameEnd + extraLen + commentLen;

    const isDir = rawName.endsWith('/') || (((externalAttrs >>> 16) & 0o170000) === 0o040000 && uncompressedSize === 0);
    const classified = classifyArchivePath(rawName);
    if (seenAll.has(rawName)) {
      throw new ZipError('duplicate_path', `Duplicate entry in archive: ${rawName}`);
    }
    seenAll.add(rawName);

    if (classified.ignored || isDir) {
      continue;
    }

    if (files.has(classified.path)) {
      throw new ZipError('duplicate_path', `Duplicate file path in archive: ${classified.path}`);
    }
    if (files.size >= maxFiles) {
      throw new ZipError('too_many_files', `Archive exceeds the maximum of ${maxFiles} files.`);
    }
    if (flags & 0x0001) {
      throw new ZipError('encrypted_zip', `Encrypted ZIP entries are not supported: ${classified.path}`);
    }
    if (uncompressedSize > maxFileBytes) {
      throw new ZipError('file_too_large', `File "${classified.path}" (${uncompressedSize} bytes) exceeds ${maxFileBytes} byte limit.`);
    }

    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new ZipError('invalid_zip', `Corrupt local file header for "${classified.path}".`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new ZipError('invalid_zip', `Compressed data out of bounds for "${classified.path}".`);
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      if (compressed.length !== uncompressedSize) {
        throw new ZipError('invalid_zip', `Stored size mismatch for "${classified.path}".`);
      }
      data = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: maxFileBytes + 1 });
      } catch (err) {
        throw new ZipError('invalid_zip', `Failed to inflate "${classified.path}": ${err.message}`);
      }
      if (data.length > maxFileBytes) {
        throw new ZipError('file_too_large', `File "${classified.path}" exceeds ${maxFileBytes} byte limit.`);
      }
      if (data.length !== uncompressedSize) {
        throw new ZipError('invalid_zip', `Inflated size mismatch for "${classified.path}".`);
      }
    } else {
      throw new ZipError('unsupported_zip', `Unsupported compression method ${method} for "${classified.path}".`);
    }

    const actualCrc = crc32(data) >>> 0;
    if (actualCrc !== expectedCrc) {
      throw new ZipError('crc_mismatch', `CRC-32 mismatch for "${classified.path}".`);
    }

    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) {
      throw new ZipError('package_too_large', `Unpacked package exceeds ${maxTotalBytes} byte limit.`);
    }

    files.set(classified.path, data);
  }

  return files;
}
