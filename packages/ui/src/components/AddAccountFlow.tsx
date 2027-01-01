import { useCallback, useEffect, useState } from 'react';
import type { CreateAccountInput, ParsedOtpAuthUri } from '@everywhere-auth/core';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';
import { ManualEntryForm } from './ManualEntryForm.js';
import { Modal } from './Modal.js';
import { QrScannerView } from './QrScannerView.js';

export interface AddAccountFlowProps {
  isOpen: boolean;
  onClose: () => void;
  onAdded: (displayName: string) => void;
  onMigrationScanned?: (rawUri: string) => void;
}

export function AddAccountFlow({
  isOpen,
  onClose,
  onAdded,
  onMigrationScanned,
}: AddAccountFlowProps) {
  const { capabilities } = usePlatform();
  const { addAccount } = useVault();

  const [mode, setMode] = useState<'qr' | 'manual'>(
    capabilities.hasLiveQrScanner ? 'qr' : 'manual'
  );
  const [scannedData, setScannedData] = useState<ParsedOtpAuthUri | null>(null);

  useEffect(() => {
    setMode(capabilities.hasLiveQrScanner ? 'qr' : 'manual');
    setScannedData(null);
  }, [isOpen, capabilities.hasLiveQrScanner]);

  const handleClose = useCallback(() => {
    setScannedData(null);
    setMode(capabilities.hasLiveQrScanner ? 'qr' : 'manual');
    onClose();
  }, [capabilities.hasLiveQrScanner, onClose]);

  const handleSubmit = async (input: CreateAccountInput) => {
    const created = await addAccount(input);
    onAdded(created.displayName);
    handleClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      labelledBy="add-account-title"
      variant="sheet"
      testId="add-account-modal"
    >
      {mode === 'qr' ? (
        <QrScannerView
          onScanned={(parsed) => {
            setScannedData(parsed);
            setMode('manual');
          }}
          onMigrationScanned={onMigrationScanned}
          onEnterManually={() => {
            setScannedData(null);
            setMode('manual');
          }}
          onClose={handleClose}
        />
      ) : (
        <ManualEntryForm
          initialData={scannedData}
          onSubmit={handleSubmit}
          onCancel={handleClose}
          onBackToQr={capabilities.hasLiveQrScanner ? () => setMode('qr') : undefined}
          onMigrationScanned={onMigrationScanned}
        />
      )}
    </Modal>
  );
}
