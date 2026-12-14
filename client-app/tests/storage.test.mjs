import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const { loadCustomCss, saveCustomCss } = await import('../src/storage.ts');

test('loadCustomCss returns disabled empty config by default and on malformed JSON', () => {
  store.clear();
  assert.deepEqual(loadCustomCss(), { enabled: false, css: '' });

  localStorage.setItem('flprog_client_custom_css_v1', '{not valid json');
  assert.deepEqual(loadCustomCss(), { enabled: false, css: '' });

  localStorage.setItem('flprog_client_custom_css_v1', 'null');
  assert.deepEqual(loadCustomCss(), { enabled: false, css: '' });
});

test('saveCustomCss and loadCustomCss round-trip enabled state and CSS text', () => {
  store.clear();
  saveCustomCss({ enabled: true, css: '.cl-card { border-radius: 20px; }' });
  assert.deepEqual(loadCustomCss(), { enabled: true, css: '.cl-card { border-radius: 20px; }' });

  saveCustomCss({ enabled: false, css: 'body { color: red; }' });
  assert.deepEqual(loadCustomCss(), { enabled: false, css: 'body { color: red; }' });
});
