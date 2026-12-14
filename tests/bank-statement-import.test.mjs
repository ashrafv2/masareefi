import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const api = require('../bank-statement-import.js');
const copy = value => JSON.parse(JSON.stringify(value));
const categories = { expense: ['الطعام', 'السيارة / بنزين', 'الصحة / صيدلية', 'أخرى'], income: ['راتب', 'أخرى'] };
const baseline = () => ({
  transactions: [{ id: 'existing', date: '2026-02-01', type: 'expense', amount: 13, category: 'أخرى', note: 'متجر سابق', method: 'cash' }],
  savings: [{ id: 'saving', amount: 1500, type: 'deposit', account: 'bank' }],
  savingAccounts: [{ id: 'bank', name: 'حساب ادخار' }],
  receivables: [{ id: 'owed', remaining: 500 }], debts: [{ id: 'debt', remaining: 1200 }],
  incomeAssets: [{ id: 'asset', purchaseCost: 3000 }], budgets: { 'أخرى': 300 },
  themeColor: '#abcdef', extraSetting: { retained: true }
});
const documentOf = (rows = []) => ({
  bank: 'snb',
  rows: rows.map((row, index) => ({
    sourceIndex: index, sourcePage: 1, rowKey: 'synthetic-row-' + index,
    date: '2026-02-12', description: 'شراء نقاط بيع تجريبي فقط',
    merchant: 'متجر الاختبار', amountCents: -2500, balanceCents: 100000,
    mcc: '5411', reviewReasons: [], ...row
  })),
  summary: { count: rows.length, totalDebitsCents: 0, totalCreditsCents: 0, failedBalanceChecks: 0 },
  warnings: [],
  source: { bank: 'snb', fileHash: 'a'.repeat(64), statementHash: 'b'.repeat(64), accountKey: 'synthetic-account', accountLabel: '•••• 0000' }
});
function setup(initial = baseline(), extras = {}) {
  let state = copy(initial), stored = JSON.stringify(state), serial = 0;
  const counts = { writes: 0, notifies: 0 };
  let quota = false;
  const host = api.createHost({
    getState: () => state,
    setState: next => { state = next; },
    readStorage: () => stored,
    writeStorage: value => { if (quota) throw Error('storage-full'); counts.writes++; stored = value; },
    makeId: () => 'generated-' + (++serial),
    onCommit: () => { counts.notifies++; },
    hasReceipts: async () => false,
    ...extras
  });
  return {
    host, counts, state: () => state, stored: () => stored,
    setQuota: value => { quota = value; }, externalStorage: value => { stored = value; }
  };
}
function importOne(env, parsed = documentOf([{}])) {
  const before = env.host.snapshot();
  const drafts = api.prepareRows(parsed, before.state, categories);
  return { parsed, drafts, result: env.host.commit(parsed, drafts, before, categories) };
}

test('two legitimate charges with the same merchant, date and amount both remain selected', () => {
  const parsed = documentOf([{}, {}]), env = setup(), before = env.host.snapshot();
  const drafts = api.prepareRows(parsed, before.state, categories);
  assert.deepEqual(drafts.map(row => [row.duplicate, row.selected]), [['new', true], ['new', true]]);
  const result = env.host.commit(parsed, drafts, before, categories);
  assert.equal(result.count, 2);
  assert.notEqual(env.state().transactions[0].id, env.state().transactions[1].id);
  assert.notEqual(env.state().transactions[0].statementSource.rowKey, env.state().transactions[1].statementSource.rowKey);
});

test('preview does not mutate existing records, categories, savings or custom state', () => {
  const state = baseline(), before = JSON.stringify(state), choices = copy(categories);
  api.prepareRows(documentOf([{}, { amountCents: 2000, description: 'مبلغ وارد' }]), state, choices);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(choices, categories);
});

test('incoming money, transfers, cash withdrawals, refunds and card repayments are excluded by default', () => {
  const parsed = documentOf([
    { amountCents: 5000, description: 'راتب شهري' },
    { description: 'حوالة صادرة إلى حساب آخر' },
    { description: 'ATM cash withdrawal' },
    { description: 'Refund adjustment', amountCents: 1200 },
    { description: 'سداد بطاقة ائتمان' }
  ]);
  const drafts = api.prepareRows(parsed, baseline(), categories);
  assert.ok(drafts.every(row => row.selected === false && row.reviewReasons.length > 0));
});

test('MCC and remembered merchant classifications use only currently available categories', () => {
  const state = baseline();
  state.transactions.unshift({ id: 'custom', type: 'expense', note: 'متجر الاختبار', category: 'الصحة / صيدلية' });
  let row = api.prepareRows(documentOf([{}]), state, categories)[0];
  assert.equal(row.category, 'الصحة / صيدلية');
  row = api.prepareRows(documentOf([{ mcc: '5541' }]), state, { expense: ['السيارة / بنزين', 'أخرى'], income: ['أخرى'] })[0];
  assert.equal(row.category, 'السيارة / بنزين');
});

test('append preserves every existing store and custom metadata', () => {
  const initial = baseline(), env = setup(initial);
  const { result } = importOne(env);
  assert.equal(result.count, 1);
  assert.deepEqual(env.state().transactions.slice(1), initial.transactions);
  for (const key of Object.keys(initial).filter(key => key !== 'transactions')) assert.deepEqual(env.state()[key], initial[key]);
  assert.equal(env.counts.writes, 1);
  assert.equal(env.counts.notifies, 1);
});

test('raw statement descriptions, account labels and extra source fields are never persisted', () => {
  const parsed = documentOf([{ description: 'PRIVATE_RAW_DESCRIPTION_989', merchant: 'متجر <script>مثال</script>' }]);
  parsed.source.accountLabel = 'PRIVATE_ACCOUNT_LABEL';
  parsed.source.privateValue = 'PRIVATE_SOURCE_FIELD';
  const env = setup();
  importOne(env, parsed);
  const text = env.stored();
  assert.doesNotMatch(text, /PRIVATE_RAW_DESCRIPTION|PRIVATE_ACCOUNT_LABEL|PRIVATE_SOURCE_FIELD/);
  const source = env.state().transactions[0].statementSource;
  assert.deepEqual(Object.keys(source).sort(), ['accountKey', 'bank', 'fileHash', 'rowKey', 'statementHash', 'version'].sort());
  assert.equal(JSON.parse(JSON.stringify(env.state())).transactions[0].statementSource.statementHash, parsed.source.statementHash);
});

test('storage quota failure leaves live and stored data untouched and does not notify sync', () => {
  const env = setup(), live = env.state(), disk = env.stored(), parsed = documentOf([{}]);
  const before = env.host.snapshot(), drafts = api.prepareRows(parsed, before.state, categories);
  env.setQuota(true);
  assert.throws(() => env.host.commit(parsed, drafts, before, categories), /storage-full/);
  assert.equal(env.state(), live);
  assert.equal(env.stored(), disk);
  assert.equal(env.counts.writes, 0);
  assert.equal(env.counts.notifies, 0);
});

test('a changed live snapshot prevents stale preview from saving', () => {
  const env = setup(), parsed = documentOf([{}]), before = env.host.snapshot();
  const drafts = api.prepareRows(parsed, before.state, categories);
  env.state().transactions.push({ id: 'newer' });
  const newer = JSON.stringify(env.state());
  assert.throws(() => env.host.commit(parsed, drafts, before, categories), /تغيرت بيانات/);
  assert.equal(JSON.stringify(env.state()), newer);
  assert.equal(env.counts.writes, 0);
});

test('another tab changing persisted data prevents stale preview from saving', () => {
  const env = setup(), parsed = documentOf([{}]), before = env.host.snapshot();
  const drafts = api.prepareRows(parsed, before.state, categories);
  const newer = JSON.stringify({ ...before.state, extraFromAnotherTab: true });
  env.externalStorage(newer);
  assert.throws(() => env.host.commit(parsed, drafts, before, categories), /تغيرت بيانات/);
  assert.equal(env.stored(), newer);
  assert.equal(env.counts.writes, 0);
});

test('newer persisted data that predates opening the preview is rejected before snapshot', () => {
  const env = setup(), live = env.state();
  const newer = copy(live);
  newer.transactions.push({ id: 'newer-from-another-tab', amount: 700 });
  env.externalStorage(JSON.stringify(newer));
  assert.throws(() => env.host.snapshot(), /تختلف البيانات المحفوظة/);
  assert.equal(env.state(), live);
  assert.deepEqual(JSON.parse(env.stored()), newer);
  assert.equal(env.counts.writes, 0);
});

test('initial empty storage and absent hydrated default keys allow a snapshot', () => {
  const env = setup();
  env.externalStorage(null);
  assert.deepEqual(env.host.snapshot().state, env.state());
  env.externalStorage(JSON.stringify({ transactions: env.state().transactions }));
  assert.deepEqual(env.host.snapshot().state, env.state());
});

test('category initialization from null is allowed but changed persisted categories are not', () => {
  const initial = baseline();
  initial.categoryTree = { income: [], expense: [{ name: 'أخرى', children: [] }] };
  const env = setup(initial);
  env.externalStorage(JSON.stringify({ ...initial, categoryTree: null }));
  assert.deepEqual(env.host.snapshot().state.categoryTree, initial.categoryTree);
  env.externalStorage(JSON.stringify({ ...initial, categoryTree: { income: [], expense: [{ name: 'تصنيف أحدث' }] } }));
  assert.throws(() => env.host.snapshot(), /تختلف البيانات المحفوظة/);
});

test('stored-state consistency ignores object key order but rejects changed financial values', () => {
  const initial = baseline(), env = setup(initial);
  const reordered = Object.fromEntries(Object.entries(initial).reverse());
  reordered.transactions = initial.transactions.map(row => Object.fromEntries(Object.entries(row).reverse()));
  env.externalStorage(JSON.stringify(reordered));
  assert.equal(env.host.snapshot().state.transactions[0].amount, 13);
  reordered.transactions[0].amount = 14;
  env.externalStorage(JSON.stringify(reordered));
  assert.throws(() => env.host.snapshot(), /تختلف البيانات المحفوظة/);
});

test('malformed saved data cannot be overwritten through a fresh import preview', () => {
  const env = setup();
  env.externalStorage('{invalid');
  assert.throws(() => env.host.snapshot(), /تعذرت قراءة بيانات/);
  assert.equal(env.counts.writes, 0);
});

test('a repeated import of the exact same statement adds nothing even if selected programmatically', () => {
  const env = setup(), parsed = documentOf([{}]);
  importOne(env, parsed);
  const before = env.host.snapshot(), drafts = api.prepareRows(parsed, before.state, categories);
  assert.equal(drafts[0].duplicate, 'exact');
  assert.equal(drafts[0].selected, false);
  drafts[0].selected = true;
  const result = env.host.commit(parsed, drafts, before, categories);
  assert.equal(result.count, 0);
  assert.equal(result.skippedExact, 1);
  assert.equal(env.state().transactions.length, 2);
  assert.equal(env.counts.writes, 1);
});

test('same normalized statement with different PDF metadata is still an exact duplicate', () => {
  const env = setup(), parsed = documentOf([{}]);
  importOne(env, parsed);
  parsed.source.fileHash = 'c'.repeat(64);
  const drafts = api.prepareRows(parsed, env.state(), categories);
  assert.equal(drafts[0].duplicate, 'exact');
  assert.equal(drafts[0].selected, false);
});

test('same file hash can identify an exact repeated source row independently of statement hash', () => {
  const env = setup(), parsed = documentOf([{}]);
  importOne(env, parsed);
  parsed.source.statementHash = 'c'.repeat(64);
  assert.equal(api.prepareRows(parsed, env.state(), categories)[0].duplicate, 'exact');
});

test('overlapping other statements and SMS matches are possible duplicates, never silently removed', () => {
  const initial = baseline();
  initial.transactions.unshift({
    id: 'sms-row', type: 'expense', amount: 25, date: '2026-02-12',
    note: 'متجر الاختبار', category: 'أخرى', smartPasteSource: 'sms-v1:synthetic'
  });
  const env = setup(initial), parsed = documentOf([{}]), before = env.host.snapshot();
  const drafts = api.prepareRows(parsed, before.state, categories);
  assert.equal(drafts[0].duplicate, 'possible');
  assert.equal(drafts[0].selected, false);
  drafts[0].selected = true;
  assert.equal(env.host.commit(parsed, drafts, before, categories).count, 1);
  assert.ok(env.state().transactions.some(row => row.id === 'sms-row'));
});

test('an SMS with a differently spelled merchant is a possible duplicate by date, amount and direction', () => {
  const state = baseline();
  state.transactions.unshift({
    id: 'sms-alias', type: 'expense', amount: 25, date: '2026-02-12',
    note: 'TEST SHOP', category: 'أخرى', smartPasteSource: 'sms-v1:different-spelling'
  });
  const drafts = api.prepareRows(documentOf([{ merchant: 'متجر الاختبار' }]), state, categories);
  assert.equal(drafts[0].duplicate, 'possible');
  assert.equal(drafts[0].selected, false);
  assert.equal(state.transactions[0].id, 'sms-alias');
});

test('a manually entered transaction with a generic note is a possible duplicate, never exact', () => {
  const state = baseline();
  state.transactions.unshift({ id: 'manual', type: 'expense', amount: 25, date: '2026-02-12', note: 'عملية بنكية', category: 'أخرى' });
  const drafts = api.prepareRows(documentOf([{}]), state, categories);
  assert.equal(drafts[0].duplicate, 'possible');
  assert.equal(drafts[0].selected, false);
});

test('date-amount fallback respects direction and does not compare new draft rows to each other', () => {
  const state = baseline();
  state.transactions.unshift({ id: 'income', type: 'income', amount: 25, date: '2026-02-12', note: '', category: 'أخرى' });
  const drafts = api.prepareRows(documentOf([{}, {}]), state, categories);
  assert.deepEqual(drafts.map(row => [row.duplicate, row.selected]), [['new', true], ['new', true]]);
});

test('separate reviewed statements retain legitimate repeated rows with distinct source identities', () => {
  const env = setup(), first = documentOf([{}, {}]);
  assert.equal(importOne(env, first).result.count, 2);
  const second = documentOf([
    { rowKey: 'another-statement-row-4', sourceIndex: 4 },
    { rowKey: 'another-statement-row-5', sourceIndex: 5 }
  ]);
  second.source.fileHash = 'c'.repeat(64);
  second.source.statementHash = 'd'.repeat(64);
  const snapshot = env.host.snapshot(), drafts = api.prepareRows(second, snapshot.state, categories);
  assert.deepEqual(drafts.map(row => row.duplicate), ['possible', 'possible']);
  for (const row of drafts) row.selected = true;
  const result = env.host.commit(second, drafts, snapshot, categories);
  assert.equal(result.count, 2);
  assert.equal(env.state().transactions.length, 5);
  assert.equal(new Set(env.state().transactions.map(row => row.id)).size, 5);
});

test('source identity includes the account; another account is not an exact duplicate', () => {
  const env = setup(), parsed = documentOf([{}]);
  importOne(env, parsed);
  parsed.source.accountKey = 'another-synthetic-account';
  assert.equal(api.prepareRows(parsed, env.state(), categories)[0].duplicate, 'possible');
});

test('bad balance validation and missing account identity prevent all writes', () => {
  for (const alter of [
    parsed => { parsed.summary.failedBalanceChecks = 1; },
    parsed => { parsed.source.accountKey = ''; }
  ]) {
    const env = setup(), parsed = documentOf([{}]), before = env.host.snapshot();
    alter(parsed);
    const drafts = api.prepareRows(parsed, before.state, categories);
    assert.throws(() => env.host.commit(parsed, drafts, before, categories));
    assert.equal(env.counts.writes, 0);
    assert.deepEqual(env.state(), before.state);
  }
});

test('invalid dates, zero/fractional amounts, missing categories and altered parsed amounts cannot save', () => {
  const alterations = [
    row => { row.date = '2026-02-30'; },
    row => { row.amountCents = 0; },
    row => { row.amountCents = -100.5; },
    row => { row.category = 'تصنيف غير موجود'; },
    row => { row.amountCents = -9900; },
    row => { row.type = 'transfer'; }
  ];
  for (const alter of alterations) {
    const env = setup(), parsed = documentOf([{}]), before = env.host.snapshot();
    const drafts = api.prepareRows(parsed, before.state, categories);
    alter(drafts[0]); drafts[0].selected = true;
    assert.throws(() => env.host.commit(parsed, drafts, before, categories));
    assert.equal(env.counts.writes, 0);
  }
});

test('undo removes only the just-imported batch and preserves old financial data', async () => {
  const initial = baseline(), env = setup(initial);
  const { result } = importOne(env, documentOf([{}, {}]));
  const undone = await env.host.undo(result.undoToken);
  assert.equal(undone.count, 2);
  assert.deepEqual(env.state(), initial);
  assert.deepEqual(JSON.parse(env.stored()), initial);
  assert.equal(env.counts.writes, 2);
  assert.equal(env.counts.notifies, 2);
});

test('undo will not overwrite an edited transaction or any newer live data', async () => {
  for (const alter of [
    state => { state.transactions[0].amount = 99; },
    state => { state.transactions.push({ id: 'newer-operation', amount: 8 }); },
    state => { state.transactions[0].incomeAssetId = 'linked-asset'; }
  ]) {
    const env = setup(), { result } = importOne(env);
    alter(env.state());
    const before = JSON.stringify(env.state());
    await assert.rejects(env.host.undo(result.undoToken), /تغيرت بيانات|تغيرت إحدى/);
    assert.equal(JSON.stringify(env.state()), before);
    assert.equal(env.counts.writes, 1);
  }
});

test('undo rejects attached receipts and does not delete imported records', async () => {
  const env = setup(baseline(), { hasReceipts: async () => true });
  const { result } = importOne(env), before = JSON.stringify(env.state());
  await assert.rejects(env.host.undo(result.undoToken), /مرفقات/);
  assert.equal(JSON.stringify(env.state()), before);
  assert.equal(env.counts.writes, 1);
});

test('undo refuses when receipt checking is unavailable', async () => {
  const env = setup(baseline(), { hasReceipts: undefined });
  const { result } = importOne(env);
  await assert.rejects(env.host.undo(result.undoToken), /التحقق من مرفقات/);
  assert.equal(env.counts.writes, 1);
});

test('undo rechecks storage after the asynchronous receipt lookup', async () => {
  let release;
  const env = setup(baseline(), { hasReceipts: () => new Promise(resolve => { release = resolve; }) });
  const { result } = importOne(env);
  const pending = env.host.undo(result.undoToken);
  env.externalStorage('newer-tab-content');
  release(false);
  await assert.rejects(pending, /تغيرت بيانات/);
  assert.equal(env.stored(), 'newer-tab-content');
  assert.equal(env.counts.writes, 1);
});

test('undo storage failure keeps imported records and undo does not mutate baseline objects', async () => {
  const env = setup(), { result } = importOne(env);
  const live = env.state(), disk = env.stored();
  env.setQuota(true);
  await assert.rejects(env.host.undo(result.undoToken), /storage-full/);
  assert.equal(env.state(), live);
  assert.equal(env.stored(), disk);
  assert.equal(env.counts.writes, 1);
});

test('a rendering failure after persistence reports saved data instead of rolling it back', () => {
  const env = setup(baseline(), { onCommit: () => { throw Error('render-failed'); } });
  const { result } = importOne(env);
  assert.equal(result.count, 1);
  assert.match(result.warning, /حُفظت العمليات/);
  assert.equal(env.state().transactions.length, 2);
  assert.equal(JSON.parse(env.stored()).transactions.length, 2);
});

test('a notification changing live data after a successful write still reports success and disables stale undo', async () => {
  let env;
  env = setup(baseline(), { onCommit: () => { env.state().extraSetting.rendered = true; } });
  const { result } = importOne(env);
  assert.equal(result.count, 1);
  assert.equal(env.counts.writes, 1);
  assert.equal(JSON.parse(env.stored()).transactions.length, 2);
  assert.equal(env.state().extraSetting.rendered, true);
  await assert.rejects(env.host.undo(result.undoToken), /تغيرت بيانات/);
  assert.equal(env.counts.writes, 1);
});

test('a notification observing a newer saved state reports the completed import without overwriting it', async () => {
  let env;
  env = setup(baseline(), { onCommit: () => {
    const newer = JSON.parse(env.stored());
    newer.transactions.push({ id: 'later-tab-transaction', type: 'expense', amount: 50 });
    env.externalStorage(JSON.stringify(newer));
  } });
  const { result } = importOne(env);
  assert.equal(result.count, 1);
  assert.equal(env.counts.writes, 1);
  assert.equal(JSON.parse(env.stored()).transactions.length, 3);
  await assert.rejects(env.host.undo(result.undoToken), /تغيرت بيانات/);
  assert.ok(JSON.parse(env.stored()).transactions.some(row => row.id === 'later-tab-transaction'));
  assert.equal(env.counts.writes, 1);
});

test('date validation respects actual Gregorian dates and exact integer cents', () => {
  assert.equal(api.validDate('2024-02-29'), true);
  for (const value of ['2026-02-29', '2026-11-31', '2026-13-01', '2026-00-01', '2026-01-00', '2026-1-1']) assert.equal(api.validDate(value), false);
  assert.equal(api.validCents(-1), true);
  for (const value of [0, 0.1, Infinity, NaN, 9999999999901]) assert.equal(api.validCents(value), false);
});

test('nickname keys are stable while account numbers are rejected and merchant numbers are masked', () => {
  assert.equal(api.aliasKey('الأهلي   الشخصي'), api.aliasKey(' الأهلي الشخصي '));
  assert.notEqual(api.aliasKey('الأهلي الشخصي'), api.aliasKey('الأهلي العمل'));
  assert.throws(() => api.aliasKey('123456789012345'));
  assert.throws(() => api.aliasKey('SA120000000000000000000000'));
  assert.doesNotMatch(api.safeMerchant('متجر 123456789012345'), /123456789/);
});
