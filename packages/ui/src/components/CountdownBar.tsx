export interface CountdownBarProps {
  period: number;
  remainingSeconds: number;
  progress: number;
  urgency: 'normal' | 'warning' | 'critical';
  showLabel?: boolean;
  compact?: boolean;
}

export function CountdownBar({
  period,
  remainingSeconds,
  progress,
  urgency,
  showLabel = true,
  compact = false,
}: CountdownBarProps) {
  const clampedPct = Math.max(0, Math.min(100, progress * 100));
  const fillClass =
    urgency === 'critical' ? 'bg-danger' : urgency === 'warning' ? 'bg-warning' : 'bg-accent';

  const textClass = urgency === 'critical' ? 'text-danger-text font-semibold' : 'text-secondary';

  return (
    <div className="w-full" data-urgency={urgency}>
      <div className="flex items-center gap-3">
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={period}
          aria-valuenow={remainingSeconds}
          aria-label="Time remaining until code refreshes"
          className={`flex-1 overflow-hidden rounded-full bg-border-subtle ${compact ? 'h-1.5' : 'h-2'}`}
        >
          <div
            className={`h-full rounded-full transition-[width] duration-100 ease-linear ${fillClass}`}
            style={{ width: `${clampedPct}%` }}
          />
        </div>
        {showLabel && (
          <span
            data-testid="countdown-seconds"
            className={`shrink-0 text-xs tabular-nums ${textClass}`}
          >
            {compact ? `${remainingSeconds}s` : `${remainingSeconds}s remaining`}
          </span>
        )}
      </div>
    </div>
  );
}
