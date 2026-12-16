# Pipeline Dashboard — Design Spec

Use this design spec when building the dashboard. The visual reference is `Pipeline Dashboard.dc.html`, which adapts to phone, tablet and desktop widths. `Design Guide.dc.html` has live demos of every component and animation, and `Responsive Preview.dc.html` shows the dashboard at phone, tablet and desktop sizes side by side.

**Stack assumption:** React, Tailwind CSS and shadcn/ui. The look comes from shadcn's component structure plus a bright palette inspired by monday.com: purple as the primary, with pink, green, orange, sky blue and lilac for data.

---

## 1. Tokens

### 1.1 CSS variables (drop into `globals.css`; matches shadcn naming)

```css
:root {
  /* surfaces */
  --background: #F6F7FB;        /* page */
  --foreground: #181B34;        /* primary text */
  --card: #FFFFFF;
  --card-foreground: #181B34;
  --popover: #FFFFFF;
  --popover-foreground: #181B34;
  --muted: #F0F1F6;             /* progress tracks, empty fills */
  --muted-foreground: #676879;  /* secondary text, axis labels */
  --accent: #F3F4F9;            /* hover on outline/ghost buttons */
  --accent-foreground: #181B34;
  --border: #E6E9EF;
  --input: #E6E9EF;
  --ring: #6161FF;

  /* brand */
  --primary: #6161FF;
  --primary-hover: #5050EE;
  --primary-active: #4343CC;
  --primary-foreground: #FFFFFF;
  --primary-tint: #EDEDFF;      /* chip / icon-tile background */
  --primary-tint-foreground: #3D3DB8;
  --row-hover: #F7F7FD;
  --row-selected: #F7F7FF;

  /* secondary (segmented track, table header) */
  --secondary: #E9EBF3;
  --secondary-foreground: #181B34;
  --table-head: #FAFAFC;
  --skill-track: #F3F4F8;

  /* data / chart palette */
  --chart-sky: #00A9FF;     /* fetched, crawler */
  --chart-purple: #6161FF;  /* matched, input tokens */
  --chart-lilac: #A25DDC;   /* enqueued, processor */
  --chart-green: #00CA72;   /* written, success */
  --chart-orange: #FDAB3D;  /* AI scored, warning */
  --chart-pink: #FB275D;    /* failed boards, output tokens, danger */
  --chart-yellow: #FFCB00;  /* reserve, never used for text */

  /* tints for icon tiles */
  --tint-sky: #E0F4FF;
  --tint-lilac: #F3E8FB;

  /* semantic pairs (bg / fg) — always use together */
  --success-bg: #E3FAEF;  --success-fg: #00804A;
  --warning-bg: #FFF1DE;  --warning-fg: #9A5800;
  --danger-bg:  #FFE8EE;  --danger-fg:  #C4123F;
  --neutral-bg: #F1F2F6;  --neutral-fg: #676879;

  /* radius */
  --radius: 0.5rem;        /* 8px  — buttons, inputs */
  --radius-xs: 6px;        /* badges, chips, skill bars */
  --radius-seg-item: 7px;  /* segmented item */
  --radius-seg: 10px;      /* segmented track, logo tile */
  --radius-tile: 9px;      /* 36px icon tiles */
  --radius-card: 14px;     /* cards */
  --radius-pill: 999px;    /* status pills, progress bars */

  /* shadow */
  --shadow-card: 0 1px 2px rgba(24,27,52,.05);
  --shadow-seg-active: 0 1px 2px rgba(24,27,52,.14);
  --shadow-popover: 0 12px 32px -12px rgba(24,27,52,.30);
  --shadow-primary: 0 1px 2px rgba(24,27,52,.10), 0 6px 14px -6px rgba(97,97,255,.70);
  --shadow-logo: 0 6px 16px -6px rgba(97,97,255,.60);

  /* motion */
  --ease-spring: cubic-bezier(.34,1.56,.64,1);
  --ease-out: cubic-bezier(.22,1,.36,1);
}
```

### 1.2 Metric → color mapping (keep these fixed everywhere)

| Metric | Color |
|---|---|
| fetched | `--chart-sky` |
| matched | `--chart-purple` |
| enqueued | `--chart-lilac` |
| written | `--chart-green` |
| aiScored | `--chart-orange` |
| failedBoards | `--chart-pink` (an increase counts as bad) |
| crawler lambda | sky (tile `--tint-sky`) |
| processor lambda | lilac (tile `--tint-lilac`) |
| AI input / output tokens | purple / pink |

Score color thresholds (AI ring): `>= 75` green, `>= 55` orange, otherwise pink.
Recommendation badge: `apply_as_is` → success, `tailor_resume` → warning, `skip` → danger.

### 1.3 Typography

- **UI font:** `Geist` (400/500/600/700). **Mono:** `Geist Mono` (run IDs, code).
- Use `font-variant-numeric: tabular-nums` on **every** number.
- Turn on `-webkit-font-smoothing: antialiased`.

| Role | Size / weight / tracking |
|---|---|
| KPI value | 30px / 650 / -0.03em, line-height 1 |
| Stat large | 26px / 650 / -0.03em |
| Page title | 22px / 650 / -0.025em |
| Stat medium | 22px / 650 / -0.02em |
| Card title | 15px / 600 / -0.01em |
| Body / button / row title | 14px / 500 |
| Secondary / description | 13px / 400, muted-foreground |
| Caption / badge / table head | 12px / 500–600 |
| Axis tick | 11px / 400, muted-foreground |

### 1.4 Spacing and layout

- Page padding: `28px clamp(16px,4vw,40px) 64px`; content `max-width: 1360px`.
- Gap between cards: **14px**. Vertical gap between rows of cards: **16px**.
- Card padding: `20px 24px`. KPI card padding: `18px 18px 14px`.
- Inner stacks: 4 / 8 / 10 / 14 / 16 / 20px.
- KPI grid: `repeat(auto-fit, minmax(190px, 1fr))`. Lambda/AI grid: `minmax(320px, 1fr)`.
- Use `flex-wrap` with `flex: 2 1 560px` / `1 1 320px` for chart + side-panel rows.

---

## 2. Components (shadcn mapping)

| Element | shadcn base | Overrides |
|---|---|---|
| Card | `Card` | radius 14, 1px `--border`, `--shadow-card`, no header divider |
| Primary button | `Button` default | h 36, px 16, radius 8, `--shadow-primary`, hover `--primary-hover`, active `--primary-active` |
| Outline button | `Button variant="outline"` | white, 1px border, `--shadow-card`, hover `--accent` |
| Icon button | `Button size="icon"` outline | 36×36 |
| Segmented range (7D/14D/21D) | `Tabs` / `ToggleGroup` | track `--secondary` pad 3 radius 10; item h 30 radius 7; active white + `--shadow-seg-active`; inactive text muted |
| Metric tabs (chart header) | custom | label 12 muted + value 22/650; active bg `--row-selected` + 2px bottom bar in the metric color; 1px left border |
| Status pill | `Badge` | h 24, radius pill, 12/600, semantic bg/fg pair; "success" gets a 7px pulsing dot |
| Delta badge | `Badge` | h 22, radius 6, `↑ 12.4%` success or danger pair; `—` neutral |
| Skill chip | `Badge variant="secondary"` | h 22, radius 6, `--primary-tint` / `--primary-tint-foreground` |
| Source tag | `Badge variant="outline"` | h 22, radius 6, capitalize |
| Data table | `Table` | head h 40 bg `--table-head` 12/500 muted; row min-h 62, hover `--row-hover`, expanded `--row-selected`; chevron rotates 180° with spring |
| Tooltip (chart) | `Popover`-style | white, 1px border, radius 10, `--shadow-popover`, 10×12 padding, color square + label + tabular value; follows the bar with 180ms `--ease-out` |
| Progress / funnel bar | `Progress` | h 10 pill, track `--muted`; funnel uses **log scale** width `6% + 94% * log(v+1)/log(max+1)` |
| Skill bar | custom | h 22 radius 6, track `--skill-track`, palette cycles purple → sky → green → orange → pink → lilac |
| Ring (success %) | SVG | r 26, stroke 7, round caps, track `--muted`, starts at 12 o'clock (`rotate(-90deg)`) |
| Donut (tokens) | SVG | r 48, stroke 14, butt caps, 2px gap between segments |
| Range bar (min/avg/max/last) | custom | 8px track; min–max segment at 35% opacity; avg = 3×16 tick; last = 12px white dot with 2.5px navy border |
| Icon tile | — | 36×36 radius 9, tint bg + saturated glyph |
| Sparkline | SVG | `viewBox 0 0 100 32`, `preserveAspectRatio="none"`, smooth cubic path, stroke 2 `vector-effect: non-scaling-stroke`, area fill at 12% opacity |

Focus ring for all interactive elements: `outline: 2px solid var(--ring); outline-offset: 2px` (`:focus-visible` only).

---

## 3. Motion

### 3.1 Easings
- `--ease-spring` `cubic-bezier(.34,1.56,.64,1)`: overshoots about 10% before settling. Use it for growth: bars, widths, card entrance, chevrons.
- `--ease-out` `cubic-bezier(.22,1,.36,1)`: use it for drawing: sparklines, rings, donut and tooltip movement.
- Number counters use JS easing `easeOutExpo`: `t => t === 1 ? 1 : 1 - 2 ** (-10 * t)`.

### 3.2 Timeline (runs on load, range change and **Replay**)

| Element | Property | Duration | Easing | Delay / stagger |
|---|---|---|---|---|
| Card entrance | opacity 0→1, translateY(14px)→0 | 500 / 700ms | ease / spring | sections 0, 350, 450, 550, 650ms |
| KPI cards | same + scale(.98) | 500 / 750ms | ease / spring | `i * 70ms` |
| Number counters | value 0→n | 1500ms | easeOutExpo (rAF) | — |
| Sparklines | `clip-path: inset(0 100% 0 0)` → `inset(0)` | 1300ms | out | `250 + i*70ms` |
| Activity bars | height 0→v% | 950ms | spring | `i * (650 / barCount)` ms |
| Funnel bars | width | 1100ms | spring | `200 + i*110ms` |
| Success rings | stroke-dashoffset | 1300ms | out | `250 + i*150ms` |
| Range markers | left / width | 1000ms | spring | `350 + i*120 + j*140ms` |
| Donut segments | stroke-dasharray + offset | 1400ms | out | 350ms |
| Daily spend bars | height | 800ms | spring | `550 + i*(500/n)` ms |
| Skill bars | width | 1000ms | spring | `450 + i*70ms` |
| Table score rings / keyword bars | dashoffset / width | 1100 / 900ms | out | `600 + row*60ms` |

**Restart technique:** set every animated value to 0 with `transition: none`. Wait two `requestAnimationFrame`s, then set the target values with the transitions back on. Switching a metric tab replays **only** the bar chart.

**Hover dimming:** when a bar is hovered, the other bars go to 30% opacity over 180ms.

**Live dot:** the success status dot uses `box-shadow` pulse keyframes (`0 0 0 0 rgba(0,202,114,.55)` → `0 0 0 7px transparent`), 2s infinite.

Respect `prefers-reduced-motion`: skip the stagger, set durations to 0 and turn off shake.

### 3.3 Shake (Web Animations API)

```js
function shake(el, strong) {
  const a = strong ? 5 : 2;
  el.animate([
    { transform: 'translate(0,0) rotate(0)' },
    { transform: `translate(-${a}px,0) rotate(-${a*.4}deg)` },
    { transform: `translate(${a}px,0) rotate(${a*.4}deg)` },
    { transform: `translate(-${a*.6}px,0) rotate(-${a*.2}deg)` },
    { transform: `translate(${a*.3}px,0) rotate(0)` },
    { transform: 'translate(0,0) rotate(0)' }
  ], { duration: strong ? 420 : 300, easing: 'ease-out' });
}
```
- Hover on a button: **soft** shake (2px). Click: **strong** shake (5px).
- "Failed boards" KPI card: strong shake once after the counters finish, but only if the value is above 0.
- Settings: `hover + click` | `click only` | `off`.

---

## 4. Sound (Web Audio, no audio files)

Use one `AudioContext`, created or resumed on the first `pointerdown` because browsers block sound until the user interacts. Each sound is an oscillator plus a gain envelope: attack 8ms to `vol`, then an exponential decay to 0.0001 over `dur`.

```js
function tone(ctx, f, dur, type, vol, toF, delay = 0) {
  const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  if (toF) o.frequency.exponentialRampToValueAtTime(toF, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.05);
}
```

| Sound | Trigger | Recipe |
|---|---|---|
| Hover blip | hovering a button or tab | sine 1320→1760Hz, 70ms, vol .03 |
| Click thunk | clicking a button or tab | triangle 440→220Hz, 140ms, vol .09, plus sine 880→660Hz, 80ms, vol .035 (+10ms) |
| Replay chime | Replay button | sine C5 E5 G5 C6 (523/659/784/1047Hz), 300ms each, 70ms apart, vol .05 |
| Data tick | hovering a chart bar or skill bar | sine `320 + k*900` Hz (k = value / max), 50ms, vol .022 |
| Row tick | hovering a table row | sine 990Hz, 40ms, vol .014 |

Add a mute toggle (speaker icon button) and save the setting to `localStorage`.

---

## 5. Rules
- Use white cards on the `#F6F7FB` page. Avoid nested cards; inside a card, separate areas with a 1px `--border` line.
- Use saturated palette colors only for data marks, dots and small accents. Text is always navy or muted gray. Text on tinted backgrounds uses the dark `*-fg` of its semantic pair, never the saturated color.
- Show one primary (purple) button per view at most.
- Use tabular numbers everywhere. Shorten large numbers: `4.2K`, `12K`, `1.3M`.
- Never use the yellow `#FFCB00` for text or thin strokes because the contrast is too low.

---

## 6. Responsive (phone and tablet)

### 6.1 Breakpoints

| Name | Width | Tailwind |
|---|---|---|
| phone | `< 640px` | default (mobile-first) |
| tablet | `640–1023px` | `sm:` / `md:` |
| desktop | `>= 1024px` | `lg:` |

Build mobile-first: start with the phone styles and add `sm:`, `md:` and `lg:` styles on top. Colors, type roles, radius, shadows and motion stay the same at every size. Only layout, padding and a few sizes change.

### 6.2 Layout per breakpoint

| Area | Phone | Tablet | Desktop |
|---|---|---|---|
| Page padding | `20px 16px 40px` | `28px clamp(16px,4vw,40px) 64px` | same as tablet |
| Header actions | full-width row: segmented control stretches (`flex:1`), then 44px sound button and 44px icon-only Replay | inline, right side | inline |
| Last-run strip | padding `14px 16px`; counts in a 2-column grid under the status | wraps inline | single row |
| KPI grid | 2 columns, gap 10 | 3 columns | `auto-fit, minmax(190px,1fr)` (6 across) |
| KPI card | padding `14px 14px 12px`, value **24px**; delta badge moves under the value with “vs prev.” (hint hidden) | as desktop | padding `18/18/14`, value 30px, delta top-right |
| Activity chart | metric tabs in a **2×2 grid** (value 20px); plot 200px high; 34px y-axis; about 4 x-labels | tabs in one row; plot 240px | plot 250px; about 7 x-labels |
| Chart + funnel | stacked | stacked (each full width) | side by side (2 : 1) |
| Lambda cards | 1 column | 2 columns | `auto-fit, minmax(320px,1fr)` (3 across with AI) |
| AI usage card | 1 column | spans both columns (`grid-column: 1 / -1`); stats in 4 columns | 1 of 3; stats in 2 columns |
| Card padding | `18px 16px` | `20px 24px` | `20px 24px` |
| Recent jobs | **card list** (see 6.3); filter tabs stretch full width (36px) | table **without the Location column**; location goes in the sub-line; no horizontal scroll | full table, min-width 820px, scrolls sideways if needed |
| Jobs + skills | stacked | stacked | side by side (3 : 1) |

### 6.3 Phone job card

```
┌──────────────────────────────────────────────┐
│ Backend Engineer                [Tailor ...] │  15/600 title · status pill (flex:none)
│ Northwind Labs · London · Dec 3              │  12 muted
│ Keyword ▬▬▬▬▬▬▬▬▬▬▬ 80     AI ◔ 72     ⌄      │  6px bar · 24px ring · chevron
└──────────────────────────────────────────────┘
 expanded → AI advice label + source tag, advice text,
            skill chips, full-width 44px “Open posting” button
```
Padding `14px 16px`. Rows are separated by a 1px border. The open row uses the `--row-selected` background.

### 6.4 Touch behaviour

- **Detect touch with** `matchMedia('(hover: none)')`. When it matches:
  - turn **off** the hover blip, the soft hover shake and the row tick
  - keep the click sound and the strong shake on tap
  - add a short haptic `navigator.vibrate(8)` on tap where it's supported, unless shake is set to off
- Chart bars respond to **tap** as well as hover (`onClick` = same handler as `onMouseEnter`), and the tooltip stays until another bar is tapped.
- Copy says “tap” instead of “hover” or “click” on phone and touch devices.
- Minimum touch target is **44px** on phone: icon buttons are 44×44, segmented items 38px inside a 3px track, and the Open posting button is 44px.
- Keep the 7D / 14D / 21D range control in the header. Don't move it into a menu.

### 6.5 Motion on small screens

The timeline is the same as in §3.2. Bar stagger is calculated per bar (`i * 650 / barCount`), so it automatically compresses for 21 bars on a narrow screen. The tooltip moves inward near the edges (`translateX(-12%)` on the left 20%, `-88%` on the right 20%) so it never gets clipped.
