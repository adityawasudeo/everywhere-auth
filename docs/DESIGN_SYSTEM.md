# Everywhere Auth — Visual Design System (Light & Dark Mode)

**Status:** Authoritative v1.0 (Milestone M2+)  
**References:** [`docs/PRD.md`](./PRD.md) · [`docs/TECHNICAL_SCOPE.md`](./TECHNICAL_SCOPE.md) · [`docs/milestones/M2-shared-ui-web-harness.md`](./milestones/M2-shared-ui-web-harness.md)

---

## 1. Visual Philosophy & Non-Negotiable Constraints

Everywhere Auth is a **calm, high-trust security utility** shared across desktop (Electron) and mobile (Capacitor) from a single React + Tailwind CSS v4 codebase (`packages/ui`).

1. **Offline-First Typography (NFR 1):** Zero external font CDNs (`Google Fonts`, etc.). Use crisp OS-native system UI and monospace font stacks so the app renders instantaneously with zero network traffic.
2. **Instant Visual Recognition:** Account tiles adopt each service's curated brand background color and vector SVG icon from `@everywhere-auth/core`'s offline catalog (`matchBrand()`), creating effortless visual scanning without relying on external image fetches.
3. **Strict WCAG AA Accessibility (`>= 4.5:1` text, `>= 3:1` UI/graphics):** Every Light Mode token pair, Dark Mode token pair, and brand tile (`backgroundColor` + `foregroundColor`) is verified to pass `>= 4.5:1` contrast (enforced automatically by `@axe-core/playwright` in CI).
4. **Cross-Theme Parity:** Both **Light Mode** and **Dark Mode** are first-class themes driven entirely by semantic CSS custom properties (`--ewa-*`) toggled via `<html data-theme="light" | "dark">`, supporting `system` (default), `light`, and `dark` user preferences.

---

## 2. High-Fidelity Visual Reference Mocks

Implementers **must** inspect these visual mocks before implementing `packages/ui` components so layout hierarchy, density, typography, and Light/Dark balance stay consistent across screens:

| Screen Group | Visual Mock File |
| :--- | :--- |
| **Desktop Account Grid (Light & Dark)** | [`docs/design/mocks/01-desktop-grid-light-dark.png`](./design/mocks/01-desktop-grid-light-dark.png) |
| **Code Detail Modal & Manual Add Live Preview** | [`docs/design/mocks/02-code-detail-and-add-flow.png`](./design/mocks/02-code-detail-and-add-flow.png) |
| **Mobile Grid, QR Scanner & Code Sheet** | [`docs/design/mocks/03-mobile-grid-and-qr-scanner.png`](./design/mocks/03-mobile-grid-and-qr-scanner.png) |
| **Hamburger Menu, Import Conflicts & Double-Confirm Delete** | [`docs/design/mocks/04-menu-import-conflicts-delete.png`](./design/mocks/04-menu-import-conflicts-delete.png) |
| **Code Detail Modal — Inline Display Name Rename** | [`docs/design/mocks/05-code-detail-inline-rename.png`](./design/mocks/05-code-detail-inline-rename.png) |

---

## 3. Semantic Color System (Light & Dark Mode)

All UI surfaces, text, borders, and status colors MUST reference these semantic CSS variables (defined in `apps/client/src/styles.css` and `packages/ui/src/styles/theme.css`). **Never hardcode light-only or dark-only Tailwind palette utilities** (like `bg-slate-950` or `text-slate-900`) directly on chrome/surfaces when a semantic token exists.

### 3.1 Token Reference Table

| Semantic Token | Light Mode (`data-theme="light"`) | Dark Mode (`data-theme="dark"`) | Usage & WCAG AA Notes |
| :--- | :--- | :--- | :--- |
| `--ewa-bg-canvas` | `#F8FAFC` | `#0B0F17` | Page/app root background behind grid |
| `--ewa-bg-surface` | `#FFFFFF` | `#131A26` | Header bar, modals, drawer, cards, lock screen card |
| `--ewa-bg-surface-subtle` | `#F1F5F9` | `#1C2536` | Search input, form fields, OTP well, secondary icon buttons, conflict items |
| `--ewa-bg-surface-hover` | `#E2E8F0` | `#263248` | Hover fill for subtle/ghost interactive buttons |
| `--ewa-bg-overlay` | `rgba(15, 23, 42, 0.50)` | `rgba(2, 6, 23, 0.72)` | Backdrop scrim behind modals and slide-over drawer |
| `--ewa-border-subtle` | `#E2E8F0` | `#222E42` | Header hairline, card borders, list dividers |
| `--ewa-border-strong` | `#CBD5E1` | `#334155` | Form input borders, secondary button borders, segmented control tracks |
| `--ewa-tile-ring` | `rgba(15, 23, 42, 0.10)` | `rgba(255, 255, 255, 0.16)` | 1px ring around brand-colored tiles so both light (`#FFFC00`) and dark (`#000000`) brand tiles keep crisp separation |
| `--ewa-text-primary` | `#0F172A` | `#F8FAFC` | Primary headings, OTP digits, body copy (`> 16:1` on surface) |
| `--ewa-text-secondary` | `#475569` | `#CBD5E1` | Subtitles, form labels, secondary copy (`> 7.2:1` Light, `> 10.2:1` Dark) |
| `--ewa-text-muted` | `#64748B` | `#94A3B8` | Helper text, placeholders, metadata (`>= 4.55:1` Light, `>= 5.8:1` Dark) |
| `--ewa-accent-primary` | `#2563EB` | `#2563EB` | Primary CTA buttons, active toggles, default countdown bar (`5.17:1` with `#FFFFFF`) |
| `--ewa-accent-hover` | `#1D4ED8` | `#1D4ED8` | Primary CTA hover (`6.70:1` with `#FFFFFF`) |
| `--ewa-accent-fg` | `#FFFFFF` | `#FFFFFF` | Text/icons on `--ewa-accent-primary` |
| `--ewa-accent-subtle` | `#EFF6FF` | `rgba(59, 130, 246, 0.16)` | Selected badge/pill background, focus highlights |
| `--ewa-accent-text` | `#1D4ED8` | `#93C5FD` | Text links & accent badges (`6.13:1` Light, `9.4:1` Dark) |
| `--ewa-danger-primary` | `#DC2626` | `#DC2626` | Destructive confirm buttons, countdown critical bar (`<= 5s`) (`4.83:1` with `#FFFFFF`) |
| `--ewa-danger-hover` | `#B91C1C` | `#B91C1C` | Destructive button hover (`6.47:1` with `#FFFFFF`) |
| `--ewa-danger-fg` | `#FFFFFF` | `#FFFFFF` | Text/icons on `--ewa-danger-primary` |
| `--ewa-danger-subtle` | `#FEF2F2` | `rgba(220, 38, 38, 0.16)` | Delete warning callout & error alert backgrounds |
| `--ewa-danger-border` | `#FECACA` | `rgba(248, 113, 113, 0.35)` | Error/warning callout borders |
| `--ewa-danger-text` | `#B91C1C` | `#FCA5A5` | Error text & delete warnings (`5.84:1` Light, `8.9:1` Dark) |
| `--ewa-warning-primary` | `#D97706` | `#F59E0B` | Countdown warning bar (`6–10s`), medium passphrase meter |
| `--ewa-warning-subtle` | `#FFFBEB` | `rgba(245, 158, 11, 0.16)` | Conflict badges, weak secret advisory banner |
| `--ewa-warning-text` | `#B45309` | `#FCD34D` | Warning label text (`4.82:1` Light, `11.4:1` Dark) |
| `--ewa-success-primary` | `#15803D` | `#15803D` | Strong passphrase bar, success badges (`5.13:1` with `#FFFFFF`) |
| `--ewa-success-subtle` | `#F0FDF4` | `rgba(34, 197, 94, 0.16)` | "Copied!" toast / confirmation pill background |
| `--ewa-success-text` | `#15803D` | `#86EFAC` | Success text (`4.91:1` Light, `11.3:1` Dark) |
| `--ewa-focus-ring` | `#2563EB` | `#60A5FA` | Visible `2px` keyboard `:focus-visible` outline (`offset: 2px`) |
| `--ewa-shadow-card` | `0 1px 2px rgba(15,23,42,0.06), 0 1px 3px rgba(15,23,42,0.04)` | `0 1px 2px rgba(0,0,0,0.35)` | Rest-state card elevation |
| `--ewa-shadow-card-hover` | `0 10px 24px -6px rgba(15,23,42,0.14)` | `0 10px 24px -4px rgba(0,0,0,0.55)` | Hover-state tile elevation |
| `--ewa-shadow-modal` | `0 24px 48px -12px rgba(15,23,42,0.22)` | `0 24px 64px -12px rgba(0,0,0,0.72)` | Modal & drawer elevation |

### 3.2 Tailwind CSS v4 `@theme` Mapping

Map the semantic variables cleanly in CSS so components can use ergonomic Tailwind classes (`bg-canvas`, `bg-surface`, `bg-subtle`, `text-primary`, `text-secondary`, `text-muted`, `border-subtle`, `border-strong`, `bg-accent`, `bg-danger`, etc.):

```css
@theme inline {
  --color-canvas: var(--ewa-bg-canvas);
  --color-surface: var(--ewa-bg-surface);
  --color-subtle: var(--ewa-bg-surface-subtle);
  --color-subtle-hover: var(--ewa-bg-surface-hover);
  --color-overlay: var(--ewa-bg-overlay);
  --color-border-subtle: var(--ewa-border-subtle);
  --color-border-strong: var(--ewa-border-strong);
  --color-primary: var(--ewa-text-primary);
  --color-secondary: var(--ewa-text-secondary);
  --color-muted: var(--ewa-text-muted);
  --color-accent: var(--ewa-accent-primary);
  --color-accent-hover: var(--ewa-accent-hover);
  --color-accent-fg: var(--ewa-accent-fg);
  --color-accent-subtle: var(--ewa-accent-subtle);
  --color-accent-text: var(--ewa-accent-text);
  --color-danger: var(--ewa-danger-primary);
  --color-danger-hover: var(--ewa-danger-hover);
  --color-danger-fg: var(--ewa-danger-fg);
  --color-danger-subtle: var(--ewa-danger-subtle);
  --color-danger-border: var(--ewa-danger-border);
  --color-danger-text: var(--ewa-danger-text);
  --color-warning: var(--ewa-warning-primary);
  --color-warning-subtle: var(--ewa-warning-subtle);
  --color-warning-text: var(--ewa-warning-text);
  --color-success: var(--ewa-success-primary);
  --color-success-subtle: var(--ewa-success-subtle);
  --color-success-text: var(--ewa-success-text);
  --color-focus: var(--ewa-focus-ring);
}
```

### 3.3 Theme Resolution & Persistence

- Supported preference values: `'system' | 'light' | 'dark'` (default `'system'`).
- Resolve `'system'` via `window.matchMedia('(prefers-color-scheme: dark)')` (guarded safely in `packages/ui` via a `ThemeContext` listening for `change` events; fallback to `'dark'` if `matchMedia` is unavailable in jsdom).
- Apply resolved theme to `document.documentElement.dataset.theme = resolvedTheme` and set `document.documentElement.style.colorScheme = resolvedTheme` so native scrollbars and form controls match.
- Persist preference via `platform.secureStorage.setSecret('ewa_theme_pref_v1', pref)` (non-secret UI setting stored via existing `PlatformAdapter` contract without needing `localStorage`, keeping `packages/ui` 100% platform-adapter-driven and deterministic in tests!).

---

## 4. Typography, Spacing, Radii & Motion

### 4.1 Font Stacks (100% Local / Offline)

- **UI Sans:** `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`
- **OTP Monospace:** `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`
- **Tabular Numerals (Mandatory on OTP & Countdown):** Always apply `font-variant-numeric: tabular-nums` (`tabular-nums` utility) on OTP codes and remaining-seconds readouts so digits never jitter horizontally as values tick down.

### 4.2 Type Scale

| Role | Size / Line-Height | Weight | Tracking | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **OTP Code (Detail Modal)** | `2.5rem` (`40px`) / `1.1` | `700` | `0.12em` | Monospace, `tabular-nums`, formatted (`123 456`) |
| **OTP Code (Live Preview)** | `1.875rem` (`30px`) / `1.15` | `700` | `0.10em` | Monospace, `tabular-nums` |
| **App Title / Modal Heading** | `1.125rem–1.25rem` (`18–20px`) / `1.3` | `600` | `-0.01em` | `text-primary` |
| **Tile Display Name** | `0.9375rem` (`15px`) / `1.3` | `600` | `-0.005em` | Single-line `truncate`, **100% foreground opacity** |
| **Tile Account ID** | `0.75rem` (`12px`) / `1.35` | `400` | `0` | Single-line `truncate`, **100% foreground opacity** (preserves `>= 4.5:1` WCAG AA on all 76 brands!) |
| **Body / Input / Button** | `0.875rem` (`14px`) / `1.45` | `400–500` | `0` | Minimum `44px` tap target height on touch/mobile |
| **Caption / Helper / Badge** | `0.75rem` (`12px`) / `1.4` | `500` | `0.01em` | `text-secondary` or `text-muted` |

### 4.3 Layout Grid, Radii & Spacing

- **Container Max Width:** `1120px` centered (`mx-auto px-4 sm:px-6 lg:px-8`).
- **Top Header Height:** `60px` (`h-15` / `min-h-[60px]`), sticky top, `bg-surface border-b border-border-subtle`.
- **Responsive Account Grid (`AccountGrid`):**
  - Compact Mobile (`< 640px`): `grid-cols-2 gap-3`
  - Tablet (`640px–1023px`): `sm:grid-cols-3 sm:gap-4`
  - Desktop (`>= 1024px`): `lg:grid-cols-4 lg:gap-4`
- **Corner Radii:**
  - Account Tiles: `16px` (`rounded-2xl`)
  - Modals / Cards: `20px` (`rounded-[20px]`) on desktop; bottom-sheet `rounded-t-3xl sm:rounded-[20px]` on mobile
  - Inputs / Buttons / Conflict Rows: `10px–12px` (`rounded-xl`)
  - Pills / Badges / Countdown Track: `9999px` (`rounded-full`)
- **Motion & Reduced Motion:**
  - Subtle hover lift on tiles (`transition-transform duration-150 hover:-translate-y-0.5`), modal fade+scale (`150ms ease-out`).
  - Honor `@media (prefers-reduced-motion: reduce)` by disabling transforms/transitions automatically.

---

## 5. Component Visual Specifications & ASCII Wireframes

### 5.1 App Shell & Account Grid

```text
+-----------------------------------------------------------------------------+
| [☰]  [Shield] Everywhere Auth     [🔍 Search accounts...   ]  [☀/☾] [+ Add] |
+-----------------------------------------------------------------------------+
|                                                                             |
|  +------------------+ +------------------+ +------------------+ +---------+ |
|  |   (  Gmail M  )  | |  (  Octocat   )  | |  (  Outlook O )  | | (Insta) | |
|  |  Gmail Personal  | |   GitHub Work    | |   Outlook Mail   | |  Insta  | |
|  | alice@gmail.com  | |    alice-dev     | | alice@outlook... | | @alice  | |
|  +------------------+ +------------------+ +------------------+ +---------+ |
|   bg: #C5221F          bg: #181717          bg: #0078D4          bg: #C13584|
|   fg: #FFFFFF          fg: #FFFFFF          fg: #FFFFFF          fg: #FFFFFF|
|   ring: --ewa-tile-ring                                                     |
+-----------------------------------------------------------------------------+
```

- **Tile Anatomy (`AccountTile`):**
  - Whole tile is a single semantic `<button type="button">` (`min-h-[144px] sm:min-h-[156px]`, `p-4`, flex column centered, `text-center`).
  - Top: `48×48px` circular icon container (`rgba(255,255,255,0.16)` when `fg === '#FFFFFF'`, `rgba(17,24,39,0.10)` when `fg === '#111827'`) containing `28×28px` `<svg viewBox="0 0 24 24">` filled with `currentColor` (or 1–2 char bold monogram if unmatched).
  - Middle (`mt-3`): `displayName` (`15px` semibold, `w-full truncate`).
  - Bottom (`mt-0.5`): `accountId` (`12px` regular, `w-full truncate`, rendered whenever non-empty).
  - **Contrast Rule:** Do **not** apply opacity reduction to `displayName` or `accountId` text inside brand tiles; keep `color: resolved.foregroundColor` at `opacity: 1` so every brand passes WCAG AA `>= 4.5:1`.

### 5.2 Code Detail Modal (`CodeDetailModal`) — Default & Inline Rename States

**Default State (with Pen Icon next to Display Name):**

```text
+--------------------------------------------------+
| [Brand Badge]  GitHub Work  [✎]              [×] |
|                alice@acme.io  ·  TOTP 30s        |
+--------------------------------------------------+
|                                                  |
|   +------------------------------------------+   |
|   |               482 910                    |   |
|   +------------------------------------------+   |
|   [████████████████░░░░░░░░░░]  18s remaining    |
|                                                  |
|   [            📋  Copy Code                 ]   |
|          ✓ Copied · auto-clears in 30s           |
|                                                  |
|   (HOTP only: [ ↻ Generate Next Code ])          |
|                                     [ 🗑 Delete ] |
+--------------------------------------------------+
```

**Inline Editing State (after clicking `[✎]` — ONLY Display Name is editable; OTP stays live below):**

```text
+--------------------------------------------------+
| [Brand Badge]  [ GitHub Personal| ] [✓] [×]  [×] |
|                alice@acme.io  ·  TOTP 30s        |
+--------------------------------------------------+
|                                                  |
|   +------------------------------------------+   |
|   |               482 910                    |   |
|   +------------------------------------------+   |
|   [████████████████░░░░░░░░░░]  18s remaining    |
|                                                  |
|   [            📋  Copy Code                 ]   |
|                                                  |
|   (HOTP only: [ ↻ Generate Next Code ])          |
|                                     [ 🗑 Delete ] |
+--------------------------------------------------+
```

- Clicking the pen icon (`[✎]`) next to the Display Name replaces **only** the Display Name heading in-place with an auto-focused inline `<input>` + compact `[✓]` Save and `[×]` Cancel buttons on the same row.
- `issuer` and `accountId` remain static/read-only, and the live OTP code + countdown bar stay visible and running underneath.
- Pressing `Enter` saves (`displayName.trim() || issuer.trim() || accountId.trim() || 'Account'`); pressing `Escape` cancels the inline edit without closing the modal.

- **Countdown Bar Color Thresholds (`CountdownBar`):**
  - `remainingSeconds > 10`: `--ewa-accent-primary` (`#2563EB`)
  - `6 <= remainingSeconds <= 10`: `--ewa-warning-primary` (`#D97706` Light / `#F59E0B` Dark)
  - `remainingSeconds <= 5`: `--ewa-danger-primary` (`#DC2626`) + `data-urgency="critical"`
  - Accessible attributes: `role="progressbar"`, `aria-valuemin={0}`, `aria-valuemax={period}`, `aria-valuenow={remainingSeconds}`, `aria-label="Time remaining until code refreshes"`.

### 5.3 Platform-Adaptive Add Account Flow (`AddAccountFlow`)

- **Mobile (`capabilities.hasLiveQrScanner === true`):** Opens directly in `QrScannerView` with viewfinder reticle, scan CTA / live scanner trigger, permission-denied fallback notice, and prominent bottom **"Enter key manually"** button switching to `ManualEntryForm`.
- **Desktop (`capabilities.hasLiveQrScanner === false`):** Opens directly in `ManualEntryForm` (zero extra click, per PRD Journey 1 step 2).
- **Live Code Preview Card (inside `ManualEntryForm`):** Appears automatically as soon as `secret` passes `normalizeBase32()` (and shows a non-blocking amber warning if `isWeakSecretLength(secret)` is `true`). Displays live formatted OTP + `CountdownBar` + matched brand badge preview before clicking **Add Account**.

### 5.4 Hamburger Menu, Export, Import + Conflicts, & Double-Confirm Delete

- **Hamburger Drawer (`HamburgerMenu`):** Slide-over sheet from the left (`w-72 max-w-[85vw]`), focus-trapped, closes on `Escape` or backdrop click. Contains:
  1. **Export Credentials** (`.ewa`)
  2. **Import Accounts** (`.ewa`)
  3. **Delete Accounts**
  4. **Security & App Lock**
  5. **Appearance** segmented control: `System` | `Light` | `Dark`
- **Import Conflict Dialog (`ConflictDialog`):** Displays every conflict from `ImportAnalysis` with reason pill (`Duplicate secret` / `Same account` / `Same ID`), per-item 3-way segmented action (`Keep Both` / `Overwrite` / `Skip`), live preview of suffixed name (`Will be added as "GitHub (2)"`) when `Keep Both` is selected, and "Apply to all" quick buttons.
- **Double-Confirmation Delete (`DeleteFlow`):**
  - **Step 0 (from Hamburger Menu):** Account list picker to choose which account to delete.
  - **Step 1:** First confirmation modal (`Delete "<Display Name>" (<Account ID>)?`) with **Cancel** / **Continue**.
  - **Step 2:** Second high-visibility red warning modal explaining permanent secret loss + explicit confirmation checkbox (*"I understand I could lose access to this account"*) that enables the destructive **"Permanently Delete"** button. Canceling at Step 1 or Step 2 leaves the vault completely untouched.

### 5.5 Keyboard, Focus & Screen-Reader Contract

- Every modal and drawer uses `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, traps keyboard `Tab`/`Shift+Tab` inside the dialog, restores focus to the trigger element on close, and closes on `Escape`.
- All interactive elements have a visible `:focus-visible` ring (`2px solid var(--ewa-focus-ring)`, `outline-offset: 2px`).
- Live copy notifications and OTP rollover screen-reader updates use polite `aria-live="polite"` status regions without spamming every second.
