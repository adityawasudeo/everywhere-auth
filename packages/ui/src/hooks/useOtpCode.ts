import { useEffect, useState } from 'react';
import {
  computeTotpTiming,
  formatOtpCode,
  generateHotp,
  generateTotp,
  type HashAlgorithm,
  type OtpDigits,
  type OtpType,
} from '@everywhere-auth/core';
import { useClock } from '../context/ClockContext.js';

export interface UseOtpCodeInput {
  secret: string;
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number;
  counter?: number;
  enabled?: boolean;
}

export interface UseOtpCodeState {
  code: string;
  formattedCode: string;
  remainingMs: number;
  remainingSeconds: number;
  progress: number;
  urgency: 'normal' | 'warning' | 'critical';
  isValid: boolean;
}

export function formatOtpDigits(code: string): string {
  return formatOtpCode(code);
}

function getUrgency(remainingSeconds: number): 'normal' | 'warning' | 'critical' {
  if (remainingSeconds <= 5) {
    return 'critical';
  }
  if (remainingSeconds <= 10) {
    return 'warning';
  }
  return 'normal';
}

const EMPTY_STATE: UseOtpCodeState = {
  code: '',
  formattedCode: '',
  remainingMs: 0,
  remainingSeconds: 0,
  progress: 0,
  urgency: 'normal',
  isValid: false,
};

function createInitialState(
  enabled: boolean,
  secret: string,
  type: OtpType,
  period: number,
  nowMs: number
): UseOtpCodeState {
  if (!enabled || !secret.trim()) {
    return EMPTY_STATE;
  }
  if (type === 'hotp') {
    return { ...EMPTY_STATE, progress: 1 };
  }
  try {
    const timing = computeTotpTiming(nowMs, period);
    return {
      code: '',
      formattedCode: '',
      remainingMs: timing.remainingMs,
      remainingSeconds: timing.remainingSeconds,
      progress: timing.progress,
      urgency: getUrgency(timing.remainingSeconds),
      isValid: false,
    };
  } catch {
    return EMPTY_STATE;
  }
}

export function useOtpCode({
  secret,
  type,
  algorithm,
  digits,
  period,
  counter = 0,
  enabled = true,
}: UseOtpCodeInput): UseOtpCodeState {
  const { clock, clockVersion } = useClock();
  const [state, setState] = useState<UseOtpCodeState>(() =>
    createInitialState(enabled, secret, type, period, clock.now())
  );

  useEffect(() => {
    if (!enabled || !secret.trim()) {
      setState(EMPTY_STATE);
      return;
    }

    let cancelled = false;
    let latestReqId = 0;
    let rolloverTimer: ReturnType<typeof setTimeout> | undefined;
    let tickTimer: ReturnType<typeof setInterval> | undefined;
    let lastCounter: bigint | null = null;

    async function computeOtp() {
      const reqId = ++latestReqId;
      try {
        if (type === 'hotp') {
          const code = await generateHotp({
            secret,
            counter,
            algorithm,
            digits,
          });
          if (cancelled || reqId !== latestReqId) return;
          setState({
            code,
            formattedCode: formatOtpCode(code),
            remainingMs: 0,
            remainingSeconds: 0,
            progress: 1,
            urgency: 'normal',
            isValid: true,
          });
          return;
        }

        const nowMs = clock.now();
        const result = await generateTotp({
          secret,
          nowMs,
          period,
          algorithm,
          digits,
        });
        if (cancelled || reqId !== latestReqId) return;
        lastCounter = result.counter;
        setState({
          code: result.code,
          formattedCode: formatOtpCode(result.code),
          remainingMs: result.remainingMs,
          remainingSeconds: result.remainingSeconds,
          progress: result.progress,
          urgency: getUrgency(result.remainingSeconds),
          isValid: true,
        });

        clearTimeout(rolloverTimer);
        rolloverTimer = setTimeout(
          () => {
            if (!cancelled) {
              void computeOtp();
            }
          },
          Math.max(10, Math.ceil(result.remainingMs) + 5)
        );
      } catch {
        if (!cancelled && reqId === latestReqId) {
          setState(EMPTY_STATE);
        }
      }
    }

    void computeOtp();

    if (type === 'totp') {
      tickTimer = setInterval(() => {
        if (cancelled) return;
        try {
          const timing = computeTotpTiming(clock.now(), period);
          if (lastCounter !== null && timing.counter !== lastCounter) {
            lastCounter = timing.counter;
            void computeOtp();
            return;
          }
          const nextUrgency = getUrgency(timing.remainingSeconds);
          setState((prev) => {
            if (!prev.isValid) {
              return prev;
            }
            if (
              prev.remainingMs === timing.remainingMs &&
              prev.remainingSeconds === timing.remainingSeconds &&
              prev.progress === timing.progress &&
              prev.urgency === nextUrgency
            ) {
              return prev;
            }
            return {
              ...prev,
              remainingMs: timing.remainingMs,
              remainingSeconds: timing.remainingSeconds,
              progress: timing.progress,
              urgency: nextUrgency,
            };
          });
        } catch {
          // Ignore invalid timing bounds
        }
      }, 100);
    }

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void computeOtp();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      cancelled = true;
      clearTimeout(rolloverTimer);
      clearInterval(tickTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [secret, type, algorithm, digits, period, counter, enabled, clock, clockVersion]);

  return state;
}
