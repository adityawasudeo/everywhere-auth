import { z } from 'zod';
import { APP_HOST, APP_ORIGIN, APP_SCHEME } from './ipc-contract.js';

export {
  APP_HOST,
  APP_ORIGIN,
  APP_SCHEME,
  IPC_CHANNELS,
  type ElectronBridgeApi,
} from './ipc-contract.js';

export const MAX_VAULT_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_EXPORT_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_SECRET_VALUE_BYTES = 64 * 1024; // 64 KiB
export const MAX_SECRET_KEYS = 64;
export const MAX_SECRETS_FILE_BYTES = 1 * 1024 * 1024; // 1 MiB
export const MAX_SYNC_REQUEST_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_SYNC_TIMEOUT_MS = 15_000;
export const SECRET_KEY_RE = /^[a-zA-Z0-9._-]{1,64}$/;

export const FORBIDDEN_SECRET_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

// eslint-disable-next-line no-control-regex
const BIOMETRICS_REASON_RE = /^[^\x00-\x1f\x7f]{1,200}$/;

export const SecretKeySchema = z
  .string()
  .regex(SECRET_KEY_RE, 'Invalid secret key format')
  .refine((key) => !FORBIDDEN_SECRET_KEYS.has(key), 'Reserved secret key name');

export const SecretSetSchema = z
  .object({
    key: SecretKeySchema,
    value: z
      .string()
      .max(MAX_SECRET_VALUE_BYTES)
      .refine(
        (v) => Buffer.byteLength(v, 'utf8') <= MAX_SECRET_VALUE_BYTES,
        'Secret value exceeds maximum allowed UTF-8 byte length'
      ),
  })
  .strict();

export const VaultWriteSchema = z
  .instanceof(Uint8Array)
  .refine((b) => b.byteLength <= MAX_VAULT_BYTES, 'Vault payload exceeds maximum size');

export const FileSaveSchema = z
  .object({
    filename: z.string().min(1).max(255),
    data: z
      .instanceof(Uint8Array)
      .refine((b) => b.byteLength <= MAX_EXPORT_FILE_BYTES, 'Export payload exceeds 16 MiB limit'),
    mimeType: z.string().min(1).max(128),
  })
  .strict();

export const FilePickSchema = z
  .array(z.string().regex(/^\.?[a-zA-Z0-9]{1,16}$/, 'Invalid file extension'))
  .min(1)
  .max(10);

export const ClipboardCopySchema = z
  .object({
    text: z.string().max(4096),
    autoClearMs: z.number().int().min(1_000).max(300_000).optional(),
  })
  .strict();

export const BiometricsAuthSchema = z
  .string()
  .regex(BIOMETRICS_REASON_RE, 'Invalid biometric prompt reason');

export const SyncOriginUrlSchema = z.string().min(1).max(2048);

export const SyncHttpRequestSchema = z
  .object({
    method: z.enum(['GET', 'POST', 'DELETE']),
    url: z.string().min(1).max(2048),
    headers: z
      .record(z.string().min(1).max(64), z.string().max(1024))
      .refine((headers) => Object.keys(headers).length <= 16, 'Too many sync request headers'),
    body: z
      .string()
      .max(MAX_SYNC_REQUEST_BODY_BYTES)
      .refine(
        (v) => Buffer.byteLength(v, 'utf8') <= MAX_SYNC_REQUEST_BODY_BYTES,
        'Sync request body exceeds 2 MiB limit'
      )
      .optional(),
    timeoutMs: z.number().int().min(1).max(MAX_SYNC_TIMEOUT_MS).optional(),
  })
  .strict();

export function isStrictAppOriginUrl(url: string | undefined): boolean {
  if (!url) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === `${APP_SCHEME}:` &&
    parsed.hostname === APP_HOST &&
    parsed.host === APP_HOST &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === '' &&
    (parsed.origin === APP_ORIGIN || parsed.origin === 'null')
  );
}

export function isTrustedSenderUrl(url: string | undefined): boolean {
  return isStrictAppOriginUrl(url);
}
