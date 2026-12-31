import { InvalidAccountError } from '../errors.js';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

/** Parse a `#RRGGBB` hex color into RGB channels in `[0, 255]`. */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  if (!HEX_COLOR_RE.test(hex)) {
    throw new InvalidAccountError(`Invalid #RRGGBB hex color: ${hex}`);
  }
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Compute W3C WCAG 2.1 relative luminance in `[0, 1]`. */
export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

/** Compute WCAG 2.1 contrast ratio in `[1, 21]` between two `#RRGGBB` colors. */
export function getContrastRatio(hex1: string, hex2: string): number {
  const l1 = getRelativeLuminance(hex1);
  const l2 = getRelativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Pick `#FFFFFF` or `#111827` whichever achieves the higher WCAG contrast ratio. */
export function pickContrastingForeground(backgroundHex: string): '#FFFFFF' | '#111827' {
  const whiteContrast = getContrastRatio(backgroundHex, '#FFFFFF');
  const darkContrast = getContrastRatio(backgroundHex, '#111827');
  return whiteContrast >= darkContrast ? '#FFFFFF' : '#111827';
}
