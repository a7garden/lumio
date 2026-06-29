# 14 — Theme and Design System

> **Lumio's UI is one token system in two skins.** All colors live in OKLCH; the
> same CSS variable names back the light and dark themes with only their values
> changing, so every shadcn/ui primitive, Tailwind utility, and hand-rolled
> component automatically follows.

The full token set lives in [`src/index.css`](../../src/index.css). The runtime
applies it from [`src/stores/settings.ts`](../../src/stores/settings.ts) by
toggling `.dark` / `.light` on `<html>`. Components consume it through
`bg-background`, `text-foreground`, `border-border`, … — never through a raw
hex or `rgb(...)`.

## 1. Why OKLCH

Lumio's palette is written in OKLCH (`oklch(L C H)` — perceptual Lightness,
Chroma, Hue). Two properties matter:

- **Perceptual uniformity.** A given `L` value looks the same lightness whether
  `H` is 285 (violet), 200 (cyan), or 30 (orange). With sRGB or HSL, the same
  numeric lightness reads darker for some hues than others, which makes
  hand-tuned ramps drift and contrast comparisons meaningless.
- **Predictable contrast.** Pairing a `foreground` with a `background` of the
  same `L` family gives a consistent perceived contrast across the whole
  palette. The chart ramp, the destructive warning, and the violet primary
  all hold the same white-on-color or color-on-white relationship under WCAG
  luminance math.

Practical consequence: the dark theme's `--primary` (`oklch(0.7 0.19 285)`)
is the **bright primary** that the eye reads as the brand violet on a near-black
canvas, while the light theme's `--primary` (`oklch(0.55 0.22 285)`) is the
**deep primary** that the eye reads on a near-white canvas. They are the same
brand hue, hand-tuned to a perceptual lightness appropriate to the surrounding
surface — not a one-size-fits-all hex.

## 2. The token set

The same names appear in `:root` (light, default) and `.dark`. shadcn/ui
primitives reference them by name; the Tailwind v4 `@theme inline` block
re-exports them as `bg-*` / `text-*` / `border-*` utilities.

| Token                       | Role                                                  |
| --------------------------- | ----------------------------------------------------- |
| `--background`              | App surface                                           |
| `--foreground`              | Default text                                          |
| `--card` / `--card-foreground`        | Elevated surfaces (panels, modals)            |
| `--popover` / `--popover-foreground`  | Floating surfaces (tooltips, dropdowns)       |
| `--primary` / `--primary-foreground`  | Brand actions, primary buttons, focus ring    |
| `--secondary` / `--secondary-foreground` | Quieter actions, chips, badges              |
| `--muted` / `--muted-foreground`      | De-emphasized text and surfaces               |
| `--accent` / `--accent-foreground`    | Hover states, active item highlights           |
| `--destructive` / `--destructive-foreground` | Destructive actions (delete, reject)    |
| `--success` / `--warning`    | Status semantics (not in default shadcn set)         |
| `--border` / `--input`       | Hairlines; `input` mirrors `border` by convention     |
| `--ring`                    | Focus ring (matches `--primary` in both themes)       |
| `--sidebar` / `--sidebar-foreground` / `--sidebar-accent` | App-shell left rail      |
| `--chart-1`…`--chart-4`     | Cinematic accent ramp: violet, cyan, green, amber    |
| `--radius` (+ sm/md/lg/xl)  | Corner radii (0.75rem base, see §3)                   |

**Naming rule.** Adding a token means defining it in **both** `:root` and
`.dark`, with the same name, and registering the `--color-*` alias inside
`@theme inline`. Components reference it through the alias (`bg-foreground`,
`border-ring`), never through `var(--foreground)` directly in component
classes.

## 3. Tailwind v4 mechanics

`src/index.css` is the single source of truth for both design tokens and the
Tailwind pipeline.

```css
@import "tailwindcss";            /* 1. pull in Tailwind v4 */

@custom-variant dark (&:is(.dark *));   /* 2. .dark-class strategy, not media */

@theme inline {                   /* 3. expose CSS vars as utilities */
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  /* … */
  --color-chart-1: var(--chart-1);

  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
}
```

What this gives us:

- **`@import "tailwindcss"`** is the v4 way to bring in core utilities without
  a `tailwind.config.js`. Configuration lives in CSS.
- **`@custom-variant dark (&:is(.dark *))`** redefines Tailwind's `dark:`
  variant from a `prefers-color-scheme: dark` media query to **"any descendant
  of `.dark`"**. Now `dark:bg-card` matches an ancestor `.dark` class on
  `<html>` — the manual, persisted theme choice wins over the OS preference.
- **`@theme inline`** aliases each CSS variable to a Tailwind theme token
  (`--color-background → bg-background`, `--color-foreground → text-foreground`,
  `--color-border → border-border`, `--color-ring → ring-ring`, …). Because the
  alias is `var(--background)`, swapping `:root` for `.dark` cascades to every
  utility that references it. No rebuild, no JS.
- **Radius tokens** are derived from a single `--radius: 0.75rem` so tightening
  or loosening the design language is a one-line change.

The base layer (`@layer base`) sets `html { color-scheme: dark light; }`
(native form controls follow the theme), tints scrollbars from
`--color-border`, and applies the system font stack with `-apple-system`,
`Segoe UI`, and `Pretendard` (Korean) pre-pended.

## 4. Light vs dark, exact values

Both blocks share the violet hue `~285` for the brand. Light uses a deep,
saturated primary; dark uses a brighter primary of the same hue — the eye sees
the same brand, the system surfaces invert around it.

| Token                | Light (`:root`)                  | Dark (`.dark`)                     | Notes                       |
| -------------------- | -------------------------------- | ---------------------------------- | --------------------------- |
| `--background`       | `oklch(0.99 0.004 285)`          | `oklch(0.155 0.014 285)`           | near-white / near-black     |
| `--foreground`       | `oklch(0.18 0.02 285)`           | `oklch(0.96 0.008 285)`            |                             |
| `--card` / `--popover` | `oklch(1 0 0)`                 | `oklch(0.19 0.017 285)`            | pure white in light only    |
| `--primary`          | `oklch(0.55 0.22 285)`           | `oklch(0.7 0.19 285)`              | **violet, deep ↔ bright**   |
| `--primary-foreground` | `oklch(0.99 0.01 285)`         | `oklch(0.16 0.02 285)`             |                             |
| `--secondary`        | `oklch(0.96 0.012 285)`          | `oklch(0.24 0.02 285)`             |                             |
| `--muted`            | `oklch(0.96 0.01 285)`           | `oklch(0.24 0.017 285)`            |                             |
| `--muted-foreground` | `oklch(0.52 0.025 285)`          | `oklch(0.68 0.025 285)`            |                             |
| `--accent`           | `oklch(0.94 0.03 295)`           | `oklch(0.28 0.03 290)`             |                             |
| `--destructive`      | `oklch(0.58 0.24 27)`            | `oklch(0.65 0.22 25)`              |                             |
| `--success`          | `oklch(0.62 0.17 150)`           | `oklch(0.7 0.16 150)`              |                             |
| `--warning`          | `oklch(0.75 0.16 70)`            | `oklch(0.8 0.15 70)`               |                             |
| `--border` / `--input` | `oklch(0.9 0.012 285)`         | `oklch(0.28 0.018 285)`            |                             |
| `--ring`             | `oklch(0.55 0.22 285)`           | `oklch(0.7 0.19 285)`              | matches `--primary`         |
| `--sidebar`          | `oklch(0.975 0.006 285)`         | `oklch(0.17 0.015 285)`            |                             |
| `--chart-1`          | `oklch(0.55 0.22 285)` violet    | `oklch(0.7 0.19 285)` violet       |                             |
| `--chart-2`          | `oklch(0.6 0.18 200)` cyan       | `oklch(0.7 0.16 200)` cyan         |                             |
| `--chart-3`          | `oklch(0.7 0.18 150)` green      | `oklch(0.75 0.15 150)` green       |                             |
| `--chart-4`          | `oklch(0.68 0.2 30)` amber       | `oklch(0.72 0.18 30)` amber        |                             |

`card` and `popover` deliberately stay `oklch(1 0 0)` (pure white) in light
mode — the canvas is the page; panels don't add tint. In dark mode both lift to
`oklch(0.19 …)` so they read as a single step above the canvas.

## 5. shadcn/ui + Radix consumption

Components under `src/components/ui/*` are thin Radix wrappers over the token
system. Two patterns cover everything.

**Button — `cva` variants.** [`src/components/ui/button.tsx`](../../src/components/ui/button.tsx)
defines variants with `class-variance-authority` and composes them through
`cn()` ([`src/lib/utils.ts`](../../src/lib/utils.ts)):

```ts
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md " +
  "text-sm font-medium transition-colors focus-visible:outline-none " +
  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 " +
  "focus-visible:ring-offset-background disabled:pointer-events-none " +
  "disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:        "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:    "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline:        "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
        secondary:      "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:          "hover:bg-accent hover:text-accent-foreground",
        link:           "text-primary underline-offset-4 hover:underline",
      },
      size: { default: "h-9 px-4 py-2", sm: "h-8 rounded-md px-3 text-xs",
              lg: "h-10 rounded-md px-6", icon: "h-9 w-9" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);
```

Every variant resolves to token utilities — `bg-primary`, `text-primary-foreground`,
`ring-ring`, `ring-offset-background`. The `/90` and `/80` Tailwind opacity
modifiers are the only "magic numbers" and they are intentional hover
darkenings on top of an OKLCH base.

**DropdownMenu — Radix primitives + token classes.** [`src/components/ui/dropdown-menu.tsx`](../../src/components/ui/dropdown-menu.tsx)
binds Radix's portal/root/trigger/item/check-item/label/separator slots to
the same token utilities. Items use `hover:bg-accent hover:text-accent-foreground`,
content uses `bg-popover text-popover-foreground border-border`, and so on.
Radix provides the accessibility wiring (focus management, keyboard nav,
ARIA roles); the token classes provide the look.

The rule is mechanical: **never write `bg-[#...]` or `text-[rgb(...)]` in a
component.** Reach for `bg-{token}`, `text-{token}-foreground`,
`border-{token}`, or `ring-{token}` instead. Override-by-class wins because
`cn()` runs `tailwind-merge` over the composed variant string.

## 6. Hard rules

1. **No hex, no `rgb(...)`, no `hsl(...)` in components or in additional
   stylesheets.** The only place colors live is `src/index.css`. CI is
   expected to grep for these patterns; do not bypass.
2. **New tokens come in pairs.** Adding, say, `--info` requires a value in
   `:root` and a value in `.dark`, plus the `--color-info: var(--info);` alias
   inside `@theme inline`.
3. **Same name across themes.** Don't introduce `--primary-light` /
   `--primary-dark`. The whole point is that components don't know which theme
   is active.
4. **Hover/pressed use opacity, not new colors.** `hover:bg-primary/90` is
   preferred over defining a `--primary-hover` token — Tailwind's `/N`
   modifier composes with the OKLCH base.
5. **Use `cn()` from `@/lib/utils` whenever composing classes.** It runs
   `twMerge(clsx(...))`, so caller overrides win over variant defaults
   without specificity wars.

## 7. Theme application

`src/stores/settings.ts` is a tiny Zustand store that owns the user's theme
choice and applies it imperatively.

```ts
type ThemeMode = "dark" | "light";
const THEME_KEY = "lumio.theme";

function resolveInitialTheme(): ThemeMode {
  const stored = localStorage.getItem(THEME_KEY);
  if (stored === "dark" || stored === "light") return stored;
  // Lumio is dark-first; default to dark unless the user explicitly prefers
  // light at the OS level.
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.classList.toggle("light", mode === "light");
}

// Apply immediately at module load so there is no flash of the wrong theme.
applyTheme(resolveInitialTheme());
```

Key behaviors:

- **Dark-first default — but inverted from the usual convention.** The
  fallback direction is deliberate and easy to misread: on a first launch
  with no stored choice, `resolveInitialTheme()` returns `"dark"` **unless**
  the OS *explicitly* matches `prefers-color-scheme: light`. An OS that
  reports no preference, or `prefers-color-scheme: dark`, still lands on
  dark. Light only wins when the user has actively told the OS they want
  light. Stored choices (`localStorage["lumio.theme"]`) always override the
  OS entirely.
- **Module-load apply, not an inline script.** The last line of
  `settings.ts` is `applyTheme(resolveInitialTheme())`, a bare side-effect
  that runs the moment the module is first imported — before React mounts
  and before the first paint. That call is what makes there no FOUC: there
  is no `index.html`-level inline script doing it.
- **`<html>` carries exactly one of `.dark` or `.light`.** `applyTheme()`
  uses `classList.toggle("dark", mode === "dark")` *and*
  `classList.toggle("light", mode === "light")`. Both are toggled on every
  call, so whichever mode is active is set and the other is cleared — one
  class is always present, never neither, never both.
- **Persistence.** `setTheme()` writes to `localStorage["lumio.theme"]` and
  re-applies; subsequent reloads hit the stored branch in
  `resolveInitialTheme`, which always wins over the OS preference.
- **Re-hydration.** `hydrate()` re-runs `applyTheme(get().theme)` after
  React mounts, in case HMR or external code flipped the `<html>` class
  between module-load and first render.
- **Toggle UX.** [`src/components/header/theme-toggle.tsx`](../../src/components/header/theme-toggle.tsx)
  renders a single ghost icon button — Sun in dark mode, Moon in light —
  bound to `toggleTheme()`. The button's `aria-label` and `title` come from
  the `theme.toggle` i18n key (see [11 — i18n](11-i18n.md)).

```mermaid
flowchart LR
  A["Module load<br/>settings.ts line 58<br/>applyTheme(resolveInitialTheme())"] --> B["resolveInitialTheme()<br/>localStorage &gt; OS prefers-color-scheme: light &gt; dark"]
  B --> C["applyTheme(mode)<br/>toggle .dark &amp; .light on &lt;html&gt;<br/>(exactly one always set)"]
  C --> D[":root / .dark CSS blocks<br/>set OKLCH vars"]
  D --> E["@theme inline<br/>aliases → Tailwind utilities"]
  E --> F["Components<br/>bg-background, text-foreground, ring-ring"]
  A2["toggleTheme() click"] --> C2["setTheme() writes<br/>localStorage + applyTheme"]
  C2 --> C
```

## 8. Accessibility

OKLCH is not a contrast guarantee on its own — it makes contrast
*predictable*. Lumio's contrast methodology:

- **Foreground/background pairs are tuned together.** Each
  `--*-foreground` was picked against its `--*` background so that body text,
  muted text, and link text all clear WCAG AA. Muted foreground is the floor:
  `oklch(0.52 0.025 285)` on a `0.99` background in light, `oklch(0.68 …)` on
  a `0.155` background in dark. Primary on background clears AAA for the brand
  surface.
- **Focus ring is a token.** `--ring` mirrors `--primary`, and components
  compose `focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2
  focus-visible:ring-offset-background`. The `ring-offset-background` keeps the
  ring's negative space the same hue as the canvas so the indicator reads on
  any surface.
- **`color-scheme: dark light`** is set on `html` so the browser's UA form
  controls (scrollbars, `<select>` popups, `<input type="date">` pickers)
  follow the active theme instead of leaving light-mode chrome inside a dark
  app.
- **Scrollbars** are restyled in the base layer to a 10px thumb tinted from
  `--color-border` over a transparent track — visible enough to grab,
  restrained enough to disappear into the surface.
- **Keyboard / ARIA** are Radix's job (see §5); the design system supplies the
  token classes Radix binds to, not the accessibility wiring.

When adjusting any color, re-check the pair's contrast — the table in §4 is
the audit surface. If a token changes, its pair must change with it.

## See also

- [00 — Overview](00-overview.md)
- [01 — Architecture](01-architecture.md)
- [02 — Integration Boundary](02-integration-boundary.md)
- [03 — MiniMax API Reference](03-minimax-api-reference.md)
- [04 — Data Model](04-data-model.md)
- [05 — Movie Pipeline](05-movie-pipeline.md)
- `src/index.css` — the tokens
- `src/stores/settings.ts` — apply/resolve
- `src/lib/utils.ts` — `cn()` helper
- `src/components/ui/button.tsx`, `src/components/ui/dropdown-menu.tsx` — consumers
- `src/components/header/theme-toggle.tsx` — toggle entry point