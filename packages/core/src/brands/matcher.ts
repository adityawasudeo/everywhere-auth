import type { AccountRecord } from '../vault/schema.js';
import { BRAND_CATALOG, type BrandDefinition } from './catalog.js';
import { pickContrastingForeground } from './contrast.js';
import { normalizeHostname } from './hostname.js';

export { normalizeHostname };

export interface BrandMatchInput {
  brandSlug?: string;
  issuer?: string;
  accountId?: string;
  displayName?: string;
}

export interface ResolvedBrand {
  slug: string | null;
  name: string;
  backgroundColor: string;
  foregroundColor: '#FFFFFF' | '#111827';
  svgPath: string | null;
  monogram: string;
  matched: boolean;
}

// Curated fallback palette; all colors achieve >= 4.5:1 contrast with white or #111827.
const FALLBACK_PALETTE = [
  '#1D4ED8',
  '#0F766E',
  '#6D28D9',
  '#B91C1C',
  '#0369A1',
  '#4338CA',
  '#047857',
  '#A21CAF',
  '#B45309',
  '#1E293B',
  '#0E7490',
  '#BE185D',
  '#3F6212',
  '#7C2D12',
  '#3730A3',
  '#334155',
] as const;

const SLUG_MAP = new Map<string, BrandDefinition>();
for (const brand of BRAND_CATALOG) {
  SLUG_MAP.set(brand.slug.toLowerCase(), brand);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface CompiledKeywordRule {
  brand: BrandDefinition;
  keywordLength: number;
  pattern: RegExp;
}

// Precompile whole-word keyword regexes sorted longest-first so specific terms win
// (e.g., "xbox live" beats "live", "amazon web services" beats "amazon"), while short/ambiguous
// aliases like "x" or "live" remain restricted to exact issuer matching.
const COMPILED_KEYWORD_RULES: readonly CompiledKeywordRule[] = (() => {
  const rules: CompiledKeywordRule[] = [];
  for (const brand of BRAND_CATALOG) {
    const seen = new Set<string>();
    for (const rawKeyword of brand.keywords) {
      const keyword = rawKeyword.trim().toLowerCase();
      if (keyword.length < 2 || seen.has(keyword)) {
        continue;
      }
      seen.add(keyword);
      rules.push({
        brand,
        keywordLength: keyword.length,
        pattern: new RegExp(`(^|[^a-z0-9])${escapeRegExp(keyword)}($|[^a-z0-9])`, 'i'),
      });
    }
  }
  rules.sort((a, b) => b.keywordLength - a.keywordLength);
  return rules;
})();

function fnv1aHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function computeMonogram(label: string): string {
  const cleaned = label.trim().replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    const c1 = Array.from(words[0]!)[0] ?? '';
    const c2 = Array.from(words[1]!)[0] ?? '';
    return `${c1}${c2}`.toUpperCase();
  }
  if (words.length === 1) {
    return Array.from(words[0]!).slice(0, 2).join('').toUpperCase();
  }
  return '?';
}

function toResolvedBrand(brand: BrandDefinition): ResolvedBrand {
  return {
    slug: brand.slug,
    name: brand.name,
    backgroundColor: brand.backgroundColor,
    foregroundColor: brand.foregroundColor,
    svgPath: brand.svgPath,
    monogram: computeMonogram(brand.name),
    matched: true,
  };
}

function extractDomain(accountId?: string): string | null {
  if (!accountId) {
    return null;
  }
  const atIndex = accountId.lastIndexOf('@');
  if (atIndex === -1 || atIndex === accountId.length - 1) {
    return null;
  }
  return accountId
    .slice(atIndex + 1)
    .trim()
    .toLowerCase();
}

function matchByExactAlias(text: string): BrandDefinition | undefined {
  const normalized = text.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  const bySlug = SLUG_MAP.get(normalized);
  if (bySlug) {
    return bySlug;
  }
  return BRAND_CATALOG.find((brand) =>
    brand.aliases.some((alias) => alias.toLowerCase() === normalized)
  );
}

function matchByKeyword(text: string): BrandDefinition | undefined {
  const normalized = text.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  for (const rule of COMPILED_KEYWORD_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.brand;
    }
  }
  return undefined;
}

/** Resolve an account's brand icon & color from the offline catalog, or deterministic fallback. */
export function matchBrand(input: BrandMatchInput): ResolvedBrand {
  if (input.brandSlug) {
    const bySlug = SLUG_MAP.get(input.brandSlug.trim().toLowerCase());
    if (bySlug) {
      return toResolvedBrand(bySlug);
    }
  }

  if (input.issuer) {
    const byIssuer = matchByExactAlias(input.issuer);
    if (byIssuer) {
      return toResolvedBrand(byIssuer);
    }
  }

  const domain = extractDomain(input.accountId);
  if (domain) {
    const byDomain = BRAND_CATALOG.find((brand) =>
      brand.domains.some((d) => d.toLowerCase() === domain)
    );
    if (byDomain) {
      return toResolvedBrand(byDomain);
    }
  }

  if (input.issuer) {
    const byIssuerKeyword = matchByKeyword(input.issuer);
    if (byIssuerKeyword) {
      return toResolvedBrand(byIssuerKeyword);
    }
  }

  if (input.displayName) {
    const byDisplayKeyword = matchByKeyword(input.displayName);
    if (byDisplayKeyword) {
      return toResolvedBrand(byDisplayKeyword);
    }
  }

  const rawLabel =
    input.issuer?.trim() || input.displayName?.trim() || input.accountId?.trim() || 'Account';
  const seed = rawLabel.toLowerCase();
  const paletteIdx = fnv1aHash(seed) % FALLBACK_PALETTE.length;
  const backgroundColor = FALLBACK_PALETTE[paletteIdx]!;

  return {
    slug: null,
    name: rawLabel,
    backgroundColor,
    foregroundColor: pickContrastingForeground(backgroundColor),
    svgPath: null,
    monogram: computeMonogram(rawLabel),
    matched: false,
  };
}

const TWO_PART_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'co.jp',
  'co.in',
  'com.br',
  'com.sg',
  'co.nz',
  'com.mx',
]);

// Secondary authentic login/regional domains for catalog brands that authenticate on parent domains
const RELATED_BRAND_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  gmail: ['google.com'],
  outlook: ['microsoft.com', 'microsoftonline.com', 'office.com'],
  aws: ['amazonaws.com', 'awsapps.com'],
  amazon: ['amazon.de', 'amazon.fr', 'amazon.ca', 'amazon.co.jp', 'amazon.in', 'amazon.com.au'],
};

const GENERIC_EMAIL_PROVIDER_SLUGS = new Map<string, ReadonlySet<string>>([
  ['gmail.com', new Set(['google', 'gmail'])],
  ['googlemail.com', new Set(['google', 'gmail'])],
  ['outlook.com', new Set(['microsoft', 'outlook'])],
  ['hotmail.com', new Set(['microsoft', 'outlook'])],
  ['live.com', new Set(['microsoft', 'outlook'])],
  ['yahoo.com', new Set(['yahoo'])],
  ['icloud.com', new Set(['apple'])],
  ['proton.me', new Set(['proton'])],
  ['protonmail.com', new Set(['proton'])],
]);

function hostnameMatchesDomain(hostname: string, domain: string): boolean {
  const normalizedDomain = domain.toLowerCase().replace(/\.+$/, '');
  return hostname === normalizedDomain || hostname.endsWith(`.${normalizedDomain}`);
}

function extractPrimaryLabel(hostname: string): string | null {
  const parts = hostname.split('.').filter(Boolean);
  if (parts.length < 2) {
    return null;
  }
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (TWO_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
    if (parts.length < 3) {
      return null;
    }
    const label = parts[parts.length - 3];
    return label && label.length >= 3 ? label : null;
  }
  const label = parts[parts.length - 2];
  if (!label || label.length < 3) {
    return null;
  }
  return label;
}

/**
 * Returns the set of active account IDs matching the given browser hostname.
 * Pure, deterministic, and strictly offline.
 */
export function matchAccountsForHostname(
  accounts: readonly AccountRecord[],
  hostname: string | null | undefined
): Set<string> {
  const matchedIds = new Set<string>();
  const normalizedHost = normalizeHostname(hostname);
  if (!normalizedHost) {
    return matchedIds;
  }

  const primaryLabel = extractPrimaryLabel(normalizedHost);
  const primaryLabelPattern =
    primaryLabel !== null
      ? new RegExp(`(^|[^a-z0-9])${escapeRegExp(primaryLabel)}($|[^a-z0-9])`, 'i')
      : null;

  for (const account of accounts) {
    if (account.deletedAt !== null) {
      continue;
    }

    const resolvedBrand = matchBrand({
      brandSlug: account.brandSlug,
      issuer: account.issuer,
      accountId: account.accountId,
      displayName: account.displayName,
    });

    // Rule 1: Catalog Domain (including authentic related login/regional domains)
    if (resolvedBrand.slug !== null) {
      const slugLower = resolvedBrand.slug.toLowerCase();
      const brandDef = SLUG_MAP.get(slugLower);
      const relatedDomains = RELATED_BRAND_DOMAINS[slugLower];
      if (
        brandDef?.domains.some((d) => hostnameMatchesDomain(normalizedHost, d)) ||
        relatedDomains?.some((d) => hostnameMatchesDomain(normalizedHost, d))
      ) {
        matchedIds.add(account.id);
        continue;
      }
    }

    // Rule 2: Account Email Domain
    const emailDomain = extractDomain(account.accountId);
    if (emailDomain && hostnameMatchesDomain(normalizedHost, emailDomain)) {
      const genericProviderSlugs = GENERIC_EMAIL_PROVIDER_SLUGS.get(emailDomain);
      if (
        genericProviderSlugs === undefined ||
        (resolvedBrand.slug !== null && genericProviderSlugs.has(resolvedBrand.slug))
      ) {
        matchedIds.add(account.id);
        continue;
      }
    }

    // Rule 3: Primary Label vs. Issuer / DisplayName
    // Gated on unknown/custom brands (`slug === null`) so known catalog brands
    // never match lookalike phishing TLDs (e.g. `github.xyz` or `paypal.shop`).
    if (
      resolvedBrand.slug === null &&
      primaryLabelPattern !== null &&
      (primaryLabelPattern.test(account.issuer) || primaryLabelPattern.test(account.displayName))
    ) {
      matchedIds.add(account.id);
    }
  }

  return matchedIds;
}

export interface RankedAccountMatch {
  account: AccountRecord;
  exactMatch: boolean;
}

const GENERIC_EMAIL_LOCAL_PARTS = new Set(['admin', 'root', 'user', 'info', 'test', 'support']);

/**
 * Matches active accounts for a hostname (enforcing all anti-phishing rules) and ranks
 * exact account-hint matches (email, username, AWS account ID/alias) first.
 */
export function rankAccountsForPage(
  accounts: readonly AccountRecord[],
  hostname: string | null | undefined,
  hints?: readonly string[]
): RankedAccountMatch[] {
  const matchedIds = matchAccountsForHostname(accounts, hostname);
  if (matchedIds.size === 0) {
    return [];
  }

  const normalizedHints: string[] = [];
  if (hints && hints.length > 0) {
    const seen = new Set<string>();
    for (const raw of hints) {
      if (normalizedHints.length >= 20) {
        break;
      }
      const cleaned = raw.trim().toLowerCase();
      if (cleaned.length < 3 || cleaned.length > 128 || seen.has(cleaned)) {
        continue;
      }
      seen.add(cleaned);
      normalizedHints.push(cleaned);
    }
  }

  const ranked: RankedAccountMatch[] = [];
  for (const account of accounts) {
    if (!matchedIds.has(account.id)) {
      continue;
    }

    const acctId = account.accountId.trim().toLowerCase();
    const dispName = account.displayName.trim().toLowerCase();
    const atIdx = acctId.indexOf('@');
    const emailLocal = atIdx > 0 ? acctId.slice(0, atIdx) : null;

    let exactMatch = false;
    for (const hint of normalizedHints) {
      if (acctId.length >= 3 && hint === acctId) {
        exactMatch = true;
        break;
      }
      if (
        emailLocal !== null &&
        emailLocal.length >= 4 &&
        !GENERIC_EMAIL_LOCAL_PARTS.has(emailLocal) &&
        hint === emailLocal
      ) {
        exactMatch = true;
        break;
      }
      if (hint.length >= 4 && dispName.includes(hint)) {
        exactMatch = true;
        break;
      }
      if (acctId.length >= 4 && hint.includes(acctId)) {
        exactMatch = true;
        break;
      }
    }

    ranked.push({ account, exactMatch });
  }

  ranked.sort((a, b) => {
    if (a.exactMatch !== b.exactMatch) {
      return a.exactMatch ? -1 : 1;
    }
    const nameCmp = a.account.displayName.localeCompare(b.account.displayName);
    if (nameCmp !== 0) {
      return nameCmp;
    }
    return a.account.id.localeCompare(b.account.id);
  });

  return ranked;
}
