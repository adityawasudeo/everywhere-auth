import { useMemo } from 'react';
import {
  MAX_DISPLAY_NAME_LENGTH,
  generateUniqueDisplayName,
  matchBrand,
  type AccountRecord,
  type ConflictReason,
  type ConflictResolutionAction,
  type ImportAnalysis,
} from '@everywhere-auth/core';
import { ServiceIcon } from './ServiceIcon.js';

export interface ConflictDialogProps {
  analysis: ImportAnalysis;
  existingAccounts: readonly AccountRecord[];
  resolutions: ReadonlyMap<number, ConflictResolutionAction>;
  onChangeResolution: (importIndex: number, action: ConflictResolutionAction) => void;
  onApplyAll: (action: ConflictResolutionAction) => void;
  onCancel: () => void;
  onConfirm: () => void;
  isCommitting: boolean;
}

const REASON_LABEL: Record<ConflictReason, string> = {
  exact_secret: 'Duplicate secret',
  identity: 'Same account',
  id: 'Same ID',
};

const ACTIONS: readonly { value: ConflictResolutionAction; label: string }[] = [
  { value: 'keep_both', label: 'Keep Both' },
  { value: 'overwrite', label: 'Overwrite' },
  { value: 'skip', label: 'Skip' },
];

export function ConflictDialog({
  analysis,
  existingAccounts,
  resolutions,
  onChangeResolution,
  onApplyAll,
  onCancel,
  onConfirm,
  isCommitting,
}: ConflictDialogProps) {
  const keepBothPreviewNames = useMemo(() => {
    const activeNamesById = new Map<string, string>();
    const takenLowerNames = new Set<string>();

    const rebuildTakenSet = (extraNames: readonly string[]) => {
      takenLowerNames.clear();
      for (const name of activeNamesById.values()) {
        takenLowerNames.add(name.trim().toLowerCase());
      }
      for (const name of extraNames) {
        takenLowerNames.add(name.trim().toLowerCase());
      }
    };

    for (const acc of existingAccounts) {
      activeNamesById.set(acc.id, acc.displayName);
    }

    const stagedNames: string[] = [];
    for (const item of analysis.nonConflicting) {
      const name = item.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || 'Account';
      stagedNames.push(name);
    }
    rebuildTakenSet(stagedNames);

    const previews = new Map<number, string>();
    for (const conflict of analysis.conflicts) {
      const action = resolutions.get(conflict.importIndex) ?? 'keep_both';
      if (action === 'overwrite') {
        const nextName =
          conflict.imported.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || 'Account';
        activeNamesById.set(conflict.existing.id, nextName);
        rebuildTakenSet(stagedNames);
      } else if (action === 'keep_both') {
        const unique = generateUniqueDisplayName(conflict.imported.displayName, takenLowerNames);
        stagedNames.push(unique);
        takenLowerNames.add(unique.toLowerCase());
        previews.set(conflict.importIndex, unique);
      }
    }
    return previews;
  }, [existingAccounts, analysis, resolutions]);

  return (
    <div data-testid="conflict-dialog" className="space-y-4">
      <p className="text-sm text-secondary">
        {analysis.nonConflicting.length} new account(s), {analysis.conflicts.length} conflict(s).
        Existing accounts will not be overwritten unless selected.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-secondary">Apply to all:</span>
        {ACTIONS.map((act) => (
          <button
            key={act.value}
            type="button"
            onClick={() => onApplyAll(act.value)}
            className="rounded-lg border border-border-strong bg-subtle px-2.5 py-1 text-xs font-medium text-primary hover:bg-subtle-hover"
          >
            {act.label}
          </button>
        ))}
      </div>

      <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
        {analysis.conflicts.map((conflict) => {
          const action = resolutions.get(conflict.importIndex) ?? 'keep_both';
          const brand = matchBrand({
            brandSlug: conflict.imported.brandSlug,
            issuer: conflict.imported.issuer,
            accountId: conflict.imported.accountId,
            displayName: conflict.imported.displayName,
          });
          const previewName = keepBothPreviewNames.get(conflict.importIndex);

          return (
            <div
              key={conflict.importIndex}
              data-testid={`conflict-item-${conflict.importIndex}`}
              className="rounded-2xl border border-border-subtle bg-subtle p-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                    style={{
                      backgroundColor: brand.backgroundColor,
                      color: brand.foregroundColor,
                    }}
                  >
                    <ServiceIcon
                      svgPath={brand.svgPath}
                      monogram={brand.monogram}
                      foregroundColor={brand.foregroundColor}
                      size="sm"
                      showBadge={false}
                    />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-primary">
                      {conflict.imported.displayName}
                    </p>
                    <p className="truncate text-xs text-secondary">
                      {conflict.imported.accountId || conflict.existing.displayName}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-warning-subtle px-2.5 py-0.5 text-[11px] font-medium text-warning-text">
                  {REASON_LABEL[conflict.reason]}
                </span>
              </div>

              <div
                role="group"
                aria-label={`Resolution for ${conflict.imported.displayName}`}
                className="mt-3 grid grid-cols-3 gap-1 rounded-xl border border-border-subtle bg-surface p-1"
              >
                {ACTIONS.map((opt) => {
                  const selected = action === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      data-testid={`conflict-${conflict.importIndex}-${opt.value}`}
                      onClick={() => onChangeResolution(conflict.importIndex, opt.value)}
                      className={`min-h-[34px] rounded-lg text-xs font-medium transition-colors ${
                        selected
                          ? opt.value === 'overwrite'
                            ? 'bg-danger text-danger-fg'
                            : 'bg-accent text-accent-fg'
                          : 'text-secondary hover:text-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {action === 'keep_both' && previewName && (
                <p className="mt-2 text-xs text-secondary">
                  Will be saved as{' '}
                  <strong className="text-primary">&ldquo;{previewName}&rdquo;</strong>
                </p>
              )}
              {action === 'overwrite' && (
                <p className="mt-2 text-xs text-danger-text">
                  Replaces existing &ldquo;{conflict.existing.displayName}&rdquo;
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-2.5 border-t border-border-subtle pt-3">
        <button
          type="button"
          onClick={onCancel}
          disabled={isCommitting}
          className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={isCommitting}
          data-testid="confirm-import"
          className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
        >
          {isCommitting ? 'Importing...' : 'Confirm Import'}
        </button>
      </div>
    </div>
  );
}
