/**
 * Release 34 — western-digit display and RTL bidi isolation regression tests.
 * Display only: stored values, inputs and CSV export keep original formats.
 * Run: node --test tests/numbers-rtl.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const app = read('index.html'), projects = read('projects.js'),
  bankImport = read('bank-statement-import.js'), cloud = read('cloud-sync.js'),
  worker = read('sw.js'), readme = read('README-AR.txt');
const displaySources = [['index.html', app], ['projects.js', projects],
  ['bank-statement-import.js', bankImport], ['cloud-sync.js', cloud]];

function formatters() {
  const match = app.match(/const DISPLAY_LOCALE=[\s\S]*?;\nconst el=/);
  assert.ok(match, 'central display formatters missing');
  const source = match[0].replace(/;\nconst el=$/, ';');
  return new Function(source + ';return {DISPLAY_LOCALE,money,amt,signedAmt,signedMoney,pctText,dateText}')();
}

test('display locale is western digits with Arabic labels everywhere', () => {
  for (const [name, source] of displaySources) {
    assert.ok(!source.includes("'ar-SA'"), name + ' still formats with plain ar-SA (eastern digits)');
    assert.ok(!source.includes('"ar-SA"'), name + ' still formats with plain ar-SA (eastern digits)');
  }
  assert.match(app, /DISPLAY_LOCALE='ar-SA-u-nu-latn'/);
  assert.match(bankImport, /DISPLAY_LOCALE = 'ar-SA-u-nu-latn'/);
  assert.match(cloud, /toLocaleTimeString\('ar-SA-u-nu-latn'/);
  assert.match(app, /toLocaleDateString\('ar-SA-u-nu-latn',dateOptions\)/);
});

test('amounts, signs, percents and dates are bidi-isolated western-digit text', () => {
  const f = formatters();
  assert.equal(f.DISPLAY_LOCALE, 'ar-SA-u-nu-latn');
  assert.equal(f.money(8000), '\u20678,000 ر.س\u2069');
  assert.equal(f.money(0), '\u20670 ر.س\u2069');
  assert.equal(f.amt(25.5), '\u206725.5\u2069');
  assert.equal(f.signedAmt('+', 8000), '\u2067+8,000\u2069');
  assert.equal(f.signedAmt('−', 25), '\u2067−25\u2069');
  assert.equal(f.signedMoney('+', 8000), '\u2067+8,000 ر.س\u2069');
  assert.equal(f.pctText(100), '\u2067100%\u2069');
  assert.equal(f.dateText('2026-12-23'), '\u206723 ديسمبر 2026\u2069');
  assert.equal(f.dateText(''), '');
  assert.equal(f.dateText('غير محدد'), 'غير محدد');
  for (const value of [f.money(1234567.89), f.dateText('2026-01-05')])
    assert.ok(!/[٠-٩]/.test(value), 'eastern digit leaked into display: ' + value);
});

test('displayed percents and raw dates go through the unified helpers', () => {
  // Remaining ${...}% interpolations are CSS conic-gradient stops, not displayed text.
  const percentText = [...app.matchAll(/\$\{[^}]+\}%/g)]
    .filter(m => !/width:|color-mix|conic/.test(app.slice(Math.max(0, m.index - 40), m.index)))
    .map(m => m[0]);
  assert.deepEqual(percentText.filter(s => !/start|end|angle|pct\)\.toFixed/.test(s)), []);
  assert.ok((app.match(/pctText\(/g) || []).length >= 5, 'pctText not used for displayed percents');
  assert.ok((app.match(/dateText\(/g) || []).length >= 8, 'dateText not used for displayed dates');
  assert.match(projects, /dateText\(e\.date\)/);
  assert.match(bankImport, /dateText\(row\.date\)/);
  assert.match(bankImport, /dateText\(summary\.firstDate\)/);
});

test('storage, inputs and CSV formats are untouched by display formatting', () => {
  assert.ok(app.includes("const KEY='masareefi_v2_official'"));
  assert.ok(app.includes("const DB_NAME='masareefi_v2_receipts_official'"));
  assert.match(app, /t\.date,t\.type==='income'\?'دخل':'مصروف',t\.category,t\.note,t\.amount/);
  assert.match(app, /type="date" required value="\$\{safe\(t\.date\)\}"/);
});

test('release 34 version, cache and readme agree', () => {
  assert.match(app, /الإصدار 36 · 23 ديسمبر 2026/);
  assert.match(app, /ما الجديد في الإصدار 36؟/);
  assert.match(worker, /masareefi-official-shell-v36-20261223-r1/);
  assert.match(readme, /الإصدار الرسمي 36 \(23 ديسمبر 2026\)/);
});
