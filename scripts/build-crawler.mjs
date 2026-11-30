// Builds the Go crawler for Lambda (provided.al2023, arm64) into crawler/dist/bootstrap.
// Same flags on every OS, so the binary (and the zip hash Terraform compares) changes only with the code.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';

const BUDGET_MB = 20;

rmSync('crawler/dist', { recursive: true, force: true });
mkdirSync('crawler/dist');

execFileSync(
  'go',
  [
    'build',
    '-trimpath', // no local paths in the binary
    '-buildvcs=false', // no commit hash: a docs-only commit must not change the binary
    '-tags',
    'lambda.norpc', // provided.al2023 talks to the Runtime API, the RPC mode of go1.x is dead code
    '-ldflags=-s -w', // no symbol table or DWARF: smaller binary, faster cold start
    '-o',
    'dist/bootstrap',
    './cmd/lambda',
  ],
  {
    cwd: 'crawler',
    stdio: 'inherit',
    env: { ...process.env, GOOS: 'linux', GOARCH: 'arm64', CGO_ENABLED: '0' },
  },
);

const mb = statSync('crawler/dist/bootstrap').size / 1024 / 1024;
console.log(`crawler/dist/bootstrap: ${mb.toFixed(1)} MB (budget ${BUDGET_MB} MB)`);
if (mb > BUDGET_MB) {
  console.error('Crawler binary is over budget: check what crawler/go.mod pulls in.');
  process.exit(1);
}
