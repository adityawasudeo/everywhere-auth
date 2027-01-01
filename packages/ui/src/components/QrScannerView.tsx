import { useEffect, useRef, useState } from 'react';
import {
  isOtpAuthMigrationUri,
  parseOtpAuthUri,
  type ParsedOtpAuthUri,
} from '@everywhere-auth/core';
import type { CameraPermissionStatus } from '@everywhere-auth/platform';
import { usePlatform } from '../context/PlatformContext.js';
import { AlertIcon, CloseIcon, QrCodeIcon } from './Icons.js';

export interface QrScannerViewProps {
  onScanned: (parsed: ParsedOtpAuthUri) => void;
  onMigrationScanned?: (rawUri: string) => void;
  onEnterManually: () => void;
  onClose: () => void;
}

export function QrScannerView({
  onScanned,
  onMigrationScanned,
  onEnterManually,
  onClose,
}: QrScannerViewProps) {
  const platform = usePlatform();
  const [permission, setPermission] = useState<CameraPermissionStatus>('prompt');
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    void platform.camera
      .checkPermission()
      .then((status) => {
        if (isMountedRef.current) {
          setPermission(status);
        }
      })
      .catch(() => {
        if (isMountedRef.current) {
          setPermission('denied');
        }
      });
    return () => {
      isMountedRef.current = false;
    };
  }, [platform]);

  const handleScan = async () => {
    setError(null);
    setIsScanning(true);
    try {
      const raw = await platform.camera.scanQrCode();
      if (!isMountedRef.current) return;

      const updatedPerm = await platform.camera.checkPermission().catch(() => permission);
      if (!isMountedRef.current) return;
      setPermission(updatedPerm);

      if (raw === null) {
        if (updatedPerm === 'denied') {
          setError('Camera permission denied. Please enter your secret key manually.');
        } else {
          setError('No QR code was detected. Try again or enter your key manually.');
        }
        return;
      }

      if (isOtpAuthMigrationUri(raw) && onMigrationScanned) {
        onMigrationScanned(raw);
        return;
      }

      const parsed = parseOtpAuthUri(raw);
      if (!isMountedRef.current) return;
      onScanned(parsed);
    } catch (err) {
      if (!isMountedRef.current) return;
      setError(
        err instanceof Error ? err.message : 'Invalid QR code. Please scan a valid 2FA QR code.'
      );
    } finally {
      if (isMountedRef.current) {
        setIsScanning(false);
      }
    }
  };

  return (
    <div className="p-6" data-testid="qr-scanner-view">
      <div className="flex items-center justify-between gap-3">
        <h2 id="add-account-title" className="text-lg font-semibold text-primary">
          Scan 2FA QR Code
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close add account dialog"
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
        >
          <CloseIcon className="h-5 w-5" />
        </button>
      </div>

      <div
        data-theme="dark"
        className="mt-4 flex flex-col items-center justify-center rounded-2xl border border-border-subtle bg-canvas p-8 text-center text-primary"
      >
        <div className="relative flex h-44 w-44 items-center justify-center rounded-2xl bg-surface">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2 left-2 h-6 w-6 rounded-tl-lg border-t-3 border-l-3 border-focus"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2 right-2 h-6 w-6 rounded-tr-lg border-t-3 border-r-3 border-focus"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2 left-2 h-6 w-6 rounded-bl-lg border-b-3 border-l-3 border-focus"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2 bottom-2 h-6 w-6 rounded-br-lg border-r-3 border-b-3 border-focus"
          />
          <QrCodeIcon className="h-14 w-14 text-accent-text" />
        </div>
        <p className="mt-4 text-sm text-secondary">
          Point your camera at a 2FA QR code to import your account automatically.
        </p>

        {permission === 'denied' && (
          <div
            role="alert"
            data-testid="camera-permission-denied"
            className="mt-3 flex items-center gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text"
          >
            <AlertIcon className="h-4 w-4 shrink-0" />
            <span>Camera permission denied. Use manual entry below.</span>
          </div>
        )}

        {error && permission !== 'denied' && (
          <div
            role="alert"
            data-testid="qr-scan-error"
            className="mt-3 flex items-center gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text"
          >
            <AlertIcon className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleScan()}
          disabled={isScanning || permission === 'denied'}
          data-testid="scan-qr-button"
          className="mt-5 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
        >
          <QrCodeIcon className="h-4 w-4" />
          <span>{isScanning ? 'Scanning...' : 'Start Camera Scan'}</span>
        </button>
      </div>

      <div className="mt-4">
        <button
          type="button"
          onClick={onEnterManually}
          data-testid="enter-manually-button"
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-border-strong bg-subtle px-4 py-2.5 text-sm font-medium text-primary hover:bg-subtle-hover"
        >
          Enter key manually
        </button>
      </div>
    </div>
  );
}
