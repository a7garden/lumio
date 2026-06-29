import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Merge Tailwind class names while resolving conflicts (e.g. when composing
 * shadcn/ui variants with caller overrides).
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
