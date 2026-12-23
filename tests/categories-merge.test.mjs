/**
 * Release 36 — duplicate category merge v1 (approved table).
 * One-time rename of category name strings inside hydrate(): amounts, dates,
 * notes, attachments and storage keys must not change; budget limits for an
 * old name and its target are summed on collision.
 * Run: node --test tests/categories-merge.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const app = read('index.html'), worker = read('sw.js'), readme = read('README-AR.txt');

function core() {
  const start = app.indexOf("const KEY='masareefi_v2_official'");
  const end = app.indexOf('function readStorage()');
  assert.ok(start >= 0 && end > start, 'core data block missing');
  return new Function(app.slice(start, end) +
    ';return {KEY,types,defaultCategories,fresh,hydrate,mapCategoryV1,migrateCategoriesV1}')();
}
const { hydrate, mapCategoryV1 } = core();
const clone = value => JSON.parse(JSON.stringify(value));

const OLD_EXPENSE = ['غذاء ومقاضي', 'السكن والفواتير', 'النقل والسيارة', 'ترفيه'];
const OLD_INCOME = ['راتب', 'عمل إضافي', 'هدية', 'مكافأة', 'استرداد'];

function legacyData() {
  return {
    transactions: [
      { id: '1', type: 'expense', amount: 100, category: 'غذاء ومقاضي', categoryParent: 'غذاء ومقاضي', date: '2026-12-01', note: 'سوبرماركت' },
      { id: '2', type: 'expense', amount: 50, category: 'الطعام / كوفي شوب', categoryParent: 'الطعام', date: '2026-12-02', note: 'قهوة' },
      { id: '3', type: 'expense', amount: 30, category: 'الطعام / قهوة', categoryParent: 'الطعام', date: '2026-12-03', note: 'قهوة 2' },
      { id: '4', type: 'expense', amount: 200, category: 'غذاء ومقاضي / مقاضي خاصة', date: '2026-12-04', note: 'مقاضي' },
      { id: '5', type: 'expense', amount: 1000, category: 'السكن والفواتير', date: '2026-12-05', note: 'إيجار' },
      { id: '6', type: 'expense', amount: 80, category: 'النقل والسيارة / بنزين', date: '2026-12-06', note: 'وقود' },
      { id: '7', type: 'expense', amount: 40, category: 'السيارة / غسيل السيارة', date: '2026-12-07', note: 'غسيل' },
      { id: '8', type: 'expense', amount: 60, category: 'السيارة / تأمين السيارة', date: '2026-12-08', note: 'تأمين' },
      { id: '9', type: 'expense', amount: 70, category: 'المنزل / صيانة', date: '2026-12-09', note: 'سباكة' },
      { id: '10', type: 'expense', amount: 90, category: 'شخصي / علاج', date: '2026-12-10', note: 'عيادة' },
      { id: '11', type: 'expense', amount: 25, category: 'ترفيه', date: '2026-12-11', note: 'سينما' },
      { id: '12', type: 'expense', amount: 35, category: 'تصنيفي الخاص', date: '2026-12-12', note: 'خاص' },
      { id: '13', type: 'income', amount: 8000, category: 'راتب', categoryParent: 'راتب', date: '2026-12-27', note: 'راتب الشهر' },
      { id: '14', type: 'income', amount: 500, category: 'عمل إضافي', date: '2026-12-15', note: 'مشروع' },
      { id: '15', type: 'income', amount: 200, category: 'هدية', date: '2026-12-16', note: 'هدية' },
      { id: '16', type: 'income', amount: 300, category: 'مكافأة', date: '2026-12-17', note: 'مكافأة' },
      { id: '17', type: 'income', amount: 150, category: 'استرداد', date: '2026-12-18', note: 'استرداد' },
    ],
    budgets: { 'غذاء ومقاضي': 1000, 'الطعام': 1500, 'السيارة / بنزين': 400, 'السيارة / وقود': 600, 'التعليم': 300 },
    recurringIncome: [{ id: 'r1', name: 'الراتب', amount: 8000, day: 27, category: 'راتب' }],
    customCategories: { expense: ['غذاء ومقاضي', 'تصنيفي الخاص'], income: ['هدية'] },
    hiddenCategories: { expense: ['غذاء ومقاضي', 'التسوق'], income: [] },
    categoryTree: {
      expense: [
        { name: 'الطعام', children: ['مطاعم', 'قهوة'], hidden: false, hiddenChildren: [] },
        { name: 'غذاء ومقاضي', children: ['مقاضي خاصة', 'كوفي شوب'], hidden: true, hiddenChildren: ['كوفي شوب'] },
        { name: 'السيارة', children: ['وقود', 'بنزين', 'غسيل'], hidden: false, hiddenChildren: ['بنزين'] },
        { name: 'شخصي', children: ['ملابس', 'علاج'], hidden: false, hiddenChildren: [] },
        { name: 'تصنيفي الخاص', children: [], hidden: false, hiddenChildren: [] },
      ],
      income: [
        { name: 'راتب', children: [], hidden: false, hiddenChildren: [] },
        { name: 'الهدايا', children: ['هدية'], hidden: false, hiddenChildren: [] },
      ],
    },
    goals: [{ id: 'g1', name: 'هدف', category: 'غذاء ومقاضي' }],
    incomeAssets: [{ id: 'a1', name: 'أصل', events: [{ id: 'e1', category: 'السيارة / بنزين' }] }],
    merchantLogoRulesV17: { 'متجر': 'logo-id' },
    paydayDay: 27,
  };
}

test('approved merge table maps every legacy name', () => {
  assert.equal(mapCategoryV1('expense', 'غذاء ومقاضي'), 'الطعام');
  assert.equal(mapCategoryV1('expense', 'السكن والفواتير'), 'المنزل');
  assert.equal(mapCategoryV1('expense', 'النقل والسيارة'), 'السيارة');
  assert.equal(mapCategoryV1('expense', 'ترفيه'), 'الترفيه');
  assert.equal(mapCategoryV1('income', 'راتب'), 'الراتب');
  assert.equal(mapCategoryV1('income', 'عمل إضافي'), 'العمل الإضافي');
  assert.equal(mapCategoryV1('income', 'هدية'), 'الهدايا / هدية');
  assert.equal(mapCategoryV1('income', 'مكافأة'), 'العمل الإضافي / مكافأة');
  assert.equal(mapCategoryV1('income', 'استرداد'), 'الهدايا / استرداد');
  assert.equal(mapCategoryV1('expense', 'الطعام / كوفي شوب'), 'الطعام / قهوة');
  assert.equal(mapCategoryV1('expense', 'السيارة / بنزين'), 'السيارة / وقود');
  assert.equal(mapCategoryV1('expense', 'السيارة / غسيل السيارة'), 'السيارة / غسيل');
  assert.equal(mapCategoryV1('expense', 'السيارة / تأمين السيارة'), 'السيارة / تأمين');
  assert.equal(mapCategoryV1('expense', 'المنزل / صيانة'), 'المنزل / صيانة المنزل');
  assert.equal(mapCategoryV1('expense', 'شخصي / علاج'), 'الصحة');
  assert.equal(mapCategoryV1('expense', 'غذاء ومقاضي / أي فرعي'), 'الطعام / أي فرعي');
  assert.equal(mapCategoryV1('expense', 'تصنيفي الخاص'), 'تصنيفي الخاص');
  assert.equal(mapCategoryV1('expense', 'الصحة'), 'الصحة');
});

test('migration renames categories only: counts, amounts, dates, notes intact', () => {
  const before = legacyData();
  const data = hydrate(clone(before));
  assert.equal(data.categoryMergeVersion, 1);
  assert.equal(data.transactions.length, before.transactions.length);
  const sum = list => list.reduce((total, t) => total + t.amount, 0);
  assert.equal(sum(data.transactions), sum(before.transactions));
  assert.deepEqual(
    data.transactions.map(t => [t.id, t.amount, t.date, t.note]),
    before.transactions.map(t => [t.id, t.amount, t.date, t.note]));
  const byId = Object.fromEntries(data.transactions.map(t => [t.id, t.category]));
  assert.equal(byId['1'], 'الطعام');
  assert.equal(byId['2'], 'الطعام / قهوة');
  assert.equal(byId['4'], 'الطعام / مقاضي خاصة');
  assert.equal(byId['5'], 'المنزل');
  assert.equal(byId['6'], 'السيارة / وقود');
  assert.equal(byId['10'], 'الصحة');
  assert.equal(byId['11'], 'الترفيه');
  assert.equal(byId['12'], 'تصنيفي الخاص');
  assert.equal(byId['13'], 'الراتب');
  assert.equal(byId['15'], 'الهدايا / هدية');
  assert.equal(byId['16'], 'العمل الإضافي / مكافأة');
  assert.equal(data.transactions[0].categoryParent, 'الطعام');
  assert.equal(data.transactions[12].categoryParent, 'الراتب');
  // Target totals equal the sum of their sources.
  const totalFor = name => data.transactions
    .filter(t => t.category === name || t.category.startsWith(name + ' / '))
    .reduce((total, t) => total + t.amount, 0);
  assert.equal(totalFor('الطعام'), 100 + 50 + 30 + 200);
  assert.equal(totalFor('السيارة'), 80 + 40 + 60);
  // No legacy name survives as a category value anywhere.
  const values = [];
  JSON.stringify(data, (key, value) => {
    if (key === 'category' || key === 'categoryParent') values.push(value);
    return value;
  });
  for (const old of [...OLD_EXPENSE, ...OLD_INCOME]) {
    assert.ok(!values.includes(old), 'legacy category survived: ' + old);
  }
});

test('budgets sum on collision, recurring/custom/hidden/tree merge safely', () => {
  const data = hydrate(legacyData());
  assert.deepEqual(data.budgets, { 'الطعام': 2500, 'السيارة / وقود': 1000, 'التعليم': 300 });
  assert.equal(data.recurringIncome[0].category, 'الراتب');
  assert.deepEqual(data.customCategories.expense, ['الطعام', 'تصنيفي الخاص']);
  assert.deepEqual(data.customCategories.income, ['الهدايا']);
  assert.deepEqual(data.hiddenCategories.expense, ['التسوق']);
  assert.equal(data.goals[0].category, 'الطعام');
  assert.equal(data.incomeAssets[0].events[0].category, 'السيارة / وقود');
  assert.deepEqual(data.merchantLogoRulesV17, { 'متجر': 'logo-id' });

  const expense = data.categoryTree.expense;
  assert.deepEqual(expense.map(g => g.name),
    ['الطعام', 'السيارة', 'شخصي', 'تصنيفي الخاص', 'المنزل', 'الصحة', 'الترفيه']);
  const food = expense.find(g => g.name === 'الطعام');
  assert.deepEqual(food.children, ['مطاعم', 'قهوة', 'مقاضي خاصة']);
  assert.equal(food.hidden, false, 'visible target stays visible when duplicate was hidden');
  assert.deepEqual(food.hiddenChildren, [], 'hiding the duplicate child must not hide قهوة');
  const car = expense.find(g => g.name === 'السيارة');
  assert.deepEqual(car.children, ['وقود', 'غسيل', 'تأمين']);
  assert.deepEqual(car.hiddenChildren, []);
  const personal = expense.find(g => g.name === 'شخصي');
  assert.deepEqual(personal.children, ['ملابس']);
  const income = data.categoryTree.income;
  assert.deepEqual(income.map(g => g.name), ['الراتب', 'الهدايا', 'العمل الإضافي']);
  assert.deepEqual(income.find(g => g.name === 'الهدايا').children, ['هدية', 'استرداد']);
});

test('migration is idempotent, one-time, and restores of old backups migrate', () => {
  const once = hydrate(legacyData());
  const twice = hydrate(clone(once));
  assert.deepEqual(clone(twice), clone(once));
  // A category the user re-adds later under a legacy name is respected.
  const readded = clone(once);
  readded.transactions.push({ id: 'x', type: 'expense', amount: 1, category: 'غذاء ومقاضي', date: '2026-12-20', note: '' });
  assert.equal(hydrate(readded).transactions.at(-1).category, 'غذاء ومقاضي');
  // Fresh install: flagged, empty, no duplicates seeded by defaults.
  const fresh = hydrate({});
  assert.equal(fresh.categoryMergeVersion, 1);
  assert.deepEqual(fresh.transactions, []);
});

test('root cause fixed: defaults, starter, enhancements and order are canonical', () => {
  const { defaultCategories } = core();
  for (const old of [...OLD_EXPENSE, ...OLD_INCOME]) {
    assert.ok(!defaultCategories.expense.includes(old), 'default expense still has ' + old);
    assert.ok(!defaultCategories.income.includes(old), 'default income still has ' + old);
  }
  assert.match(app, /for\(const category of data\.customCategories\[type\]\)/);
  assert.ok(!app.includes('[...defaultCategories[type],...data.customCategories[type]]'),
    'ensureTree still appends legacy defaults over the tree');
  const order = JSON.parse(app.match(/const categoryOrderV7=(\{.*?\});/)[1]);
  const enhancements = JSON.parse(app.match(/const categoryEnhancementsV7=(\{.*?\});/)[1]);
  for (const old of OLD_EXPENSE) assert.ok(!order.expense.includes(old), 'order still has ' + old);
  for (const old of ['مكافأة', 'استرداد']) assert.ok(!order.income.includes(old), 'income order still has ' + old);
  assert.ok(!enhancements.expense['الطعام'].includes('كوفي شوب'));
  assert.ok(!enhancements.expense['السيارة'].includes('بنزين'));
  assert.ok(!enhancements.expense['السيارة'].includes('غسيل السيارة'));
  assert.ok(!enhancements.expense['السيارة'].includes('تأمين السيارة'));
  assert.match(app, /category:item\.category\|\|'الراتب \/ راتب أساسي'/);
  assert.ok(!app.includes('النقل والسيارة|السيارة'), 'bank hint still targets legacy name');
});

test('release 36 markers and untouched storage keys', () => {
  assert.match(app, /الإصدار 36 · 23 ديسمبر 2026/);
  assert.match(app, /ما الجديد في الإصدار 36؟/);
  assert.match(worker, /masareefi-official-shell-v36-20261223-r1/);
  assert.match(readme, /الإصدار الرسمي 36/);
  assert.match(app, /const KEY='masareefi_v2_official'/);
  assert.match(app, /masareefi_v2_receipts_official/);
});
