import { base64ToBytes } from '@everywhere-auth/core';
import jsQR from 'jsqr';

const MAX_IMAGE_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_DATA_URL_CHARS = 24 * 1024 * 1024;
export const MAX_IMAGE_EDGE_PX = 8192;
export const MAX_IMAGE_PIXELS = 25_000_000;
const PRIMARY_DECODE_DIMENSION = 2560;
const FALLBACK_DECODE_DIMENSION = 1280;
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif|bmp));base64,([A-Za-z0-9+/=]+)$/;

export class ActiveTabPermissionError extends Error {
  constructor(
    message = 'Site access is required to scan the current tab (Chrome internal pages cannot be captured). Allow access when prompted, or use Scan QR Image.'
  ) {
    super(message);
    this.name = 'ActiveTabPermissionError';
  }
}

interface BarcodeDetectorLike {
  detect(source: ImageBitmap): Promise<Array<{ rawValue?: string }>>;
}

interface BarcodeDetectorConstructor {
  new (options: { formats: string[] }): BarcodeDetectorLike;
}

export function decodeQrFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number
): string | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return null;
  }
  const result = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  return result?.data ?? null;
}

function drawAndDecode(bitmap: ImageBitmap, width: number, height: number): string | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    let imageData: ImageData | null = null;
    try {
      ctx.drawImage(bitmap, 0, 0, width, height);
      imageData = ctx.getImageData(0, 0, width, height);
      return decodeQrFromRgba(imageData.data, width, height);
    } finally {
      imageData?.data.fill(0);
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  let imageData: ImageData | null = null;
  try {
    ctx.drawImage(bitmap, 0, 0, width, height);
    imageData = ctx.getImageData(0, 0, width, height);
    return decodeQrFromRgba(imageData.data, width, height);
  } finally {
    imageData?.data.fill(0);
    canvas.width = 0;
    canvas.height = 0;
  }
}

function scaleToMaxEdge(
  width: number,
  height: number,
  maxEdgeLimit: number
): { width: number; height: number } {
  const maxEdge = Math.max(width, height);
  if (maxEdge <= maxEdgeLimit) {
    return { width, height };
  }
  const scale = maxEdgeLimit / maxEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export async function decodeQrFromBlob(blob: Blob): Promise<string | null> {
  if (blob.size === 0 || blob.size > MAX_IMAGE_BLOB_BYTES) {
    return null;
  }
  if (typeof createImageBitmap !== 'function') {
    return null;
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return null;
  }

  try {
    // Reject decompression bombs before allocating canvas/ImageData buffers
    if (
      bitmap.width <= 0 ||
      bitmap.height <= 0 ||
      bitmap.width > MAX_IMAGE_EDGE_PX ||
      bitmap.height > MAX_IMAGE_EDGE_PX ||
      bitmap.width * bitmap.height > MAX_IMAGE_PIXELS
    ) {
      throw new Error('Selected image dimensions are too large to scan safely.');
    }

    const DetectorCtor = (globalThis as { BarcodeDetector?: BarcodeDetectorConstructor })
      .BarcodeDetector;
    if (typeof DetectorCtor === 'function') {
      try {
        const detector = new DetectorCtor({ formats: ['qr_code'] });
        const results = await detector.detect(bitmap);
        const value = results.find((r) => typeof r.rawValue === 'string' && r.rawValue.length > 0);
        if (value?.rawValue) {
          return value.rawValue;
        }
      } catch {
        // Fall through to offline jsQR decoder
      }
    }

    const primary = scaleToMaxEdge(bitmap.width, bitmap.height, PRIMARY_DECODE_DIMENSION);
    const firstPass = drawAndDecode(bitmap, primary.width, primary.height);
    if (firstPass !== null) {
      return firstPass;
    }

    if (Math.max(primary.width, primary.height) > FALLBACK_DECODE_DIMENSION) {
      const fallback = scaleToMaxEdge(bitmap.width, bitmap.height, FALLBACK_DECODE_DIMENSION);
      return drawAndDecode(bitmap, fallback.width, fallback.height);
    }

    return null;
  } finally {
    bitmap.close();
  }
}

/**
 * Converts a `data:image/...;base64,...` URL into a Blob strictly offline
 * using `base64ToBytes` from `@everywhere-auth/core` (never `fetch()`).
 */
export async function decodeQrFromDataUrl(dataUrl: string): Promise<string | null> {
  const trimmed = dataUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DATA_URL_CHARS) {
    return null;
  }
  const match = DATA_URL_RE.exec(trimmed);
  if (!match) {
    return null;
  }
  const mimeType = match[1] || 'image/png';
  const base64Payload = match[2] || '';
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(base64Payload);
  } catch {
    return null;
  }
  const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
  try {
    return await decodeQrFromBlob(blob);
  } finally {
    bytes.fill(0);
  }
}
