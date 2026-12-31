import { describe, expect, it } from 'vitest';
import {
  BRAND_CATALOG,
  getContrastRatio,
  InvalidAccountError,
  matchBrand,
  pickContrastingForeground,
} from '../src/index.js';

describe('Offline Brand Catalog & Matcher', () => {
  it('contains >= 60 unique brands with valid hex colors and offline SVG paths', () => {
    expect(BRAND_CATALOG.length).toBeGreaterThanOrEqual(60);

    const slugs = new Set<string>();
    for (const brand of BRAND_CATALOG) {
      expect(slugs.has(brand.slug)).toBe(false);
      slugs.add(brand.slug);
      expect(brand.backgroundColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(brand.svgPath.trim().length).toBeGreaterThan(0);
      expect(brand.svgPath.trim()[0]?.toUpperCase()).toBe('M');
    }
  });

  it('passes WCAG AA (>= 4.5:1) contrast ratio for every entry in BRAND_CATALOG', () => {
    for (const brand of BRAND_CATALOG) {
      const ratio = getContrastRatio(brand.backgroundColor, brand.foregroundColor);
      expect(ratio, `Brand ${brand.slug} failed WCAG AA (${ratio})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('matches popular issuers, email domains, and word-boundary keywords', () => {
    expect(matchBrand({ issuer: 'GitHub' })).toMatchObject({ slug: 'github', matched: true });
    expect(matchBrand({ issuer: 'Gmail' })).toMatchObject({ slug: 'gmail', matched: true });
    expect(matchBrand({ issuer: 'Google' })).toMatchObject({ slug: 'google', matched: true });
    expect(matchBrand({ issuer: 'Outlook' })).toMatchObject({ slug: 'outlook', matched: true });
    expect(matchBrand({ issuer: 'Microsoft' })).toMatchObject({ slug: 'microsoft', matched: true });
    expect(matchBrand({ issuer: 'Instagram' })).toMatchObject({ slug: 'instagram', matched: true });
    expect(matchBrand({ issuer: 'Facebook' })).toMatchObject({ slug: 'facebook', matched: true });
    expect(matchBrand({ issuer: 'AWS' })).toMatchObject({ slug: 'aws', matched: true });

    // Email domain matching
    expect(matchBrand({ accountId: 'alice@gmail.com' })).toMatchObject({
      slug: 'gmail',
      matched: true,
    });
    expect(matchBrand({ accountId: 'bob@outlook.com' })).toMatchObject({
      slug: 'outlook',
      matched: true,
    });
    expect(matchBrand({ accountId: 'carol@hotmail.com' })).toMatchObject({
      slug: 'outlook',
      matched: true,
    });

    // Explicit brandSlug priority
    expect(matchBrand({ brandSlug: 'proton', issuer: 'Unknown' })).toMatchObject({
      slug: 'proton',
      matched: true,
    });

    // Word-boundary & specificity protection:
    // "Dropbox" must NOT match "x"; "Project X" must NOT match "x"; "Xbox Live Gold" MUST match "xbox" (not "outlook")
    expect(matchBrand({ displayName: 'Dropbox Backup' })).toMatchObject({
      slug: 'dropbox',
      matched: true,
    });
    expect(matchBrand({ displayName: 'Xbox Live Gold' })).toMatchObject({
      slug: 'xbox',
      matched: true,
    });
    expect(matchBrand({ displayName: 'Project X' })).toMatchObject({
      slug: null,
      matched: false,
    });
    expect(matchBrand({ issuer: 'X' })).toMatchObject({ slug: 'x', matched: true });
    expect(matchBrand({ issuer: 'Insta' })).toMatchObject({ slug: 'instagram', matched: true });
    expect(matchBrand({ issuer: 'My GitHub Enterprise' })).toMatchObject({
      slug: 'github',
      matched: true,
    });
    expect(matchBrand({ issuer: 'Example Corp' })).toMatchObject({
      slug: null,
      matched: false,
    });
  });

  it('provides deterministic WCAG AA monogram fallback including Unicode and empty inputs', () => {
    const first = matchBrand({ issuer: 'Acme Corp', accountId: 'alice@acme.invalid' });
    const second = matchBrand({ issuer: 'Acme Corp', accountId: 'alice@acme.invalid' });

    expect(first).toEqual(second);
    expect(first.matched).toBe(false);
    expect(first.slug).toBeNull();
    expect(first.svgPath).toBeNull();
    expect(first.monogram).toBe('AC');
    expect(getContrastRatio(first.backgroundColor, first.foregroundColor)).toBeGreaterThanOrEqual(
      4.5
    );

    expect(matchBrand({ displayName: 'MyBank' }).monogram).toBe('MY');
    expect(matchBrand({ issuer: 'Über Bank' }).monogram).toBe('ÜB');
    expect(matchBrand({ issuer: '日本語' }).monogram).toBe('日本');
    expect(matchBrand({ issuer: '   ', displayName: '   ' })).toMatchObject({
      slug: null,
      name: 'Account',
      monogram: 'AC',
      matched: false,
    });
    expect(matchBrand({ issuer: '---', accountId: 'no-at-sign' }).monogram).toBe('?');

    // Verify WCAG AA across many deterministic fallback seeds
    for (let i = 0; i < 64; i += 1) {
      const fb = matchBrand({ issuer: `UnmatchedService-${i}` });
      expect(fb.matched).toBe(false);
      expect(getContrastRatio(fb.backgroundColor, fb.foregroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    expect(pickContrastingForeground('#FFFFFF')).toBe('#111827');
    expect(pickContrastingForeground('#000000')).toBe('#FFFFFF');
    expect(() => getContrastRatio('invalid', '#FFFFFF')).toThrow(InvalidAccountError);
  });
});
