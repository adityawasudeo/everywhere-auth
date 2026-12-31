import { createHash } from 'node:crypto';

export interface ClipboardBackend {
  readText(): string;
  writeText(text: string): void;
  clear(): void;
  /** Optional platform hook to mark clipboard content as concealed/transient. */
  writeConcealed?(text: string): void;
}

const DEFAULT_AUTO_CLEAR_MS = 30_000;

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function clampAutoClearMs(ms: number): number {
  if (!Number.isFinite(ms)) {
    return DEFAULT_AUTO_CLEAR_MS;
  }
  return Math.min(300_000, Math.max(1_000, Math.trunc(ms)));
}

export function createSensitiveClipboardManager(backend: ClipboardBackend): {
  copySensitive(text: string, autoClearMs?: number): void;
  clearIfOwned(): boolean;
} {
  let lastCopiedHash: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancelTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function clearIfOwned(): boolean {
    cancelTimer();
    const expectedHash = lastCopiedHash;
    if (expectedHash === null) {
      return false;
    }

    lastCopiedHash = null;
    try {
      const currentHash = sha256Hex(backend.readText());
      if (currentHash === expectedHash) {
        backend.clear();
        return true;
      }
    } catch {
      // Never crash the main process if the OS clipboard backend is temporarily unavailable.
    }
    return false;
  }

  function copySensitive(text: string, autoClearMs = DEFAULT_AUTO_CLEAR_MS): void {
    cancelTimer();
    if (text.length === 0) {
      lastCopiedHash = null;
      return;
    }

    const clampedMs = clampAutoClearMs(autoClearMs);
    if (typeof backend.writeConcealed === 'function') {
      backend.writeConcealed(text);
    } else {
      backend.writeText(text);
    }
    lastCopiedHash = sha256Hex(text);
    timer = setTimeout(() => {
      clearIfOwned();
    }, clampedMs);
  }

  return {
    copySensitive,
    clearIfOwned,
  };
}
