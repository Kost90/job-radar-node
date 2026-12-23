# Job Radar: web

The public dashboard of the [job-radar](../README.md) pipeline: [live](https://d33g51rhl8406u.cloudfront.net/?range=21).

Next.js 16 (App Router, static export), React 19, TypeScript, Tailwind CSS 4, shadcn/ui on Base UI, Zod, Vitest and Biome.

## How it works

- `next build` writes a static site to `out/`. It is served from a private S3 bucket through CloudFront.
- The browser fetches `/data/dashboard.json` and validates it with Zod ([src/lib/schema.ts](src/lib/schema.ts)), so new data needs no rebuild. The file follows the [`dashboard.v1`](../contracts/dashboard.v1.schema.json) contract and is written by the dashboard Lambda.
- The 7, 14 or 21-day range lives in the URL (`?range=`), and the browser computes the cards for that range from the daily data.
- Charts are plain SVG and CSS, with no chart library. They are hidden from screen readers, which get the same numbers as text or tables.

## Structure

Components follow Atomic Design; calculations are pure functions in `lib/`, tested without a DOM.

```text
src/
  app/                    layout, page, global styles and tokens
  components/
    ui/                   atoms: badge, button, score ring, sparkline
    molecules/            KPI card, Lambda card, bar plot, job row
    organisms/            sections: activity, AI usage, Lambdas, recent jobs
    templates/            the dashboard page
  hooks/                  data fetching, range in the URL, sound
  lib/                    schema, range selection, chart maths, formatting
test/                     unit tests of lib/
```

[DESIGN.md](DESIGN.md) is the design spec: tokens, components, motion and breakpoints.

## Commands

```bash
npm ci
npm run dev         # http://localhost:3000, with the sample data in public/data/
npm run build       # static export to out/
npm run typecheck && npm run lint && npm test
```
