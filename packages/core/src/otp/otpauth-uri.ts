import { InvalidOtpAuthUriError } from '../errors.js';
import { normalizeBase32 } from './base32.js';
import type { HashAlgorithm, OtpDigits, OtpType } from './hotp.js';
import { DEFAULT_TOTP_PERIOD, MAX_TOTP_PERIOD, MIN_TOTP_PERIOD } from './totp.js';

const MAX_OTPAUTH_URI_LENGTH = 4096;

export interface ParsedOtpAuthUri {
  type: OtpType;
  issuer: string;
  accountId: string;
  secret: string;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number;
  counter?: number;
  label: string;
}

function parseAlgorithm(raw: string | null): HashAlgorithm {
  if (!raw) {
    return 'SHA-1';
  }
  switch (raw.trim().toUpperCase()) {
    case 'SHA1':
    case 'SHA-1':
      return 'SHA-1';
    case 'SHA256':
    case 'SHA-256':
      return 'SHA-256';
    case 'SHA512':
    case 'SHA-512':
      return 'SHA-512';
    default:
      throw new InvalidOtpAuthUriError(`Unsupported otpauth algorithm: ${raw}`);
  }
}

function serializeAlgorithm(algorithm: HashAlgorithm): string {
  switch (algorithm) {
    case 'SHA-1':
      return 'SHA1';
    case 'SHA-256':
      return 'SHA256';
    case 'SHA-512':
      return 'SHA512';
    default:
      throw new InvalidOtpAuthUriError(`Unsupported otpauth algorithm: ${String(algorithm)}`);
  }
}

function parseDigits(raw: string | null): OtpDigits {
  if (!raw) {
    return 6;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidOtpAuthUriError(`Invalid otpauth digits parameter: ${raw}`);
  }
  const parsed = Number(trimmed);
  if (parsed !== 6 && parsed !== 7 && parsed !== 8) {
    throw new InvalidOtpAuthUriError(`Unsupported otpauth digits: ${parsed}`);
  }
  return parsed;
}

function parsePeriod(raw: string | null): number {
  if (!raw) {
    return DEFAULT_TOTP_PERIOD;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidOtpAuthUriError(`Invalid otpauth period parameter: ${raw}`);
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < MIN_TOTP_PERIOD || parsed > MAX_TOTP_PERIOD) {
    throw new InvalidOtpAuthUriError(
      `otpauth period must be between ${MIN_TOTP_PERIOD} and ${MAX_TOTP_PERIOD}`
    );
  }
  return parsed;
}

function parseCounter(raw: string | null): number {
  if (!raw) {
    throw new InvalidOtpAuthUriError('HOTP otpauth URI requires a counter parameter');
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidOtpAuthUriError(`Invalid HOTP counter parameter: ${raw}`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new InvalidOtpAuthUriError(`HOTP counter out of safe integer range: ${raw}`);
  }
  return parsed;
}

function extractRawQueryParam(search: string, key: string): string | null {
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (!query) {
    return null;
  }
  for (const part of query.split('&')) {
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    let decodedKey: string;
    try {
      decodedKey = decodeURIComponent(rawKey);
    } catch {
      continue;
    }
    if (decodedKey === key) {
      return eqIdx === -1 ? '' : part.slice(eqIdx + 1);
    }
  }
  return null;
}

/** Parse and validate an `otpauth://totp/...` or `otpauth://hotp/...` URI. */
export function parseOtpAuthUri(rawUri: string): ParsedOtpAuthUri {
  const trimmed = rawUri.trim();
  if (trimmed.length > MAX_OTPAUTH_URI_LENGTH) {
    throw new InvalidOtpAuthUriError('otpauth URI exceeds maximum allowed length');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (cause) {
    throw new InvalidOtpAuthUriError('Malformed otpauth URI', { cause });
  }

  if (url.protocol.toLowerCase() !== 'otpauth:') {
    throw new InvalidOtpAuthUriError(`Invalid URI scheme: ${url.protocol}`);
  }

  if (url.username !== '' || url.password !== '' || url.port !== '') {
    throw new InvalidOtpAuthUriError('otpauth URI must not contain userinfo or port');
  }

  const hostType = url.hostname.toLowerCase();
  if (hostType !== 'totp' && hostType !== 'hotp') {
    throw new InvalidOtpAuthUriError(`Unsupported OTP type: ${url.hostname}`);
  }
  const type: OtpType = hostType;

  const rawLabel = url.pathname.replace(/^\/+/, '');
  const rawColonIdx = rawLabel.indexOf(':');

  let decodedLabel: string;
  let labelIssuer = '';
  let accountId = '';

  try {
    if (rawColonIdx !== -1) {
      // Split on unencoded ':' first so percent-encoded colons inside issuer (%3A) round-trip cleanly
      labelIssuer = decodeURIComponent(rawLabel.slice(0, rawColonIdx)).trim();
      accountId = decodeURIComponent(rawLabel.slice(rawColonIdx + 1)).trim();
      decodedLabel = decodeURIComponent(rawLabel).trim();
    } else {
      decodedLabel = decodeURIComponent(rawLabel).trim();
      const colonIdx = decodedLabel.indexOf(':');
      if (colonIdx !== -1) {
        labelIssuer = decodedLabel.slice(0, colonIdx).trim();
        accountId = decodedLabel.slice(colonIdx + 1).trim();
      } else {
        accountId = decodedLabel;
      }
    }
  } catch (cause) {
    throw new InvalidOtpAuthUriError('Malformed percent-encoding in otpauth label', { cause });
  }

  if (!decodedLabel || (!labelIssuer && !accountId)) {
    throw new InvalidOtpAuthUriError('otpauth URI label must not be empty');
  }

  // Extract raw secret parameter without converting '+' to space so invalid '+' is rejected
  const rawSecretEncoded = extractRawQueryParam(url.search, 'secret');
  if (!rawSecretEncoded) {
    throw new InvalidOtpAuthUriError('otpauth URI is missing required secret parameter');
  }

  let rawSecret: string;
  try {
    rawSecret = decodeURIComponent(rawSecretEncoded);
  } catch (cause) {
    throw new InvalidOtpAuthUriError('Malformed percent-encoding in otpauth secret', { cause });
  }

  let secret: string;
  try {
    secret = normalizeBase32(rawSecret);
  } catch (cause) {
    throw new InvalidOtpAuthUriError(
      `Invalid otpauth secret: ${cause instanceof Error ? cause.message : 'invalid Base32'}`,
      { cause }
    );
  }

  const queryIssuer = url.searchParams.get('issuer')?.trim() ?? '';
  const issuer = queryIssuer || labelIssuer;
  const algorithm = parseAlgorithm(url.searchParams.get('algorithm'));
  const digits = parseDigits(url.searchParams.get('digits'));
  const period =
    type === 'totp' ? parsePeriod(url.searchParams.get('period')) : DEFAULT_TOTP_PERIOD;
  const counter = type === 'hotp' ? parseCounter(url.searchParams.get('counter')) : undefined;

  return {
    type,
    issuer,
    accountId,
    secret,
    algorithm,
    digits,
    period,
    ...(counter !== undefined ? { counter } : {}),
    label: decodedLabel,
  };
}

/** Serialize OTP account parameters into a standard `otpauth://` URI. */
export function serializeOtpAuthUri(params: Omit<ParsedOtpAuthUri, 'label'>): string {
  if (params.type !== 'totp' && params.type !== 'hotp') {
    throw new InvalidOtpAuthUriError(`Unsupported OTP type: ${String(params.type)}`);
  }
  if (params.digits !== 6 && params.digits !== 7 && params.digits !== 8) {
    throw new InvalidOtpAuthUriError(`Unsupported otpauth digits: ${String(params.digits)}`);
  }
  const serializedAlgorithm = serializeAlgorithm(params.algorithm);

  if (params.type === 'totp') {
    if (
      !Number.isInteger(params.period) ||
      params.period < MIN_TOTP_PERIOD ||
      params.period > MAX_TOTP_PERIOD
    ) {
      throw new InvalidOtpAuthUriError(
        `otpauth period must be between ${MIN_TOTP_PERIOD} and ${MAX_TOTP_PERIOD}`
      );
    }
  } else {
    const counter = params.counter ?? 0;
    if (!Number.isSafeInteger(counter) || counter < 0) {
      throw new InvalidOtpAuthUriError('HOTP counter must be a non-negative safe integer');
    }
  }

  const secret = normalizeBase32(params.secret);
  const issuer = params.issuer.trim();
  const accountId = params.accountId.trim();

  const label =
    issuer && accountId
      ? `${encodeURIComponent(issuer)}:${encodeURIComponent(accountId)}`
      : encodeURIComponent(accountId || issuer || 'Account');

  const query = new URLSearchParams();
  query.set('secret', secret);
  if (issuer) {
    query.set('issuer', issuer);
  }
  query.set('algorithm', serializedAlgorithm);
  query.set('digits', String(params.digits));

  if (params.type === 'hotp') {
    query.set('counter', String(params.counter ?? 0));
  } else {
    query.set('period', String(params.period));
  }

  return `otpauth://${params.type}/${label}?${query.toString()}`;
}
