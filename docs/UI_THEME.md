# UI Theme Baseline — File Share CSI

> **Source of truth:** Captured directly from the existing `client/` source files prior to any UI edits (`FOUND-01`). All future UI work must remain faithful to these tokens, typography, spacing, animations, and components.

---

## 1. Color Palette & Semantic Tokens

Defined as CSS custom properties on `:root` in [`client/src/styles/app.css`](client/src/styles/app.css) and mapped into Tailwind theme colors in [`client/tailwind.config.js`](client/tailwind.config.js).

| CSS Variable | Value | Tailwind Class Prefix | Role / Usage |
|---|---|---|---|
| `--color-background` | `#07080d` | `background` (`bg-background`) | Page obsidian canvas; `bg-background/40` overlay behind verification icons in `ShareCodeInput` |
| `--color-card` | `#0e1017` | `card` (`from-card`, `to-card/60`) | Elevated glass card gradient fill in `GlassCard` and `ShareCodeInput` |
| `--color-foreground` | `#f4f4f6` | `foreground` (`text-foreground`) | Primary readable text |
| `--color-muted` | `#1b1e28` | `muted` (`bg-muted`, `bg-muted/30`, `bg-muted/50`) | Inputs, dropzone, ghost button, file rows, OTP idle slots, progress track, status badges |
| `--color-muted-foreground` | `#8b92a5` | `muted-foreground` (`text-muted-foreground`) | Secondary labels, helper copy, icons, timestamps, loading/empty states |
| `--color-border` | `rgba(255, 255, 255, 0.09)` | `border` (`border-border`, `border-border/30`) | Default border applied globally via `* { border-color: var(--color-border); }` |
| `--color-primary` | `#34d399` | `primary` (`bg-primary`, `text-primary`, `border-primary`) | Emerald accent: primary buttons, icons, links, active OTP slot, progress bar, focus rings |
| `--color-primary-foreground` | `#04130d` | `primary-foreground` (`text-primary-foreground`) | High-contrast dark ink on emerald `primary` buttons and active expiry pills |
| `--color-destructive` | `#f87171` | `destructive` (`bg-destructive`) | Destructive button fill (`GlowButton variant="destructive"`) |
| `--color-destructive-foreground` | `#ffffff` | `destructive-foreground` | Defined token (note: `GlowButton` currently uses `text-white` directly) |
| `--color-surface` | `#131620` | `surface` (`bg-surface`) | Refined elevated surface token used for form inputs (`LoginPage` and `DashboardPage` share-link input) (defined in CSS & Tailwind config) |
| `--color-surface-hover` | `#191d2a` | `surface-hover` (`bg-surface-hover`) | Hover surface token used by `.surface-hover:hover` |
| `--color-ring` | `rgba(52, 211, 153, 0.35)` | `ring` (`ring-ring`) | Soft emerald keyboard focus ring used by `.focus-ring:focus-visible` |

> **Tailwind v3 opacity modifier limitation:** All bare `var(--color-*)` tokens mapped in `client/tailwind.config.js` (not just `muted`) do **not** emit `/opacity` utilities (such as `bg-muted/30`, `bg-primary/10`, `to-card/60`, etc.) in Tailwind CSS v3. Those classes are dropped from the compiled CSS, leaving elements with transparent or browser-default white fills. Form inputs (`LoginPage` and `DashboardPage` share-link input) therefore use solid `bg-surface` (`#131620`) instead of `bg-muted/30`. (`ShareCodeInput` retains its original `bg-muted/30` idle slot class on the dark glass card.)

### Utility Palette Shades Used Directly in Components

These Tailwind built-in palette classes appear alongside semantic tokens across pages and components:

| Purpose | Classes Used | Source Files |
|---|---|---|
| Primary button hover | `hover:bg-emerald-400` | `MotionPrimitives.jsx` |
| Destructive button hover | `hover:bg-red-400`, `text-white` | `MotionPrimitives.jsx` |
| Success banner / badge / icon / OTP slot | `bg-emerald-500/10`, `border-emerald-500/20`, `border-emerald-500`, `bg-emerald-500/20`, `border-emerald-500/40`, `text-emerald-400` | `DashboardPage.jsx`, `SharePage.jsx`, `ShareCodeInput.jsx` |
| Error banner / icon / OTP slot | `bg-rose-500/10`, `border-rose-500/20`, `border-rose-500`, `bg-rose-500/20`, `border-rose-500/40`, `text-rose-400` | `LoginPage.jsx`, `DashboardPage.jsx`, `SharePage.jsx`, `ShareCodeInput.jsx` |
| Ambient corner glow orbs | `bg-primary/10`, `group-hover:bg-primary/15`, `bg-primary/5` | `ShareCodeInput.jsx` |
| Glass card subtle sheen overlay | `bg-white/4` *(Note: non-default Tailwind v3 opacity step; renders no fill unless configured)* | `GlassCard.jsx` |
| `ParticleSphere` canvas HSL hues | `idle`: `hsl(190, 60%, 50%)` (cool cyan)<br>`active`: `hsl(180, 70%, 55%)` (brighter cyan)<br>`success`: `hsl(150, 90%, 50%)` (emerald)<br>`error`: `hsl(340, 80%, 55%)` (rose)<br>Depth-modulated lightness `l + depth * 20` (capped at `90%`), alpha `0.4 + depth * 0.6` | `ParticleSphere.jsx` |

---

## 2. Dark Mode & Ambient Background

- **Dark mode strategy:** Class-based (`darkMode: 'class'` in [`client/tailwind.config.js`](client/tailwind.config.js)).
- **Document root:** `<html lang="en" class="dark">` in [`client/index.html`](client/index.html). There is no light mode toggle or alternate `:root` light palette.
- **Body base styles** (`client/src/styles/app.css`):
  - `background: var(--color-background)` (`#07080d`)
  - `color: var(--color-foreground)` (`#f4f4f6`)
  - `font-family: var(--font-sans)`
  - `min-height: 100vh`
  - `position: relative`
  - `overflow-x: hidden`
- **Ambient background overlay (`body::before`)** (`client/src/styles/app.css`):
  - Fixed full-viewport pseudo-element (`position: fixed; inset: 0; pointer-events: none; z-index: -1;`)
  - Dual radial gradient:
    1. Faint obsidian dot grid: `radial-gradient(#141620 1px, transparent 1px)` at `background-size: 24px 24px`
    2. Soft top-center emerald glow: `radial-gradient(600px circle at 50% 0%, rgba(52, 211, 153, 0.04), transparent 40%)` at `background-size: 100% 100%`
- **Global border default:** `* { border-color: var(--color-border); }` ensures divider lines (`border-t`, `border`, etc.) inherit `rgba(255, 255, 255, 0.09)` automatically.

---

## 3. Typography

Loaded from Google Fonts in [`client/index.html`](client/index.html) and mapped in [`client/tailwind.config.js`](client/tailwind.config.js) and [`client/src/styles/app.css`](client/src/styles/app.css):

```html
https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap
```

| Token | Font Stack | Weights Loaded |
|---|---|---|
| `--font-sans` / `font-sans` | `"Inter", system-ui, sans-serif` | `300`, `400`, `500`, `600`, `700` |
| `--font-mono` / `font-mono` | `"JetBrains Mono", ui-monospace, monospace` | `400`, `500` |

### Observed Type Hierarchy

| Element | Classes | Source Files |
|---|---|---|
| App / card brand title (`<h2>`) | `text-xl font-bold text-foreground` | `LoginPage.jsx`, `DashboardPage.jsx`, `SharePage.jsx` |
| Section heading (`<h3>`) | `text-lg font-semibold text-foreground` (with `tracking-tight` on login) | `LoginPage.jsx`, `DashboardPage.jsx` |
| Verification heading (`<h3>`) | `text-sm font-bold tracking-tight text-foreground uppercase` | `ShareCodeInput.jsx` |
| Completion / status title (`<h4>`) | `font-semibold text-foreground` | `DashboardPage.jsx`, `SharePage.jsx` |
| Body / form / list items | `text-sm` (`text-foreground` / `text-muted-foreground`) | All pages |
| Labels / helper / metadata / errors | `text-xs` (`leading-relaxed` on subtitle, `uppercase tracking-wider` on expiry label) | `DashboardPage.jsx`, `SharePage.jsx`, `ShareCodeInput.jsx` |
| OTP slot glyphs | `font-mono text-base sm:text-xl font-bold select-none` | `ShareCodeInput.jsx` |
| Share codes, links, status badges, percentages, global loading text | `font-mono text-xs` or `font-mono text-sm` (`uppercase tracking-widest` on `ShareCodeInput` status line) | `App.jsx`, `DashboardPage.jsx`, `SharePage.jsx`, `ShareCodeInput.jsx` |

---

## 4. Spacing, Layout & Responsive / Mobile Behavior

### Container Widths & Alignment

| View | Outer Wrapper | Card Width & Padding |
|---|---|---|
| `LoginPage` | `flex min-h-screen flex-col items-center justify-center px-4` | `GlassCard`: `w-full max-w-md p-8 sm:p-12` |
| `DashboardPage` | `flex min-h-screen flex-col items-center justify-start pt-8 px-4` | Outer `GlassCard`: `w-full max-w-3xl p-8 sm:p-12`<br>Upload `GlassCard`: `mb-8 p-6 sm:p-8`<br>My files `GlassCard`: `p-6 sm:p-8` (matching "Upload a file"; no file-count badge) |
| `SharePage` | `flex min-h-screen flex-col items-center justify-center px-4 py-12` | Back link container: `w-full max-w-xl mb-4`<br>`GlassCard`: `w-full max-w-xl p-4 sm:p-10` |
| `ShareCodeInput` | Centered inside page card | `w-full max-w-lg mx-auto p-3 sm:p-8` |
| Loading / Logout states | `min-h-screen flex items-center justify-center` | Centered text |

### Spacing & Gap Rhythm

- Major section spacing: `mb-8` (dashboard header, upload card), `mb-6` (brand headers, subtitles, error banners, "My files" header), `mt-6` (progress block, completion banner, auth toggle), `mt-8 pt-6` (login share-code divider).
- Form & vertical stacks: `space-y-3` (login inputs, upload progress), `space-y-2` (file rows, share file metadata).
- Flex gaps: `gap-1` (OTP slots on mobile), `gap-1.5` (share code actions), `gap-2` (brand icon+title, button groups, input icon+field, OTP slots on `sm:`), `gap-3` (file rows, completion headers, expiry controls), `gap-4` (dashboard header stack, upload status row, share metadata row), `gap-6` (`ShareCodeInput` internal vertical rhythm).

### Breakpoints & Mobile Behavior

Tailwind's default `sm:` (`640px`) breakpoint is the only breakpoint used across existing components:

- **Horizontal overflow:** Guarded globally via `overflow-x: hidden` on `body` (`client/src/styles/app.css`).
- **Dashboard header:** Stacks vertically on mobile (`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4`).
- **Card padding:** Scales up at `sm:` (`p-8 sm:p-12`, `p-4 sm:p-10`, `p-3 sm:p-8`, `p-6 sm:p-8`).
- **OTP slots (`ShareCodeInput`):** Uses the original flex row (`flex items-center justify-center gap-1 sm:gap-2` / `flex items-center gap-1 sm:gap-2`) with `h-11 w-7 sm:h-14 sm:w-11` slots (`text-base sm:text-xl`) inside `ShareCodeInput`'s `max-w-lg p-3 sm:p-8` inner box and `SharePage`'s `max-w-xl p-4 sm:p-10` `GlassCard`, so all 8 slots fit with no clipping at `360px` or desktop (`≥640px`).
- **Truncation:** Long filenames use `min-w-0` + `truncate` (`DashboardPage.jsx`, `SharePage.jsx`). `DashboardPage` file rows stack vertically below `sm:` with a two-line left column (`min-w-0` truncating filename + size/expiry subtitle) and a right-aligned `shrink-0` status/code-pill/actions group.

---

## 5. Corner Radii, Borders, Surfaces, Shadows & Focus Rings

### CSS Radius Tokens (`client/src/styles/app.css`)

| CSS Variable | Value |
|---|---|
| `--radius-sm` | `0.375rem` (6px) |
| `--radius-md` | `0.5rem` (8px) |
| `--radius-lg` | `0.75rem` (12px) |
| `--radius-xl` | `1rem` (16px) |

*(Note: Components currently use Tailwind utility classes `rounded`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, and `rounded-full` directly.)*

| Component / Element | Border Radius | Border & Surface Classes |
|---|---|---|
| `GlassCard` / `ShareCodeInput` container | `rounded-2xl` | `border border-border bg-gradient-to-b from-card to-card/60 backdrop-blur-xl overflow-hidden` |
| Dropzone | `rounded-2xl` | `border-2 border-dashed`; active: `border-primary bg-primary/5`; idle: `border-border bg-muted/30 hover:border-primary/50` |
| `GlowButton` / inputs / OTP slots / file rows / completion & ready banners (`DashboardPage`, `SharePage`) | `rounded-xl` | Form inputs (`LoginPage`, `DashboardPage` share-link input): `border border-border bg-surface`; idle OTP slots & rows: `border border-border bg-muted/30`; OTP active: `border-primary bg-primary/5`; emerald banners: `border-emerald-500/20 bg-emerald-500/10` |
| Expiry pills / rose error alert banners (`LoginPage`, `DashboardPage`) | `rounded-lg` | Selected pill: `bg-primary text-primary-foreground`; unselected: `bg-muted/30 text-muted-foreground hover:bg-muted/50`; rose error banners: `border-rose-500/20 bg-rose-500/10 text-rose-400` |
| Status badges / inline copy buttons | `rounded` | `ready`: emerald tint; `uploading`: primary tint; other: `bg-muted/50 border-border/30` |
| Progress track/bar, sphere frame, orbiting rings, icon badge | `rounded-full` | Track: `bg-muted/30 h-2`; fill: `bg-primary h-2`; verification badge: `backdrop-blur-sm bg-background/40` |

### Helper Classes, Shadows & Focus Rings (`client/src/styles/app.css`)

- **`.surface-hover:hover`**: sets `background-color: var(--color-surface-hover)` (`#191d2a`). Applied by `GlassCard` when `hover={true}`.
- **`.focus-ring:focus-visible`**: removes default outline and applies `box-shadow: 0 0 0 2px var(--color-ring)` (`rgba(52, 211, 153, 0.35)`).
- **Inputs focus state**: `LoginPage.jsx` uses `focus:ring-2 focus:ring-primary outline-none transition-colors`.
- **Ambient glow blur (non-box-shadow depth)**:
  - `GlassCard` inner overlay: `blur opacity-30 pointer-events-none`
  - `ShareCodeInput` corner orbs: `w-32 h-32 rounded-full blur-2xl`
  - Backdrop blur: `backdrop-blur-xl` on glass containers; `backdrop-blur-sm` on verification badge overlay.
  - No heavy `shadow-*` utility classes are used anywhere in the existing UI.

---

## 6. Animations & Reduced-Motion Support

### Global Motion Configuration

- **`MotionConfig`** ([`client/src/main.jsx`](client/src/main.jsx)): wraps the entire React tree with `<MotionConfig reducedMotion="user">`.
- **CSS reduced-motion rule** ([`client/src/styles/app.css`](client/src/styles/app.css)):
  ```css
  @media (prefers-reduced-motion: reduce) {
    .animate-spin,
    .animate-pulse,
    [data-motion-reduce] {
      animation: none !important;
      transition: none !important;
    }
  }
  ```

### Component & Route Animations

| Location | Mechanism | Exact Parameters |
|---|---|---|
| `App.jsx` | `<AnimatePresence mode="wait">` | Wraps `<Routes location={location} key={location.pathname}>` |
| `PageShell` (`MotionPrimitives.jsx`) | `motion.div` | `initial={{ opacity: 0, y: 16 }}`, `animate={{ opacity: 1, y: 0 }}`, `exit={{ opacity: 0, y: -16 }}`, `transition={{ type: 'spring', stiffness: 400, damping: 25 }}` |
| `GlassCard` (`GlassCard.jsx`) | `motion.div` (when `animate={true}`) | `initial={{ opacity: 0, y: 10 }}`, `animate={{ opacity: 1, y: 0 }}`, `transition={{ type: 'spring', stiffness: 320, damping: 28 }}` |
| `GlowButton` (`MotionPrimitives.jsx`) | `motion.button` | `whileHover={{ scale: 1.02 }}`, `whileTap={{ scale: 0.98 }}`; loading spinner: `animate={{ rotate: 360 }}`, `transition={{ repeat: Infinity, duration: 1, ease: 'linear' }}` |
| `LoginPage.jsx` / `SharePage.jsx` | `motion.div` wrapper | `initial={{ opacity: 0, y: 20 }}`, `animate={{ opacity: 1, y: 0 }}` |
| `DashboardPage.jsx` file row | `motion.div` | `initial={{ opacity: 0, y: 10 }}`, `animate={{ opacity: 1, y: 0 }}`, `exit={{ opacity: 0, y: -10 }}` |
| `ShareCodeInput.jsx` OTP glyph | `AnimatePresence mode="popLayout"` + `motion.span` | `initial={{ opacity: 0, scale: 0.5, y: 6 }}`, `animate={{ opacity: 1, scale: 1, y: 0 }}`, `exit={{ opacity: 0, scale: 0.7, y: -6 }}`, `SPRING_TRANSITION = { type: 'spring', stiffness: 450, damping: 28 }` |
| `ShareCodeInput.jsx` slot pulse | `AnimatePresence` + `motion.div` | `initial={{ opacity: 0.8, scale: 0.9 }}`, `animate={{ opacity: 0, scale: 1.45 }}`, `exit={{ opacity: 0 }}`, `transition={{ duration: 0.4, ease: 'easeOut' }}` |
| `ShareCodeInput.jsx` fake caret | `motion.div` | `animate={{ opacity: [1, 0, 1] }}`, `transition={{ repeat: Infinity, duration: 1, ease: 'easeInOut' }}` |
| `ShareCodeInput.jsx` orbiting rings | CSS `animate-spin` | Outer dashed ring: `60s` forward; inner ring: `30s` `reverse` |
| `ShareCodeInput.jsx` status overlay | `AnimatePresence` + `motion.div` | `initial={{ opacity: 0, scale: 0.6 }}`, `animate={{ opacity: 1, scale: 1 }}`, `exit={{ opacity: 0, scale: 0.6 }}` |
| `ParticleSphere.jsx` canvas loop | `requestAnimationFrame` + Fibonacci lattice (`count = 120`, `focal = 400`) | Rotates `angleX += 0.006`, `angleY += 0.004` per frame. **Reduced-motion fallback:** checks `window.matchMedia('(prefers-reduced-motion: reduce)').matches`; renders a single static frame and does not schedule `requestAnimationFrame`. |
| CSS transitions | Tailwind utilities | `transition-all duration-300` (OTP slots, progress bar), `transition-colors duration-200` (dropzone), `transition-colors duration-500` (ambient orb), `transition-colors` (buttons/inputs/links) |

---

## 7. Icons & Visual Primitives

- **Icon library:** `lucide-react` (no custom SVG icons are defined).
- **Icons used across the app:**
  - `Mail` — `w-6 h-6 text-primary` (brand header on `LoginPage`, `DashboardPage`), `w-5 h-5 text-muted-foreground` (email input on `LoginPage`)
  - `Lock` — `w-5 h-5 text-muted-foreground` (password input on `LoginPage`), `w-4 h-4 text-muted-foreground` (file rows on `DashboardPage`)
  - `ArrowRight` — `w-4 h-4 mr-2` (share code button on `LoginPage`), `w-6 h-6 text-muted-foreground` (dropzone icon on `DashboardPage`)
  - `ArrowLeft` — `w-4 h-4` (back link on `SharePage`)
  - `Share2` — `w-4 h-4 mr-2` (dashboard nav button), `w-6 h-6 text-primary` (`SharePage` header)
  - `Copy` — `w-4 h-4` (upload complete copy button), `w-3 h-3` (inline copy buttons in `DashboardPage` & `SharePage`)
  - `Check` — `w-5 h-5 text-emerald-400` (completion/ready banners), `w-3 h-3 text-emerald-400` (copied feedback on `SharePage`)
  - `X` — `w-3 h-3` (delete button in `DashboardPage`)
  - `RefreshCw` — `w-3 h-3` (abort button in `DashboardPage`)
  - `ShieldCheck` / `ShieldAlert` — `w-8 h-8` (verification overlay in `ShareCodeInput`)
- **`input-otp` styling (`ShareCodeInput.jsx`):**
  - Uses `<OTPInput maxLength={8} pattern={REGEXP_ONLY_DIGITS_AND_CHARS} />` with custom `render` prop rendering 8 `OTPSlot` divs.
  - Uppercases input via `onChange`, triggers `onComplete` automatically at length 8.
  - Container classes: `flex items-center justify-center gap-1 sm:gap-2` with slot wrapper `flex items-center gap-1 sm:gap-2` inside `max-w-lg p-3 sm:p-8`.
  - Slot classes: `h-11 w-7 sm:h-14 sm:w-11` (`text-base sm:text-xl`); states: idle (`border-border bg-muted/30 text-muted-foreground`), active (`border-primary bg-primary/5 text-foreground`), success (`border-emerald-500 bg-emerald-500/10 text-emerald-400`), error (`border-rose-500 bg-rose-500/10 text-rose-400`).

---

## 8. Reusable Components Inventory

| Component / Helper | File Path | Export | Props & Defaults | Notes |
|---|---|---|---|---|
| `GlassCard` | [`client/src/components/ui/GlassCard.jsx`](client/src/components/ui/GlassCard.jsx) | Named (`GlassCard`) | `children`, `className = ''`, `animate = true`, `hover = false`, `...props` | Glass gradient card container with optional spring mount animation and `.surface-hover`. |
| `PageShell` | [`client/src/components/ui/MotionPrimitives.jsx`](client/src/components/ui/MotionPrimitives.jsx) | Named (`PageShell`) | `children` | `min-h-screen flex flex-col` spring fade/slide wrapper for route transitions. |
| `GlowButton` | [`client/src/components/ui/MotionPrimitives.jsx`](client/src/components/ui/MotionPrimitives.jsx) | Named (`GlowButton`) | `children`, `className = ''`, `variant = 'primary'`, `disabled = false`, `loading = false`, `onClick`, `type = 'button'`, `...props` | Variants: `'primary'`, `'destructive'`, `'ghost'`. Spring hover/tap scale; shows circular spinner when `loading={true}`. **Note:** does not currently accept/style a `size` prop. |
| `ParticleSphere` | [`client/src/components/ui/ParticleSphere.jsx`](client/src/components/ui/ParticleSphere.jsx) | Named (`ParticleSphere`) | `className`, `status = 'idle'` | HTML5 Canvas 3D Fibonacci-lattice particle sphere (`120` points). `status`: `'idle'`, `'active'`, `'success'`, `'error'`. `<canvas>` uses `cn('block', className)` (no inline `width/height: 100%` override) and scales projection radius/dot size proportionally when `min(width, height) < 96px` while keeping `≥96px` (like `ShareCodeInput`) at exact `100px` projection scale. Respects `prefers-reduced-motion`. |
| `ShareCodeInput` | [`client/src/components/ui/ShareCodeInput.jsx`](client/src/components/ui/ShareCodeInput.jsx) | Named (`ShareCodeInput`) | `value = ''`, `onChange`, `onComplete`, `status = 'idle'`, `title = 'Enter share code'`, `subtitle = 'Paste or type the 8-character code to unlock the file.'`, `errorMessage = ''`, `disabled = false` | Composes `ParticleSphere`, `OTPInput` (`input-otp`), animated `OTPSlot`s, orbiting CSS rings, and `ShieldCheck`/`ShieldAlert` overlay. `status`: `'idle'`, `'loading'`, `'success'`, `'error'`. |
| `cn` | [`client/src/lib/utils.js`](client/src/lib/utils.js) | Named (`cn`) | `...inputs` | `twMerge(clsx(inputs))` className merging helper. |

---

## 9. Page Structure Summary

| Page | File Path | Route(s) | Layout & Key Elements |
|---|---|---|---|
| `LoginPage` | [`client/src/pages/LoginPage.jsx`](client/src/pages/LoginPage.jsx) | `/login` | Centered `max-w-md` `GlassCard` with `Mail` brand header, dimmed `ParticleSphere` (`w-12 h-12 opacity-60`), login/register mode toggle, email/password inputs with leading icons, error alert banner, primary submit `GlowButton`, and divider + ghost `GlowButton` linking to `/share`. |
| `DashboardPage` | [`client/src/pages/DashboardPage.jsx`](client/src/pages/DashboardPage.jsx) | `/` (auth-guarded) | Top-aligned `max-w-3xl` `GlassCard` containing: responsive header (brand, signed-in email, Share code + Log out buttons), optional error banner, nested upload `GlassCard` (dashed drag-and-drop zone, hidden `<input type="file">`, expiry pill selector `1h`/`24h`/`72h`/`7d`, progress bar with `ParticleSphere` & cancel button, upload error banner, emerald completion card with share link copy), and nested "My files" `GlassCard` (empty state with `ParticleSphere` or responsive animated file rows that stack vertically below `sm:`: two-line left column with `Lock` icon, `min-w-0` truncating filename, and size/expiry subtitle; right-aligned `shrink-0` status badge, `bg-surface` share-code pill with copy button, and abort/delete buttons). |
| `SharePage` | [`client/src/pages/SharePage.jsx`](client/src/pages/SharePage.jsx) | `/share`, `/s/:code` | Centered `max-w-xl` column with `ArrowLeft` Back link above `GlassCard` (`max-w-xl p-4 sm:p-10`) containing `Share2` header, `ShareCodeInput`, and (on `status === 'success'`) emerald metadata card (file name, size, expiry, share code + copy feedback toggle, full-width primary download `GlowButton` with `loading` spinner, inline error text). |

---

## 10. Strict Preservation Rules

1. **Reuse existing components & tokens:** Always build new UI sections with `GlassCard`, `GlowButton`, `PageShell`, `ParticleSphere`, `ShareCodeInput`, and `cn()`, referencing semantic color tokens (`bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`, etc.) rather than introducing arbitrary hex values.
2. **No new UI libraries or global CSS changes without owner approval:** Do not install additional UI/icon/chart packages or alter `client/src/styles/app.css` / `client/tailwind.config.js` tokens without explicit approval.
3. **Preserve dark-mode-only obsidian + emerald identity:** Keep `<html class="dark">`, the dot-grid + emerald top glow in `body::before`, `Inter` + `JetBrains Mono` fonts, and `MotionConfig reducedMotion="user"`.
4. **Known minor hygiene issues to fix in Plan 1.4 (without changing visual design):**
   - **Nested `<PageShell>` wrappers:** `App.jsx` already wraps `<AnimatePresence>`/`<Routes>` in `<PageShell>`, while `LoginPage.jsx`, `DashboardPage.jsx` (both loading and main views), and `SharePage.jsx` wrap themselves in a second `<PageShell>`.
   - **`GlowButton` unhandled `size="sm"` prop:** `DashboardPage.jsx` passes `size="sm"` to `GlowButton`, which is not destructured in `MotionPrimitives.jsx` and leaks onto the `<motion.button>` DOM element.
   - **Fragile DOM selector:** `DashboardPage.jsx` triggers the hidden file input via `document.querySelector('input[type=file]').click()` instead of a React `useRef`.
   - **`formatBytes` `BIGINT` string coercion:** `formatBytes(bytes)` in `client/src/utils/upload.js` checks `bytes === 0` strictly without coercing PostgreSQL `BIGINT` strings (e.g., `"0"` returns `NaN undefined`). `SharePage.jsx` works around this with `Number(file.size)`, while `DashboardPage.jsx` passes `file.size` directly.
   - *(Also observed, non-blocking: `App.jsx` uses raw `axios` instead of `@/api/client`; `DashboardPage.jsx` imports unused `PART_SIZE`; `GlassCard.jsx` uses non-default Tailwind opacity `bg-white/4`.)*
