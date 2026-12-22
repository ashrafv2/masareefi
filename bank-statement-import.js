/* Bank statement preview and append-only import. The PDF and raw descriptions stay in memory.
 * Financial records use the app's existing storage, backup and encrypted sync envelope.
 */
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MasareefiBankStatementImport = api;
  if (typeof document !== 'undefined') {
    const boot = function() { api.mount(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';
  const MAX_CENTS = 9999999999900;
  /* Release 34: same display locale and bidi isolation as index.html (display only). */
  const DISPLAY_LOCALE = 'ar-SA-u-nu-latn';
  const bidiText = s => '\u2067' + s + '\u2069';
  const dateText = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); if (!m) return String(v || ''); return bidiText(new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(DISPLAY_LOCALE, { calendar: 'gregory', day: 'numeric', month: 'long', year: 'numeric' })); };
  const MAX_ROWS = 5000;
  const clone = value => JSON.parse(JSON.stringify(value));
  const cleanText = value => String(value == null ? '' : value)
    .normalize('NFKC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const normalizeName = value => cleanText(value).toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  function safeMerchant(value) {
    return cleanText(value)
      .replace(/\bSA\s*(?:\d[\s-]*){22}\b/gi, '[حساب]')
      .replace(/(?:\d[\s-]*){9,}/g, '[رقم محجوب]')
      .slice(0, 140).trim() || 'عملية بنكية';
  }
  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return false;
    const parts = value.split('-').map(Number);
    if (parts[0] < 1900 || parts[0] > 2199) return false;
    const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return date.getUTCFullYear() === parts[0] && date.getUTCMonth() === parts[1] - 1 && date.getUTCDate() === parts[2];
  }
  function validCents(value) {
    return Number.isSafeInteger(value) && value !== 0 && Math.abs(value) <= MAX_CENTS;
  }
  function aliasKey(value) {
    const normalized = normalizeName(value);
    if (normalized.length < 2 || normalized.length > 50 || /(?:\d[\s-]*){8,}/.test(normalized) || /^sa\s*\d/i.test(normalized)) {
      throw Error('اكتب اسمًا مختصرًا للحساب، مثل «الأهلي الشخصي»، دون رقم الحساب أو الآيبان.');
    }
    // This is a deterministic nickname identifier, not an encryption mechanism.
    let first = 2166136261, second = 2246822519;
    for (let i = 0; i < normalized.length; i++) {
      first = Math.imul(first ^ normalized.charCodeAt(i), 16777619);
      second = Math.imul(second ^ normalized.charCodeAt(i), 3266489917);
    }
    return 'alias-v1-' + (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
  }
  function sourceFields(source, rowKey) {
    const fields = { version: 1 };
    for (const key of ['bank', 'fileHash', 'statementHash', 'accountKey']) {
      fields[key] = cleanText(source && source[key]).slice(0, 200);
    }
    fields.rowKey = cleanText(rowKey).slice(0, 200);
    if (!fields.bank || !fields.accountKey || !fields.rowKey || (!fields.statementHash && !fields.fileHash)) {
      throw Error('تعذر تحديد مصدر العمليات. أعد قراءة الكشف وحدد الحساب قبل الحفظ.');
    }
    return fields;
  }
  function exactKeys(source, rowKey) {
    if (!source || !source.bank || !source.accountKey || !rowKey) return [];
    const prefix = JSON.stringify([source.bank, source.accountKey, rowKey]);
    const result = [];
    if (source.statementHash) result.push(prefix + ':statement:' + source.statementHash);
    if (source.fileHash) result.push(prefix + ':file:' + source.fileHash);
    return result;
  }
  function possibleAmountKey(row) {
    const cents = row.amountCents == null ? Math.round(Math.abs(Number(row.amount)) * 100) : Math.abs(row.amountCents);
    const type = row.type || (row.amountCents < 0 ? 'expense' : 'income');
    if (!validDate(row.date) || !validCents(cents) || !['expense', 'income'].includes(type)) return '';
    return JSON.stringify([row.date, type, cents]);
  }
  function possibleKey(row) {
    const merchant = normalizeName(row.merchant == null ? row.note : row.merchant);
    const amountKey = possibleAmountKey(row);
    if (!amountKey || !merchant || merchant === normalizeName('عملية بنكية')) return '';
    return amountKey + ':' + merchant;
  }
  function duplicateIndex(transactions) {
    const exact = new Set(), possible = new Map(), possibleAmount = new Set();
    for (const transaction of transactions || []) {
      const source = transaction.statementSource;
      if (source && source.version === 1) {
        for (const key of exactKeys(source, source.rowKey)) exact.add(key);
      }
      const key = possibleKey(transaction);
      if (key) possible.set(key, (possible.get(key) || 0) + 1);
      const amountKey = possibleAmountKey(transaction);
      if (amountKey) possibleAmount.add(amountKey);
    }
    return { exact, possible, possibleAmount };
  }
  function duplicateStatus(row, source, index) {
    if (exactKeys(source, row.rowKey).some(key => index.exact.has(key))) return 'exact';
    const key = possibleKey(row), amountKey = possibleAmountKey(row);
    // SMS and manually entered merchants often differ from the bank's spelling.
    // Date + amount + direction is a review hint only, never an automatic exclusion.
    return (key && index.possible.has(key)) || (amountKey && index.possibleAmount.has(amountKey)) ? 'possible' : 'new';
  }
  function chooseCategory(row, type, categories, transactions) {
    const choices = Array.isArray(categories && categories[type]) ? categories[type] : [];
    const merchant = normalizeName(row.merchant);
    const remembered = (transactions || []).find(transaction =>
      transaction.type === type && merchant && merchant !== normalizeName('عملية بنكية') &&
      normalizeName(transaction.note) === merchant && choices.includes(transaction.category));
    if (remembered) return remembered.category;
    const mcc = String(row.mcc || ''), text = cleanText(row.merchant + ' ' + (row.description || ''));
    const hints = [];
    if (/^(581[1-4])$/.test(mcc) || /مطعم|بيك|كوفي|قهو|restaurant|coffee|albaik/i.test(text)) hints.push(/مطاعم|الطعام|غذاء|وجبات/);
    if (/^(5411|5499|5422)$/.test(mcc) || /بقال|تموين|مقاضي|grocery|supermarket/i.test(text)) hints.push(/مقاضي|غذاء|الطعام/);
    if (/^(5541|5542)$/.test(mcc) || /بنزين|وقود|fuel|petrol/i.test(text)) hints.push(/بنزين|وقود|النقل والسيارة|السيارة/);
    if (mcc === '5912' || /صيدل|pharmacy|aldawaa|nahdi/i.test(text)) hints.push(/صيدلية|الصحة|صحي/);
    if (/^(481[246])$/.test(mcc) || /موبايلي|اتصالات|mobily|\bstc\b/i.test(text)) hints.push(/جوال|اتصالات|الاشتراكات|فواتير/);
    if (type === 'income' && /راتب|salary|payroll/i.test(text)) hints.push(/راتب/);
    for (const hint of hints) {
      const match = choices.find(choice => hint.test(choice));
      if (match) return match;
    }
    return choices.find(choice => choice === 'أخرى') || choices.find(choice => /أخرى/.test(choice)) || choices[0] || '';
  }
  function reviewReasons(row) {
    const reasons = (Array.isArray(row.reviewReasons) ? row.reviewReasons : [])
      .map(reason => cleanText(reason).slice(0, 200)).filter(Boolean);
    const text = cleanText((row.description || '') + ' ' + (row.merchant || ''));
    if (row.amountCents > 0) reasons.push('مبلغ وارد: راجع هل هو دخل أم تحويل أو تحصيل دين.');
    if (/حوال|تحويل|transfer|internal|بين حساب/i.test(text)) reasons.push('تحويل: تأكد من أنه ليس بين حساباتك أو إلى الادخار.');
    if (/سحب نقد|صراف آلي|سحب آلي|cash withdrawal|\batm\b/i.test(text)) reasons.push('سحب نقدي: يحتاج تحديد معاملته حتى لا يتكرر المصروف.');
    if (/استرداد|مرتجع|refund|reversal|reversed/i.test(text)) reasons.push('استرداد أو تسوية: راجع العملية الأصلية.');
    if (/سداد.*(?:بطاقة|ائتمان)|(?:card|credit).*(?:payment|settlement)|payment.*card/i.test(text)) reasons.push('سداد بطاقة: قد تكون المشتريات مسجلة سابقًا.');
    if (!validCents(row.amountCents) || !validDate(row.date)) reasons.push('التاريخ أو المبلغ غير صالح للاستيراد.');
    return Array.from(new Set(reasons));
  }
  function prepareRows(parsed, state, categories) {
    if (!parsed || !Array.isArray(parsed.rows) || parsed.rows.length > MAX_ROWS) throw Error('عدد عمليات الكشف غير صالح.');
    const index = duplicateIndex(state.transactions);
    return parsed.rows.map((row, position) => {
      const type = row.amountCents < 0 ? 'expense' : 'income';
      const draft = {
        position, sourceIndex: row.sourceIndex, sourcePage: row.sourcePage, rowKey: row.rowKey,
        date: row.date, amountCents: row.amountCents, merchant: safeMerchant(row.merchant),
        type, category: chooseCategory(row, type, categories, state.transactions),
        reviewReasons: reviewReasons(row), mcc: row.mcc || '',
        method: row.mcc || /شراء|purchase|\bpos\b/i.test(row.description || '') ? 'card' : 'bank'
      };
      draft.duplicate = duplicateStatus(draft, parsed.source, index);
      draft.selected = draft.duplicate === 'new' && type === 'expense' &&
        draft.reviewReasons.length === 0 && validCents(draft.amountCents) && validDate(draft.date) && !!draft.category;
      return draft;
    });
  }
  function planImport(state, parsed, drafts, options) {
    if (!parsed || !parsed.source || !Array.isArray(parsed.rows) || parsed.rows.length > MAX_ROWS) throw Error('اقرأ كشفًا صالحًا أولًا.');
    if (Number(parsed.summary && parsed.summary.failedBalanceChecks) > 0) throw Error('لم تتطابق أرصدة الكشف؛ تعذر حفظ العمليات.');
    if (!Array.isArray(drafts) || drafts.length > MAX_ROWS) throw Error('قائمة العمليات غير صالحة.');
    const selected = drafts.filter(row => row.selected);
    if (!selected.length) throw Error('حدد عملية واحدة على الأقل لإضافتها.');
    const index = duplicateIndex(state.transactions), rowKeys = new Set(), records = [];
    const originals = new Map(parsed.rows.map(row => [row.rowKey, row]));
    let skippedExact = 0;
    for (const draft of selected) {
      const original = originals.get(draft.rowKey);
      if (!original || rowKeys.has(draft.rowKey)) throw Error('تكرر معرّف صف في المعاينة. أعد قراءة الملف.');
      rowKeys.add(draft.rowKey);
      if (duplicateStatus(draft, parsed.source, index) === 'exact') { skippedExact++; continue; }
      if (!validCents(draft.amountCents) || !validDate(draft.date) || !['expense', 'income'].includes(draft.type)) {
        throw Error('راجع تاريخ العملية ومبلغها ونوعها قبل الحفظ.');
      }
      if (draft.date !== original.date || draft.amountCents !== original.amountCents) throw Error('تغيرت بيانات صف الكشف. أعد قراءة الملف.');
      const choices = options.categories[draft.type] || [];
      if (!choices.includes(draft.category)) throw Error('اختر تصنيفًا متاحًا لكل عملية محددة.');
      const statementSource = sourceFields(parsed.source, draft.rowKey);
      const accountAlias = financeLabel(parsed.accountAlias);
      records.push({
        ...(accountAlias ? { bankDetails: { account: accountAlias } } : {}),
        id: options.makeId(), type: draft.type, amount: Math.abs(draft.amountCents) / 100,
        category: draft.category, categoryParent: draft.category.split(' / ')[0], date: draft.date,
        note: safeMerchant(draft.merchant), method: draft.method === 'card' ? 'card' : 'bank',
        bankImportBatchId: options.batchId, statementSource
      });
    }
    const next = clone(state);
    next.transactions = records.concat(next.transactions || []);
    return { next, records, skippedExact, count: records.length, batchId: options.batchId };
  }
  function stableValue(value) {
    if (Array.isArray(value)) return value.map(stableValue);
    if (value && typeof value === 'object') {
      const sorted = Object.create(null);
      for (const key of Object.keys(value).sort()) sorted[key] = stableValue(value[key]);
      return sorted;
    }
    return value;
  }
  function assertStoredStateMatches(state, storage) {
    // A different tab may already have saved newer data before this preview starts.
    // Comparing the two values only later would freeze a stale pair and permit an overwrite.
    if (storage === null || storage === '') return;
    let stored;
    try { stored = JSON.parse(storage); }
    catch (_) { throw Error('تعذرت قراءة بيانات التطبيق المحفوظة. أعد فتح التطبيق قبل استيراد الكشف.'); }
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
      throw Error('بيانات التطبيق المحفوظة غير متسقة. أعد فتح التطبيق قبل الاستيراد.');
    }
    for (const key of Object.keys(stored)) {
      // hydrate adds absent default keys. catOptions initializes a null category tree
      // before taking the preview snapshot. Neither changes saved financial records.
      if (key === 'categoryTree' && stored[key] === null && state[key] &&
          typeof state[key] === 'object' && !Array.isArray(state[key])) continue;
      if (JSON.stringify(stableValue(stored[key])) !== JSON.stringify(stableValue(state[key]))) {
        throw Error('تختلف البيانات المحفوظة عن بيانات هذه الصفحة. أعد تحميل التطبيق لقراءة أحدث نسخة قبل الاستيراد.');
      }
    }
  }

  // Optional user-defined labels, never card/account numbers or payment credentials.
  function financeLabel(value) {
    const label = cleanText(value);
    const digits = label.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, '0');
    if (label.length > 50 || (label && !/\p{L}/u.test(label)) || /(?:\d[^\p{L}]*){5,}/u.test(digits) || /\bSA\s*\d/i.test(digits))
      throw Error('استخدم اسمًا مختصرًا أو آخر أربعة أرقام فقط، دون رقم الحساب أو البطاقة الكامل.');
    return label;
  }
  function paymentLabels(row) {
    const meta = row.bankDetails || {};
    return { bank: cleanText(meta.bank) || (row.statementSource?.bank === 'snb' ? 'الأهلي السعودي' : ''),
      account: cleanText(meta.account), card: cleanText(meta.card) };
  }
  function assignPaymentLabels(state, which, values) {
    const next = clone(state), matches = (next.transactions || []).filter(row => String(row.id) === String(which));
    if (matches.length !== 1) throw Error('العملية غير موجودة أو معرّفها مكرر.');
    const row = matches[0], bankDetails = {};
    for (const key of ['bank','account','card']) { const value = financeLabel(values[key]); if (value) bankDetails[key] = value; }
    if (Object.keys(bankDetails).length) row.bankDetails = bankDetails;
    else delete row.bankDetails;
    return next;
  }
  function financeInsights(state, filters = {}) {
    const from = filters.from || '', to = filters.to || '';
    if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to))
      throw Error('راجع الفترة المحددة.');
    const rows = (state.transactions || []).filter(row => {
      const labels = paymentLabels(row), query = normalizeName(filters.query);
      if (!['income','expense'].includes(row.type) || !validDate(row.date) || !validCents(Math.round(Number(row.amount)*100)) || Number(row.amount)<=0) return false;
      return (!from || row.date >= from) && (!to || row.date <= to) &&
        (!filters.bank || labels.bank === filters.bank) && (!filters.account || labels.account === filters.account) &&
        (!filters.card || labels.card === filters.card) && (!query || normalizeName([row.note,row.category,labels.bank,labels.account,labels.card].join(' ')).includes(query));
    }).slice().sort((a,b)=>b.date.localeCompare(a.date));
    const merchants = new Map(); let expenseCents = 0, incomeCents = 0;
    for (const row of rows) {
      const cents = Math.round(Number(row.amount)*100);
      if (row.type === 'income') { incomeCents += cents; continue; }
      expenseCents += cents;
      const name = safeMerchant(row.note), key = normalizeName(name);
      if (!key || key === normalizeName('عملية بنكية')) continue;
      const merchant = merchants.get(key) || {name, count:0, cents:0};
      merchant.count++; merchant.cents += cents; merchants.set(key,merchant);
    }
    return { rows, expenseCents, incomeCents, merchants:[...merchants.values()].sort((a,b)=>b.cents-a.cents || b.count-a.count || a.name.localeCompare(b.name,'ar')) };
  }

  function createHost(options) {
    function snapshot() {
      const serialized = JSON.stringify(options.getState());
      const state = JSON.parse(serialized), storage = options.readStorage();
      assertStoredStateMatches(state, storage);
      return { state, serialized, storage };
    }
    function assertFresh(expected) {
      if (!expected || JSON.stringify(options.getState()) !== expected.serialized || options.readStorage() !== expected.storage) {
        throw Error('تغيرت بيانات التطبيق أثناء المراجعة. أعد قراءة الكشف لمقارنته بأحدث العمليات.');
      }
    }
    function notify() {
      try { if (options.onCommit) options.onCommit(); return ''; }
      catch (_) { return 'حُفظت العمليات، وتعذر تحديث العرض. أعد فتح التطبيق لعرض السجل.'; }
    }
    function commit(parsed, drafts, expected, categories) {
      assertFresh(expected);
      const used = new Set((options.getState().transactions || []).map(row => String(row.id)));
      function makeId() {
        for (let attempt = 0; attempt < 20; attempt++) {
          const candidate = String(options.makeId());
          if (candidate && !used.has(candidate)) { used.add(candidate); return candidate; }
        }
        throw Error('تعذر إنشاء معرّف للعمليات. أعد المحاولة.');
      }
      const batchId = 'bank-' + makeId();
      const plan = planImport(options.getState(), parsed, drafts, { batchId, makeId, categories });
      if (!plan.count) return { count: 0, skippedExact: plan.skippedExact, undoToken: null, warning: '' };
      const serialized = JSON.stringify(plan.next);
      const undoToken = {
        batchId, records: clone(plan.records),
        guard: { state: JSON.parse(serialized), serialized, storage: serialized }
      };
      // Persist first. Quota or permission failures leave the live state untouched.
      options.writeStorage(serialized);
      options.setState(plan.next);
      // A render or another tab can change data after this successful write.
      // Report the saved import, and let undo's guards reject the later change.
      const warning = notify();
      return {
        count: plan.count, skippedExact: plan.skippedExact, warning,
        undoToken
      };
    }
    async function undo(token) {
      if (!token || !Array.isArray(token.records) || !token.records.length) throw Error('لا توجد دفعة متاحة للتراجع.');
      assertFresh(token.guard);
      const current = options.getState(), recordIds = new Set(token.records.map(row => String(row.id)));
      for (const original of token.records) {
        const found = current.transactions.find(row => String(row.id) === String(original.id));
        if (!found || found.bankImportBatchId !== token.batchId || JSON.stringify(found) !== JSON.stringify(original)) {
          throw Error('تغيرت إحدى العمليات المستوردة؛ تعذر التراجع عن الدفعة تلقائيًا.');
        }
      }
      if (typeof options.hasReceipts !== 'function') throw Error('تعذر التحقق من مرفقات العمليات. أعد المحاولة.');
      if (await options.hasReceipts(Array.from(recordIds))) throw Error('أُضيفت مرفقات إلى عمليات الدفعة؛ تعذر التراجع تلقائيًا.');
      // Attachment checks are asynchronous; check both stores again before writing.
      assertFresh(token.guard);
      const next = clone(options.getState());
      next.transactions = next.transactions.filter(row => !(recordIds.has(String(row.id)) && row.bankImportBatchId === token.batchId));
      options.writeStorage(JSON.stringify(next));
      options.setState(next);
      return { count: token.records.length, warning: notify() };
    }
    function assign(which, values, expected) {
      assertFresh(expected);
      const next = assignPaymentLabels(options.getState(), which, values);
      options.writeStorage(JSON.stringify(next)); options.setState(next);
      return { warning: notify() };
    }
    return { snapshot, commit, undo, assign };
  }


  function mountInsights(launch, host) {
    const button = document.createElement('button');
    button.type='button'; button.className='btn secondary bank-statement-launch';
    button.textContent='البنوك والبطاقات والمتاجر'; button.id='bankInsightsOpen';
    launch.insertAdjacentElement('afterend',button);
    const money = cents => bidiText((cents/100).toLocaleString(DISPLAY_LOCALE,{minimumFractionDigits:2,maximumFractionDigits:2})+' ر.س');
    button.addEventListener('click',()=>{
      let snapshot;
      try {snapshot=host.snapshot();} catch (error) {alert(error.message);return;}
      openModal('البنوك والبطاقات والمتاجر',
        '<div class="bank-insights" dir="rtl"><p class="footnote">ابحث في السجل حسب البنك أو الحساب أو البطاقة أو المتجر. الأسماء المخصصة لا تغيّر أي رصيد. لا يتم ربط البنك مباشرة.</p>'+
        '<div class="bank-insights-grid"><label>من تاريخ<input id="biFrom" type="date"></label><label>إلى تاريخ<input id="biTo" type="date"></label>'+
        '<label>البنك<select id="biBank"></select></label><label>الحساب<select id="biAccount"></select></label>'+
        '<label>البطاقة<select id="biCard"></select></label><label>بحث<input id="biQuery" type="search" placeholder="متجر أو تصنيف" maxlength="100"></label></div>'+
        '<p id="biStatus" role="status"></p><div id="biTotals" class="bank-insights-grid"></div>'+
        '<h3>إحصائيات المتاجر</h3><p class="footnote">حسب وصف المصروف المسجل، دون الدخل أو الادخار. الأوصاف العامة قد لا تكون أسماء متاجر.</p><div id="biMerchants"></div>'+
        '<h3>العمليات المطابقة</h3><div id="biRows"></div><button class="btn secondary" type="button" id="biMore">عرض المزيد</button>'+
        '<section id="biEdit" hidden><h3>تخصيص بيانات العملية</h3><p id="biEditTitle"></p><div class="bank-insights-grid">'+
        '<label>اسم البنك<input id="biEditBank" maxlength="50" autocomplete="off"></label>'+
        '<label>اسم الحساب<input id="biEditAccount" maxlength="50" autocomplete="off"></label>'+
        '<label>اسم البطاقة<input id="biEditCard" maxlength="50" autocomplete="off" placeholder="مثال: مدى 1234"></label></div>'+
        '<p class="footnote">لا تُدخل الرقم الكامل أو رمز الأمان أو بيانات تسجيل الدخول.</p><div class="actions"><button type="button" class="btn" id="biSave">حفظ الأسماء</button><button type="button" class="btn secondary" id="biCancel">إلغاء</button></div></section></div>');
      const E=id=>document.getElementById('bi'+id);
      let limit=100, editing=null;
      const line=(root, title, detail)=>{const item=document.createElement('div'); item.className='bank-insights-line'; const b=document.createElement('b'), small=document.createElement('small'); b.textContent=title;small.textContent=detail;item.append(b,small);root.append(item);return item;};
      function options() {
        for(const [key,id] of [['bank','Bank'],['account','Account'],['card','Card']]){
          const select=E(id), old=select.value; select.replaceChildren(new Option('الكل',''));
          const values=[...new Set(snapshot.state.transactions.map(row=>paymentLabels(row)[key]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ar'));
          for(const value of values)select.add(new Option(value,value));
          if(values.includes(old))select.value=old;
        }
      }
      function renderInsights() {
        try {
          const result=financeInsights(snapshot.state,{from:E('From').value,to:E('To').value,bank:E('Bank').value,account:E('Account').value,card:E('Card').value,query:E('Query').value});
          E('Status').textContent=result.rows.length+' عملية مطابقة';
          for(const key of ['Totals','Merchants','Rows'])E(key).replaceChildren();
          line(E('Totals'),'المصروفات',money(result.expenseCents));line(E('Totals'),'الدخل',money(result.incomeCents));
          for(const merchant of result.merchants.slice(0,30))line(E('Merchants'),merchant.name,money(merchant.cents)+' · '+merchant.count+' عملية');
          if(result.merchants.length>30)line(E('Merchants'),'أعلى 30 جهة','ضيّق الفترة أو ابحث بالاسم لعرض جهة محددة.');
          if(!result.merchants.length)line(E('Merchants'),'لا توجد مصروفات بأوصاف قابلة للتجميع','');
          for(const row of result.rows.slice(0,limit)){
            const labels=paymentLabels(row), item=line(E('Rows'),safeMerchant(row.note),[dateText(row.date),money(Math.round(Number(row.amount)*100)),row.type==='income'?'دخل':'مصروف',labels.bank,labels.account,labels.card].filter(Boolean).join(' · '));
            const edit=document.createElement('button');edit.type='button';edit.className='btn secondary';edit.textContent='تخصيص';item.append(edit);
            edit.onclick=()=>{editing=row.id;E('Edit').hidden=false;E('EditTitle').textContent=safeMerchant(row.note)+' · '+dateText(row.date); E('EditBank').value=labels.bank;E('EditAccount').value=labels.account;E('EditCard').value=labels.card;E('Edit').scrollIntoView({block:'nearest'});};
          }
          E('More').hidden=result.rows.length<=limit;
        } catch(error){E('Status').textContent=error.message;for(const key of ['Totals','Merchants','Rows'])E(key).replaceChildren();E('More').hidden=true;}
      }
      options();renderInsights();
      for(const key of ['From','To','Bank','Account','Card','Query'])E(key).addEventListener(key==='Query'?'input':'change',()=>{limit=100;renderInsights();});
      E('More').onclick=()=>{limit+=100;renderInsights();};
      E('Cancel').onclick=()=>{editing=null;E('Edit').hidden=true;};
      E('Save').onclick=()=>{
        if(editing===null)return;
        try {
          const result=host.assign(editing,{bank:E('EditBank').value,account:E('EditAccount').value,card:E('EditCard').value},snapshot);
          // render() can update the application but must not replace this modal.
          snapshot=host.snapshot();editing=null;E('Edit').hidden=true;options();renderInsights();
          E('Status').textContent=result.warning||'تم حفظ الأسماء دون تغيير المبلغ أو التصنيف.';
        }catch(error){E('Status').textContent=error.message;}
      };
    });
  }

  function mount() {
    if (typeof document === 'undefined' || typeof data === 'undefined' || typeof KEY === 'undefined') return null;
    const launch = document.getElementById('bankStatementOpen');
    if (!launch || document.getElementById('bankStatementDialog')) return null;
    const host = createHost({
      getState: () => data, setState: next => { data = next; },
      readStorage: () => localStorage.getItem(KEY), writeStorage: text => localStorage.setItem(KEY, text),
      makeId: () => id(),
      onCommit: () => {
        let renderingError = null;
        try { render(); } catch (error) { renderingError = error; }
        window.masareefiSyncV19?.onPersist?.();
        if (renderingError) throw renderingError;
      },
      hasReceipts: ids => {
        if (typeof window.masareefiBankReceiptCheck !== 'function') throw Error('تعذر التحقق من المرفقات.');
        return window.masareefiBankReceiptCheck(ids);
      }
    });
    mountInsights(launch, host);
    const dialog = document.createElement('dialog');
    dialog.id = 'bankStatementDialog';
    dialog.className = 'bank-statement-dialog';
    dialog.dir = 'rtl';
    dialog.setAttribute('aria-labelledby', 'bankStatementTitle');
    dialog.innerHTML = [
      '<header class="bank-statement-header"><div><h2 id="bankStatementTitle">استيراد كشف بنك</h2><p>راجع العمليات ثم أضف ما تختاره إلى سجلك.</p></div>',
      '<button type="button" class="bank-statement-close" id="bankStatementClose" aria-label="إغلاق استيراد الكشف">×</button></header>',
      '<div class="bank-statement-body">',
      '<section class="bank-statement-file-panel"><label for="bankStatementFile">اختر كشف البنك</label>',
      '<input type="file" id="bankStatementFile" accept=".pdf,application/pdf">',
      '<p class="bank-statement-hint">يدعم حاليًا كشف العمليات النصي من البنك الأهلي السعودي بصيغة PDF. يُقرأ الملف على جهازك، وتُحفظ العمليات التي تعتمدها فقط.</p>',
      '<div id="bankStatementAccountAlias" class="bank-statement-alias" hidden><label for="bankStatementAccountName">اسم الحساب للتمييز بين كشوفك</label>',
      '<input id="bankStatementAccountName" maxlength="50" placeholder="مثال: الأهلي الشخصي" autocomplete="off">',
      '<p class="bank-statement-hint">استخدم الاسم نفسه عند استيراد كشوف هذا الحساب لاحقًا. لا تكتب رقم الحساب أو الآيبان.</p>',
      '<button type="button" class="btn secondary" id="bankStatementSetAccount">عرض العمليات</button></div>',
      '<progress id="bankStatementProgress" hidden></progress>',
      '<p id="bankStatementStatus" class="bank-statement-status" role="status" aria-live="polite"></p></section>',
      '<div id="bankStatementWarnings" class="bank-statement-warnings" hidden></div>',
      '<section id="bankStatementSummary" class="bank-statement-summary" hidden></section>',
      '<div class="bank-statement-alias" id="bankStatementNicknamePanel" hidden><label for="bankStatementNickname">اسم الحساب المحلي (اختياري)</label><input id="bankStatementNickname" maxlength="50" autocomplete="off" placeholder="مثل: الأهلي الشخصي"><p class="bank-statement-hint">يُضاف الاسم فقط للعمليات المحددة لتسهيل البحث. لا تدخل رقم الحساب.</p></div>',
      '<div id="bankStatementActions" class="bank-statement-selection" hidden>',
      '<button type="button" class="btn secondary" id="bankStatementSelectNew">تحديد العمليات الواضحة</button>',
      '<button type="button" class="btn outline" id="bankStatementSelectNone">إلغاء التحديد</button></div>',
      '<div id="bankStatementRows" class="bank-statement-rows"></div>',
      '<button type="button" class="btn secondary bank-statement-more" id="bankStatementMore" hidden>عرض المزيد</button>',
      '<section id="bankStatementSuccess" class="bank-statement-success" role="status" hidden>',
      '<h3 id="bankStatementSuccessTitle"></h3><p id="bankStatementSuccessText"></p>',
      '<button type="button" class="btn secondary" id="bankStatementUndo" hidden>التراجع عن هذه الدفعة</button></section>',
      '</div><footer class="bank-statement-footer"><p id="bankStatementSelected">لم يُحدد كشف بعد.</p>',
      '<button type="button" class="btn" id="bankStatementSave" disabled>إضافة العمليات المحددة</button></footer>'
    ].join('');
    document.body.appendChild(dialog);
    const node = name => document.getElementById('bankStatement' + name);
    const money = cents => bidiText((Math.abs(cents) / 100).toLocaleString(DISPLAY_LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ر.س');
    let parsed = null, drafts = [], categories = {}, preview = null, undoToken = null, abort = null;
    let generation = 0, busy = false, visibleCount = 100, imported = false;
    function status(message, error) {
      node('Status').textContent = message || '';
      node('Status').classList.toggle('is-error', !!error);
    }
    function updateSelection() {
      const selected = drafts.filter(row => row.selected && row.duplicate !== 'exact');
      const income = selected.filter(row => row.type === 'income').reduce((sum, row) => sum + Math.abs(row.amountCents), 0);
      const expense = selected.filter(row => row.type === 'expense').reduce((sum, row) => sum + Math.abs(row.amountCents), 0);
      node('Selected').textContent = parsed ?
        'المحدد: ' + selected.length + ' عملية · مصروفات ' + money(expense) + ' · دخل ' + money(income) :
        'لم يُحدد كشف بعد.';
      node('Save').disabled = busy || imported || !preview || !selected.length ||
        Number(parsed?.summary?.failedBalanceChecks) > 0;
    }
    function clearPreview() {
      parsed = null; drafts = []; preview = null; undoToken = null; imported = false;
      node('Rows').replaceChildren(); node('Warnings').replaceChildren(); node('Warnings').hidden = true;
      node('Summary').replaceChildren(); node('Summary').hidden = true;
      node('Success').hidden = true; node('Undo').hidden = true;
      node('Actions').hidden = true; node('More').hidden = true;
      node('AccountAlias').hidden = true;
      node('NicknamePanel').hidden = true; node('Nickname').value = ''; node('Nickname').disabled = false;
      updateSelection();
    }
    function addText(parent, tag, text, className) {
      const element = document.createElement(tag);
      if (className) element.className = className;
      element.textContent = text;
      parent.appendChild(element);
      return element;
    }
    function showWarnings() {
      const box = node('Warnings');
      box.replaceChildren();
      const warnings = Array.isArray(parsed?.warnings) ? parsed.warnings.slice() : [];
      if (Number(parsed?.summary?.failedBalanceChecks) > 0) warnings.unshift('لم تتطابق أرصدة بعض العمليات. يتوقف الحفظ حتى تتم مراجعة الكشف.');
      for (const warning of warnings) addText(box, 'p', cleanText(typeof warning === 'string' ? warning : warning.message || 'تحتاج بعض بيانات الكشف إلى مراجعة.'));
      box.hidden = !box.childElementCount;
    }
    function showSummary() {
      const summary = parsed.summary || {}, box = node('Summary');
      box.replaceChildren(); box.hidden = false;
      addText(box, 'h3', 'البنك الأهلي السعودي · ' + drafts.length + ' عملية');
      if (parsed.source.accountLabel) addText(box, 'p', 'الحساب: ' + cleanText(parsed.source.accountLabel), 'bank-statement-hint');
      if (summary.firstDate && summary.lastDate) addText(box, 'p', dateText(summary.firstDate) + ' — ' + dateText(summary.lastDate), 'bank-statement-date-range');
      const totals = document.createElement('div'); totals.className = 'bank-statement-totals'; box.appendChild(totals);
      addText(totals, 'p', 'إجمالي الصادر في الكشف: ' + money(Number(summary.totalDebitsCents) || 0));
      addText(totals, 'p', 'إجمالي الوارد في الكشف: ' + money(Number(summary.totalCreditsCents) || 0));
      addText(box, 'p', 'التحويلات والسحب النقدي والمبالغ الواردة تحتاج مراجعتك. لا تتغير أرصدة الادخار أو الديون بهذا الاستيراد.', 'bank-statement-hint');
    }
    function categoryControl(select, row) {
      select.replaceChildren();
      const choices = categories[row.type] || [];
      for (const choice of choices) {
        const option = document.createElement('option'); option.value = choice; option.textContent = choice; select.appendChild(option);
      }
      if (!choices.includes(row.category)) row.category = choices.find(choice => choice === 'أخرى') || choices[0] || '';
      select.value = row.category;
      select.disabled = row.duplicate === 'exact' || imported;
    }
    function rowCard(row) {
      const card = document.createElement('article');
      card.className = 'bank-statement-row' + (row.duplicate === 'exact' ? ' is-duplicate' : '');
      const head = document.createElement('div'); head.className = 'bank-statement-row-head'; card.appendChild(head);
      const label = document.createElement('label'); label.className = 'bank-statement-include'; head.appendChild(label);
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = row.selected;
      checkbox.disabled = row.duplicate === 'exact' || imported || !validCents(row.amountCents) || !validDate(row.date);
      checkbox.setAttribute('aria-label', 'تضمين عملية ' + row.merchant + ' بتاريخ ' + row.date);
      label.appendChild(checkbox); addText(label, 'span', 'تضمين');
      const review = row.reviewReasons.length > 0 || row.duplicate === 'possible';
      const badgeText = row.duplicate === 'exact' ? 'مكررة — مستوردة سابقًا' :
        row.duplicate === 'possible' ? 'مكررة محتملة — راجعها' : review ? 'تحتاج مراجعة' : 'جديدة';
      addText(head, 'span', badgeText, 'bank-statement-badge' + (review ? ' needs-review' : ''));
      const title = addText(card, 'h4', row.merchant); title.dir = 'auto';
      const detail = document.createElement('div'); detail.className = 'bank-statement-row-detail'; card.appendChild(detail);
      const time = addText(detail, 'time', dateText(row.date)); time.dateTime = row.date;
      addText(detail, 'strong', bidiText((row.amountCents < 0 ? '−' : '+') + (Math.abs(row.amountCents) / 100).toLocaleString(DISPLAY_LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ر.س'), row.amountCents < 0 ? 'is-debit' : 'is-credit');
      addText(card, 'small', 'الصفحة ' + row.sourcePage + ' · العملية ' + (Number(row.sourceIndex) + 1) + ' في الكشف', 'bank-statement-source');
      if (row.duplicate === 'possible') addText(card, 'p', 'توجد عملية في سجلك بالتاريخ والمبلغ ونوع الحركة نفسه. قد يختلف اسم الجهة بين الرسالة والكشف؛ حدّدها إذا كانت عملية أخرى.', 'bank-statement-review');
      for (const reason of row.reviewReasons) addText(card, 'p', reason, 'bank-statement-review');
      const fields = document.createElement('div'); fields.className = 'bank-statement-row-fields'; card.appendChild(fields);
      const typeLabel = document.createElement('label'); typeLabel.textContent = 'نوع التسجيل'; fields.appendChild(typeLabel);
      const type = document.createElement('select'); type.setAttribute('aria-label', 'نوع تسجيل ' + row.merchant);
      for (const value of ['expense', 'income']) {
        const option = document.createElement('option'); option.value = value; option.textContent = value === 'expense' ? 'مصروف' : 'دخل'; type.appendChild(option);
      }
      type.value = row.type; type.disabled = row.duplicate === 'exact' || imported; typeLabel.appendChild(type);
      const categoryLabel = document.createElement('label'); categoryLabel.textContent = 'التصنيف'; fields.appendChild(categoryLabel);
      const category = document.createElement('select'); category.setAttribute('aria-label', 'تصنيف ' + row.merchant); categoryLabel.appendChild(category);
      categoryControl(category, row);
      checkbox.addEventListener('change', () => { row.selected = checkbox.checked; updateSelection(); });
      category.addEventListener('change', () => { row.category = category.value; updateSelection(); });
      type.addEventListener('change', () => {
        row.type = type.value;
        row.category = chooseCategory({ merchant: row.merchant, mcc: row.mcc }, row.type, categories, preview.state.transactions);
        categoryControl(category, row);
        row.selected = false; checkbox.checked = false;
        status('تغيّر نوع التسجيل. راجع التصنيف ثم حدّد العملية لإضافتها.');
        updateSelection();
      });
      return card;
    }
    function showRows() {
      const box = node('Rows'); box.replaceChildren();
      for (const row of drafts.slice(0, visibleCount)) box.appendChild(rowCard(row));
      node('More').hidden = visibleCount >= drafts.length || imported;
      node('More').textContent = 'عرض ' + Math.min(100, Math.max(0, drafts.length - visibleCount)) + ' عملية إضافية';
      node('Actions').hidden = !drafts.length || imported;
      updateSelection();
    }
    function preparePreview() {
      if (!parsed) return;
      // Category initialization may update the category tree. Capture the state afterwards.
      categories = { expense: catOptions('expense').slice(), income: catOptions('income').slice() };
      preview = host.snapshot();
      drafts = prepareRows(parsed, preview.state, categories); visibleCount = 100;
      showWarnings(); showSummary(); showRows(); node('NicknamePanel').hidden=false;
      const exact = drafts.filter(row => row.duplicate === 'exact').length;
      status('تمت قراءة ' + drafts.length + ' عملية.' + (exact ? ' منها ' + exact + ' مستوردة سابقًا.' : '') + ' راجع المحدد قبل الحفظ.');
    }
    async function readFile(file) {
      if (!file) return;
      abort?.abort(); abort = new AbortController(); const request = ++generation;
      clearPreview(); busy = true; updateSelection();
      node('Progress').hidden = false; node('Progress').removeAttribute('value');
      status('جارٍ قراءة الكشف على جهازك…');
      try {
        if (!window.MasareefiBankPdf?.read) throw Error('تعذر تشغيل قارئ الكشف. أعد فتح التطبيق وحاول مجددًا.');
        const result = await window.MasareefiBankPdf.read(file, {
          signal: abort.signal,
          onProgress: progress => {
            if (request !== generation) return;
            status(progress?.message || 'جارٍ تحليل عمليات الكشف…');
            if (Number(progress?.total) > 0 && Number(progress?.page) >= 0) {
              node('Progress').max = Number(progress.total); node('Progress').value = Number(progress.page);
            } else node('Progress').removeAttribute('value');
          }
        });
        if (request !== generation || !dialog.open) return;
        if (!result || !Array.isArray(result.rows) || !result.rows.length || result.rows.length > MAX_ROWS) throw Error('لم تُستخرج عمليات صالحة من هذا الكشف.');
        parsed = result;
        if (!parsed.source?.accountKey) {
          node('AccountAlias').hidden = false;
          status('حدد اسمًا لهذا الحساب حتى نستطيع مقارنة كشوفه ومنع تكرار الاستيراد.');
          node('AccountName').focus();
        } else preparePreview();
      } catch (error) {
        if (request !== generation || error?.name === 'AbortError') return;
        clearPreview(); status(error?.message || 'تعذرت قراءة الكشف.', true);
      } finally {
        if (request === generation) { busy = false; node('Progress').hidden = true; updateSelection(); }
      }
    }
    node('File').addEventListener('change', event => { readFile(event.target.files?.[0]); });
    node('SetAccount').addEventListener('click', () => {
      try {
        if (!parsed) return;
        parsed.source = { ...parsed.source, accountKey: aliasKey(node('AccountName').value), accountLabel: 'اسم محلي للحساب' };
        node('AccountAlias').hidden = true; preparePreview();
      } catch (error) { status(error.message, true); }
    });
    node('SelectNew').addEventListener('click', () => {
      if (busy || imported) return;
      for (const row of drafts) row.selected = row.duplicate === 'new' && row.reviewReasons.length === 0 &&
        row.type === 'expense' && validCents(row.amountCents) && validDate(row.date) && !!row.category;
      showRows();
    });
    node('SelectNone').addEventListener('click', () => {
      if (busy || imported) return;
      for (const row of drafts) row.selected = false;
      showRows();
    });
    node('More').addEventListener('click', () => { visibleCount += 100; showRows(); });
    node('Save').addEventListener('click', () => {
      if (busy || imported || !parsed || !preview) return;
      busy = true; node('File').disabled = true; updateSelection();
      try {
        parsed.accountAlias = financeLabel(node('Nickname').value);
        const result = host.commit(parsed, drafts, preview, categories);
        node('Nickname').disabled = true;
        imported = true; undoToken = result.undoToken;
        showRows(); node('Success').hidden = false;
        node('SuccessTitle').textContent = result.count ? 'أُضيفت ' + result.count + ' عملية إلى سجلك.' : 'لم تُضف عمليات مكررة.';
        node('SuccessText').textContent = result.warning || (result.count ?
          'التراجع متاح هنا حتى تختار ملفًا آخر أو تغلق النافذة، ما دامت العمليات لم تتغير.' : 'هذه العمليات موجودة بالفعل في سجل التطبيق.');
        node('Undo').hidden = !undoToken;
        status('اكتمل الحفظ. تتم مزامنة العمليات وفق إعدادات المزامنة لديك.');
        node('Success').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch (error) { status(error?.message || 'تعذر الحفظ. لم تتغير البيانات.', true); }
      finally { busy = false; node('File').disabled = false; updateSelection(); }
    });
    node('Undo').addEventListener('click', async () => {
      if (busy || !undoToken) return;
      busy = true; node('Undo').disabled = true; node('File').disabled = true; updateSelection();
      try {
        const result = await host.undo(undoToken);
        undoToken = null; node('Undo').hidden = true;
        node('SuccessTitle').textContent = 'تم التراجع عن ' + result.count + ' عملية مستوردة.';
        node('SuccessText').textContent = result.warning || 'بقيت عملياتك السابقة كما هي. يمكنك اختيار كشف لقراءة جديدة.';
        status('تم التراجع عن دفعة الاستيراد.');
      } catch (error) { status(error?.message || 'تعذر التراجع بأمان.', true); }
      finally { busy = false; node('Undo').disabled = false; node('File').disabled = false; updateSelection(); }
    });
    function close() {
      if (busy && undoToken) return;
      abort?.abort(); ++generation;
      if (window.masareefiDialogMotion?.close) window.masareefiDialogMotion.close(dialog);
      else dialog.close();
    }
    node('Close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('close', () => {
      abort?.abort(); ++generation; busy = false; clearPreview();
      node('File').value = ''; node('AccountName').value = ''; node('Progress').hidden = true;
      document.body.classList.remove('bank-statement-open'); status('');
    });
    launch.addEventListener('click', () => {
      if (dialog.open) return;
      dialog.showModal(); document.body.classList.add('bank-statement-open');
      window.masareefiDialogMotion?.open?.(dialog, launch);
    });
    return { dialog, host };
  }
  return { normalizeName, safeMerchant, validDate, validCents, aliasKey, duplicateIndex, duplicateStatus,
    chooseCategory, reviewReasons, prepareRows, planImport, createHost, mount, financeLabel, paymentLabels, assignPaymentLabels, financeInsights };
});
