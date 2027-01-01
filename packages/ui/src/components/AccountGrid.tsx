import { useMemo } from 'react';
import type { AccountRecord } from '@everywhere-auth/core';
import { AccountTile } from './AccountTile.js';
import { EmptyState } from './EmptyState.js';
import { ChevronDownIcon } from './Icons.js';

export type AccountSortBy = 'displayName' | 'issuer' | 'createdAt';

export interface AccountGridProps {
  accounts: readonly AccountRecord[];
  searchQuery: string;
  sortBy: AccountSortBy;
  activeTabHostname?: string | null;
  matchedAccountIds?: ReadonlySet<string>;
  onSortChange: (sort: AccountSortBy) => void;
  onClearSearch: () => void;
  onSelectAccount: (account: AccountRecord) => void;
  onAddAccount: () => void;
  onImportBackup: () => void;
}

export function AccountGrid({
  accounts,
  searchQuery,
  sortBy,
  activeTabHostname,
  matchedAccountIds,
  onSortChange,
  onClearSearch,
  onSelectAccount,
  onAddAccount,
  onImportBackup,
}: AccountGridProps) {
  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? accounts.filter(
          (a) =>
            a.displayName.toLowerCase().includes(q) ||
            a.issuer.toLowerCase().includes(q) ||
            a.accountId.toLowerCase().includes(q)
        )
      : accounts.slice();

    list.sort((a, b) => {
      if (sortBy === 'issuer') {
        return (
          a.issuer.localeCompare(b.issuer) ||
          a.displayName.localeCompare(b.displayName) ||
          a.id.localeCompare(b.id)
        );
      }
      if (sortBy === 'createdAt') {
        if (a.createdAt < b.createdAt) return -1;
        if (a.createdAt > b.createdAt) return 1;
        return a.id.localeCompare(b.id);
      }
      return a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id);
    });

    return list;
  }, [accounts, searchQuery, sortBy]);

  const showSuggestedGrouping =
    Boolean(activeTabHostname) &&
    Boolean(matchedAccountIds && matchedAccountIds.size > 0) &&
    searchQuery.trim() === '';

  const suggestedAccounts = useMemo(() => {
    if (!showSuggestedGrouping || !matchedAccountIds) {
      return [];
    }
    return filteredAndSorted.filter((a) => matchedAccountIds.has(a.id));
  }, [showSuggestedGrouping, matchedAccountIds, filteredAndSorted]);

  const otherAccounts = useMemo(() => {
    if (!showSuggestedGrouping || !matchedAccountIds) {
      return filteredAndSorted;
    }
    return filteredAndSorted.filter((a) => !matchedAccountIds.has(a.id));
  }, [showSuggestedGrouping, matchedAccountIds, filteredAndSorted]);

  if (accounts.length === 0) {
    return <EmptyState onAddAccount={onAddAccount} onImportBackup={onImportBackup} />;
  }

  return (
    <section aria-label="Authenticator accounts" className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-secondary">
          {filteredAndSorted.length} {filteredAndSorted.length === 1 ? 'account' : 'accounts'}
        </p>
        <div className="flex items-center gap-2">
          <label htmlFor="ewa-sort-select" className="text-xs font-medium text-secondary">
            Sort
          </label>
          <div className="relative inline-flex items-center">
            <select
              id="ewa-sort-select"
              aria-label="Sort accounts"
              data-testid="sort-select"
              value={sortBy}
              onChange={(e) => onSortChange(e.target.value as AccountSortBy)}
              className="h-9 appearance-none rounded-xl border border-border-subtle bg-surface pl-3 pr-8 text-xs font-medium text-primary focus:border-accent"
            >
              <option value="displayName">Name (A–Z)</option>
              <option value="issuer">Service</option>
              <option value="createdAt">Date Added</option>
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-secondary" />
          </div>
        </div>
      </div>

      {filteredAndSorted.length === 0 ? (
        <div
          data-testid="empty-search-state"
          className="rounded-[20px] border border-border-subtle bg-surface p-8 text-center"
        >
          <p className="text-sm font-medium text-primary">No matching accounts</p>
          <p className="mt-1 text-xs text-secondary">
            No accounts matched &ldquo;{searchQuery.trim()}&rdquo;.
          </p>
          <button
            type="button"
            onClick={onClearSearch}
            className="mt-4 inline-flex min-h-[40px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-xs font-medium text-primary hover:bg-subtle-hover"
          >
            Clear search
          </button>
        </div>
      ) : showSuggestedGrouping && suggestedAccounts.length > 0 ? (
        <div data-testid="account-grid" className="space-y-6">
          <div data-testid="suggested-accounts-section" className="space-y-2.5">
            <h2
              title={`Suggested for ${activeTabHostname}`}
              className="truncate text-xs font-semibold tracking-wide text-accent-text uppercase"
            >
              Suggested for {activeTabHostname}
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
              {suggestedAccounts.map((account) => (
                <AccountTile key={account.id} account={account} onSelect={onSelectAccount} />
              ))}
            </div>
          </div>

          {otherAccounts.length > 0 && (
            <div data-testid="other-accounts-section" className="space-y-2.5">
              <h2 className="text-xs font-semibold tracking-wide text-secondary uppercase">
                Other Accounts
              </h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
                {otherAccounts.map((account) => (
                  <AccountTile key={account.id} account={account} onSelect={onSelectAccount} />
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div
          data-testid="account-grid"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4"
        >
          {filteredAndSorted.map((account) => (
            <AccountTile key={account.id} account={account} onSelect={onSelectAccount} />
          ))}
        </div>
      )}
    </section>
  );
}
