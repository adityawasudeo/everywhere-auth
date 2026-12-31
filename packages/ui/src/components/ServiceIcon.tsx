export interface ServiceIconProps {
  svgPath: string | null;
  monogram: string;
  foregroundColor: string;
  size?: 'sm' | 'md' | 'lg';
  showBadge?: boolean;
}

export function ServiceIcon({
  svgPath,
  monogram,
  foregroundColor,
  size = 'lg',
  showBadge = true,
}: ServiceIconProps) {
  const isLightFg = foregroundColor.toUpperCase() === '#FFFFFF';
  // Darken slightly behind white fg / lighten slightly behind dark fg so monogram
  // text contrast strictly improves (>= 4.5:1 WCAG AA), plus add a crisp 1px ring
  // so dark brand tiles (e.g. GitHub #181717, X #000000) keep clear badge separation.
  const badgeBg = showBadge
    ? isLightFg
      ? 'rgba(0, 0, 0, 0.16)'
      : 'rgba(255, 255, 255, 0.22)'
    : 'transparent';
  const badgeRing = showBadge
    ? isLightFg
      ? 'inset 0 0 0 1px rgba(255, 255, 255, 0.22)'
      : 'inset 0 0 0 1px rgba(17, 24, 39, 0.16)'
    : undefined;

  const containerSize =
    size === 'sm'
      ? 'h-6 w-6 rounded-md'
      : size === 'md'
        ? 'h-11 w-11 rounded-xl'
        : 'h-12 w-12 rounded-full';
  const svgSize = size === 'sm' ? 'h-3.5 w-3.5' : size === 'md' ? 'h-6 w-6' : 'h-7 w-7';
  const textSize = size === 'sm' ? 'text-[10px]' : size === 'md' ? 'text-sm' : 'text-base';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${containerSize}`}
      style={{ backgroundColor: badgeBg, boxShadow: badgeRing, color: foregroundColor }}
      aria-hidden="true"
    >
      {svgPath ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className={svgSize}>
          <path d={svgPath} />
        </svg>
      ) : (
        <span className={`font-bold tracking-tight ${textSize}`}>{monogram}</span>
      )}
    </span>
  );
}
