/**
 * Release 35 — five-item bottom navigation, central add action, grouped More
 * page and settings cleanup. Navigation only: page names, storage keys and
 * financial logic are unchanged.
 * Run: node --test tests/navigation.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const app = read('index.html'), worker = read('sw.js'), readme = read('README-AR.txt');

const section = id => {
  const start = app.indexOf(`<section class="page" id="p-${id}">`);
  assert.ok(start >= 0, 'missing page p-' + id);
  const end = app.indexOf('</section>', start);
  return app.slice(start, end);
};
const goTargets = html => [...html.matchAll(/data-go="([^"]+)"/g)].map(m => m[1]);

test('bottom bar has exactly five items in the approved order', () => {
  const nav = app.match(/<nav class="bottom" aria-label="التنقل">([\s\S]*?)<\/nav>/);
  assert.ok(nav, 'bottom nav missing');
  const buttons = [...nav[1].matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length, 5);
  assert.deepEqual(goTargets(nav[1]), ['home', 'transactions', 'savings', 'more']);
  const labels = buttons.map(b => b[1].replace(/<[^>]+>/g, '').trim());
  assert.deepEqual(labels, ['⌂الرئيسية', '⇄المعاملات', '＋إضافة', '▣الادخار', '☰المزيد']);
});

test('central add button opens the existing entry dialog, not a page', () => {
  const nav = app.match(/<nav class="bottom"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.match(nav, /class="bottom-add" data-open-entry="expense"/);
  assert.ok(!/bottom-add[^>]*data-go=/.test(nav), 'add button must not navigate');
  // The entry controller already handles data-open-entry from any page and
  // leaves the current page untouched on close/save.
  assert.match(app, /closest\('\[data-open-entry\]'\)/);
  assert.match(app, /id="entryFullV13"/);
});

test('More page groups every moved section', () => {
  const more = section('more');
  for (const group of ['أموالي', 'أعمالي وممتلكاتي', 'التطبيق']) {
    assert.ok(more.includes('<h3>' + group + '</h3>'), 'missing group ' + group);
  }
  assert.deepEqual(goTargets(more),
    ['reports', 'budget', 'goals', 'receivables', 'debts', 'incomeLedger', 'assets', 'receipts', 'settings']);
});

test('settings keeps only real settings', () => {
  const settings = section('settings');
  for (const moved of ['reports', 'budget', 'goals', 'debts', 'incomeLedger', 'receipts']) {
    assert.ok(!settings.includes(`data-go="${moved}"`), moved + ' still in settings');
  }
  for (const kept of ['manageCategories', 'merchantLogosSettingsV17', 'themeColors',
    'paydaySettings', 'smartPasteSettingsOpen', 'shortcutHelpV16',
    'financeSyncSettingsV19']) {
    assert.ok(settings.includes(`id="${kept}"`), kept + ' missing from settings');
  }
  assert.ok(settings.includes('data-go="backup"'), 'backup entry missing from settings');
  assert.match(settings, /ما الجديد في الإصدار 37؟/);
});

test('every page still exists and stays reachable by its original name', () => {
  for (const page of ['home', 'transactions', 'savings', 'receivables', 'budget',
    'goals', 'debts', 'assets', 'reports', 'incomeLedger', 'more', 'settings',
    'receipts', 'backup']) {
    assert.ok(app.includes(`id="p-${page}"`), 'missing page ' + page);
  }
  // goto() still switches pages by name; More children highlight More.
  assert.match(app, /p\.id==='p-'\+name/);
  assert.match(app, /\['reports','budget','goals','receivables','debts','incomeLedger','assets','receipts','settings','backup','more'\]\.includes\(name\)\?'more':name/);
  assert.match(app, /querySelectorAll\('\.bottom \[data-go\]'\)/);
});

test('unnamed duplicate header shortcuts are gone', () => {
  const header = app.slice(app.indexOf('<header'), app.indexOf('</header>'));
  assert.ok(!header.includes('class="iconbtn"'), 'header shortcut icons remain');
});

test('release 37 markers and untouched storage keys', () => {
  assert.match(app, /الإصدار 37 · 23 ديسمبر 2026/);
  assert.match(worker, /masareefi-official-shell-v37-20261223-r1/);
  assert.match(readme, /الإصدار الرسمي 37/);
  assert.match(app, /const KEY='masareefi_v2_official'/);
  assert.match(app, /masareefi_v2_receipts_official/);
});
