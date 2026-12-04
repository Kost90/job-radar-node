import { rm, stat } from 'node:fs/promises';
import { analyzeMetafile, build } from 'esbuild';

const BUDGET_KB = 1024;

// One bundle per Node function. Each output folder is zipped whole by Terraform (infra/lambda.tf), so they never nest.
const BUNDLES = [
  { name: 'processor', entry: 'src/handler.ts', outdir: 'dist' },
  { name: 'dashboard', entry: 'src/dashboard/handler.ts', outdir: 'dist-dashboard' },
];

async function bundle({ name, entry, outdir }) {
  await rm(outdir, { recursive: true, force: true });
  const outfile = `${outdir}/index.mjs`;
  const result = await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    minify: true,
    sourcemap: true,
    sourcesContent: false,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    // prefer ESM builds (dist-es) over CommonJS (dist-cjs): esbuild can tree-shake them
    mainFields: ['module', 'main'],
    legalComments: 'none',
    metafile: true,
    // some CommonJS dependencies call require(); give them one inside the ESM bundle
    banner: {
      js: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);",
    },
  });

  if (process.env.ANALYZE) console.log(await analyzeMetafile(result.metafile));

  const kb = (await stat(outfile)).size / 1024;
  console.log(`${outfile} (${name}): ${kb.toFixed(1)} KB (budget ${BUDGET_KB} KB)`);
  return kb <= BUDGET_KB;
}

let ok = true;
for (const b of BUNDLES) ok = (await bundle(b)) && ok;
if (!ok) {
  console.error('A bundle is over budget. Run ANALYZE=1 npm run build to see what grew.');
  process.exit(1);
}
