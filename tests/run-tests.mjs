import { spawnSync } from 'node:child_process';

// Each suite owns its browser mocks, timers and process lifetime.
const suites = [
  'qris.test.mjs',
  'accessibility.test.mjs',
  'test-qris-render.mjs',
  'checkout-flow.test.mjs',
  'core-store.test.mjs',
  'catalog-contract.test.mjs',
  'verify-assets.mjs',
  'frontend-recovery.test.mjs',
  'frontend-ui-recovery.test.mjs',
  'production-mode.test.mjs',
  'vercel-routes.test.mjs',
  'qris-webhook-and-realtime.test.mjs'
];
const result = spawnSync(process.execPath, ['--test', ...suites.map(name => 'tests/' + name)], {
  cwd: new URL('../', import.meta.url),
  stdio: 'inherit'
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
