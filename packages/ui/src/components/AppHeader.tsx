import { useTheme } from '../context/ThemeContext.js';
import { CloseIcon, MenuIcon, MoonIcon, PlusIcon, SearchIcon, SunIcon, AppLogo } from './Icons.js';
import { SyncStatusPill } from './sync/SyncStatusPill.js';

export interface AppHeaderProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onOpenMenu: () => void;
  onOpenAdd: () => void;
  onOpenSync?: () => void;
}

export function AppHeader({
  searchQuery,
  onSearchChange,
  onOpenMenu,
  onOpenAdd,
  onOpenSync,
}: AppHeaderProps) {
  const { resolvedTheme, toggleTheme } = useTheme();

  return (
    <header className="sticky top-0 z-30 border-b border-border-subtle bg-surface pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex min-h-[60px] max-w-[1120px] flex-col gap-2.5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center justify-between gap-2 sm:contents">
          <div className="flex min-w-0 items-center gap-2 sm:order-1 sm:gap-2.5">
            <button
              type="button"
              onClick={onOpenMenu}
              aria-label="Open menu"
              data-testid="menu-button"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
            >
              <MenuIcon className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
              <AppLogo size="sm" />
              <h1 className="truncate text-[15px] font-semibold tracking-tight text-primary sm:text-lg">
                Everywhere Auth
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:order-3 sm:gap-2">
            {onOpenSync && <SyncStatusPill onClick={onOpenSync} />}
            <button
              type="button"
              onClick={() => void toggleTheme()}
              aria-label={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              data-testid="theme-toggle"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border-subtle bg-subtle text-secondary hover:bg-subtle-hover hover:text-primary"
            >
              {resolvedTheme === 'dark' ? (
                <SunIcon className="h-4 w-4" />
              ) : (
                <MoonIcon className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={onOpenAdd}
              data-testid="add-account-button"
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent-hover sm:px-3.5"
            >
              <PlusIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Add Account</span>
              <span className="sm:hidden">Add</span>
            </button>
          </div>
        </div>

        <div className="w-full sm:order-2 sm:max-w-xs sm:flex-1">
          <div className="relative flex items-center">
            <SearchIcon className="pointer-events-none absolute left-3 h-4 w-4 text-muted" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search accounts..."
              aria-label="Search accounts"
              data-testid="search-input"
              className="h-10 w-full rounded-xl border border-border-subtle bg-subtle pl-9 pr-8 text-sm text-primary placeholder:text-muted focus:border-accent"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                aria-label="Clear search"
                className="absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-subtle-hover hover:text-primary"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
