import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Determinate progress bar styled with OKLCH tokens (per docs/14). The track
 * uses `bg-secondary`; the indicator fills to `value`% and defaults to the
 * primary hue. Pass an indicator class (e.g. `"bg-success"`, `"bg-warning"`)
 * to recolor for budget/spent semantics without touching the design tokens.
 *
 * Undeterminate bars are intentionally unsupported — every caller here knows
 * its ratio (shot pipeline, budget bar). A `<value>` outside 0–100 is clamped.
 */
const Progress = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    /** Fill ratio in the range 0–100. Clamped; NaN/undefined → 0. */
    value: number;
    /** Indicator background class; defaults to the primary hue. */
    indicatorClassName?: string;
  }
>(({ className, value, indicatorClassName, ...props }, ref) => {
  const pct = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
  return (
    <div
      ref={ref}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className={cn(
        "h-2 w-full overflow-hidden rounded-full bg-secondary",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "h-full rounded-full bg-primary transition-[width] duration-300 ease-out",
          indicatorClassName,
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
});
Progress.displayName = "Progress";

export { Progress };
