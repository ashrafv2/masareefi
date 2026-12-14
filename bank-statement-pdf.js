/* Masareefi bank statement reader. PDF bytes stay in this browser.
 * PDF.js is loaded from the application's own origin only when requested.
 */
(function () {
  'use strict';
  const scriptRoot = new URL('.', document.currentScript?.src || location.href);
  const MAX_BYTES = 12 * 1024 * 1024;
  const MAX_PAGES = 100;
  const MAX_ROWS = 5000;
  let pdfModule;

  async function readPageText(page, checkCancelled = () => {}) {
    // Safari may expose getReader() without ReadableStream[Symbol.asyncIterator].
    // https://github.com/mozilla/pdf.js/issues/21557
    const reader = page.streamTextContent().getReader();
    const items = [];
    try {
      while (true) {
        checkCancelled();
        const chunk = await reader.read();
        if (chunk.done) break;
        for (const item of chunk.value.items || []) {
          items.push(item);
          if (items.length > 40000) throw new Error('الكشف كبير جدًا للقراءة على الهاتف. اختر فترة أقصر.');
        }
      }
      return { items };
    } finally {
      reader.releaseLock();
    }
  }

  async function digest(value) {
    if (!globalThis.crypto?.subtle) throw new Error('افتح مصاريفي عبر رابط HTTPS لقراءة الكشف بأمان.');
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
  }

  async function library() {
    if (!pdfModule) {
      pdfModule = import(new URL('./vendor/pdfjs/pdf.mjs', scriptRoot).href).then(module => {
        module.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.mjs', scriptRoot).href;
        return module;
      }).catch(() => {
        pdfModule = null;
        throw new Error('تعذّر تحميل قارئ PDF. اتصل بالإنترنت وافتح القراءة مرة أخرى؛ يُحفظ القارئ للاستخدام لاحقًا دون اتصال.');
      });
    }
    return pdfModule;
  }

  async function read(file, options = {}) {
    if (!file || !file.size || file.size > MAX_BYTES) {
      throw new Error('اختر كشف PDF لا يتجاوز حجمه 12 ميجابايت.');
    }
    if (!/\.pdf$/i.test(file.name || '') && file.type !== 'application/pdf') {
      throw new Error('هذه النسخة تقرأ سجل العمليات الأصلي من البنك الأهلي بصيغة PDF.');
    }
    const signal = options.signal;
    const progress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    const checkCancelled = () => {
      if (signal?.aborted) throw new DOMException('تم إلغاء القراءة', 'AbortError');
    };
    checkCancelled();
    progress({ phase: 'loading', page: 0, total: 0, message: 'جارٍ تجهيز قارئ الكشف…' });
    const [pdfjs, buffer] = await Promise.all([library(), file.arrayBuffer()]);
    checkCancelled();
    const header = new TextDecoder('ascii').decode(buffer.slice(0, 1024));
    if (!header.includes('%PDF-')) throw new Error('محتوى الملف ليس PDF صالحًا.');
    const fileHash = await digest(buffer);
    const task = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: true,
      useWasm: false,
      stopAtErrors: true,
      verbosity: 0
    });
    let pdf;
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; task.destroy().catch(() => {}); }, 60000);
    const cancel = () => task.destroy().catch(() => {});
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      pdf = await task.promise;
      if (pdf.numPages < 1 || pdf.numPages > MAX_PAGES) {
        throw new Error('اختر كشفًا لا يتجاوز 100 صفحة. يمكنك تنزيل فترة أقصر من البنك.');
      }
      const pages = [];
      let totalItems = 0;
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        checkCancelled();
        progress({ phase: 'reading', page: pageNumber, total: pdf.numPages, message: 'قراءة الصفحة ' + pageNumber + ' من ' + pdf.numPages });
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1 });
        if (viewport.rotation !== 0) throw new Error('اتجاه صفحات الكشف غير مدعوم. اختر ملف PDF الأصلي من تطبيق البنك.');
        const text = await readPageText(page, checkCancelled);
        const items = text.items.filter(item => typeof item.str === 'string').map(item => ({
          str: item.str, transform: item.transform, width: item.width, height: item.height
        }));
        totalItems += items.length;
        if (items.length > 40000 || totalItems > 300000) throw new Error('الكشف كبير جدًا للقراءة على الهاتف. اختر فترة أقصر.');
        pages.push({ pageNumber, width: viewport.width, height: viewport.height, items });
        page.cleanup();
      }
      checkCancelled();
      const core = window.MasareefiBankStatementCore;
      if (!core?.parseStatement) throw new Error('قارئ الكشف غير متاح. حدّث الصفحة وأعد المحاولة.');
      const parsed = core.parseStatement(pages);
      if (!parsed.rows.length || parsed.rows.length > MAX_ROWS) throw new Error('اختر كشفًا يحتوي من عملية واحدة إلى 5000 عملية.');
      const accountToken = String(parsed.accountToken || '').replace(/\s+/g, '');
      const accountKey = accountToken ? await digest('snb-account-v1:' + accountToken) : '';
      const accountLabel = accountToken ? 'الأهلي •••• ' + accountToken.slice(-4) : 'البنك الأهلي السعودي';
      const canonical = parsed.rows.map(row => [row.date, row.amountCents, row.balanceCents, row.merchant, row.mcc || '']);
      const statementHash = await digest('snb-statement-v1:' + JSON.stringify(canonical));
      const rows = [];
      for (let index = 0; index < parsed.rows.length; index += 1) {
        const row = parsed.rows[index];
        // The index preserves legitimate equal-value transactions within one statement.
        const rowKey = await digest('snb-row-v1:' + index + ':' + JSON.stringify(canonical[index]));
        rows.push({ ...row, rowKey });
      }
      const { accountToken: discardedAccount, ...publicResult } = parsed;
      checkCancelled();
      progress({ phase: 'ready', page: pdf.numPages, total: pdf.numPages, message: 'اكتملت قراءة الكشف. راجع العمليات قبل إضافتها.' });
      return {
        ...publicResult,
        rows,
        source: { version: 1, bank: 'snb', fileHash, statementHash, accountKey, accountLabel }
      };
    } catch (error) {
      if (signal?.aborted) throw new DOMException('تم إلغاء القراءة', 'AbortError');
      if (timedOut) throw new Error('استغرقت القراءة وقتًا طويلًا. اختر كشفًا لفترة أقصر وأعد المحاولة.');
      if (error?.name === 'PasswordException') throw new Error('هذا الكشف محمي بكلمة مرور. اختر نسخة قابلة للفتح مباشرة من البنك.');
      if (error?.name === 'InvalidPDFException') throw new Error('تعذّر قراءة هذا الملف. أعد تنزيل كشف PDF الأصلي من البنك.');
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      await task.destroy().catch(() => {});
    }
  }

  window.MasareefiBankPdf = Object.freeze({ read, readPageText });
})();
