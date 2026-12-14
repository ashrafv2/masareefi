import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function readerAPI() {
  const source = fs.readFileSync(new URL('../bank-statement-pdf.js', import.meta.url), 'utf8');
  const context = { window: {}, document: { currentScript: { src: 'https://example.invalid/app/bank-statement-pdf.js' } }, URL };
  vm.runInNewContext(source, context, { filename: 'bank-statement-pdf.js' });
  return context.window.MasareefiBankPdf;
}

test('PDF text reading uses the Safari-compatible reader API without an async iterator', async () => {
  let released = false, position = 0;
  const chunks = [{ items: [{ str: 'Date' }, { str: 'Description' }] }, { items: [{ str: '-10.00' }] }];
  const stream = { getReader: () => ({
    async read() { return position < chunks.length ? { done: false, value: chunks[position++] } : { done: true }; },
    releaseLock() { released = true; }
  }) };
  assert.equal(stream[Symbol.asyncIterator], undefined);
  const result = await readerAPI().readPageText({ streamTextContent: () => stream });
  assert.deepEqual(Array.from(result.items, item => item.str), ['Date', 'Description', '-10.00']);
  assert.equal(released, true);
});

test('PDF reader releases the stream lock on cancellation and bounded input failure', async () => {
  const api = readerAPI();
  let released = 0;
  const page = { streamTextContent: () => ({ getReader: () => ({
    async read() { return { done: false, value: { items: Array.from({ length: 40001 }, () => ({ str: 'x' })) } }; },
    releaseLock() { released++; }
  }) }) };
  await assert.rejects(api.readPageText(page, () => { throw Error('cancelled'); }), /cancelled/);
  await assert.rejects(api.readPageText(page), /كبير جدًا/);
  assert.equal(released, 2);
});
