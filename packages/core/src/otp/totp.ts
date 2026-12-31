import { InvalidOtpParamsError } from '../errors.js';
import { generateHotp, type HashAlgorithm, type OtpDigits } from './hotp.js';

export const DEFAULT_TOTP_PERIOD = 30;
export const MIN_TOTP_PERIOD = 1;
export const MAX_TOTP_PERIOD = 300;
const MAX_SAFE_NOW_MS = Number.MAX_SAFE_INTEGER - MAX_TOTP_PERIOD * 1000;
const MAX_SAFE_T0_SECONDS = Math.floor(MAX_SAFE_NOW_MS / 1000);

export interface TotpTiming {
  counter: bigint;
  period: number;
  remainingMs: number;
  remainingSeconds: number;
  progress: number;
  periodStartMs: number;
  periodEndMs: number;
}

export interface TotpParams {
  secret: Uint8Array | string;
  nowMs: number;
  period?: number;
  t0Seconds?: number;
  algorithm?: HashAlgorithm;
  digits?: OtpDigits;
}

export interface TotpResult extends TotpTiming {
  code: string;
}

/** Compute deterministic RFC 6238 TOTP step and countdown metadata for a given timestamp. */
export function computeTotpTiming(
  nowMs: number,
  period = DEFAULT_TOTP_PERIOD,
  t0Seconds = 0
): TotpTiming {
  if (!Number.isFinite(nowMs) || Math.abs(nowMs) > MAX_SAFE_NOW_MS) {
    throw new InvalidOtpParamsError(`nowMs must be a finite safe timestamp; got ${String(nowMs)}`);
  }
  if (!Number.isInteger(period) || period < MIN_TOTP_PERIOD || period > MAX_TOTP_PERIOD) {
    throw new InvalidOtpParamsError(
      `TOTP period must be an integer between ${MIN_TOTP_PERIOD} and ${MAX_TOTP_PERIOD}`
    );
  }
  if (!Number.isSafeInteger(t0Seconds) || Math.abs(t0Seconds) > MAX_SAFE_T0_SECONDS) {
    throw new InvalidOtpParamsError(`T0 must be a safe integer; got ${String(t0Seconds)}`);
  }

  const periodMs = period * 1000;
  const t0Ms = t0Seconds * 1000;
  const nowSec = Math.floor(nowMs / 1000);
  const step = Math.floor((nowSec - t0Seconds) / period);

  if (step < 0) {
    throw new InvalidOtpParamsError('Timestamp precedes T0 epoch');
  }

  const periodStartMs = t0Ms + step * periodMs;
  const periodEndMs = periodStartMs + periodMs;
  const rawRemainingMs = periodEndMs - nowMs;
  const remainingMs = rawRemainingMs <= 0 ? Number.EPSILON : Math.min(periodMs, rawRemainingMs);
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const progress = remainingMs / periodMs;

  return {
    counter: BigInt(step),
    period,
    remainingMs,
    remainingSeconds,
    progress,
    periodStartMs,
    periodEndMs,
  };
}

/** Generate an RFC 6238 TOTP code and its timing metadata. */
export async function generateTotp(params: TotpParams): Promise<TotpResult> {
  const period = params.period ?? DEFAULT_TOTP_PERIOD;
  const t0Seconds = params.t0Seconds ?? 0;
  const timing = computeTotpTiming(params.nowMs, period, t0Seconds);
  const code = await generateHotp({
    secret: params.secret,
    counter: timing.counter,
    algorithm: params.algorithm,
    digits: params.digits,
  });

  return {
    code,
    ...timing,
  };
}

/** Format a 6, 7, or 8 digit OTP code for readable display. */
export function formatOtpCode(code: string): string {
  if (code.length === 6) {
    return `${code.slice(0, 3)} ${code.slice(3)}`;
  }
  if (code.length === 7) {
    return `${code.slice(0, 3)} ${code.slice(3)}`;
  }
  if (code.length === 8) {
    return `${code.slice(0, 4)} ${code.slice(4)}`;
  }
  return code;
}
