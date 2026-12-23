/**
 * Release 37 — UX phases 4+5 together: visual safety and labels, entry and
 * reports polish, guided empty states, onboarding, accessibility.
 * Display/paths only: storage keys, backup format, restore/sync logic and
 * calculations are unchanged (one new dismissal flag inside the data object).
 * Run: node --test tests/ux-phase4-5.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const app = read('index.html'), worker = read('sw.js'), readme = read('README-AR.txt');

const section = id => {
  const start = app.indexOf(`<section class="page" id="p-${id}">`);
  assert.ok(start >= 0, 'missing page p-' + id);
  return app.slice(start, app.indexOf('</section>', start));
};
const fnSource = name => {
  const m = app.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'));
  assert.ok(m, 'missing function ' + name);
  return m[0];
};

test('danger zone sits at the bottom of settings, away from daily options', () => {
  const settings = section('settings');
  const zone = settings.indexOf('منطقة خطرة');
  assert.ok(zone > settings.indexOf('financeSyncSettingsV19'), 'danger zone must come after daily settings');
  assert.ok(settings.includes('id="clearSavingsHistory"'), 'clear savings moved into danger zone');
  assert.match(settings, /استعادة نسخة \(تستبدل بياناتك الحالية\)/);
  assert.ok(!section('savings').includes('clearSavingsHistory'),
    'clear-savings button must leave the savings page');
});

test('clear-savings button hides when the savings log is empty', () => {
  assert.match(app, /id="clearSavingsHistory" hidden/);
  assert.match(app, /dangerBtn\.hidden=!data\.savings\.length/);
});

test('clear savings requires typing the confirmation word before consent', () => {
  const source = fnSource('clearSavingsHistory');
  assert.match(source, /clearSavingsConfirmWord/);
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { textContent: '', value: '', disabled: false, onclick: null, oninput: null });
    return nodes.get(id);
  };
  const initial = { savings: [{ id: 'd', amount: 100 }], transactions: [{ id: 'keep' }] };
  let saved = null;
  const context = {
    data: structuredClone(initial), KEY: 'test-only', el: node, openModal() {},
    confirm: () => true,
    clearedSavingsSnapshot: state => ({ ...state, savings: [] }),
    localStorage: { setItem(k, v) { saved = JSON.parse(v); } },
    closeModal() {}, render() {}, window: {}, download() {},
  };
  vm.createContext(context);
  vm.runInContext(source + ';clearSavingsHistory()', context);
  // No word typed: even with consent, nothing is deleted.
  node('clearSavingsExecute').onclick();
  assert.deepEqual(context.data, initial);
  assert.equal(saved, null);
  // Wrong word: still blocked.
  node('clearSavingsConfirmWord').value = 'احذف';
  node('clearSavingsExecute').onclick();
  assert.deepEqual(context.data, initial);
  // Exact word: the existing flow proceeds and only savings are cleared.
  node('clearSavingsConfirmWord').value = ' حذف ';
  node('clearSavingsExecute').onclick();
  assert.equal(context.data.savings.length, 0);
  assert.deepEqual(saved.transactions, initial.transactions);
});

test('backup page uses plain labels and a designed file picker', () => {
  const backup = section('backup');
  for (const label of ['حفظ نسخة احتياطية', 'استعادة نسخة', 'اختيار ملف النسخة']) {
    assert.ok(backup.includes(label), 'missing label ' + label);
  }
  assert.ok(backup.includes('id="restoreFile"'), 'restore input id preserved');
  assert.ok(backup.includes('id="shareBackup"') && backup.includes('id="downloadBackup"'));
  // Restore logic and sync hold untouched.
  assert.match(app, /async function importAll\(file\)/);
  assert.equal((app.match(/onBulkRestore/g) || []).length, 3);
});

test('debt labels explain the difference; paste and empty-home texts are clear', () => {
  assert.ok(section('receivables').includes('<h2>ديون لي</h2>'));
  assert.ok(section('receivables').includes('＋ دين لي'));
  assert.ok(section('debts').includes('<h2>ديون عليّ والأقساط</h2>'));
  assert.ok(section('debts').includes('＋ دين عليّ'));
  assert.ok(!app.includes('＋ التزام'), 'ambiguous commitment label remains');
  assert.match(app, /لصق رسالة<\/span><small class="paste-hint">لرسائل البنك<\/small>/);
  assert.ok(!app.includes('من شريط الإدخال'), 'stale empty-state text remains');
  assert.match(app, /اضغط زر «إضافة» في الأسفل أو «إضافة عملية»/);
});

test('entry form has exactly one save button and resets the category icon', () => {
  assert.ok(!app.includes('entryCardSave'), 'duplicate card save button remains');
  assert.equal((app.match(/id="entrySaveV13"/g) || []).length, 1);
  // Pad collapses around the save button while typing the note.
  assert.match(app, /\.entry-v13\.note-focused \.entry-v13-pad button:not\(#entrySaveV13\)\{display:none!important\}/);
  // Icon follows the type when no category is chosen (no coffee icon for income).
  assert.match(app, /type==='income'\?'الراتب':'تصنيف'/);
});

test('undo removes only the exact just-added transaction', () => {
  const plan = new Function(fnSource('undoSavedTxPlan') + ';return undoSavedTxPlan')();
  const tx = { id: 'a', type: 'expense', amount: 25, category: 'الطعام / قهوة' };
  const other = { id: 'b', type: 'income', amount: 8000, category: 'الراتب' };
  const snapshot = JSON.stringify(tx);
  const ok = plan([tx, other], 'a', snapshot);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.transactions, [other]);
  // Edited meanwhile: refuse, delete nothing.
  const edited = { ...tx, amount: 30 };
  assert.deepEqual(plan([edited, other], 'a', snapshot), { ok: false, reason: 'changed' });
  // Already gone: refuse.
  assert.deepEqual(plan([other], 'a', snapshot), { ok: false, reason: 'missing' });
  assert.match(app, /حُفظت العملية ✓/);
  assert.match(app, /id="savedToastUndo">تراجع</);
});

test('onboarding card shows only for a brand-new, non-dismissed user', () => {
  const visible = new Function(fnSource('onboardingVisible') + ';return onboardingVisible')();
  const empty = { transactions: [], savings: [], receivables: [], debts: [], goals: [] };
  assert.equal(visible(empty), true);
  assert.equal(visible({ ...empty, onboardingDismissedV37: true }), false);
  assert.equal(visible({ ...empty, transactions: [{ id: 'x' }] }), false);
  assert.equal(visible({ ...empty, savings: [{ id: 'x' }] }), false);
  assert.match(app, /onboardingDismissedV37:false/);
  assert.match(app, /data\.onboardingDismissedV37=true;persist\(\)/);
  for (const step of ['ضبط دورة الراتب', 'إضافة الدخل', 'إضافة أول مصروف']) {
    assert.ok(app.includes(step), 'missing onboarding step ' + step);
  }
});

test('reports carry currency, fixed income/expense colors and bar values', () => {
  assert.match(app, /txt\('reportExp',money\(exp\)\);txt\('reportInc',money\(inc\)\);txt\('reportNet',money\(net\)\)/);
  assert.match(app, /report-donut-center"><span>\$\{money\(exp\)\}/);
  assert.match(app, /--income-color:#1e7d32;--expense-color:#c0392b/);
  assert.match(app, /monthly-legend/);
  assert.match(app, /monthvalues/);
  assert.match(app, /دخل \$\{signedMoney\('\+',x\.income\)\}/);
  // Home donut shares the reports palette instead of green shades.
  assert.match(app, /const colors=expenseColors;/);
  // Transaction rows carry sign and word, not color alone.
  assert.match(app, /class="tx-kind">\$\{label\}<\/span>/);
});

test('guided empty states offer a start action', () => {
  assert.match(app, /id="emptyAddReceivable"/);
  assert.match(app, /id="emptyAddDebt"/);
  assert.match(app, /لا فواتير مرفقة بعد\. افتح أي مصروف من المعاملات/);
});

test('release 37 markers and untouched storage keys', () => {
  assert.match(app, /الإصدار 37 · 23 ديسمبر 2026/);
  assert.match(app, /ما الجديد في الإصدار 37؟/);
  assert.match(worker, /masareefi-official-shell-v37-20261223-r1/);
  assert.match(readme, /الإصدار الرسمي 37 \(23 ديسمبر 2026\)/);
  assert.match(app, /const KEY='masareefi_v2_official'/);
  assert.match(app, /masareefi_v2_receipts_official/);
  assert.ok(!app.includes('localStorage.clear()'));
});
