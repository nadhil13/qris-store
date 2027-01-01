import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { beginLoading, watchProductPhotos } from '../scripts/core/loading.js';

test('fast loads never flash a skeleton and a stale result cannot clear a newer load', async () => {
  const attrs = new Map();
  const box = {
    setAttribute(key, value) { attrs.set(key, value); },
    removeAttribute(key) { attrs.delete(key); }
  };
  const quick = beginLoading(box, 'rows');
  assert.equal(attrs.get('aria-busy'), 'true');
  assert.equal(attrs.has('data-skeleton'), false);
  quick();
  assert.equal(attrs.size, 0);

  const older = beginLoading(box, 'rows');
  const newer = beginLoading(box, 'report');
  try {
    await delay(175);
    older();
    assert.equal(attrs.get('data-skeleton'), 'report');
    assert.equal(attrs.get('aria-busy'), 'true');
  } finally { newer(); }
  assert.equal(attrs.size, 0);
});

test('failed photos leave the loading state and recover when a replacement loads', () => {
  const states = new Set();
  const events = {};
  const target = {
    tagName:'IMG', complete:false, naturalWidth:0,
    parentElement: {
      matches: () => true,
      classList: { toggle: (key,on) => on ? states.add(key) : states.delete(key) }
    }
  };
  watchProductPhotos({
    images:[target],
    addEventListener(type,listener) { events[type] = listener; }
  });
  assert.deepEqual([...states], ['photo-loading']);
  target.complete = true;
  events.error({target});
  assert.deepEqual([...states], ['photo-unavailable']);
  target.naturalWidth = 400;
  events.load({target});
  assert.equal(states.size, 0);
});
