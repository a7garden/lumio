/** Lightweight range slider built on the native `<input type="range">`.
 *  Avoids pulling in `@radix-ui/react-slider`; styled to match the OKLCH
 *  design tokens. Used by the visual-direction editor in `/style`. */
export interface SliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  "aria-label"?: string;
}

export function Slider({
  value,
  min = 0,
  max = 1,
  step = 0.05,
  onChange,
  ...rest
}: SliderProps) {
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="h-2 w-full cursor-pointer appearance-none rounded-full bg-secondary accent-primary"
      {...rest}
    />
  );
}
