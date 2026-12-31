import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface WriteFileAtomicOptions {
  /** Short temp file prefix (keeps temp path well below 255-byte filesystem limits). */
  tempPrefix?: string;
  /** File mode applied via fchmod before rename (default 0o600). */
  mode?: number;
  /** Ensure parent directory is restricted to 0o700 (use for userDataDir, not user export dirs). */
  hardenDir?: boolean;
}

const READ_CHUNK_BYTES = 64 * 1024;

export async function writeFileAtomic(
  targetPath: string,
  data: Uint8Array,
  options: WriteFileAtomicOptions = {}
): Promise<void> {
  const { tempPrefix, mode = 0o600, hardenDir = false } = options;
  const dir = path.dirname(targetPath);

  if (hardenDir) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.chmod(dir, 0o700).catch(() => undefined);
  } else {
    await fs.mkdir(dir, { recursive: true });
  }

  const basePrefix = tempPrefix ?? `.${path.basename(targetPath)}`;
  const tmpPath = path.join(
    dir,
    `${basePrefix}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`
  );

  try {
    // Use O_EXCL ('wx') so pre-existing symlinks or colliding temp files are rejected atomically.
    const fh = await fs.open(tmpPath, 'wx', mode);
    try {
      await fh.writeFile(data);
      await fh.sync();
      await fh.chmod(mode).catch(() => undefined);
    } finally {
      await fh.close();
    }
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

/**
 * Opens a regular file once, verifies `stat.isFile()` and `stat.size <= maxBytes`,
 * and reads in bounded chunks to prevent TOCTOU growth and FIFO / special-device OOM.
 */
export async function readRegularFileBounded(
  filePath: string,
  maxBytes: number,
  sizeErrorMessage: string
): Promise<Buffer> {
  const fh = await fs.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    if (!stat.isFile()) {
      throw new Error('Target path is not a regular file.');
    }
    if (stat.size > maxBytes) {
      throw new Error(sizeErrorMessage);
    }

    const chunks: Buffer[] = [];
    let totalRead = 0;

    while (true) {
      const remaining = maxBytes - totalRead + 1;
      const chunkLen = Math.min(READ_CHUNK_BYTES, remaining);
      const buf = Buffer.allocUnsafe(chunkLen);
      const { bytesRead } = await fh.read(buf, 0, chunkLen, null);
      if (bytesRead === 0) {
        break;
      }
      totalRead += bytesRead;
      if (totalRead > maxBytes) {
        throw new Error(sizeErrorMessage);
      }
      chunks.push(bytesRead === chunkLen ? buf : buf.subarray(0, bytesRead));
    }

    return Buffer.concat(chunks, totalRead);
  } finally {
    await fh.close();
  }
}
