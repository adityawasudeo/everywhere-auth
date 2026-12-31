import { z } from 'zod';
import { normalizeBase32 } from '../otp/base32.js';
import type { HashAlgorithm, OtpDigits, OtpType } from '../otp/hotp.js';
import { MAX_TOTP_PERIOD, MIN_TOTP_PERIOD } from '../otp/totp.js';

export const MAX_DISPLAY_NAME_LENGTH = 120;
export const MAX_ISSUER_LENGTH = 120;
export const MAX_ACCOUNT_ID_LENGTH = 256;
export const MAX_VAULT_ACCOUNTS = 10_000;

export const OtpTypeSchema = z.enum(['totp', 'hotp']);
export const HashAlgorithmSchema = z.enum(['SHA-1', 'SHA-256', 'SHA-512']);
export const OtpDigitsSchema = z.union([z.literal(6), z.literal(7), z.literal(8)]);

const HexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be #RRGGBB hex');

const NormalizedBase32Schema = z
  .string()
  .max(512)
  .transform((val, ctx) => {
    try {
      return normalizeBase32(val);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : 'Invalid Base32 secret',
      });
      return z.NEVER;
    }
  });

const AccountSecretSchema = z.string().max(512);

export const AccountRecordSchema = z
  .object({
    id: z.string().min(1).max(128),
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    issuer: z.string().trim().max(MAX_ISSUER_LENGTH),
    accountId: z.string().trim().max(MAX_ACCOUNT_ID_LENGTH),
    secret: AccountSecretSchema,
    type: OtpTypeSchema,
    algorithm: HashAlgorithmSchema,
    digits: OtpDigitsSchema,
    period: z.number().int().min(MIN_TOTP_PERIOD).max(MAX_TOTP_PERIOD),
    counter: z.number().int().safe().nonnegative().optional(),
    brandSlug: z.string().min(1).max(64).optional(),
    customColor: HexColorSchema.optional(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    deletedAt: z.string().datetime({ offset: true }).nullable(),
    revision: z.number().int().safe().min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.type === 'hotp' && val.counter === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['counter'],
        message: 'HOTP account requires a counter',
      });
    }
    // Active records must have a valid Base32 secret; tombstones may have a scrubbed empty secret
    if (val.deletedAt === null || val.secret !== '') {
      try {
        normalizeBase32(val.secret);
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secret'],
          message: err instanceof Error ? err.message : 'Invalid Base32 secret',
        });
      }
    }
  })
  .transform((val) => ({
    ...val,
    secret: val.secret === '' ? '' : normalizeBase32(val.secret),
  }));

export const VaultPayloadV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    vaultId: z.string().min(1).max(128),
    accounts: z.array(AccountRecordSchema).max(MAX_VAULT_ACCOUNTS),
  })
  .strict();

export const ExportedAccountRecordSchema = z
  .object({
    id: z.string().min(1).max(128).optional(),
    displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
    issuer: z.string().trim().max(MAX_ISSUER_LENGTH),
    accountId: z.string().trim().max(MAX_ACCOUNT_ID_LENGTH),
    secret: NormalizedBase32Schema,
    type: OtpTypeSchema,
    algorithm: HashAlgorithmSchema,
    digits: OtpDigitsSchema,
    period: z.number().int().min(MIN_TOTP_PERIOD).max(MAX_TOTP_PERIOD),
    counter: z.number().int().safe().nonnegative().optional(),
    brandSlug: z.string().min(1).max(64).optional(),
    customColor: HexColorSchema.optional(),
    otpauthUri: z.string().min(1).max(4096).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.type === 'hotp' && val.counter === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['counter'],
        message: 'HOTP exported account requires a counter',
      });
    }
  });

export const VaultExportPayloadV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    exportedAt: z.string().datetime({ offset: true }),
    accounts: z.array(ExportedAccountRecordSchema).max(MAX_VAULT_ACCOUNTS),
  })
  .strict();

export interface AccountRecord {
  id: string;
  displayName: string;
  issuer: string;
  accountId: string;
  secret: string;
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number;
  counter?: number;
  brandSlug?: string;
  customColor?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  revision: number;
}

export interface VaultPayloadV1 {
  schemaVersion: 1;
  vaultId: string;
  accounts: AccountRecord[];
}

export interface ExportedAccountRecord {
  id?: string;
  displayName: string;
  issuer: string;
  accountId: string;
  secret: string;
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number;
  counter?: number;
  brandSlug?: string;
  customColor?: string;
  otpauthUri?: string;
}

export interface VaultExportPayloadV1 {
  schemaVersion: 1;
  exportedAt: string;
  accounts: ExportedAccountRecord[];
}

export interface CreateAccountInput {
  displayName: string;
  issuer?: string;
  accountId?: string;
  secret: string;
  type?: OtpType;
  algorithm?: HashAlgorithm;
  digits?: OtpDigits;
  period?: number;
  counter?: number;
  brandSlug?: string;
  customColor?: string;
}

export interface UpdateAccountInput {
  displayName?: string;
  issuer?: string;
  accountId?: string;
  brandSlug?: string | null;
  customColor?: string | null;
}
