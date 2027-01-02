import { z } from 'zod';

export const SYNC_CONFIG_STORAGE_KEY = 'ewa_sync_config_v1';
export const SYNC_STATE_STORAGE_KEY = 'ewa_sync_state_v1';
export const SYNC_PENDING_ROTATION_STORAGE_KEY = 'ewa_sync_pending_rotation_v1';

export const SYNC_RECORD_PAD_BYTES = 512;
export const SYNC_RECORD_MAX_PLAINTEXT_BYTES = 8192;
export const SYNC_RECORD_MAX_CIPHERTEXT_B64_CHARS = 16_384;
export const SYNC_PAIRING_MAX_CIPHERTEXT_B64_CHARS = 2048;
export const SYNC_MAX_PUSH_BATCH = 500;
export const SYNC_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const SYNC_PAIRING_TTL_MS = 60 * 1000;
export const SYNC_SERVER_URL_MAX_LENGTH = 512;

export const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export const StrictBase64StringSchema = z
  .string()
  .min(4)
  .max(SYNC_RECORD_MAX_CIPHERTEXT_B64_CHARS)
  .refine((val) => val.length % 4 === 0 && STRICT_BASE64_RE.test(val), {
    message: 'Invalid Base64 string',
  });

export const SyncConfigSchema = z
  .object({
    serverUrl: z.string().min(1).max(SYNC_SERVER_URL_MAX_LENGTH),
    vaultId: z.string().uuid(),
    masterKey: z.string().min(43).max(44),
    enabledAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type SyncConfig = z.infer<typeof SyncConfigSchema>;

export const SyncLocalStateSchema = z
  .object({
    lastKnownSeq: z.number().int().safe().nonnegative(),
    recordServerSeqs: z.record(z.string(), z.number().int().safe().nonnegative()),
    dirtyRecordIds: z.array(z.string()),
    lastSyncedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type SyncLocalState = z.infer<typeof SyncLocalStateSchema>;

export const RecoveryKeyPayloadSchema = z
  .object({
    s: z.string().min(1).max(SYNC_SERVER_URL_MAX_LENGTH),
    v: z.string().uuid(),
    k: z.string().min(43).max(44),
  })
  .strict();

export interface DecodedRecoveryKey {
  serverUrl: string;
  vaultId: string;
  masterKey: Uint8Array;
}

export const PairingUriPayloadSchema = z
  .object({
    s: z.string().min(1).max(SYNC_SERVER_URL_MAX_LENGTH),
    p: z.string().uuid(),
    k: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
  })
  .strict();

export interface DecodedPairingUri {
  serverUrl: string;
  pairId: string;
  pk1: Uint8Array;
}

export const PairingBlobPayloadSchema = z
  .object({
    vaultId: z.string().uuid(),
    masterKey: z.string().min(43).max(44),
  })
  .strict();

export interface PairingBlobPayload {
  vaultId: string;
  masterKey: Uint8Array;
}

export interface SyncPushItem {
  recordId: string;
  baseSeq: number;
  clientRevision: number;
  ciphertext: string;
}

export const SyncPullItemSchema = z
  .object({
    recordId: z.string().uuid(),
    serverSeq: z.number().int().safe().nonnegative(),
    clientRevision: z.number().int().safe().min(1),
    ciphertext: StrictBase64StringSchema,
  })
  .strict();

export type SyncPullItem = z.infer<typeof SyncPullItemSchema>;

export const SyncAcceptedItemSchema = z
  .object({
    recordId: z.string().uuid(),
    serverSeq: z.number().int().safe().nonnegative(),
  })
  .strict();

export type SyncAcceptedItem = z.infer<typeof SyncAcceptedItemSchema>;

export const SyncResponseBodySchema = z
  .object({
    currentSeq: z.number().int().safe().nonnegative(),
    accepted: z.array(SyncAcceptedItemSchema).max(SYNC_MAX_PUSH_BATCH),
    pull: z.array(SyncPullItemSchema).max(10_000),
  })
  .strict();

export type SyncResponseBody = z.infer<typeof SyncResponseBodySchema>;

export const SyncConflictResponseBodySchema = z
  .object({
    error: z.literal('CONFLICT'),
    currentSeq: z.number().int().safe().nonnegative(),
    conflicts: z.array(z.string().uuid()).max(SYNC_MAX_PUSH_BATCH),
    pull: z.array(SyncPullItemSchema).max(10_000),
  })
  .strict();

export type SyncConflictResponseBody = z.infer<typeof SyncConflictResponseBodySchema>;

export interface SyncRotateItem {
  recordId: string;
  clientRevision: number;
  ciphertext: string;
}

export const CreateVaultResponseSchema = z
  .object({
    vaultId: z.string().uuid(),
    currentSeq: z.number().int().safe().nonnegative(),
  })
  .strict();

export type CreateVaultResponse = z.infer<typeof CreateVaultResponseSchema>;

export const RotateVaultResponseSchema = z
  .object({
    currentSeq: z.number().int().safe().nonnegative(),
  })
  .strict();

export type RotateVaultResponse = z.infer<typeof RotateVaultResponseSchema>;

export const CreatePairingResponseSchema = z
  .object({
    pairId: z.string().uuid(),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type CreatePairingResponse = z.infer<typeof CreatePairingResponseSchema>;

export const JoinPairingResponseSchema = z
  .object({
    status: z.literal('joined'),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type JoinPairingResponse = z.infer<typeof JoinPairingResponseSchema>;

export const PairingStatusResponseSchema = z
  .object({
    status: z.enum(['waiting', 'joined', 'completed']),
    pk2: z
      .string()
      .regex(/^[A-Za-z0-9_-]{87}$/)
      .optional(),
    deviceLabel: z.string().min(1).max(40).optional(),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type PairingStatusResponse = z.infer<typeof PairingStatusResponseSchema>;

export const CompletePairingResponseSchema = z
  .object({
    status: z.literal('completed'),
  })
  .strict();

export type CompletePairingResponse = z.infer<typeof CompletePairingResponseSchema>;

export const PairingBlobResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('waiting_approval') }).strict(),
  z
    .object({
      status: z.literal('completed'),
      ciphertext: z
        .string()
        .min(4)
        .max(SYNC_PAIRING_MAX_CIPHERTEXT_B64_CHARS)
        .refine((val) => val.length % 4 === 0 && STRICT_BASE64_RE.test(val), {
          message: 'Invalid Base64 pairing ciphertext',
        }),
    })
    .strict(),
]);

export type PairingBlobResponse = z.infer<typeof PairingBlobResponseSchema>;

export interface SyncNowResult {
  pushed: number;
  pulled: number;
  deduped: number;
  currentSeq: number;
  lastSyncedAt: string;
}
