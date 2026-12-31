import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const showSaveDialogMock = vi.fn();
const showOpenDialogMock = vi.fn();

vi.mock('electron', () => ({
  dialog: {
    showSaveDialog: (...args: unknown[]) => showSaveDialogMock(...args),
    showOpenDialog: (...args: unknown[]) => showOpenDialogMock(...args),
  },
}));

import { pickFileWithDialog, sanitizeFilename, saveFileWithDialog } from '../src/file-io.js';
import { MAX_EXPORT_FILE_BYTES } from '../src/ipc-schema.js';

describe('sanitizeFilename', () => {
  it('strips POSIX and Windows directory components, control chars, and reserved device names', () => {
    expect(sanitizeFilename('everywhere-auth-backup-2026-12-31.ewa')).toBe(
      'everywhere-auth-backup-2026-12-31.ewa'
    );
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\evil.ewa')).toBe('evil.ewa');
    expect(sanitizeFilename('my:bad*file?.ewa')).toBe('mybadfile.ewa');
    expect(sanitizeFilename('CON.ewa')).toBe('everywhere-auth-backup.ewa');
    expect(sanitizeFilename('nul')).toBe('everywhere-auth-backup.ewa');
    expect(sanitizeFilename('...')).toBe('everywhere-auth-backup.ewa');
    expect(sanitizeFilename('')).toBe('everywhere-auth-backup.ewa');
  });
});

describe('saveFileWithDialog & pickFileWithDialog', () => {
  let tmpDir: string;
  const mockWin = {} as BrowserWindow;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ewa-file-io-'));
    showSaveDialogMock.mockReset();
    showOpenDialogMock.mockReset();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('saves backup atomically with 0o600 permissions and returns false when canceled', async () => {
    showSaveDialogMock.mockResolvedValueOnce({ canceled: true, filePath: undefined });
    expect(await saveFileWithDialog(mockWin, 'backup.ewa', new Uint8Array([1, 2, 3]))).toBe(false);

    const outPath = path.join(tmpDir, 'backup.ewa');
    showSaveDialogMock.mockResolvedValueOnce({ canceled: false, filePath: outPath });
    const data = new Uint8Array([10, 20, 30, 40]);
    expect(await saveFileWithDialog(mockWin, 'a'.repeat(250), data)).toBe(true);
    expect(new Uint8Array(await fs.readFile(outPath))).toEqual(data);

    if (process.platform !== 'win32') {
      const stat = await fs.stat(outPath);
      expect(stat.mode & 0o777).toBe(0o600);
    }
  });

  it('rejects oversized export payloads and oversized picked files', async () => {
    const oversized = new Uint8Array(MAX_EXPORT_FILE_BYTES + 1);
    await expect(saveFileWithDialog(mockWin, 'big.ewa', oversized)).rejects.toThrow(
      /exceeds maximum/i
    );

    const bigFile = path.join(tmpDir, 'too-big.ewa');
    const fh = await fs.open(bigFile, 'w');
    await fh.truncate(MAX_EXPORT_FILE_BYTES + 1);
    await fh.close();

    showOpenDialogMock.mockResolvedValueOnce({ canceled: false, filePaths: [bigFile] });
    await expect(pickFileWithDialog(mockWin, ['.ewa'])).rejects.toThrow(/16 MiB/);
  });

  it('picks valid regular files and returns null on cancel', async () => {
    showOpenDialogMock.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await pickFileWithDialog(mockWin, ['.ewa'])).toBeNull();

    const validFile = path.join(tmpDir, 'valid.ewa');
    await fs.writeFile(validFile, Buffer.from('encrypted-payload'));
    showOpenDialogMock.mockResolvedValueOnce({ canceled: false, filePaths: [validFile] });

    const picked = await pickFileWithDialog(mockWin, ['.ewa']);
    expect(picked).not.toBeNull();
    expect(picked!.name).toBe('valid.ewa');
    expect(Buffer.from(picked!.data).toString('utf8')).toBe('encrypted-payload');
  });
});
