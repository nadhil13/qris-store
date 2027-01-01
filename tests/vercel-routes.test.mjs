import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';

test('Vercel Hobby deploys at most 12 functions and only API handlers', async () => {
  const api = new URL('../api/', import.meta.url);
  const files = await readdir(api, { recursive: true });
  const routes = files.map(file => file.replaceAll('\\', '/')).filter(file =>
    /\.(?:js|mjs|ts|tsx)$/.test(file) && !file.endsWith('.d.ts') &&
    !file.split('/').some(part => /^[_.]/.test(part))
  );
  assert.ok(routes.length <= 12, 'Vercel Hobby limit exceeded: ' + routes.join(', '));
  for (const route of routes) {
    const handler = await import(new URL(route, api));
    assert.equal(typeof handler.default, 'function', route + ' must export an API handler');
  }
});
