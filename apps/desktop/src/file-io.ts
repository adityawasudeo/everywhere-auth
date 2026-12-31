import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { readRegularFileBounded, writeFileAtomic } from './atomic-fs.js';
import { MAX_EXPORT_FILE_BYTES } from './ipc-schema.js';

const DEFAULT_BACKUP_FILENAME = 'everywhere-auth-backup.ewa';
const MAX_FILENAME_LENGTH = 200;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_CHARS_RE = /[\x00-\x1f\x7f/\\:*?"<>|]/g;

export function sanitizeFilename(raw: string): string {
  const segments = raw.split(/[\\/]/);
  const lastSegment = (segments[segments.length - 1] ?? '').trim();
  const cleaned = lastSegment
    .replace(UNSAFE_FILENAME_CHARS_RE, '')
    .replace(/[. ]+$/g, '')
    .trim();

  if (!cleaned || cleaned === '.' || cleaned === '..' || WINDOWS_RESERVED_NAME_RE.test(cleaned)) {
    return DEFAULT_BACKUP_FILENAME;
  }

  if (cleaned.length > MAX_FILENAME_LENGTH) {
    return cleaned.slice(0, MAX_FILENAME_LENGTH);
  }

  return cleaned;
}

export async function saveFileWithDialog(
  win: BrowserWindow,
  filename: string,
  data: Uint8Array
): Promise<boolean> {
  if (data.byteLength > MAX_EXPORT_FILE_BYTES) {
    throw new Error(`Export payload exceeds maximum size (${MAX_EXPORT_FILE_BYTES} bytes).`);
  }

  const safeName = sanitizeFilename(filename);
  const result = await dialog.showSaveDialog(win, {
    title: 'Save Encrypted Backup',
    defaultPath: safeName,
    filters: [{ name: 'Everywhere Auth Backup', extensions: ['ewa'] }],
  });

  if (result.canceled || !result.filePath) {
    return false;
  }

  await writeFileAtomic(result.filePath, data, {
    tempPrefix: '.ewa-export',
    mode: 0o600,
    hardenDir: false,
  });
  return true;
}

export async function pickFileWithDialog(
  win: BrowserWindow,
  extensions: string[]
): Promise<{ name: string; data: Uint8Array } | null> {
  const cleanExts = extensions.map((ext) => ext.replace(/^\./, '')).filter(Boolean);
  const result = await dialog.showOpenDialog(win, {
    title: 'Select Encrypted Backup',
    properties: ['openFile'],
    filters: [
      {
        name: 'Everywhere Auth Backup',
        extensions: cleanExts.length > 0 ? cleanExts : ['ewa'],
      },
    ],
  });

  const selectedPath = result.filePaths[0];
  if (result.canceled || !selectedPath) {
    return null;
  }

  const buf = await readRegularFileBounded(
    selectedPath,
    MAX_EXPORT_FILE_BYTES,
    'Selected backup file exceeds the 16 MiB size limit.'
  );
  return {
    name: path.basename(selectedPath),
    data: new Uint8Array(buf),
  };
}
