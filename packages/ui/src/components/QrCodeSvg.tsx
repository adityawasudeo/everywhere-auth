import { useMemo } from 'react';
import { encode } from 'uqr';

export interface QrCodeSvgProps {
  value: string;
  label: string;
  size?: number;
  ecc?: 'L' | 'M' | 'Q' | 'H';
  testId?: string;
  frameIndex?: number;
  frameTotal?: number;
}

/**
 * Offline, zero-dependency QR code SVG renderer backed by `uqr`.
 * Always renders pure black modules on a white 4-module quiet zone for
 * reliable scanning in both Light and Dark themes.
 */
export function QrCodeSvg({
  value,
  label,
  size,
  ecc,
  testId,
  frameIndex,
  frameTotal,
}: QrCodeSvgProps) {
  const resolvedEcc = ecc ?? (value.length > 350 ? 'L' : 'M');

  const { dimension, pathData } = useMemo(() => {
    const result = encode(value, { ecc: resolvedEcc, border: 4 });
    const dim = result.size;
    const segments: string[] = [];

    for (let y = 0; y < dim; y += 1) {
      const row = result.data[y];
      if (!row) continue;
      for (let x = 0; x < dim; x += 1) {
        if (row[x]) {
          segments.push(`M${x} ${y}h1v1h-1z`);
        }
      }
    }

    return {
      dimension: dim,
      pathData: segments.join(''),
    };
  }, [value, resolvedEcc]);

  const resolvedSize = size ?? 232;

  return (
    <div
      className="inline-flex items-center justify-center rounded-2xl border border-border-subtle bg-white p-2.5 sm:p-3"
      data-testid={testId ? `${testId}-container` : undefined}
      data-frame-index={frameIndex}
      data-frame-total={frameTotal}
    >
      <svg
        role="img"
        aria-label={label}
        data-testid={testId}
        data-frame-index={frameIndex}
        data-frame-total={frameTotal}
        width={resolvedSize}
        height={resolvedSize}
        viewBox={`0 0 ${dimension} ${dimension}`}
        shapeRendering="crispEdges"
        className={
          size !== undefined
            ? 'block h-auto max-w-full'
            : 'block h-[196px] w-[196px] max-w-full sm:h-[232px] sm:w-[232px]'
        }
      >
        <rect width={dimension} height={dimension} fill="#FFFFFF" />
        <path d={pathData} fill="#000000" />
      </svg>
    </div>
  );
}
