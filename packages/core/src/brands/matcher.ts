import { BRAND_CATALOG, type BrandDefinition } from './catalog.js';
import { pickContrastingForeground } from './contrast.js';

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
