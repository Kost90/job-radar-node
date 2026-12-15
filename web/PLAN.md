# Frontend foundation in `web/`

Temporary file: delete it when step 2 is done.

## Context

Step 6 of `docs/dashboard.md`: a public, static Next.js page that shows `data/dashboard.json`. This plan sets the structure and one finished section to copy.

| Step | Who | What |
| --- | --- | --- |
| 1 | Claude, done | Sample data, corrections in `DESIGN.md` |
| 2 | **You** | Next.js, Tailwind, shadcn, design tokens, data loading and validation (proposal below) |
| 3 | Claude, once step 2 is done | Shared files, folder structure, KPI grid, tests |

**Decided**

- `web/` has its own `package.json` and lockfile; no npm workspaces.
- Static export. The browser fetches `/data/dashboard.json` through CloudFront, so new data needs no rebuild.
- Component folders are named by role: `ui`, `charts`, `dashboard`.
- Ranges are 7D / 14D / 21D, because the JSON holds 21 days.

## Target structure

```text
web/
  package.json  package-lock.json  next.config.ts  tsconfig.json  biome.json
  components.json  vitest.config.ts  DESIGN.md
  public/data/dashboard.json      sample data for local work
  src/
    app/
      layout.tsx  page.tsx  globals.css        tokens live in globals.css
    components/
      ui/          atoms: shadcn + own (card, badge, delta-badge)
      charts/      molecules: plain props in, SVG out (sparkline)
      dashboard/   organisms: know the dashboard data (dashboard, kpi-grid, kpi-card)
    hooks/         use-dashboard, use-count-up
    lib/
      constants.ts   all shared constants
      utils.ts       all shared helpers (shadcn's cn() lives here too)
      types.ts       all shared types and interfaces
      motion.ts      all shared animation constants
      schema.ts      Zod schema of dashboard.v1
      api.ts         loadDashboard()
  test/
```

Rules:

- **Imports go one way:** `dashboard` → `charts` → `ui` → `lib`. `ui` and `charts` never import dashboard types.
- **Shared files are for shared things.** Used in one file: keep it there. Used in a second file: move it to the matching `lib/` file. A component's own props type stays next to the component.
- **Colours, radii, shadows and easings live only in `globals.css`.** The TypeScript files refer to them as `var(--…)`, so no value exists twice.
- **Data types are inferred from the Zod schema**, never written by hand.

## Step 1: Claude (done)

- `public/data/dashboard.json`: made-up data for 2026-11-17 to 2026-12-07, with fake companies and `example.com` links. It includes two days without a run, a failed crawl, a day without matches, a failed batch with its retry, jobs without an AI score, a very long title and an empty location.
- `DESIGN.md`: `apply_now` → `apply_as_is` (the contract's value), and 30D → 21D.

## Step 2: you (proposal)

### 2.1 Next.js

`create-next-app` refuses a folder that already has files such as `DESIGN.md`. So create the app in a temporary folder and merge it into `web/`.

1. From the **repo root**, create the app in `web-new/`:

   ```bash
   npx create-next-app@latest web-new --ts --tailwind --biome --app --src-dir \
     --import-alias "@/*" --use-npm --disable-git --skip-install
   ```

2. Copy it into `web/`, check the result, then delete the temporary folder:

   ```bash
   rsync -a web-new/ web/
   ls -a web            # expect DESIGN.md and PLAN.md next to package.json and src/
   rm -rf web-new
   ```

3. Open `web/package.json` in the editor and change `"name": "web-new"` to `"name": "job-radar-web"`.

4. Install:

   ```bash
   cd web
   npm install
   npm install zod
   npm install -D vitest
   ```

Keep the TypeScript version that `create-next-app` picks. The root uses TypeScript 7, and it is not checked that Next's build supports it.

```ts
// next.config.ts
import type { NextConfig } from 'next';

const config: NextConfig = {
  output: 'export',
  turbopack: { root: process.cwd() }, // two lockfiles in the repo: do not let Next guess the root
};
export default config;
```

Scripts: `dev`, `build`, `typecheck` (`tsc --noEmit`), `lint` (`biome check .`), `test` (`vitest run`).

`biome.json`: start with `"root": false, "extends": "//"` to reuse the root style (single quotes, width 120). Set its own `files.includes`, because the root list does not cover `web/`, and turn on Tailwind directives in the CSS parser.

### 2.2 shadcn and tokens

In `web/`:

```bash
npx shadcn@latest init
npx shadcn@latest add button card badge
```

Add `tabs`, `table` and others when a section needs them. Then in `globals.css`:

- **Colours:** replace shadcn's `:root` colours with `DESIGN.md` §1.1, and map each one in `@theme inline`, e.g. `--color-chart-sky: var(--chart-sky)`. That gives you `bg-chart-sky`, `text-success-fg` and so on.
- **Radii, shadows, easings:** put them directly in `@theme static { … }`, not in `:root`. One definition then gives both a class (`shadow-card`, `rounded-card`, `ease-spring`) and a CSS variable.
- **Dark mode:** delete the `.dark` block; the design has no dark palette.
- **Fonts:** `Geist` and `Geist_Mono` from `next/font/google` in `layout.tsx`. They are downloaded at build time and served from your own site.

### 2.3 Validation: `src/lib/schema.ts`

Copy only the `dashboard.v1` part of the root `src/contracts.ts` (`DashboardV1Schema` and what it uses), still with `zod/mini` to keep the browser bundle small. Don't import across folders: `web/` would then need the root's `node_modules`.

The copy cannot drift unnoticed, because a test runs it against the shared fixtures, as the other contract consumers do:

```ts
// test/schema.test.ts: files come from ../contracts/fixtures/dashboard.v1.*.json
// valid-*   -> DashboardV1Schema.safeParse(json).success === true
// invalid-* -> false
```

### 2.4 Loading: `src/lib/api.ts` and `src/hooks/use-dashboard.ts`

```ts
// api.ts
export async function loadDashboard(signal: AbortSignal): Promise<Dashboard> {
  const res = await fetch('/data/dashboard.json', { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
  if (!res.ok) throw new Error(`dashboard.json: HTTP ${res.status}`);
  return DashboardV1Schema.parse(await res.json());
}
```

```ts
// use-dashboard.ts ('use client')
type State = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: Dashboard };
// useEffect: create an AbortController, call loadDashboard, set the state, abort on unmount.
// Ignore errors after an abort. Return { state, retry }; retry powers a "Try again" button.
```

- One request per visit, so no SWR or React Query.
- `page.tsx` stays a server component and renders `<Dashboard />`, the only place that calls the hook. Sections get plain props, so they are easy to test and reuse.
- The `Dashboard` type is `z.infer<typeof DashboardV1Schema>`, exported from `lib/types.ts`.

**Step 2 is done when** `npm run dev` shows something from the sample JSON, and `npm run build` creates `web/out/`.

## Step 3: Claude, after your setup

**Shared files**

- `constants.ts`: `RANGES` (7, 14, 21), `DEFAULT_RANGE`, and `METRICS`: one list with key, label, hint, colour and "an increase is bad" for the six counts. KPI cards, the activity chart and the funnel will all use it. Labels follow `docs/dashboard.md`: "postings scanned", "matches". Your data URL and timeout move here too.
- `utils.ts`: next to `cn()`, number formatting (`4.2K`), `daysInRange()`, `sumMetric()`, `percentChange()`, `shake()`.
- `types.ts`: types inferred from the schema, plus `MetricKey`, `Range`.
- `motion.ts`: durations, delays and staggers from `DESIGN.md` §3.2, `easeOutExpo`.

**KPI grid**

- `dashboard/dashboard.tsx`: loading, error and ready states; passes props to the sections. If you already created it, I extend yours.
- `dashboard/kpi-grid.tsx`, `dashboard/kpi-card.tsx`, `charts/sparkline.tsx`, `ui/delta-badge.tsx`, `hooks/use-count-up.ts`.
- Each card shows the sum over the range, a sparkline and the change from the previous period.
- Days are picked by calendar date (UTC, ending at `generatedAt`), not with `slice(-7)`: `daily` has no entry for a day without runs. Missing days count as 0.
- The change shows only for 7D. It is a dash for 14D and 21D, and when the previous value is 0. More failed boards is red.
- Responsive sizes from §6.2; motion from §3.2, off with `prefers-reduced-motion`.
- Animations use CSS keyframes and restart by changing a React `key`, instead of the two-`requestAnimationFrame` reset in §3.2. Same result, less code.
- The grid starts at `DEFAULT_RANGE`. The header with the range control, Replay and sound is yours to build.

**Tests and root config**

- `web/test/`: range selection with missing days, sums, change, formatting; the sample JSON passes the schema. Plus the fixture test from 2.3 if you have not added it.
- Root `package.json`: `test` and `test:watch` get `--dir test`. The root has no vitest config, so it would otherwise pick up `web/`'s tests.

**Not included:** the other sections, sound, CI/CD and docs (steps 7 and 8 of `docs/dashboard.md`).

## Verification

- In `web/`: `npm run typecheck && npm run lint && npm test && npm run build`, and `out/index.html` exists.
- In the root: `npm run typecheck && npm run lint && npm test` still pass and run only the root tests.
- In the browser with the sample data: the KPI grid at 375, 768 and 1360 px, with reduced motion on, with `dashboard.v1.valid-empty.json` as the data, and with the JSON missing (error state).
