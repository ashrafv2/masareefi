import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const importer = require('../bank-statement-import.js');
const app = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const cloud = fs.readFileSync(new URL('../cloud-sync.js', import.meta.url), 'utf8');

test('statement identities and payment labels survive hydrate, JSON backup and cloud serialization', () => {
  const hydrationSource = app.slice(app.indexOf("const KEY='masareefi_v2_official'"), app.indexOf('function readStorage()'));
  const cloudSerializer = cloud.slice(cloud.indexOf('function stableStringify(value)'), cloud.indexOf('function bytesToB64('));
  const context = {};
  vm.createContext(context);
  vm.runInContext(hydrationSource + '\n' + cloudSerializer + '\nthis.hydrateState=hydrate;this.serializeCloud=stableStringify;', context);
  const source = { version: 1, bank: 'snb', accountKey: 'synthetic-account', fileHash: 'synthetic-file', statementHash: 'synthetic-statement', rowKey: 'synthetic-row' };
  const bankDetails = { account: 'حساب تجريبي', card: 'مدى 1234' };
  const saved = { transactions: [{ id: 't1', type: 'expense', amount: 10, date: '2026-01-01', note: 'SYNTHETIC STORE', category: 'أخرى', statementSource: source, bankImportBatchId: 'synthetic-batch', bankDetails }], savings: [{ id: 's1', amount: 75 }], debts: [{ id: 'd1', amount: 20 }] };
  const hydrated = context.hydrateState(JSON.parse(JSON.stringify(saved)));
  const roundtrip = JSON.parse(context.serializeCloud(hydrated));
  assert.deepEqual(roundtrip.transactions[0].statementSource, source);
  assert.deepEqual(roundtrip.transactions[0].bankDetails, bankDetails);
  assert.equal(roundtrip.transactions[0].bankImportBatchId, 'synthetic-batch');
  assert.deepEqual(roundtrip.savings, saved.savings);
  assert.deepEqual(roundtrip.debts, saved.debts);
  assert.equal(importer.duplicateStatus({ rowKey: 'synthetic-row' }, source, importer.duplicateIndex(roundtrip.transactions)), 'exact');
});

test('an open statement review activates the existing cloud editing guard', () => {
  const selectedUI = cloud.slice(cloud.indexOf('function selectedUI()'), cloud.indexOf('function classification('));
  let statementOpen = true;
  const context = { document: {
    activeElement: null,
    querySelector(selector) { return statementOpen && selector.split(',').includes('#bankStatementDialog[open]') ? {} : null; }
  }, E: () => null };
  vm.createContext(context);
  vm.runInContext(selectedUI + '\nthis.isEditing=selectedUI;', context);
  assert.equal(context.isEditing(), true);
  statementOpen = false;
  assert.equal(context.isEditing(), false);
});
