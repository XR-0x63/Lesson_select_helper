// ==UserScript==
// @name         海大教务 · API 选课助手
// @namespace    https://jxgl.hainanu.edu.cn/
// @version      2.5.1
// @description  一键选课 + 离线课表编排 + DeepSeek AI 排课 + 网络抖动模拟 + 备选自动降级 + 备选课列表导入导出
// @match        https://jxgl.hainanu.edu.cn/*
// @match        http://jxgl.hainanu.edu.cn/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==
(function () {
  'use strict';
  const IS_TOP = (window.top === window.self);
  const STORE_KEY = 'rxk_api_v1';
  const REC_KEY = 'rxk_api_recs_v1';
  const RECORDING_KEY = 'rxk_api_rec_v1';
  const VER = '2.5.1';

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function jitterRand() { const j = Math.max(0, Math.min(3000, +state.jitter || 0)); return j ? Math.floor(Math.random() * (j + 1)) : 0; }
  async function jitterSleep(ms) { await sleep(Math.max(0, +ms || 0) + jitterRand()); }
  function clip(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '…' : s; }
  function absUrl(u) { try { return new URL(u, location.href).href; } catch (e) { return String(u); } }
  function loadJson(storage, key) { try { return JSON.parse(storage.getItem(key) || 'null'); } catch (e) { return null; } }
  function cleanHeaders(h) {
    const out = {};
    try {
      Object.keys(h || {}).forEach(function (k) {
        const lk = k.toLowerCase();
        if (lk === 'content-type' || lk === 'x-requested-with' || lk === 'accept' || lk === 'x-csrf-token' || (lk.indexOf('x-') === 0 && lk !== 'x-rxk')) out[k] = String(h[k]);
      });
    } catch (e) {}
    return out;
  }
  function collectHeaders(h, hdrs) {
    try {
      if (!h) return;
      if (typeof Headers !== 'undefined' && h instanceof Headers) { h.forEach(function (v, k) { hdrs[k] = v; }); return; }
      if (Array.isArray(h)) { h.forEach(function (p) { if (p && p.length >= 2) hdrs[p[0]] = String(p[1]); }); return; }
      Object.keys(h).forEach(function (k) { hdrs[k] = String(h[k]); });
    } catch (e) {}
  }

  // ======================= 网络钩子（所有 frame） =======================
  let SINK = null;
  function emit(rec) { try { if (SINK) SINK(rec); } catch (e) {} }

  function installHooks() {
    const rawFetch = (typeof window.fetch === 'function') ? window.fetch.bind(window) : null;
    if (rawFetch) {
      window.fetch = function (input, init) {
        let url = '', method = 'GET', body = '';
        const hdrs = {};
        try {
          const req = (typeof Request !== 'undefined' && input instanceof Request) ? input : null;
          url = req ? req.url : (typeof input === 'string' ? input : String(input && input.url ? input.url : input));
          method = String((init && init.method) || (req && req.method) || 'GET').toUpperCase();
          if (init && init.body != null) {
            if (typeof init.body === 'string') body = init.body;
            else if (typeof URLSearchParams !== 'undefined' && init.body instanceof URLSearchParams) body = init.body.toString();
          }
          if (req) collectHeaders(req.headers, hdrs);
          if (init && init.headers) collectHeaders(init.headers, hdrs);
        } catch (e) {}
        const skip = H.sending > 0 || Object.keys(hdrs).some(function (k) { return k.toLowerCase() === 'x-rxk'; });
        const p = rawFetch(input, init);
        if (!skip) {
          p.then(function (res) {
            res.clone().text().then(function (t) {
              emit({ method: method, url: url, body: body, headers: cleanHeaders(hdrs), status: res.status, resp: t });
            }).catch(function () {});
          }).catch(function () {});
        }
        return p;
      };
    }
    const XP = XMLHttpRequest.prototype;
    const rawOpen = XP.open, rawSend = XP.send, rawSetHdr = XP.setRequestHeader;
    XP.open = function (method, url) {
      this.__rxk = { method: String(method || 'GET').toUpperCase(), url: String(url) };
      return rawOpen.apply(this, arguments);
    };
    XP.setRequestHeader = function (k, v) {
      if (this.__rxk) { (this.__rxk.headers = this.__rxk.headers || {})[k] = v; }
      return rawSetHdr.apply(this, arguments);
    };
    XP.send = function (body) {
      const m = this.__rxk;
      if (m) {
        let b = '';
        if (typeof body === 'string') b = body;
        else if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) b = body.toString();
        const xhr = this;
        xhr.addEventListener('loadend', function () {
          let resp = '';
          try {
            if (xhr.responseType === '' || xhr.responseType === 'text') resp = xhr.responseText;
            else if (xhr.responseType === 'json') resp = JSON.stringify(xhr.response);
          } catch (e) {}
          emit({ method: m.method, url: m.url, body: b, headers: cleanHeaders(m.headers || {}), status: xhr.status, resp: resp });
        });
      }
      return rawSend.apply(this, arguments);
    };
  }

  // ======================= 顶层状态 =======================
  const DEFAULT_TARGETS = [
    ['202620272018308', '高等数学A1下 分组15 符一平'],
    ['202620272018836', '大学物理A（上） 分组04 卢岩'],
    ['202620272018187', '概率统计A1 分组02 林海婵'],
    ['202620272017599', '工程制图（理论） 分组03 饶小双'],
    ['202620272017605', '工程制图（实验） 分组06 饶小双'],
    ['202620272018595', '大学物理实验（上） 分组01 何金戈'],
    ['202620272017506', '大学英语2 海甸模块6 夏美丽'],
    ['202620272022172', '体育2 海甸6班男生 彭祚琼'],
    ['202620272006827', '马克思主义经典著作选读 17班 王熙雯'],
    ['202620272005801', '大学生思想文化素养 2026A 万隽'],
    ['202620272021936', '大学生生涯规划 分组09 翁浚溥'],
    ['202620272022881', '劳动教育实践2 清洁绿化及保洁']
  ];

  const state = Object.assign({
    template: null, listTemplate: null, pageParam: null, listKey: '',
    interval: 700, retries: 2, maxPages: 30, jitter: 300, dryRun: false,
    autoAt: '12:00:00', autoRefresh: true,
    plan: null, rowCache: {},
    targetsText: DEFAULT_TARGETS.map(function (t) { return t.join(' '); }).join('\n')
  }, (IS_TOP ? loadJson(localStorage, STORE_KEY) : null) || {});
  state.busy = false; state.abort = false; state.lastCounts = null;
  if (!state.rowCache || typeof state.rowCache !== 'object') state.rowCache = {};
  // v2.5.1：旧版“填入正方默认模板”是 POST /xsxk/xsxk（其它学校格式，不是海大接口）——自动清掉，换回海大 GET bxxkOper 模板
  if (IS_TOP && state.template && state.template.guess && /\/xsxk\/xsxk(\?|$)/.test(state.template.url || '')) {
    state.template = null;
    try { saveState(); } catch (e) {}
  }

  function listParamSuspicious() {
    const pp = state.pageParam, lt = state.listTemplate;
    if (!pp || !lt) return false;
    if (/jx0404id|kcid|skbj|jx02/i.test(pp.name || '')) return true;
    if (/oper/i.test(lt.url || '')) return true;
    if (pp.name === 'iDisplayStart') return !(pp.step > 0);
    return Math.abs(+pp.step || 1) !== 1;
  }
  if (IS_TOP && listParamSuspicious()) {
    state.listTemplate = null; state.pageParam = null; state.listKey = '';
    try { saveState(); } catch (e) {}
  }

  const H = { recs: [], recording: false, sending: 0, max: 40 };
  let lastScan = null;
  let autoTimer = null, autoArmed = false;

  function saveState() {
    if (!IS_TOP) return;
    try {
      const c = {};
      Object.keys(state).forEach(function (k) { if (k !== 'busy' && k !== 'abort' && k !== 'lastCounts') c[k] = state[k]; });
      localStorage.setItem(STORE_KEY, JSON.stringify(c));
    } catch (e) {}
  }
  function persistRecs() {
    try { sessionStorage.setItem(REC_KEY, JSON.stringify(H.recs.map(function (r) { return Object.assign({}, r, { resp: clip(r.resp, 1500) }); }))); } catch (e) {}
  }
  function loadRecs() {
    if (!IS_TOP) return;
    try { const a = JSON.parse(sessionStorage.getItem(REC_KEY) || '[]'); if (Array.isArray(a)) H.recs = a; } catch (e) {}
    try { H.recording = sessionStorage.getItem(RECORDING_KEY) === '1'; } catch (e) {}
  }

  // ======================= 记录与自动识别 =======================
  const ID_RE = /20\d{13,19}/;
  function findIdCandidate(s) {
    if (!s) return null;
    const m = String(s).match(ID_RE);
    return m ? m[0] : null;
  }

  function recordRequest(rec) {
    if (!rec || !rec.url) return;
    if (!H.recording) return;
    rec.url = absUrl(rec.url);
    rec.t = rec.t || Date.now();
    H.recs.push(rec);
    if (H.recs.length > H.max) H.recs.shift();
    persistRecs();
    try { autoDetect(rec); } catch (e) {}
    renderRecs();
  }

  function autoDetect(rec) {
    if (rec && rec.method === 'POST') {
      const text = (rec.body || '') + ' ' + (rec.url || '');
      const cand = findIdCandidate(text);
      const resp = rec.resp || '';
      const pageish = /(^|[?&])(page|pageIndex|pageNumber|pageNo|currentPage|pageSize)=/i.test(rec.body || '') || /[?&](page|pageIndex|pageNumber|pageNo)=/i.test(rec.url || '');
      if (cand && !pageish && (/(成功|失败|已满|冲突|已选|重复)/.test(resp) || /"success"\s*:/.test(resp))) {
        setSelectTemplate(makeSelectTemplate(rec, cand), true);
      }
    }
    autoDetectList();
  }

  function makeSelectTemplate(rec, cand) {
    let url = rec.url, body = rec.body || '';
    if (body.indexOf(cand) >= 0) body = body.split(cand).join('{{ID}}');
    if (url.indexOf(cand) >= 0) url = url.split(cand).join('{{ID}}');
    return { method: rec.method, url: url, body: body, headers: rec.headers || {}, origId: cand, savedAt: Date.now() };
  }

  function setSelectTemplate(tpl, auto) {
    const before = state.template ? (state.template.method + '|' + state.template.url + '|' + state.template.body) : '';
    const after = tpl.method + '|' + tpl.url + '|' + tpl.body;
    state.template = tpl;
    saveState();
    renderTpl();
    if (auto && before !== after) log('✓ 自动捕获选课模板：' + tpl.method + ' ' + clip(tpl.url, 90));
  }

  function getReqParams(r) {
    const out = { query: {}, body: {} };
    try { new URL(r.url).searchParams.forEach(function (v, k) { out.query[k] = v; }); } catch (e) {}
    if (r.method === 'POST' && r.body) {
      try { new URLSearchParams(r.body).forEach(function (v, k) { out.body[k] = v; }); } catch (e) {}
    }
    return out;
  }

  function diffNumeric(a, b) {
    let ua, ub;
    try { ua = new URL(a.url); ub = new URL(b.url); } catch (e) { return null; }
    if (ua.origin !== ub.origin || ua.pathname !== ub.pathname) return null;
    if (a.method !== b.method) return null;
    if (/oper/i.test(ua.pathname)) return null; // 选课/退选操作接口，不是列表
    const pa = getReqParams(a), pb = getReqParams(b);
    const numDiff = function (where, k) {
      const va = pa[where][k], vb = pb[where][k];
      if (va == null || vb == null || va === vb || !/^\d+$/.test(va) || !/^\d+$/.test(vb)) return null;
      return { where: where, name: k, va: +va, vb: +vb };
    };
    // DataTables 分页：iDisplayStart 变、iDisplayLength 不变，步长 = 每页条数
    for (let w = 0; w < 2; w++) {
      const where = w ? 'body' : 'query';
      const d = numDiff(where, 'iDisplayStart');
      const la = pa[where].iDisplayLength, lb = pb[where].iDisplayLength;
      if (d && la && la === lb && /^\d+$/.test(la) && +la > 0 && Math.abs(d.vb - d.va) === +la) {
        return { where: where, name: 'iDisplayStart', start: 0, step: +la };
      }
    }
    const cand = [];
    ['query', 'body'].forEach(function (where) {
      Object.keys(Object.assign({}, pa[where], pb[where])).forEach(function (k) {
        if (!/page|current|^(p|pg|pn)$/i.test(k)) return;
        if (/size|limit|rows|count|id|jx|kc/i.test(k)) return;
        const d = numDiff(where, k);
        if (d && Math.abs(d.vb - d.va) === 1) cand.push(d);
      });
    });
    if (cand.length !== 1) return null;
    const d = cand[0];
    return { where: d.where, name: d.name, start: Math.min(d.va, d.vb), step: 1 };
  }

  function detectListPair() {
    for (let j = H.recs.length - 1; j >= 1; j--) {
      for (let i = j - 1; i >= 0; i--) {
        const d = diffNumeric(H.recs[i], H.recs[j]);
        if (!d) continue;
        const tpl = { method: H.recs[i].method, url: H.recs[i].url, body: H.recs[i].body || '', headers: H.recs[i].headers || {}, savedAt: Date.now() };
        return { tpl: tpl, pageParam: { where: d.where, name: d.name, start: d.start, step: d.step } };
      }
    }
    return null;
  }
  function detectListPairFor(r) {
    for (let i = H.recs.length - 1; i >= 0; i--) {
      const o = H.recs[i];
      if (o === r) continue;
      let d = diffNumeric(r, o), first = r;
      if (!d) { d = diffNumeric(o, r); if (d) first = o; }
      if (!d) continue;
      const tpl = { method: first.method, url: first.url, body: first.body || '', headers: first.headers || {}, savedAt: Date.now() };
      return { tpl: tpl, pageParam: { where: d.where, name: d.name, start: d.start, step: d.step } };
    }
    return null;
  }
  function autoDetectList() {
    const found = detectListPair();
    if (!found) return;
    const key = JSON.stringify([found.pageParam, found.tpl.url, found.tpl.body]);
    if (state.listKey === key) return;
    applyListTemplate(found, true);
  }
  function applyListTemplate(found, auto) {
    state.listTemplate = found.tpl;
    state.pageParam = found.pageParam;
    state.listKey = JSON.stringify([found.pageParam, found.tpl.url, found.tpl.body]);
    saveState();
    renderTpl();
    if (auto) log('✓ 自动识别翻页参数：' + found.pageParam.name + '（' + found.pageParam.where + '），起始 ' + found.pageParam.start + '，步长 ' + (found.pageParam.step || 1));
  }

  // ======================= 傻瓜模式：自动建表 / 自动换班 / 处理建议 =======================
  const SCAN_ROWS = {};
  const KIND_LABEL = {
    success: '✓ 成功', selected: '☑ 已选上', full: '● 已满', conflict: '⛔ 时间冲突',
    error: '✗ 失败', unknown: '？系统没说清楚', login: '⚠ 登录失效', abort: '■ 已停止'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  function parseRows(text) {
    const out = [];
    let j = null;
    try { j = JSON.parse(text); } catch (e) { return out; }
    const arr = Array.isArray(j) ? j : (j && (j.aaData || j.data || j.rows || j.list));
    if (Array.isArray(arr)) {
      arr.forEach(function (r) { if (r && typeof r === 'object' && !Array.isArray(r)) out.push(r); });
    }
    return out;
  }

  function rowIdOf(row) {
    if (!row) return null;
    const keys = Object.keys(row);
    for (let i = 0; i < keys.length; i++) {
      if (/^jx0404id$/i.test(keys[i])) {
        const v = String(row[keys[i]] == null ? '' : row[keys[i]]);
        if (/^20\d{13,19}$/.test(v)) return v;
      }
    }
    for (let i = 0; i < keys.length; i++) {
      const v = row[keys[i]];
      if (typeof v === 'string' && /^20\d{13,19}$/.test(v)) return v;
    }
    return null;
  }

  function extractKcidCfbs(r) {
    const out = { kcid: '', cfbs: '' };
    let s = '';
    try { s = JSON.stringify(r || {}); } catch (e) { return out; }
    s = s.replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
    const m = s.match(/[?&](?:amp;)?kcid=([A-Fa-f0-9]{8,})/);
    if (m) out.kcid = m[1];
    const m2 = s.match(/[?&](?:amp;)?cfbs=([^&"\\]+)/);
    if (m2) out.cfbs = m2[1];
    return out;
  }

  function normRow(r, id) {
    const extra = extractKcidCfbs(r);
    const kcid0 = (r.kcid == null ? '' : String(r.kcid)) || extra.kcid;
    let cfbs0 = (r.cfbs === undefined ? null : r.cfbs);
    if ((cfbs0 === null || cfbs0 === undefined || cfbs0 === '') && extra.cfbs !== '') cfbs0 = extra.cfbs;
    return {
      id: id,
      kch: r.kch == null ? '' : String(r.kch),
      kcmc: r.kcmc == null ? '' : String(r.kcmc),
      fzmc: r.fzmc == null ? '' : String(r.fzmc),
      ktmc: r.ktmc == null ? '' : String(r.ktmc),
      skls: r.skls == null ? '' : String(r.skls),
      sksj: r.sksj == null ? '' : String(r.sksj),
      skdd: r.skdd == null ? '' : String(r.skdd),
      syrs: r.syrs == null ? '' : String(r.syrs),
      xkrs: r.xkrs == null ? '' : String(r.xkrs),
      kcid: kcid0,
      cfbs: cfbs0
    };
  }

  function loadScanRows(text) {
    const rows = parseRows(text);
    let n = 0;
    rows.forEach(function (r) {
      const id = rowIdOf(r);
      if (id) { SCAN_ROWS[id] = normRow(r, id); n++; }
    });
    return n;
  }

  function getRow(id) { return SCAN_ROWS[id] || (state.rowCache || {})[id] || null; }

  function saveRowCache() {
    const cache = {};
    (state.plan || []).forEach(function (it) {
      const r = SCAN_ROWS[it.id] || (state.rowCache || {})[it.id];
      if (r) cache[it.id] = r;
    });
    state.rowCache = cache;
  }

  // 把 URL / body 里的某个参数换成新值
  function fillParam(url, body, name, val) {
    const enc = encodeURIComponent(String(val));
    url = url.replace(new RegExp('([?&]' + name + '=)[^&#]*', 'gi'), function (m, p) { return p + enc; });
    if (body) {
      body = body.replace(new RegExp('(^|&)' + name + '=([^&]*)', 'g'), function (m, p) { return p + name + '=' + enc; });
    }
    return { url: url, body: body };
  }

  function buildSelectRequest(id) {
    const tpl = state.template;
    let url = tpl.url, body = tpl.body || '';
    const row = getRow(id);
    let missing = '';
    if (row) {
      if (row.kcid) { const r = fillParam(url, body, 'kcid', row.kcid); url = r.url; body = r.body; }
      else if (/[?&]kcid=/.test(url) || /(^|&)kcid=/.test(body)) missing = 'kcid';
      if (row.cfbs !== null && row.cfbs !== undefined && row.cfbs !== '') {
        const r = fillParam(url, body, 'cfbs', row.cfbs); url = r.url; body = r.body;
      }
    }
    const r2 = fillParam(url, body, 'jx0404id', id); url = r2.url; body = r2.body;
    url = url.split('{{ID}}').join(id); body = body.split('{{ID}}').join(id);
    if (tpl.origId && url.indexOf(id) < 0 && url.indexOf(tpl.origId) >= 0) url = url.split(tpl.origId).join(id);
    if (tpl.origId && body.indexOf(id) < 0 && body.indexOf(tpl.origId) >= 0) body = body.split(tpl.origId).join(id);
    const kcidV = (row && row.kcid) ? row.kcid : '';
    const cfbsV = (row && row.cfbs !== null && row.cfbs !== undefined && row.cfbs !== '') ? String(row.cfbs) : 'null';
    url = url.split('{{KCID}}').join(kcidV).split('{{CFBS}}').join(cfbsV);
    body = body.split('{{KCID}}').join(kcidV).split('{{CFBS}}').join(cfbsV);
    const headers = Object.assign({}, tpl.headers || {});
    if (!headers['Content-Type'] && !headers['content-type'] && tpl.method !== 'GET') headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    if (!headers['X-Requested-With'] && !headers['x-requested-with']) headers['X-Requested-With'] = 'XMLHttpRequest';
    headers['X-RXK'] = '1';
    return { url: url, body: body, headers: headers, method: tpl.method || 'GET', missing: missing };
  }

  function ensureDefaultTemplate() {
    if (state.template) return;
    setSelectTemplate({
      method: 'GET',
      url: location.origin + '/jsxsd/xsxkkc/bxxkOper?kcid={{KCID}}&cfbs={{CFBS}}&jx0404id={{ID}}&xkzy=&trjf=',
      body: '',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      origId: '', savedAt: Date.now(), guess: true
    }, false);
    log('已用默认 bxxkOper 选课模板（kcid/cfbs 自动从课程表里取）；如果失败，手动点一次选课录制即可');
  }

  // ---------- 时间冲突 ----------
  function sksjSlots(s) {
    const out = [];
    const str = String(s || '');
    const dayMap = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
    function weeksOf(t) {
      const set = new Set();
      const re = /(\d+(?:\s*[-~～至]\s*\d+)?(?:\s*[,，、]\s*\d+(?:\s*[-~～至]\s*\d+)?)*)\s*周/g;
      let wm;
      while ((wm = re.exec(t))) {
        wm[1].split(/[,，、]/).forEach(function (p) {
          const q = p.split(/[-~～至]/).map(function (x) { return +x.trim(); });
          const s0 = q[0], b0 = q[1] || q[0];
          for (let w = s0; w <= b0 && w <= 30; w++) set.add(w);
        });
      }
      return set;
    }
    // 教务格式：每段形如“1-9,11-16周 星期四 5-6”，段与段之间用；分隔。
    // 节次只在“星期X”之后出现，先按段切分，再取“星期X”到下一“星期”之间的数字，避免把周次当成节次。
    str.split(/[;；\n]+/).forEach(function (seg) {
      seg = seg.trim();
      if (!seg) return;
      const weeks = weeksOf(seg);
      const dayRe = /(?:星期|周)\s*([一二三四五六日天])/g;
      const days = [];
      let dm;
      while ((dm = dayRe.exec(seg))) days.push({ day: dayMap[dm[1]], s: dm.index, e: dm.index + dm[0].length });
      days.forEach(function (d, i) {
        const to = i + 1 < days.length ? days[i + 1].s : seg.length;
        let t = seg.slice(d.e, to);
        t = t.replace(/(\d+(?:\s*[-~～至]\s*\d+)?(?:\s*[,，、]\s*\d+(?:\s*[-~～至]\s*\d+)?)*)\s*周/g, ' ');
        t = t.replace(/第\s*/g, ' ').replace(/节/g, ' ').trim();
        const pm = t.match(/(\d+)\s*(?:[-~～至]\s*(\d+))?/);
        if (!pm) return;
        const p1 = +pm[1], p2 = pm[2] ? +pm[2] : p1;
        out.push({ weeks: weeks, day: d.day, start: Math.min(p1, p2), end: Math.max(p1, p2) });
      });
    });
    return out;
  }

  function timeConflict(a, b) {
    const sa = sksjSlots(a), sb = sksjSlots(b);
    if (!sa.length || !sb.length) return false;
    for (let i = 0; i < sa.length; i++) {
      for (let j = 0; j < sb.length; j++) {
        if (sa[i].day !== sb[j].day) continue;
        if (sa[i].end < sb[j].start || sb[j].end < sa[i].start) continue;
        for (const w of sa[i].weeks) { if (sb[j].weeks.has(w)) return true; }
      }
    }
    return false;
  }

  function rowLabel(r) {
    if (!r) return '';
    const p = [];
    if (r.fzmc) p.push(r.fzmc);
    if (r.skls) p.push(r.skls);
    if (r.sksj) p.push(clip(r.sksj.replace(/\s+/g, ' ').trim(), 22));
    return p.join(' ');
  }

  function courseShort(it) {
    return it.short || String(it.name || '').split(/\s+/)[0] || String(it.id || '');
  }

  function courseCandidates(it) {
    const cur = getRow(it.id);
    const kch = (cur && cur.kch) || it.kch;
    if (!kch) return [];
    const wantLab = /实验/.test(it.name || '');
    const rows = [];
    Object.keys(SCAN_ROWS).forEach(function (k) {
      const r = SCAN_ROWS[k];
      if (!r || r.kch !== kch) return;
      if (/实验/.test((r.kcmc || '') + (r.fzmc || '') + (r.ktmc || '')) !== wantLab) return;
      rows.push(r);
    });
    return rows;
  }

  // 边扫边用：按“预设ID / 课程名+分组教师 / 实验与非实验”找候选班，预设ID优先
  function matchedCandidates(it) {
    const out = [];
    const preset = it.presetId || '';
    const label = String(it.name || '');
    const partsL = label.split(/\s+/);
    const shortRaw = partsL[0] || '';
    const shortBase = shortRaw.replace(/[（(].*[）)]\s*$/, '');
    const tokens = partsL.slice(1).filter(Boolean);
    const wantLab = /实验/.test(label);
    const cur = getRow(it.id);
    Object.keys(SCAN_ROWS).forEach(function (k) {
      const r = SCAN_ROWS[k];
      if (!r || !r.id) return;
      const rText = (r.kcmc || '') + ' ' + (r.fzmc || '') + ' ' + (r.ktmc || '') + ' ' + (r.skls || '');
      const rLab = /实验/.test((r.kcmc || '') + ' ' + (r.fzmc || '') + ' ' + (r.ktmc || ''));
      let hit = false;
      if (preset && r.id === preset) hit = true;
      if (!hit && cur && r.id === cur.id) hit = true;
      if (!hit && shortBase) {
        const nameOk = (r.kcmc || '').indexOf(shortBase) >= 0 || (r.fzmc || '').indexOf(shortBase) >= 0 || (r.ktmc || '').indexOf(shortBase) >= 0;
        const tokOk = !tokens.length || tokens.some(function (t) { return rText.indexOf(t) >= 0; });
        if (nameOk && tokOk && rLab === wantLab) hit = true;
      }
      if (hit) out.push(r);
    });
    out.sort(function (a, b) {
      const pa = (preset && a.id === preset) ? 0 : 1, pb = (preset && b.id === preset) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return String(a.id).localeCompare(String(b.id));
    });
    return out;
  }

  function conflictsWithPlan(row, item) {
    const plan = state.plan || [];
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      if (!p || p === item || p.id === item.id) continue;
      const other = getRow(p.id);
      if (!other) continue;
      if (timeConflict(row.sksj, other.sksj)) return p;
    }
    return null;
  }

  // 用户显式指定的备选（目标清单一行里的第 2 个及以后的 ID），排在同课程其他班之前
  function explicitBackupRows(it) {
    const out = [];
    (it.backups || []).forEach(function (id) {
      if (!id || id === it.id) return;
      if (it.tried && it.tried.indexOf(id) >= 0) return;
      const r = getRow(id);
      if (!r) return;
      if (conflictsWithPlan(r, it)) return;
      if (!out.some(function (x) { return x.id === r.id; })) out.push(r);
    });
    return out;
  }

  function isBackupId(it, id) {
    return !!(it && it.backups && it.backups.indexOf(id) >= 0);
  }

  function altCandidates(it) {
    const out = [], seen = {};
    explicitBackupRows(it).forEach(function (r) { if (!seen[r.id]) { seen[r.id] = 1; out.push(r); } });
    matchedCandidates(it).forEach(function (r) {
      if (!r.id || r.id === it.id) return;
      if (seen[r.id]) return;
      if (it.tried && it.tried.indexOf(r.id) >= 0) return;
      if (conflictsWithPlan(r, it)) return;
      seen[r.id] = 1; out.push(r);
    });
    return out;
  }

  function findPresetRow(id, label) {
    if (SCAN_ROWS[id]) return SCAN_ROWS[id];
    const rows = Object.keys(SCAN_ROWS).map(function (k) { return SCAN_ROWS[k]; });
    if (!rows.length) return null;
    const short = String(label).split(/\s+/)[0];
    const parts = String(label).split(/\s+/).slice(1);
    let best = null, bestScore = -1;
    rows.forEach(function (r) {
      const text = (r.kcmc || '') + ' ' + (r.fzmc || '') + ' ' + (r.ktmc || '');
      const nameHit = short && text.indexOf(short) >= 0;
      let score = nameHit ? 1 : 0;
      if (r.kcmc && short && (r.kcmc === short || short.indexOf(r.kcmc) >= 0)) score += 1;
      parts.forEach(function (p) {
        if (p && r.skls && p === r.skls) score += 3;
        if (p && r.fzmc && p === r.fzmc) score += 3;
      });
      if (!nameHit && score <= 1) return;
      if (score > bestScore) { best = r; bestScore = score; }
    });
    return best;
  }

  function buildPlan() {
    const prev = {};
    (state.plan || []).forEach(function (p) { if (p && p.presetId) prev[p.presetId] = p; });
    let defs = DEFAULT_TARGETS;
    const defBk = {};
    try {
      if (state.targetsText) {
        const custom = parseTargetsText(state.targetsText);
        if (custom.length) {
          defs = custom.map(function (t) { defBk[t.id] = t.backups || []; return [t.id, t.name]; });
        }
      }
    } catch (e) {}
    const plan = defs.map(function (d) {
      const presetId = d[0], label = d[1];
      const row = findPresetRow(presetId, label);
      const p = prev[presetId] || {};
      const bks = (defBk[presetId] !== undefined) ? defBk[presetId] : (p.backups || []);
      return {
        id: row ? row.id : presetId, presetId: presetId, name: label,
        short: String(label).split(/\s+/)[0], kch: row ? row.kch : '',
        backups: bks.filter(function (x) { return x && x !== presetId; }),
        status: p.status || '', msg: p.msg || '', done: !!p.done, tried: (p.tried || [])
      };
    });
    state.plan = plan;
    saveRowCache(); saveState();
  }

  function solutionText(it) {
    if (it.status === 'full') return '这一门的班要么已满、要么都试过了：等有人退课后点「② 一键选课」再试，或者在右边“换班”里换个班。';
    if (it.status === 'conflict') return '和别的课时间冲突了：在右边“换班”选一个不冲突的班；或者先退掉冲突的那门再点「②」。';
    if (it.status === 'login') return '登录失效了：重新登录教务系统后，再点「② 一键选课」，已经成功的会自动跳过。';
    if (it.status === 'error' || it.status === 'unknown') return '教务返回：' + (it.msg || '没有说明') + '。点「②」重试；还不行点“复制诊断”，把内容发给分享脚本的人。';
    return '点「② 一键选课」重试。';
  }

  function renderStatus(t) {
    const el = $('rxk-api-status'); if (el) el.textContent = t;
  }

  function renderPlan() {
    const box = $('rxk-api-plan');
    if (!box) return;
    const plan = state.plan || [];
    if (!plan.length) {
      box.innerHTML = '<div class="rxk-tip">还没有方案：点上面的「① 自动准备并选课」，脚本会边扫课程表边匹配，匹配到就立刻选。</div>';
      return;
    }
    let ok = 0, bad = 0, todo = 0;
    let h = '<table class="rxk-plan"><thead><tr><th>课程</th><th>教学班 / 时间</th><th>状态</th><th>换班</th></tr></thead><tbody>';
    plan.forEach(function (it, i) {
      const r = getRow(it.id);
      let st = '待选', cls = '';
      if (it.done && (it.status === 'success' || it.status === 'selected')) {
        st = it.status === 'selected' ? '☑ 已选上' : '✓ 成功'; cls = 'rxk-st-ok'; ok++;
      } else if (it.status && it.status !== 'success' && it.status !== 'selected') {
        st = KIND_LABEL[it.status] || it.status; cls = 'rxk-st-bad'; bad++;
      } else if (it.swapped) {
        st = '已换班'; cls = 'rxk-st-warn'; todo++;
      } else { todo++; }
      let info = r ? esc(rowLabel(r)) : '<span style="color:#b45309">列表里没找到这个班，先点「① 自动准备」</span>';
      if (it.backups && it.backups.length) {
        info += '<br><span class="rxk-tip">备选：' + it.backups.map(function (bid) { const br = getRow(bid); return esc(br ? (rowLabel(br) + ' ' + bid) : bid); }).join('；') + '</span>';
      }
      let sel = '<select class="rxk-alt" data-i="' + i + '"><option value="">换班…</option>';
      if (r) sel += '<option value="' + esc(r.id) + '">当前：' + esc(rowLabel(r)) + '</option>';
      matchedCandidates(it).forEach(function (c) {
        if (r && c.id === r.id) return;
        sel += '<option value="' + esc(c.id) + '">' + esc(rowLabel(c)) + '</option>';
      });
      sel += '</select>';
      h += '<tr><td><b>' + esc(courseShort(it)) + '</b><br><span class="rxk-tip">' + esc(it.name || '') + '</span></td><td>' + info + '</td><td class="' + cls + '">' + esc(st) + '</td><td>' + sel + '</td></tr>';
    });
    h += '</tbody></table>';
    h += '<div class="rxk-tip">共 ' + plan.length + ' 门：已成功/已选 ' + ok + '，待选 ' + todo + '，需处理 ' + bad + '。“换班”只列出同一门课的其他教学班。</div>';
    box.innerHTML = h;
    box.querySelectorAll('.rxk-alt').forEach(function (s) {
      s.onchange = function () {
        const i = +this.getAttribute('data-i'), v = this.value;
        if (!v) return;
        const it = state.plan[i]; if (!it) return;
        const row = SCAN_ROWS[v]; if (!row) return;
        it.id = v; it.kch = row.kch; it.status = ''; it.done = false; it.swapped = false; it.msg = '';
        saveRowCache(); saveState(); renderPlan(); renderAdvice();
        log('已手动换班：' + courseShort(it) + ' → ' + rowLabel(row));
      };
    });
  }

  function renderAdvice() {
    const box = $('rxk-api-advice');
    if (!box) return;
    const bad = (state.plan || []).filter(function (it) {
      return !it.done && it.status && it.status !== 'success' && it.status !== 'selected';
    });
    if (!bad.length) { box.innerHTML = ''; return; }
    let h = '<div class="rxk-adv"><b>需要处理（' + bad.length + ' 门）：</b><ul>';
    bad.forEach(function (it) {
      h += '<li><b>' + esc(courseShort(it)) + '</b>：' + esc(KIND_LABEL[it.status] || it.status) + ' —— ' + esc(solutionText(it)) + '</li>';
    });
    h += '</ul></div>';
    box.innerHTML = h;
  }

  // 选一门；失败时自动换班继续，最终返回最后一次结果
  async function selectWithFallback(it) {
    let switches = 0;
    for (;;) {
      if (state.abort) return { kind: 'abort', msg: '已停止' };
      let r;
      try { r = await apiSelect(it.id); } catch (e) { r = { kind: 'error', msg: String(e) }; }
      let tries = 0;
      while ((r.kind === 'error' || r.kind === 'unknown') && !state.abort && tries < Math.max(0, +state.retries || 0)) {
        tries++;
        const wait = 1200 + 800 * tries + Math.max(0, +state.interval || 0) + jitterRand();
        log('  ' + courseShort(it) + ' ' + (r.kind === 'error' ? '失败' : '结果未识别') + '，' + wait + 'ms 后重试 ' + tries + '/' + state.retries);
        await sleep(wait);
        try { r = await apiSelect(it.id); } catch (e) { r = { kind: 'error', msg: String(e) }; }
      }
      if (r.kind === 'success' || r.kind === 'selected' || r.kind === 'login' || r.kind === 'abort') return r;
      if (switches < 4) {
        const alt = altCandidates(it)[0];
        if (alt) {
          const why = r.kind === 'full' ? '已满' : (r.kind === 'conflict' ? '时间冲突' : '失败');
          it.tried = (it.tried || []).concat([it.id]);
          log('  ↪ ' + courseShort(it) + ' ' + why + ' → ' + (isBackupId(it, alt.id) ? '尝试备选' : '自动换班') + '：' + rowLabel(alt));
          it.id = alt.id; it.kch = alt.kch; it.swapped = true; it.status = ''; it.msg = '';
          saveRowCache(); saveState(); renderPlan();
          switches++;
          continue;
        }
      }
      return r;
    }
  }

  async function runSmart() {
    if (state.busy) { log('任务进行中，请稍候'); return; }
    if (!state.template) ensureDefaultTemplate();
    if (!state.plan || !state.plan.length) {
      if (!Object.keys(SCAN_ROWS).length) { log('还没有方案：先点「① 自动准备并选课」'); renderStatus('先点「① 自动准备并选课」。'); return; }
      buildPlan();
    }
    state.busy = true; state.abort = false;
    let okN = 0;
    log('▶ 一键选课：共 ' + state.plan.length + ' 门，间隔 ' + (+state.interval || 0) + 'ms');
    for (let i = 0; i < state.plan.length; i++) {
      const it = state.plan[i];
      if (state.abort) { log('■ 已停止'); break; }
      if (it.done) { okN++; continue; }
      renderStatus('正在选：' + courseShort(it) + '（' + (i + 1) + '/' + state.plan.length + '）…');
      const r = await selectWithFallback(it);
      if (r.kind === 'success' || r.kind === 'selected') {
        it.done = true; it.status = r.kind; it.msg = r.msg || ''; okN++;
        log('  ✓ ' + courseShort(it) + '：' + (r.kind === 'selected' ? '已经选过（跳过）' : '选课成功') + '  ' + rowLabel(getRow(it.id)));
      } else if (r.kind === 'abort') {
        it.status = ''; log('  ■ 停在：' + courseShort(it)); break;
      } else {
        it.done = false; it.status = r.kind; it.msg = r.msg || '';
        log('  ✗ ' + courseShort(it) + '：' + (KIND_LABEL[r.kind] || r.kind) + (r.msg ? ' — ' + clip(r.msg, 80) : ''));
        if (r.kind === 'login') { log('⚠ 登录失效：重新登录教务后，再点「② 一键选课」，已成功的会自动跳过'); break; }
      }
      saveRowCache(); saveState(); renderPlan(); renderAdvice();
      await jitterSleep(Math.max(150, +state.interval || 0));
    }
    const remain = state.plan.filter(function (x) { return !x.done; }).length;
    state.lastCounts = { ok: okN, remain: remain, total: state.plan.length };
    renderPlan(); renderAdvice(); saveState();
    renderStatus('选课结束：已成功/已选 ' + okN + ' 门，' + (remain ? '还有 ' + remain + ' 门没搞定——看下面“需要处理”里的办法。' : '全部搞定 🎉'));
    log('■ 结束：已成功/已选 ' + okN + ' 门' + (remain ? '，待处理 ' + remain + ' 门（每门的办法见下方黄色提示）' : '，全部完成'));
    state.busy = false;
  }

  // 从已经扫到的行里挑一个还没试过、时间不冲突的候选班
  function pickCandidate(it) {
    const cur = getRow(it.id);
    if (cur && !(it.tried && it.tried.indexOf(cur.id) >= 0) && !conflictsWithPlan(cur, it)) return cur;
    const list = altCandidates(it);
    return list.length ? list[0] : null;
  }

  // 对一个候选班立刻发选课请求：成功→done；失败→记入 tried，交给调用方继续换下一个班
  async function trySelectOnce(it, row) {
    const isBk = isBackupId(it, row.id) && row.id !== it.presetId;
    it.id = row.id; it.kch = row.kch || it.kch; it.msg = '';
    log('  → ' + (isBk ? '尝试备选：' : '匹配到：') + courseShort(it) + '  ' + rowLabel(row) + '（' + row.id + '），立即选课');
    let r;
    try { r = await apiSelect(row.id); } catch (e) { r = { kind: 'error', msg: String(e) }; }
    let tries = 0;
    while ((r.kind === 'error' || r.kind === 'unknown') && !state.abort && tries < Math.max(0, +state.retries || 0)) {
      tries++;
      const wait = 1200 + 800 * tries + Math.max(0, +state.interval || 0) + jitterRand();
      log('  ' + courseShort(it) + ' ' + (r.kind === 'error' ? '失败' : '结果未识别') + '，' + wait + 'ms 后重试 ' + tries + '/' + state.retries);
      await sleep(wait);
      try { r = await apiSelect(row.id); } catch (e) { r = { kind: 'error', msg: String(e) }; }
    }
    if (r.kind === 'success' || r.kind === 'selected') {
      it.done = true; it.status = r.kind; it.msg = r.msg || '';
      log('  ✓ ' + courseShort(it) + '：' + (r.kind === 'selected' ? '已经选过（跳过）' : '选课成功') + '  ' + rowLabel(row));
    } else if (r.kind === 'login') {
      it.done = false; it.status = 'login'; it.msg = r.msg || '';
      log('  ⚠ 登录失效：重新登录后再点「② 一键选课」，已成功的会自动跳过');
      state.abort = true;
    } else if (r.kind === 'abort') {
      it.done = false;
      state.abort = true;
    } else {
      it.done = false; it.status = r.kind; it.msg = r.msg || '';
      it.tried = (it.tried || []).concat([row.id]);
      log('  ✗ ' + courseShort(it) + '：' + (KIND_LABEL[r.kind] || r.kind) + (r.msg ? ' — ' + clip(r.msg, 80) : '') + '（换下一个班）');
    }
    saveRowCache(); saveState(); renderPlan(); renderAdvice();
    return r;
  }

  // 用已扫到的行做匹配：每门课挑没试过、不冲突的班立刻选；返回 true = 全部完成
  async function smartSelectPass(fromScan) {
    const plan = state.plan || [];
    if (!plan.length) return true;
    let remain = 0;
    for (let i = 0; i < plan.length; i++) {
      if (state.abort) return false;
      const it = plan[i];
      if (it.done) continue;
      let guard = 0;
      while (!it.done && !state.abort && guard < 8) {
        const row = pickCandidate(it);
        if (!row) break;
        renderStatus('匹配到「' + courseShort(it) + '」，正在选（' + (i + 1) + '/' + plan.length + '）…');
        const r = await trySelectOnce(it, row);
        guard++;
        await jitterSleep(Math.max(100, +state.interval || 0));
        if (r.kind === 'login' || r.kind === 'abort') break;
      }
      if (!it.done) remain++;
    }
    if (fromScan) log('  本页匹配后：还剩 ' + remain + ' 门未完成');
    return remain === 0;
  }

  async function autoPrepare() {
    if (state.busy) { log('任务进行中，请稍候'); return; }
    if (!state.template) ensureDefaultTemplate();
    if (!state.listTemplate || !state.pageParam) { try { autoDetectList(); } catch (e) {} }
    if (!state.listTemplate || !state.pageParam) {
      setRecording(true);
      log('✗ 还差课程列表模板：请在选课中心点一次「下一页」，脚本会自动记住（录制已打开）');
      renderStatus('需要一次点击：请在选课列表点一下「下一页」（只需要一次，脚本会自动记住）。');
      return;
    }
    state.busy = true; state.abort = false;
    if ((+state.maxPages || 0) < 300) { state.maxPages = 300; saveState(); log('翻页上限自动调到 300（从当前课程表第 1 页扫到最后一页）'); }
    try {
      buildPlan();
      renderStatus('正在扫描课程表：边扫边匹配，匹配到就立刻选（大约 1 分钟，请保持页面打开）…');
      log('▶ 自动准备并选课：共 ' + state.plan.length + ' 门；扫到匹配的班就立刻选，失败自动换下一个班');
      await crawlApi(async function () { return await smartSelectPass(true); });
      if (!state.abort) await smartSelectPass(false);
      const n = Object.keys(SCAN_ROWS).length;
      renderPlan(); renderAdvice(); saveState();
      const plan = state.plan || [];
      const okN = plan.filter(function (x) { return x.done; }).length;
      const remain = plan.length - okN;
      renderStatus('✓ 扫描结束：' + n + ' 个教学班；已成功/已选 ' + okN + '/' + plan.length + ' 门' + (remain ? '，还有 ' + remain + ' 门没搞定——看下面黄色“需要处理”' : '，全部搞定 🎉'));
      log('■ 边扫边选结束：已成功/已选 ' + okN + ' 门' + (remain ? '，待处理 ' + remain + ' 门（办法见黄色提示）' : '，全部完成'));
    } catch (e) {
      log('准备出错：' + e); renderStatus('准备出错：' + e);
    }
    state.busy = false;
  }

  // ======================= 分类 =======================
  function jsonMsgs(j) {
    const out = [];
    (function walk(o, d) {
      if (!o || typeof o !== 'object' || d > 4) return;
      Object.keys(o).forEach(function (k) {
        const v = o[k];
        if (typeof v === 'string' && /msg|message|info|reason|tip/i.test(k)) out.push(v);
        else if (v && typeof v === 'object') walk(v, d + 1);
      });
    })(j, 0);
    return out;
  }
  function classify(status, text) {
    const t = String(text || '');
    if (status === 401 || status === 403) return { kind: 'login', msg: 'HTTP ' + status };
    if (/<input[^>]+type=["']?password/i.test(t) || /统一身份认证|请先登录|未登录|login\.jsp|jsxsd\/login/i.test(t)) {
      if (!/"success"\s*:\s*true/i.test(t)) return { kind: 'login', msg: '需要登录' };
    }
    let j = null;
    try { j = JSON.parse(t); } catch (e) {}
    if (j && typeof j === 'object') {
      const msg = jsonMsgs(j).join(' | ');
      const s = JSON.stringify(j);
      if (/已满|人数满|容量满|余量为?0|余量不足|无余量|容量不足/.test(msg + s)) return { kind: 'full', msg: msg || clip(s, 80) };
      if (/冲突/.test(msg)) return { kind: 'conflict', msg: msg };
      if (/已选|已修|重复|不能重复|已存在/.test(msg)) return { kind: 'selected', msg: msg };
      if (j.success === true || j.success === 'true' || j.result === '1' || j.result === 1 || j.code === '1' || j.code === 1 || j.code === 200 || j.flag === '1' || j.flag === true || j.status === '1' || j.status === 1 || j.retCode === 1) {
        return { kind: 'success', msg: msg || '成功' };
      }
      if (/失败|错误|不允许|超出|限制/.test(s)) return { kind: 'error', msg: msg || clip(s, 80) };
      if (/成功/.test(msg)) return { kind: 'success', msg: msg };
      return { kind: 'unknown', msg: msg || clip(s, 80) };
    }
    const one = clip(t.replace(/\s+/g, ' '), 80);
    if (/已满|人数满|容量满|余量不足|余量为?0/.test(t)) return { kind: 'full', msg: one };
    if (/冲突/.test(t)) return { kind: 'conflict', msg: one };
    if (/已选|已修|重复/.test(t)) return { kind: 'selected', msg: one };
    if (/成功/.test(t) && !/失败/.test(t)) return { kind: 'success', msg: one };
    if (/失败|错误|error/i.test(t)) return { kind: 'error', msg: one };
    return { kind: 'unknown', msg: one };
  }

  // ======================= API 选课 =======================
  async function apiSelect(id) {
    if (!state.template) ensureDefaultTemplate();
    const req = buildSelectRequest(id);
    if (req.missing || req.url.indexOf('{{') >= 0 || req.body.indexOf('{{') >= 0) {
      return { status: 0, text: '', kind: 'error', msg: '课程表里缺少 ' + (req.missing || 'kcid/cfbs') + '，先点「① 自动准备」重新扫描；还不行就手动录一次这门课的选课请求' };
    }
    const headers = req.headers;
    const opt = { method: req.method, headers: headers, credentials: 'include', redirect: 'follow' };
    if (req.method !== 'GET') opt.body = req.body;
    const jd = jitterRand();
    if (jd > 0) { log('  ~ 网络抖动：等待 ' + jd + 'ms 后发送选课请求'); await sleep(jd); }
    H.sending++;
    let res = null, text = '';
    try {
      res = await fetch(req.url, opt);
      text = await res.text();
    } finally { H.sending--; }
    const c = classify(res ? res.status : 0, text);
    return { status: res ? res.status : 0, text: text, kind: c.kind, msg: c.msg };
  }

  function parseTargetsText(text) {
    const out = [], seen = new Set();
    String(text || '').split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      const ids = [];
      const re = new RegExp(ID_RE.source, 'g');
      let m;
      while ((m = re.exec(line))) { if (ids.indexOf(m[0]) < 0) ids.push(m[0]); }
      if (!ids.length) return;
      const id = ids[0];
      if (seen.has(id)) return;
      seen.add(id);
      const backups = ids.slice(1).filter(function (x) { return x !== id; });
      let name = line;
      ids.forEach(function (x) { name = name.replace(x, ' '); });
      name = name.replace(/^[\s,，;；\t]+/, '').replace(/\s+/g, ' ').trim();
      out.push({ id: id, name: clip(name, 40), backups: backups });
    });
    return out;
  }

  function parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    text = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
      else if (c === '\r') { /* skip */ }
      else cur += c;
    }
    if (cur.length || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  // 目标表 → 目标清单行：“主选ID 备选ID… 名称”，兼容“备选课列表”标准表（主选教学班ID / 备选教学班ID）与旧表（教学班ID）
  function targetsFromRows(rows2d) {
    const out = [], seen = new Set();
    if (!Array.isArray(rows2d) || !rows2d.length) return out;
    const norm = function (s) {
      return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')');
    };
    let hi = -1, idCol = -1, bkCol = -1, nameCol = -1;
    for (let i = 0; i < Math.min(rows2d.length, 8); i++) {
      const hs = (rows2d[i] || []).map(norm);
      let c = -1, b = -1, n = -1;
      hs.forEach(function (h, j) {
        if (b < 0 && /备选/.test(h)) b = j;
        else if (c < 0 && (/主选/.test(h) || /教学班id|jx0404id|教学班编号/.test(h))) c = j;
        if (n < 0 && /课程名称|课程名|教学班名称/.test(h)) n = j;
      });
      if (c >= 0) { hi = i; idCol = c; bkCol = b; nameCol = n; break; }
    }
    const grab = function (s) {
      const arr = []; const re = new RegExp(ID_RE.source, 'g'); let m;
      while ((m = re.exec(String(s == null ? '' : s)))) if (arr.indexOf(m[0]) < 0) arr.push(m[0]);
      return arr;
    };
    const start = hi >= 0 ? hi + 1 : 0;
    for (let r = start; r < rows2d.length; r++) {
      const cells = (rows2d[r] || []).map(function (c) { return String(c == null ? '' : c).trim(); });
      if (!cells.length) continue;
      let id = '';
      const ids = [];
      if (hi >= 0) {
        const pm = grab(cells[idCol] || '');
        if (!pm.length) continue;
        id = pm[0];
        ids.push(id);
        if (bkCol >= 0 && bkCol !== idCol) ids.push.apply(ids, grab(cells[bkCol] || ''));
      } else {
        ids.push.apply(ids, grab(cells.join(' ')));
        if (!ids.length) continue;
        id = ids[0];
      }
      if (seen.has(id)) continue;
      seen.add(id);
      let name = nameCol >= 0 ? (cells[nameCol] || '') : '';
      if (!name) {
        for (const c of cells) { if (c && !new RegExp(ID_RE.source).test(c) && /[\u4e00-\u9fa5]/.test(c)) { name = c; break; } }
      }
      const backups = [];
      ids.forEach(function (x) { if (x !== id && backups.indexOf(x) < 0) backups.push(x); });
      out.push([id].concat(backups.slice(0, 3)).concat(name ? [clip(name, 40)] : []).join(' '));
    }
    return out;
  }

  function targetsFromCsv(text) {
    return targetsFromRows(parseCsv(String(text || '').replace(/^\uFEFF/, '')));
  }

  // ======================= 页面扫描 =======================
  function allDocs(root) {
    const out = [];
    (function walk(doc) {
      out.push(doc);
      try {
        doc.querySelectorAll('iframe').forEach(function (f) {
          try { if (f.contentDocument && f.contentDocument.body) walk(f.contentDocument); } catch (e) {}
        });
      } catch (e) {}
    })(root || document);
    return out;
  }
  function scanCurrentDom() {
    const items = new Map();
    allDocs().forEach(function (doc) {
      doc.querySelectorAll('table tr').forEach(function (tr) {
        const txt = ((tr.innerText || tr.textContent || '') + '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length < 6) return;
        const m = txt.match(ID_RE);
        if (!m) return;
        if (!/选课|退选|容量|余量|教师|教学班|学分|时间|已选/.test(txt)) return;
        if (!items.has(m[0])) items.set(m[0], txt.slice(0, 180));
      });
    });
    return items;
  }
  function pageSig() { return Array.from(scanCurrentDom().keys()).join(','); }

  function findNextControl() {
    const re = /^(下一页|下页|下一页\s*[>›»]|next|›|»|>)$/i;
    for (const doc of allDocs()) {
      let els;
      try { els = doc.querySelectorAll('a, button, input[type=button], input[type=submit], span, li'); } catch (e) { continue; }
      for (const el of els) {
        const t = ((el.innerText || el.value || '') + '').trim();
        if (!re.test(t)) continue;
        if (el.disabled) continue;
        if (/disabled/i.test(String(el.className || ''))) continue;
        if (el.tagName === 'A' && /disabled/i.test(String(el.getAttribute('href') || ''))) continue;
        return el;
      }
    }
    return null;
  }

  async function crawlDom() {
    const maxPages = Math.max(1, +state.maxPages || 30);
    const all = new Map();
    let pages = 0, reason = '完成';
    while (pages < maxPages) {
      const cur = scanCurrentDom();
      cur.forEach(function (v, k) { if (!all.has(k)) all.set(k, v); });
      pages++;
      const next = findNextControl();
      if (!next) { reason = '没有下一页'; break; }
      const before = pageSig();
      next.click();
      let changed = false;
      for (let i = 0; i < 30; i++) {
        await sleep(200);
        const s = pageSig();
        if (s && s !== before) { changed = true; break; }
      }
      if (!changed) { reason = '翻页后内容未变化'; break; }
      await sleep(250);
    }
    if (pages >= maxPages) reason = '达到页数上限';
    lastScan = Array.from(all.entries()).map(function (e) { return { id: e[0], text: e[1] }; });
    log('扫描完成：' + pages + ' 页，' + lastScan.length + ' 个教学班（' + reason + '）');
    lastScan.slice(0, 6).forEach(function (x) { log('  ' + x.id + ' ' + clip(x.text, 50)); });
    if (lastScan.length > 6) log('  …共 ' + lastScan.length + ' 条，可下载 CSV');
    return lastScan;
  }

  function extractIds(text) {
    const ids = new Set(); const re = /20\d{13,19}/g; let m;
    while ((m = re.exec(String(text || '')))) ids.add(m[0]);
    return Array.from(ids);
  }

  function buildListRequest(value) {
    const tpl = state.listTemplate, pp = state.pageParam;
    let url = tpl.url, body = tpl.body || '';
    if (pp.where === 'query') {
      const u = new URL(tpl.url);
      u.searchParams.set(pp.name, String(value));
      url = u.href;
    } else {
      const ps = new URLSearchParams(tpl.body || '');
      ps.set(pp.name, String(value));
      body = ps.toString();
    }
    const headers = Object.assign({}, tpl.headers || {});
    if (!headers['Content-Type'] && !headers['content-type'] && tpl.method !== 'GET') headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    headers['X-RXK'] = '1';
    return { method: tpl.method, url: url, headers: headers, body: body };
  }

  function uiTotalPages() {
    let n = 0;
    allDocs().forEach(function (d) {
      try {
        const t = (d.body && d.body.innerText) || '';
        let m = t.match(/共\s*(\d+)\s*页/);
        if (m) n = Math.max(n, +m[1]);
        m = t.match(/(\d+)\s*\/\s*(\d+)\s*页/);
        if (m) n = Math.max(n, +m[2]);
      } catch (e) {}
    });
    return n;
  }

  async function crawlApi(onPage) {
    const tpl = state.listTemplate, pp = state.pageParam;
    if (!tpl || !pp) { log('✗ 还没有列表模板：录制状态下在列表 AJAX 翻页两次，或手动“设为列表模板”'); return []; }
    const maxPages = Math.max(1, +state.maxPages || 30);
    const all = new Map();
    let pages = 0, empty = 0, reason = '完成', prevText = null, totalRecords = 0;
    const uiPages = uiTotalPages();
    if (uiPages) log('页面显示：共 ' + uiPages + ' 页');
    log('▶ API 翻页扫描：' + pp.where + '.' + pp.name + ' 从 ' + pp.start + ' 起，最多 ' + maxPages + ' 页');
    for (let k = 0; k < maxPages; k++) {
      const val = pp.start + k * (pp.step || 1);
      const req = buildListRequest(val);
      const opt = { method: req.method, headers: req.headers, credentials: 'include', redirect: 'follow' };
      if (req.method !== 'GET') opt.body = req.body;
      H.sending++;
      let text = '';
      try {
        const res = await fetch(req.url, opt);
        text = await res.text();
      } catch (e) {
        log('  ✗ 第 ' + val + ' 页请求失败：' + e);
        reason = '请求失败'; break;
      } finally { H.sending--; }
      pages++;
      if (!totalRecords) { const tm = String(text).match(/"iTotalRecords"\s*:\s*(\d+)/); if (tm) totalRecords = +tm[1]; }
      const found = extractIds(text);
      const rowN = loadScanRows(text);
      if (k === 0) {
        const rows0 = parseRows(text);
        if (rows0.length) log('    列表行字段：' + Object.keys(rows0[0]).join(','));
      }
      let add = 0;
      found.forEach(function (id) { if (!all.has(id)) { all.set(id, 'p' + val); add++; } });
      log('  页 ' + val + '：' + found.length + ' 个ID，解析 ' + rowN + ' 行，新增 ' + add);
      if (onPage) {
        let stop = false;
        try { stop = !!(await onPage()); } catch (e) { log('  ⚠ 本页匹配/选课出错：' + e); }
        if (stop) { reason = '目标课程都处理完了'; break; }
      }
      if (!found.length) {
        log('    响应 ' + text.length + ' 字节，开头：' + clip(String(text).replace(/\s+/g, ' '), 120));
        empty++;
        if (empty >= 3) { reason = '连续 3 页没有ID'; break; }
      } else {
        empty = 0;
        if (prevText != null && text === prevText) { reason = '响应与上一页完全相同（服务端可能没按翻页参数生效）'; log('  ⚠ 响应与上一页完全相同，提前停止'); break; }
        prevText = text;
      }
      await sleep(Math.max(100, +state.interval || 700));
    }
    lastScan = Array.from(all.entries()).map(function (e) { return { id: e[0], text: e[1] }; });
    log('API 扫描完成：' + pages + ' 页，' + lastScan.length + ' 个教学班（' + reason + '）');
    const expectPages = uiPages || (totalRecords && pp.step > 0 ? Math.ceil(totalRecords / pp.step) : 0);
    if (expectPages) log('列表共约 ' + expectPages + ' 页' + (uiPages ? '（页面显示）' : '（iTotalRecords=' + totalRecords + ' ÷ 每页 ' + pp.step + '）'));
    if (expectPages && pages < expectPages && /没有ID|完全相同/.test(reason)) {
      log('⚠ 列表共约 ' + expectPages + ' 页，但只扫了 ' + pages + ' 页：翻页参数/列表模板可能不对，或请求被限流；空页不是真的到末页');
    }
    return lastScan;
  }

  // ======================= 批量选课 =======================
  async function runBatch(overrideTargets) {
    if (state.busy) { log('任务进行中'); return; }
    if (!state.template) { log('✗ 还没有选课模板：先“开始录制”，在选课页手动点一次“选课”'); return; }
    const ta = document.getElementById('rxk-api-targets');
    const targets = overrideTargets || parseTargetsText(ta ? ta.value : state.targetsText);
    if (!targets.length) { log('✗ 清单为空'); return; }
    state.busy = true; state.abort = false;
    const cnt = { success: 0, selected: 0, full: 0, conflict: 0, error: 0, unknown: 0, dry: 0, login: 0 };
    const interval = Math.max(0, +state.interval || 0);
    const retries = Math.max(0, +state.retries || 0);
    log('▶ 开始：' + targets.length + ' 个目标，间隔 ' + interval + 'ms' + (state.dryRun ? '（演练）' : ''));
    if (targets.length > 1 && !/{{KCID}}|{{CFBS}}/.test(state.template.url) && /[?&](kcid|cfbs)=/.test(state.template.url)) {
      log('⚠ 模板 URL 里带固定 kcid/cfbs（录制那门课的课程专属值）：批量选不同课程时可能失败或选错，先确认这些值对每个目标都适用，必要时每门课各录一次模板');
    }
    for (let i = 0; i < targets.length; i++) {
      if (state.abort) { log('■ 已停止'); break; }
      const t = targets[i];
      if (state.dryRun) { log('  ' + t.id + ' ' + t.name + '（演练：不发请求）'); cnt.dry++; continue; }
      let r = null, tries = 0;
      for (;;) {
        if (state.abort) break;
        try { r = await apiSelect(t.id); } catch (e) { r = { kind: 'error', status: 0, msg: String(e) }; }
        if ((r.kind === 'full' || r.kind === 'unknown') && tries < retries) {
          tries++;
          const wait = 1500 * tries + interval;
          log('  ' + t.id + ' ' + (r.kind === 'full' ? '已满' : '结果未识别') + '，' + wait + 'ms 后重试 ' + tries + '/' + retries);
          await sleep(wait);
          continue;
        }
        break;
      }
      if (!r) break;
      cnt[r.kind] = (cnt[r.kind] || 0) + 1;
      const tag = { success: '✓ 成功', selected: '☑ 已选', full: '● 已满', conflict: '⛔ 冲突', login: '⚠ 登录失效', error: '✗ 失败', unknown: '? 未识别' }[r.kind] || r.kind;
      log('  ' + tag + '  ' + t.id + ' ' + (t.name || '') + (r.msg ? '  — ' + clip(r.msg, 60) : ''));
      if (r.kind === 'login') { log('⚠ 登录已失效：刷新页面重新登录后，再录制一次模板'); break; }
      await sleep(interval);
    }
    state.lastCounts = cnt;
    log('■ 结束：成功 ' + cnt.success + '，已选 ' + cnt.selected + '，已满 ' + cnt.full + '，冲突 ' + cnt.conflict + '，失败 ' + cnt.error + '，未识别 ' + cnt.unknown + (cnt.dry ? '，演练 ' + cnt.dry : ''));
    state.busy = false;
  }

  function selectedRec() {
    const sel = document.getElementById('rxk-api-recs');
    if (!sel) return null;
    const i = +sel.value;
    return (i >= 0 && i < H.recs.length) ? H.recs[i] : null;
  }

  // ======================= 定时开始 =======================
  function parseAt(s) {
    const m = String(s || '').trim().match(/^(\d{1,2})[:：](\d{1,2})(?:[:：](\d{1,2}))?$/);
    if (!m) return null;
    const h = +m[1], mi = +m[2], se = +(m[3] || 0);
    if (h > 23 || mi > 59 || se > 59) return null;
    return { h: h, m: mi, s: se };
  }
  function armAuto(on) {
    autoArmed = !!on;
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    const b = document.getElementById('rxk-api-arm');
    if (b) { b.textContent = autoArmed ? '已定时（点此取消）' : '到点自动开始'; b.style.background = autoArmed ? '#d93025' : ''; b.style.color = autoArmed ? '#fff' : ''; }
    if (!autoArmed) { log('已取消定时'); return; }
    const at = parseAt(state.autoAt);
    if (!at) { autoArmed = false; log('✗ 定时格式不对：用 HH:MM:SS，例如 12:00:00'); return; }
    const d = new Date(); d.setHours(at.h, at.m, at.s, 0);
    if (d.getTime() <= Date.now()) d.setTime(d.getTime() + 24 * 3600 * 1000);
    const target = d.getTime();
    const delay = target - Date.now() - (state.autoRefresh ? 1200 : 0);
    log('⏰ 定时：' + d.toTimeString().slice(0, 8) + (d.toDateString() === new Date().toDateString() ? '（今天）' : '（明天，今天的这个时刻已过）') + (state.autoRefresh ? '，到点前约 1.2 秒刷新页面，刷新后自动开始' : '，到点直接开始'));
    autoTimer = setTimeout(function () {
      if (!autoArmed) return;
      if (state.autoRefresh) {
        try { sessionStorage.setItem('rxk_api_autorun', '1'); } catch (e) {}
        location.reload();
        return;
      }
      autoArmed = false;
      autoPrepare();
    }, Math.max(0, delay));
  }

  // ======================= 课表编排 · 纯逻辑（无 DOM） =======================
  const PK_DAY = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
  const PK_DAYNAME = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const PK_COLUMN_DEFS = [
    ['kcmc', ['课程名称', '课程名']],
    ['kch', ['课程编号', '课程代码']],
    ['kcxz', ['课程性质']],
    ['kclb', ['课程类别']],
    ['xf', ['学分']],
    ['zxs', ['总学时']],
    ['dw', ['开课单位']],
    ['fzmc', ['分组名']],
    ['hbmc', ['合班名称']],
    ['js', ['上课教师', '任课教师']],
    ['sksj', ['上课时间']],
    ['skdd', ['上课地点']],
    ['xq', ['上课校区']],
    ['skfs', ['授课方式']],
    ['khfs', ['考核方式']],
    ['xbyq', ['性别要求']],
    ['xkbz', ['选课备注']],
    ['wlkc', ['是否网络课程']],
    ['apmx', ['上课安排明细']],
    ['jk', ['选课类别']]
  ];

  function pkNormHeader(s) {
    return String(s == null ? '' : s).replace(/\s+/g, '').replace(/（/g, '(').replace(/）/g, ')').toLowerCase();
  }

  // 把二维表（首行表头）转成课程对象数组。支持 24 列去人数版和原 29 列版。
  function pkParseTable(rows2d) {
    const empty = { rows: [], error: '空表' };
    if (!Array.isArray(rows2d) || !rows2d.length) return empty;
    let hi = -1;
    for (let i = 0; i < Math.min(rows2d.length, 8); i++) {
      const hs = (rows2d[i] || []).map(pkNormHeader);
      const hasName = hs.some(function (h) { return h.indexOf('课程名称') >= 0; });
      const hasId = hs.some(function (h) { return h.indexOf('jx0404id') >= 0 || h.indexOf('教学班id') >= 0; });
      if (hasName && hasId) { hi = i; break; }
    }
    if (hi < 0) return { rows: [], error: '没找到表头（需要“课程名称”和“教学班ID（jx0404id）”两列）' };
    const head = rows2d[hi].map(pkNormHeader);
    const col = {};
    function find(keys) {
      for (let k = 0; k < keys.length; k++) {
        const key = pkNormHeader(keys[k]);
        const exact = head.indexOf(key);
        if (exact >= 0) return exact;
      }
      for (let k = 0; k < keys.length; k++) {
        const key = pkNormHeader(keys[k]);
        for (let i = 0; i < head.length; i++) if (head[i].indexOf(key) >= 0) return i;
      }
      return -1;
    }
    PK_COLUMN_DEFS.forEach(function (d) { col[d[0]] = find(d[1]); });
    let idCol = -1;
    for (let i = 0; i < head.length; i++) {
      if (head[i].indexOf('jx0404id') >= 0 || head[i] === '教学班id' || head[i].indexOf('教学班id(') >= 0) { idCol = i; break; }
    }
    if (idCol < 0) idCol = find(['教学班ID', '教学班id']);
    let j02Col = -1;
    for (let i = 0; i < head.length; i++) {
      if (head[i].indexOf('jx02id') >= 0 || head[i].indexOf('模板id') >= 0) { j02Col = i; break; }
    }
    if (idCol < 0) return { rows: [], error: '没找到“教学班ID（jx0404id）”列' };
    const rows = [], seen = new Set();
    for (let r = hi + 1; r < rows2d.length; r++) {
      const cells = rows2d[r] || [];
      const idCell = String(cells[idCol] == null ? '' : cells[idCol]).trim();
      const idm = idCell.match(/20\d{13,19}/);
      if (!idm) continue;
      const id = idm[0];
      if (seen.has(id)) continue;
      seen.add(id);
      const o = { id: id, jx02: j02Col >= 0 ? String(cells[j02Col] == null ? '' : cells[j02Col]).trim() : '' };
      PK_COLUMN_DEFS.forEach(function (d) {
        const ci = col[d[0]];
        o[d[0]] = ci >= 0 ? String(cells[ci] == null ? '' : cells[ci]).replace(/\s+$/g, '').trim() : '';
      });
      rows.push(o);
    }
    return { rows: rows, error: '' };
  }

  // "1-9,11-16周 星期四 5-6；8-16周 星期二 3-4" → [{day,start,end,weeks,wset}]
  function pkParseWeekTokens(s, half) {
    const out = [];
    String(s || '').split(/[,，、]/).forEach(function (p) {
      p = String(p).trim();
      if (!p) return;
      const m = p.match(/^(\d+)\s*[-~～至]\s*(\d+)$/);
      if (m) {
        const a = +m[1], b = +m[2];
        for (let w = Math.min(a, b); w <= Math.max(a, b); w++) out.push(w);
      } else if (/^\d+$/.test(p)) out.push(+p);
    });
    let list = out;
    if (half === '单') list = out.filter(function (w) { return w % 2 === 1; });
    if (half === '双') list = out.filter(function (w) { return w % 2 === 0; });
    return list;
  }

  // 时间解析：同时支持两种写法
  //   A) 1-9,11-16周 星期四 5-6；8-16周 星期二 3-4
  //   B) 周三9-11(1-3周) 周二9-11(1-15周)；第11周周五7-8
  function pkParseTime(str) {
    const out = [];
    let s = String(str || '').replace(/第\s*(?=\d)/g, '').replace(/星期/g, '周');
    if (!s) return out;
    const re = /(?:(\d[\d,，、\-~～至]*)\s*周\s*(?:[（(]\s*(单|双)\s*[）)])?\s*)?周([一二三四五六日天])\s*(\d+)\s*[-~～至]\s*(\d+)(?:\s*[（(]\s*(\d[\d,，、\-~～至]*)\s*周\s*[）)])?/g;
    let m;
    while ((m = re.exec(s))) {
      const day = PK_DAY[m[3]];
      if (!day) continue;
      const wtxt = m[1] || m[6] || '';
      const weeks = wtxt ? pkParseWeekTokens(wtxt, m[2] || '') : [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20];
      if (!weeks.length) continue;
      let a = +m[4], b = +m[5];
      if (b < a) { const t = a; a = b; b = t; }
      if (a < 1 || b > 20) continue;
      const wset = {};
      weeks.forEach(function (w) { wset[w] = 1; });
      out.push({ day: day, start: a, end: b, weeks: weeks, wset: wset, text: m[0].trim() });
    }
    return out;
  }


  // 把周次数组压缩成 "1-9,11-16周"
  function pkWeeksLabel(weeks) {
    const a = Array.isArray(weeks) ? weeks.slice().sort(function (x, y) { return x - y; }) : [];
    if (!a.length) return '';
    const parts = [];
    let s = a[0], p = a[0];
    for (let i = 1; i < a.length; i++) {
      if (a[i] === p + 1) { p = a[i]; continue; }
      parts.push(s === p ? String(s) : s + '-' + p);
      s = p = a[i];
    }
    parts.push(s === p ? String(s) : s + '-' + p);
    return parts.join(',') + '周';
  }

  function pkShortName(name, n) {
    let s = String(name || '').replace(/[（(][^）)]*[）)]\s*$/, '').trim();
    if (!s) s = String(name || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  // 计算课表：week='all' 或数字；返回事件、每日分栏、冲突、最大节次、显示的天
  function pkBuildTimetable(selRows, week, showWeekend) {
    const isAll = (week === 'all' || week == null || week === '');
    const wk = isAll ? null : +week;
    const events = [];
    (selRows || []).forEach(function (row) {
      pkParseTime(row.sksj).forEach(function (sess) {
        if (!isAll && !sess.wset[wk]) return;
        events.push({ row: row, sess: sess });
      });
    });
    let maxP = 10;
    events.forEach(function (e) { if (e.sess.end > maxP) maxP = e.sess.end; });
    maxP = Math.min(16, Math.max(10, maxP));
    const days = showWeekend ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5];
    events.forEach(function (e) {
      if (days.indexOf(e.sess.day) < 0) days.push(e.sess.day);
    });
    days.sort(function (a, b) { return a - b; });
    const conflicts = [];
    for (let i = 0; i < events.length; i++) {
      for (let j = i + 1; j < events.length; j++) {
        const a = events[i], b = events[j];
        if (a.row.id === b.row.id) continue;
        if (a.sess.day !== b.sess.day) continue;
        if (a.sess.end < b.sess.start || b.sess.end < a.sess.start) continue;
        if (isAll) {
          let hit = false;
          for (let k = 0; k < a.sess.weeks.length; k++) if (b.sess.wset[a.sess.weeks[k]]) { hit = true; break; }
          if (!hit) continue;
        }
        conflicts.push({ a: a, b: b });
      }
    }
    const perDay = {};
    days.forEach(function (d) { perDay[d] = []; });
    events.forEach(function (e) { if (perDay[e.sess.day]) perDay[e.sess.day].push(e); });
    days.forEach(function (d) {
      const list = perDay[d].sort(function (x, y) { return x.sess.start - y.sess.start || x.sess.end - y.sess.end; });
      const laneEnd = [], laneSame = [];
      list.forEach(function (e) {
        let li = -1;
        for (let i = 0; i < laneSame.length; i++) {
          if (laneSame[i].indexOf(e.row.id + '|' + e.sess.start + '|' + e.sess.end) >= 0) { li = i; break; }
        }
        if (li < 0) for (let i = 0; i < laneEnd.length; i++) if (laneEnd[i] < e.sess.start) { li = i; break; }
        if (li < 0) { li = laneEnd.length; laneEnd.push(0); laneSame.push([]); }
        laneEnd[li] = Math.max(laneEnd[li], e.sess.end);
        laneSame[li].push(e.row.id + '|' + e.sess.start + '|' + e.sess.end);
        e.lane = li;
      });
      const n = Math.max(1, laneEnd.length);
      list.forEach(function (e) { e.lanes = n; });
      perDay[d] = list;
    });
    const conflictIds = {};
    conflicts.forEach(function (c) { conflictIds[c.a.row.id] = 1; conflictIds[c.b.row.id] = 1; });
    return { events: events, days: days, perDay: perDay, conflicts: conflicts, conflictIds: conflictIds, maxP: maxP, week: isAll ? 'all' : wk };
  }

  function pkCsvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function pkToCsv(rows2d) {
    return '\ufeff' + rows2d.map(function (r) { return r.map(pkCsvCell).join(','); }).join('\r\n') + '\r\n';
  }

  function pkFirstSlot(row) {
    const ss = pkParseTime(row.sksj);
    if (!ss.length) return [99, 99];
    ss.sort(function (a, b) { return a.day - b.day || a.start - b.start; });
    return [ss[0].day, ss[0].start];
  }
  function pkSortRows(rows) {
    return (rows || []).slice().sort(function (a, b) {
      const x = pkFirstSlot(a), y = pkFirstSlot(b);
      return x[0] - y[0] || x[1] - y[1] || String(a.kcmc).localeCompare(String(b.kcmc));
    });
  }

  // 导出的“最后选定课表”
  const PK_EXPORT_HEAD = ['序号', '选课类别', '课程编号', '课程名称', '课程性质', '课程类别', '学分', '总学时', '开课单位',
    '分组名', '合班名称', '上课教师', '上课时间', '上课地点', '上课校区', '授课方式', '考核方式', '性别要求',
    '选课备注', '是否网络课程', '上课安排明细', '教学班ID（jx0404id）', '教学班模板ID（jx02id）'];
  function pkSelectedCsv(selRows) {
    const rows = [PK_EXPORT_HEAD.slice()];
    pkSortRows(selRows).forEach(function (r, i) {
      rows.push([i + 1, r.jk, r.kch, r.kcmc, r.kcxz, r.kclb, r.xf, r.zxs, r.dw, r.fzmc, r.hbmc, r.js, r.sksj,
        r.skdd, r.xq, r.skfs, r.khfs, r.xbyq, r.xkbz, r.wlkc, r.apmx, r.id, r.jx02]);
    });
    return pkToCsv(rows);
  }

  // 导出当前周次的一周课表（行列网格）
  function pkWeekCsv(selRows, week, showWeekend) {
    const tt = pkBuildTimetable(selRows, week, showWeekend);
    const head = ['节次'].concat(tt.days.map(function (d) { return PK_DAYNAME[d]; }));
    const rows = [head];
    for (let p = 1; p <= tt.maxP; p++) {
      const line = ['第' + p + '节'];
      tt.days.forEach(function (d) {
        const cells = [];
        (tt.perDay[d] || []).forEach(function (e) {
          if (e.sess.start <= p && p <= e.sess.end) {
            let t = String(e.row.kcmc);
            if (tt.week === 'all') t += '（' + pkWeeksLabel(e.sess.weeks) + '）';
            if (e.row.skdd) t += '@' + e.row.skdd;
            if (cells.indexOf(t) < 0) cells.push(t);
          }
        });
        line.push(cells.join(' / '));
      });
      rows.push(line);
    }
    return pkToCsv(rows);
  }

  // ---------- 极简 xlsx 读取（zip + deflate-raw + XML 正则） ----------
  function pkUnzip(ab) {
    const u8 = new Uint8Array(ab), dv = new DataView(ab);
    let e = -1;
    const stop = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= stop; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    }
    if (e < 0) throw new Error('不是有效的 xlsx 文件（找不到 zip 目录）');
    const n = dv.getUint16(e + 10, true);
    let off = dv.getUint32(e + 16, true);
    const out = {};
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const csize = dv.getUint32(off + 20, true);
      const nlen = dv.getUint16(off + 28, true), elen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      const lho = dv.getUint32(off + 42, true);
      const name = new TextDecoder('utf-8').decode(u8.subarray(off + 46, off + 46 + nlen));
      out[name] = { method: method, csize: csize, lho: lho };
      off += 46 + nlen + elen + clen;
    }
    return out;
  }
  async function pkEntryText(ab, ent) {
    const u8 = new Uint8Array(ab), dv = new DataView(ab);
    if (dv.getUint32(ent.lho, true) !== 0x04034b50) throw new Error('xlsx 内部文件头损坏');
    const lnlen = dv.getUint16(ent.lho + 26, true), lelen = dv.getUint16(ent.lho + 28, true);
    const start = ent.lho + 30 + lnlen + lelen;
    let bytes = u8.subarray(start, start + ent.csize);
    if (ent.method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持解压 xlsx，请把表格另存为 CSV 再导入');
      const ds = new DecompressionStream('deflate-raw');
      const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
      bytes = new Uint8Array(buf);
    } else if (ent.method !== 0) {
      throw new Error('不支持的 xlsx 压缩方式 ' + ent.method);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
  function pkDecodeXml(s) {
    return String(s || '').replace(/&#x([0-9a-fA-F]+);/g, function (m, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (m, d) { return String.fromCodePoint(+d); })
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }
  function pkParseSharedStrings(xml) {
    const out = [];
    if (!xml) return out;
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = re.exec(xml))) {
      let t = '';
      const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let mm;
      while ((mm = tre.exec(m[1]))) t += mm[1];
      out.push(pkDecodeXml(t));
    }
    return out;
  }
  function pkParseSheetXml(xml, shared) {
    const rows = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const cells = [];
      const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cRe.exec(rm[1]))) {
        const attrs = cm[1] || '', inner = cm[2] || '';
        const refm = attrs.match(/\br="([A-Z]+)\d+"/);
        const tm = attrs.match(/\bt="([^"]*)"/);
        const t = tm ? tm[1] : '';
        let val = '';
        if (t === 's') {
          const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
          val = vm ? (shared[+vm[1]] || '') : '';
        } else if (t === 'inlineStr') {
          let s = '';
          const tre = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
          let x;
          while ((x = tre.exec(inner))) s += x[1];
          val = pkDecodeXml(s);
        } else {
          const vm = inner.match(/<v>([\s\S]*?)<\/v>/);
          val = vm ? pkDecodeXml(vm[1]) : '';
        }
        let ci = cells.length;
        if (refm) {
          ci = 0;
          for (let i = 0; i < refm[1].length; i++) ci = ci * 26 + (refm[1].charCodeAt(i) - 64);
          ci -= 1;
        }
        while (cells.length < ci) cells.push('');
        cells[ci] = val;
      }
      rows.push(cells);
    }
    return rows;
  }
  function pkParseWorkbookSheets(wbXml) {
    const sheets = [];
    const re = /<sheet\b([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(wbXml))) {
      const attrs = m[1] || '';
      const nm = attrs.match(/\bname="([^"]*)"/);
      const rid = attrs.match(/\br:id="([^"]*)"/);
      if (nm) sheets.push({ name: pkDecodeXml(nm[1]), rid: rid ? rid[1] : '' });
    }
    return sheets;
  }
  function pkParseRels(relsXml) {
    const map = {};
    const re = /<Relationship\b([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(relsXml))) {
      const attrs = m[1] || '';
      const id = attrs.match(/\bId="([^"]*)"/);
      const tg = attrs.match(/\bTarget="([^"]*)"/);
      if (id && tg) map[id[1]] = pkDecodeXml(tg[1]);
    }
    return map;
  }
  async function pkParseXlsx(ab) {
    const ents = pkUnzip(ab);
    const names = Object.keys(ents);
    const sstName = names.filter(function (n) { return /sharedStrings\.xml$/i.test(n); })[0];
    const shared = sstName ? pkParseSharedStrings(await pkEntryText(ab, ents[sstName])) : [];
    const wbName = names.filter(function (n) { return /xl\/workbook\.xml$/i.test(n); })[0];
    let sheets = [];
    if (wbName) sheets = pkParseWorkbookSheets(await pkEntryText(ab, ents[wbName]));
    const relName = names.filter(function (n) { return /xl\/_rels\/workbook\.xml\.rels$/i.test(n); })[0];
    const rels = relName ? pkParseRels(await pkEntryText(ab, ents[relName])) : {};
    const order = sheets.filter(function (s) { return /全部|可选|课程/.test(s.name) && !/说明|汇总/.test(s.name); })
      .concat(sheets.filter(function (s) { return !(/全部|可选|课程/.test(s.name) && !/说明|汇总/.test(s.name)); }));
    if (!order.length) {
      names.forEach(function (n) { if (/xl\/worksheets\/sheet\d+\.xml$/i.test(n)) order.push({ name: n, rid: '' }); });
    }
    for (let i = 0; i < order.length; i++) {
      const s = order[i];
      let path = rels[s.rid] || '';
      if (!path && /^xl\//.test(s.name)) path = s.name;
      if (!path) continue;
      path = path.replace(/^\.?\//, '');
      if (path.indexOf('xl/') !== 0) path = 'xl/' + path;
      if (!ents[path]) continue;
      const rows2d = pkParseSheetXml(await pkEntryText(ab, ents[path]), shared);
      const parsed = pkParseTable(rows2d);
      if (parsed.rows.length) return { rows: parsed.rows, error: '', sheet: s.name };
    }
    throw new Error('xlsx 里没找到含“课程名称 / 教学班ID”的工作表');
  }
  // 返回所有工作表原始二维数组（给“导入已选课表”用，不要求带“课程名称”列）
  async function pkXlsxRawSheets(ab) {
    const ents = pkUnzip(ab);
    const names = Object.keys(ents);
    const sstName = names.filter(function (n) { return /sharedStrings\.xml$/i.test(n); })[0];
    const shared = sstName ? pkParseSharedStrings(await pkEntryText(ab, ents[sstName])) : [];
    const wbName = names.filter(function (n) { return /xl\/workbook\.xml$/i.test(n); })[0];
    let sheets = [];
    if (wbName) sheets = pkParseWorkbookSheets(await pkEntryText(ab, ents[wbName]));
    const relName = names.filter(function (n) { return /xl\/_rels\/workbook\.xml\.rels$/i.test(n); })[0];
    const rels = relName ? pkParseRels(await pkEntryText(ab, ents[relName])) : {};
    if (!sheets.length) names.forEach(function (n) { if (/xl\/worksheets\/sheet\d+\.xml$/i.test(n)) sheets.push({ name: n, rid: '' }); });
    const out = [];
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      let path = rels[s.rid] || '';
      if (!path && /^xl\//.test(s.name)) path = s.name;
      if (!path) continue;
      path = path.replace(/^\.?\//, '');
      if (path.indexOf('xl/') !== 0) path = 'xl/' + path;
      if (!ents[path]) continue;
      const rows2d = pkParseSheetXml(await pkEntryText(ab, ents[path]), shared);
      const hasCell = rows2d.some(function (r) { return (r || []).some(function (c) { return String(c == null ? '' : c).trim() !== ''; }); });
      if (hasCell) out.push({ name: s.name, rows2d: rows2d });
    }
    return out;
  }

  // ======================= 课表编排 · 纯逻辑结束 =======================

  // ======================= 课表编排 · UI（离线课表选择 / 周课表 / 导出） =======================
  const PK_KEY = 'rxk_api_planner_v1';
  const PK_ROWH = 48;
  const pkState = { rows: [], selected: [], backups: {}, fileName: '', selName: '', importedAt: '', week: 'all', weekend: false, q: '', kcxz: '', loaded: false };
  let pkMaxWeekCache = { n: -1, v: 17 };
  let pkToastTimer = 0;

  function pkLoad() {
    try {
      const s = JSON.parse(localStorage.getItem(PK_KEY) || 'null');
      if (s && Array.isArray(s.rows)) {
        pkState.rows = s.rows;
        pkState.selected = Array.isArray(s.selected) ? s.selected.filter(function (id) { return typeof id === 'string'; }) : [];
        pkState.fileName = s.fileName || '';
        pkState.selName = s.selName || '';
        pkState.importedAt = s.importedAt || '';
        pkState.week = (s.week === 'all' || s.week == null) ? 'all' : (+s.week || 'all');
        pkState.weekend = !!s.weekend;
        pkState.backups = (s.backups && typeof s.backups === 'object' && !Array.isArray(s.backups)) ? s.backups : {};
      }
    } catch (e) {}
    pkState.loaded = true;
  }
  function pkPruneBackups() {
    const map = pkRowMap();
    const keys = {};
    pkState.selected.forEach(function (id) { const r = map[id]; if (r) keys[pkCourseKey(r)] = 1; });
    const out = {};
    Object.keys(pkState.backups || {}).forEach(function (k) {
      if (!keys[k]) return;
      const arr = (pkState.backups[k] || []).filter(function (id) {
        const r = map[id];
        return r && pkCourseKey(r) === k && pkState.selected.indexOf(id) < 0;
      });
      if (arr.length) out[k] = arr.slice(0, 3);
    });
    pkState.backups = out;
  }
  function pkSave() {
    try {
      pkPruneBackups();
      localStorage.setItem(PK_KEY, JSON.stringify({
        rows: pkState.rows, selected: pkState.selected, backups: pkState.backups,
        fileName: pkState.fileName, selName: pkState.selName,
        importedAt: pkState.importedAt, week: pkState.week, weekend: pkState.weekend
      }));
    } catch (e) {}
  }
  function pkCourseKey(r) {
    const base = r.kch || ('N_' + r.kcmc);
    return base + '|' + (/实验/.test(r.kcmc || '') ? 'L' : 'T');
  }
  function pkRowMap() {
    const m = {};
    pkState.rows.forEach(function (r) { m[r.id] = r; });
    return m;
  }
  function pkSelRows() {
    const map = pkRowMap();
    const out = [];
    pkState.selected.forEach(function (id) { if (map[id]) out.push(map[id]); });
    return out;
  }
  function pkMaxWeek() {
    if (pkMaxWeekCache.n === pkState.rows.length) return pkMaxWeekCache.v;
    let m = 0;
    pkState.rows.forEach(function (r) {
      pkParseTime(r.sksj).forEach(function (s) { s.weeks.forEach(function (w) { if (w > m) m = w; }); });
    });
    if (!m) m = 17;
    pkMaxWeekCache = { n: pkState.rows.length, v: m };
    return m;
  }
  function pkColor(key) {
    let h = 0;
    key = String(key || '');
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
    return 'hsl(' + h + ',62%,86%)';
  }

  const PK_CSS = [
    '#pk-wrap{position:fixed;inset:0;z-index:2147483647;background:#eef2f7;color:#1f2937;font:13px/1.45 "Microsoft YaHei","PingFang SC",system-ui,sans-serif;display:none;flex-direction:column}',
    '#pk-wrap *{box-sizing:border-box}',
    '#pk-wrap button{cursor:pointer;font:12px/1.2 inherit;border:1px solid #cbd5e1;background:#fff;color:#1f2937;border-radius:6px;padding:5px 9px}',
    '#pk-wrap button:hover{background:#f1f5f9}',
    '#pk-wrap input,#pk-wrap select{font:12px/1.2 inherit;border:1px solid #cbd5e1;border-radius:6px;padding:5px 7px;background:#fff;color:#1f2937}',
    '#pk-head{height:50px;flex:none;display:flex;align-items:center;gap:10px;padding:0 14px;background:#0f172a;color:#f8fafc}',
    '#pk-head .pk-brand{font-size:15px;font-weight:700;white-space:nowrap}',
    '#pk-meta{opacity:.75;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0}',
    '#pk-hbtns{display:flex;align-items:center;gap:6px;flex-wrap:nowrap}',
    '#pk-hbtns button{border-color:#334155;background:#1e293b;color:#e2e8f0;padding:6px 10px;white-space:nowrap}',
    '#pk-hbtns button:hover{background:#334155}',
    '#pk-hbtns #pk-import-btn{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:700}',
    '#pk-hbtns #pk-import-btn:hover{background:#1d4ed8}',
    '#pk-hbtns #pk-close{background:#7f1d1d;border-color:#7f1d1d;color:#fff;font-weight:700}',
    '#pk-body{flex:1;display:flex;min-height:0;gap:8px;padding:8px}',
    '#pk-left{width:400px;flex:none;display:flex;flex-direction:column;min-height:0;background:#fff;border:1px solid #dbe3ee;border-radius:10px}',
    '#pk-mid{width:288px;flex:none;display:flex;flex-direction:column;min-height:0;background:#fff;border:1px solid #dbe3ee;border-radius:10px;padding:8px}',
    '#pk-right{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;background:#fff;border:1px solid #dbe3ee;border-radius:10px;padding:8px}',
    '#pk-left .pk-bar{display:flex;gap:6px;padding:8px 8px 6px;flex:none}',
    '#pk-right .pk-bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;flex:none;margin-bottom:6px}',
    '#pk-q{flex:1;min-width:0}',
    '#pk-hint{padding:0 8px 6px;flex:none}',
    '#pk-list{flex:1;overflow:auto;padding:0 6px 8px;min-height:0}',
    '.pk-tip{font-size:11px;color:#64748b}',
    '.pk-empty{padding:22px 10px;text-align:center;color:#94a3b8}',
    '.pk-g{border:1px solid #e2e8f0;border-radius:8px;margin:0 2px 6px;overflow:hidden;background:#fff}',
    '.pk-gh{display:flex;align-items:center;gap:6px;padding:6px 8px;background:#f8fafc;cursor:pointer;user-select:none}',
    '.pk-gh:hover{background:#eef4ff}',
    '.pk-gn{font-weight:700;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.pk-tag{font-size:10px;padding:1px 5px;border-radius:9px;background:#e0e7ff;color:#3730a3;white-space:nowrap}',
    '.pk-gx{font-size:11px;color:#475569;white-space:nowrap}',
    '.pk-gc{font-size:11px;color:#64748b;margin-left:auto;white-space:nowrap}',
    '.pk-ga{width:12px;text-align:center;color:#64748b}',
    '.pk-g.pk-cl .pk-grows{display:none}',
    '.pk-r{display:flex;align-items:flex-start;gap:8px;padding:6px 8px;border-top:1px solid #eef2f7}',
    '.pk-r.pk-rs{background:#eff6ff}',
    '.pk-rmain{flex:1;min-width:0}',
    '.pk-r1{display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}',
    '.pk-r1 b{font-weight:700;color:#0f172a}',
    '.pk-js{font-size:11px;color:#475569}',
    '.pk-r2{font-size:11px;color:#334155;margin-top:2px;word-break:break-all}',
    '.pk-r3{font-size:11px;color:#64748b;margin-top:1px;word-break:break-all}',
    '.pk-add{flex:none;margin-top:2px}',
    '.pk-add.pk-on{background:#16a34a;border-color:#16a34a;color:#fff}',
    '.pk-title{font-weight:700;font-size:14px;padding:2px 2px 8px;flex:none}',
    '#pk-sum{font-weight:400;font-size:12px;color:#475569}',
    '#pk-sel{flex:1;overflow:auto;min-height:0;padding-right:2px}',
    '.pk-card{border:1px solid #dbe3ee;border-radius:8px;padding:6px 8px;margin-bottom:6px;background:#fbfdff}',
    '.pk-card.pk-cf{border-color:#ef4444;background:#fef2f2}',
    '.pk-cc1{display:flex;align-items:flex-start;gap:6px;justify-content:space-between}',
    '.pk-cc1 b{font-size:13px;color:#0f172a;line-height:1.3}',
    '.pk-x{flex:none;border:1px solid #fecaca;background:#fff;color:#b91c1c;padding:2px 7px;border-radius:5px}',
    '.pk-cc2{font-size:11px;color:#334155;margin-top:2px;word-break:break-all}',
    '.pk-cc3{font-size:11px;color:#64748b;margin-top:2px;word-break:break-all}',
    '.pk-bk{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-top:4px;font-size:11px}',
    '.pk-bkt{color:#64748b}',
    '.pk-chip{display:inline-flex;align-items:center;gap:2px;background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;border-radius:9px;padding:0 4px 0 7px;font-size:10px;line-height:18px;max-width:100%}',
    '.pk-bx{border:0;background:transparent;color:#b45309;cursor:pointer;font-size:10px;padding:0 2px}',
    '.pk-addbk{flex:1;min-width:120px;font-size:11px;padding:1px 2px}',
    '.pk-warn{font-size:11px;color:#b91c1c;background:#fee2e2;border:1px solid #fecaca;border-radius:6px;padding:5px 7px;margin-bottom:6px}',
    '#pk-tt{flex:1;overflow:auto;min-height:0;border:1px solid #dbe3ee;border-radius:8px;background:#fff}',
    '.pk-tt-head{display:flex;position:sticky;top:0;z-index:3;background:#f1f5f9;border-bottom:1px solid #cbd5e1}',
    '.pk-tt-head>div{flex:1;text-align:center;font-weight:700;padding:6px 0;font-size:12px;border-left:1px solid #e2e8f0}',
    '.pk-tt-head .pk-tc{flex:none;width:40px;border-left:0}',
    '.pk-tt-body{display:flex}',
    '.pk-tt-times{flex:none;width:40px;border-right:1px solid #e2e8f0}',
    '.pk-tt-times>div{display:flex;align-items:center;justify-content:center;font-size:11px;color:#64748b;border-bottom:1px solid #f1f5f9}',
    '.pk-tt-days{flex:1;display:grid;min-width:0}',
    '.pk-day{position:relative;border-left:1px solid #e2e8f0;background-image:repeating-linear-gradient(to bottom,transparent 0,transparent 47px,#f1f5f9 47px,#f1f5f9 48px)}',
    '.pk-day:first-child{border-left:0}',
    '.pk-ev{position:absolute;border-radius:6px;border:1px solid #94a3b8;padding:2px 4px;overflow:hidden;font-size:10px;line-height:1.25;color:#0f172a;cursor:default}',
    '.pk-ev b{display:block;font-size:11px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pk-ev span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pk-ev i{display:block;font-style:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#475569}',
    '.pk-ev.pk-evc{border:2px solid #dc2626;box-shadow:0 0 0 1px #fecaca inset}',
    '#pk-toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#fff;padding:8px 14px;border-radius:8px;font-size:12px;display:none;max-width:80vw;box-shadow:0 6px 20px rgba(0,0,0,.25)}',
    '#pk-hbtns #pk-import-sel-btn{background:#0e7490;border-color:#0e7490;color:#fff;font-weight:700}',
    '#pk-hbtns #pk-import-sel-btn:hover{background:#155e75}',
    '#pk-hbtns #pk-ai-btn{background:#6d28d9;border-color:#6d28d9;color:#fff;font-weight:700}',
    '#pk-hbtns #pk-ai-btn:hover{background:#5b21b6}',
    '#pk-ai-modal{position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:2147483647;display:none;align-items:center;justify-content:center}',
    '.pk-ai-box{width:640px;max-width:94vw;max-height:88vh;background:#fff;border-radius:12px;box-shadow:0 18px 60px rgba(0,0,0,.35);display:flex;flex-direction:column;overflow:hidden}',
    '.pk-ai-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#0f172a;color:#f8fafc;font-size:14px}',
    '.pk-ai-head button{background:#7f1d1d;border-color:#7f1d1d;color:#fff}',
    '.pk-ai-body{padding:12px 14px;overflow:auto}',
    '.pk-ai-l{display:block;font-weight:700;font-size:12px;margin:8px 0 4px;color:#0f172a}',
    '.pk-ai-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}',
    '#pk-ai-key{flex:1;min-width:200px}',
    '#pk-ai-req{width:100%;font:12px/1.5 inherit;border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;resize:vertical;color:#1f2937;background:#fff}',
    '.pk-ai-chks{gap:14px;margin-top:6px;font-size:12px}',
    '.pk-ai-chks label{display:flex;gap:4px;align-items:center;cursor:pointer}',
    '#pk-ai-run{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:700;padding:7px 12px}',
    '#pk-ai-run:disabled{opacity:.55}',
    '#pk-ai-status{margin-top:8px;font-size:12px;color:#334155;white-space:pre-wrap}',
    '#pk-ai-status.pk-ai-err{color:#b91c1c;font-weight:700}',
    '#pk-ai-result{margin-top:8px;font-size:12px}',
    '.pk-ai-res{background:#f8fafc;border:1px solid #dbe3ee;border-radius:8px;padding:8px;margin-top:6px}',
    '.pk-ai-res b{color:#0f172a}',
    '.pk-ai-chg{padding:3px 0;border-bottom:1px dashed #e2e8f0;word-break:break-all}',
    '.pk-ai-chg:last-child{border-bottom:0}',
    '.pk-ai-warn{background:#fff7e6;border:1px solid #f5d08a;border-radius:6px;padding:5px 7px;margin-top:6px;color:#5c3d00;word-break:break-all}',
    '.pk-ai-bad{background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:5px 7px;margin-top:6px;color:#991b1b;word-break:break-all}',
    '.pk-ai-notes{margin:4px 0 0 16px;padding:0}',
    '#pk-bk-modal{position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:2147483647;display:none;align-items:center;justify-content:center}',
    '#pk-hbtns #pk-bk-btn{background:#0f766e;border-color:#0f766e;color:#fff;font-weight:700}',
    '#pk-hbtns #pk-bk-btn:hover{background:#134e4a}',
    '#pk-bk-text{width:100%;font:12px/1.5 inherit;border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px;resize:vertical;color:#1f2937;background:#fff}',
    '#pk-bk-list{margin-top:8px;font-size:12px}',
    '.pk-bkr{padding:4px 0;border-bottom:1px dashed #e2e8f0;word-break:break-all}',
    '.pk-bkr b{color:#0f172a}',
    '.pk-bkid{color:#475569}',
    '.pk-bkst{font-size:12px;color:#334155;margin-top:8px;white-space:pre-wrap}',
    '.pk-bkst.pk-err{color:#b91c1c;font-weight:700}' 
  ].join('\n');

  function pkToast(msg) {
    try { if (typeof log === 'function') log('课表编排：' + msg); } catch (e) {}
    const t = document.getElementById('pk-toast');
    if (!t) return;
    t.textContent = String(msg);
    t.style.display = 'block';
    if (pkToastTimer) clearTimeout(pkToastTimer);
    pkToastTimer = setTimeout(function () { t.style.display = 'none'; }, 3200);
  }

  function pkEnsureDom() {
    if (!document.getElementById('pk-wrap')) {
      const st = document.createElement('style');
      st.id = 'pk-style'; st.textContent = PK_CSS;
      document.head.appendChild(st);
      const w = document.createElement('div');
      w.id = 'pk-wrap';
      w.innerHTML = [
        '<div id="pk-head">',
        '  <span class="pk-brand">📅 课表编排 · 离线选课</span>',
        '  <span id="pk-meta" class="pk-meta"></span>',
        '  <span id="pk-hbtns">',
        '    <button id="pk-import-btn">📥 导入课表 (xlsx/csv)</button>',
        '    <input type="file" id="pk-file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" style="display:none">',
        '    <button id="pk-import-sel-btn" title="导入已经选好的课表（CSV/XLSX，按教学班ID识别，只替换“我的方案”并画出课表）">📌 导入已选课表</button>',
        '    <input type="file" id="pk-sel-file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" style="display:none">',
        '    <button id="pk-bk-btn" title="创建 / 导入备选课列表（主选 + 备选教学班ID 的标准表格）">📋 备选课列表</button>',
        '    <button id="pk-ai-btn" title="用 DeepSeek 按你的需求自动排课">🤖 AI 排课</button>',
        '    <button id="pk-apply">→ 应用到选课目标</button>',
        '    <button id="pk-exp-sel">⬇ 导出选课表</button>',
        '    <button id="pk-exp-week">⬇ 导出周课表</button>',
        '    <button id="pk-clear">清空方案</button>',
        '    <button id="pk-close">✕</button>',
        '  </span>',
        '</div>',
        '<div id="pk-body">',
        '  <section id="pk-left">',
        '    <div class="pk-bar"><input id="pk-q" placeholder="搜 课程名 / 课程编号 / 教师 / 分组"><select id="pk-kcxz"><option value="">全部性质</option><option value="必修">必修</option><option value="公选">公选</option></select></div>',
        '    <div id="pk-hint" class="pk-tip">先点右上「📥 导入课表」导入完整课表（xlsx/csv）；已有选好的课表就点「📌 导入已选课表」。</div>',
        '    <div id="pk-list"></div>',
        '  </section>',
        '  <section id="pk-mid">',
        '    <div class="pk-title">我的方案 <span id="pk-sum"></span></div>',
        '    <div id="pk-sel"></div>',
        '    <div class="pk-tip">同一课程编号再点「加入」会自动换班；红框/红字 = 时间冲突。</div>',
        '  </section>',
        '  <section id="pk-right">',
        '    <div class="pk-bar"><label>周次 <select id="pk-week"></select></label><label class="pk-chk"><input type="checkbox" id="pk-weekend">显示周末</label><span id="pk-tt-sum" class="pk-tip"></span></div>',
        '    <div id="pk-tt"></div>',
        '  </section>',
        '</div>'
      ].join('\n');
      document.body.appendChild(w);
      const toast = document.createElement('div');
      toast.id = 'pk-toast';
      document.body.appendChild(toast);
      pkBind();
    }
    const wrap = document.getElementById('pk-wrap');
    wrap.style.display = 'flex';
  }

  function pkBind() {
    const w = document.getElementById('pk-wrap');
    w.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      const bm = document.getElementById('pk-bk-modal');
      if (bm && bm.style.display !== 'none') { pkBkClose(); return; }
      const m = document.getElementById('pk-ai-modal');
      if (m && m.style.display !== 'none') { pkAiClose(); return; }
      pkClose();
    });
    w.addEventListener('dragover', function (ev) { ev.preventDefault(); });
    w.addEventListener('drop', function (ev) {
      ev.preventDefault();
      const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (f) pkImportFile(f);
    });
    document.getElementById('pk-import-btn').onclick = function () { document.getElementById('pk-file').click(); };
    document.getElementById('pk-file').addEventListener('change', function () {
      const f = this.files && this.files[0];
      if (f) pkImportFile(f);
      this.value = '';
    });
    document.getElementById('pk-import-sel-btn').onclick = function () { document.getElementById('pk-sel-file').click(); };
    document.getElementById('pk-sel-file').addEventListener('change', function () {
      const f = this.files && this.files[0];
      if (f) pkImportSelectedFile(f);
      this.value = '';
    });
    document.getElementById('pk-bk-btn').onclick = function () { pkBkOpen(); };
    document.getElementById('pk-ai-btn').onclick = function () { pkAiOpen(); };
    document.getElementById('pk-apply').onclick = function () { pkApplyTargets(); };
    document.getElementById('pk-exp-sel').onclick = function () { pkExportSel(); };
    document.getElementById('pk-exp-week').onclick = function () { pkExportWeek(); };
    document.getElementById('pk-clear').onclick = function () { pkClear(); };
    document.getElementById('pk-close').onclick = function () { pkClose(); };
    document.getElementById('pk-q').addEventListener('input', function () { pkState.q = this.value || ''; pkRenderList(); });
    document.getElementById('pk-kcxz').addEventListener('change', function () { pkState.kcxz = this.value || ''; pkRenderList(); });
    document.getElementById('pk-week').addEventListener('change', function () {
      pkState.week = (this.value === 'all' ? 'all' : (+this.value || 'all'));
      pkSave(); pkRenderTt();
    });
    document.getElementById('pk-weekend').addEventListener('change', function () {
      pkState.weekend = !!this.checked; pkSave(); pkRenderTt();
    });
    document.getElementById('pk-list').addEventListener('click', function (ev) {
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
      if (!t) return;
      const act = t.getAttribute('data-act');
      if (act === 'g') {
        const g = t.parentNode;
        if (!g) return;
        g.classList.toggle('pk-cl');
        const a = t.querySelector('.pk-ga');
        if (a) a.textContent = g.classList.contains('pk-cl') ? '▸' : '▾';
      } else if (act === 'add') {
        pkToggle(t.getAttribute('data-id'));
      }
    });
    document.getElementById('pk-sel').addEventListener('click', function (ev) {
      const tb = ev.target && ev.target.closest ? ev.target.closest('[data-rmbk]') : null;
      if (tb) { pkRemoveBackup(tb.getAttribute('data-key'), tb.getAttribute('data-rmbk')); return; }
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-rm]') : null;
      if (t) pkRemove(t.getAttribute('data-rm'));
    });
    document.getElementById('pk-sel').addEventListener('change', function (ev) {
      const s = ev.target && ev.target.closest ? ev.target.closest('.pk-addbk') : null;
      if (s && s.value) pkAddBackup(s.getAttribute('data-key'), s.value);
    });
  }

  function pkToggle(id) {
    const row = pkRowMap()[id];
    if (!row) return;
    const idx = pkState.selected.indexOf(id);
    if (idx >= 0) {
      pkState.selected.splice(idx, 1);
    } else {
      const wantKey = pkCourseKey(row);
      pkState.rows.forEach(function (r) {
        if (r.id !== id && r.kch === row.kch && pkCourseKey(r) === wantKey) {
          const j = pkState.selected.indexOf(r.id);
          if (j >= 0) pkState.selected.splice(j, 1);
        }
      });
      pkState.selected.push(id);
      if (pkState.backups[wantKey]) {
        pkState.backups[wantKey] = pkState.backups[wantKey].filter(function (x) { return x !== id; });
      }
    }
    pkSave();
    pkRenderAll();
  }
  function pkAddBackup(key, id) {
    const row = pkRowMap()[id];
    if (!row || pkCourseKey(row) !== key) return;
    if (pkState.selected.indexOf(id) >= 0) return;
    const arr = (pkState.backups[key] || []).filter(function (x) { return x !== id; });
    arr.push(id);
    pkState.backups[key] = arr.slice(0, 3);
    pkSave(); pkRenderAll();
  }
  function pkRemoveBackup(key, id) {
    const arr = (pkState.backups[key] || []).filter(function (x) { return x !== id; });
    if (arr.length) pkState.backups[key] = arr; else delete pkState.backups[key];
    pkSave(); pkRenderAll();
  }
  function pkRemove(id) {
    const idx = pkState.selected.indexOf(id);
    if (idx < 0) return;
    pkState.selected.splice(idx, 1);
    pkSave();
    pkRenderAll();
  }
  function pkClear() {
    pkState.selected = [];
    pkState.backups = {};
    pkSave();
    pkRenderAll();
    pkToast('已清空方案');
  }

  function pkRenderMeta() {
    const el = document.getElementById('pk-meta');
    if (!el) return;
    if (!pkState.rows.length) { el.textContent = '还没导入课表'; return; }
    let t = '已导入 ' + pkState.rows.length + ' 个教学班';
    if (pkState.fileName) t += ' · ' + pkState.fileName;
    if (pkState.importedAt) {
      const d = new Date(pkState.importedAt);
      if (!isNaN(d.getTime())) t += ' · ' + d.toLocaleString();
    }
    if (pkState.selName) t += ' · 已选课表：' + pkState.selName;
    el.textContent = t;
  }

  function pkRenderList() {
    const box = document.getElementById('pk-list');
    if (!box) return;
    if (!pkState.rows.length) {
      box.innerHTML = '<div class="pk-empty">还没有课程数据：点右上「📥 导入课表」。</div>';
      return;
    }
    const q = String(pkState.q || '').trim().toLowerCase();
    const kcxz = pkState.kcxz || '';
    const sel = {};
    pkState.selected.forEach(function (id) { sel[id] = 1; });
    const groups = {}, order = [];
    pkState.rows.forEach(function (r) {
      if (kcxz && String(r.kcxz || '').indexOf(kcxz) < 0) return;
      const key = pkCourseKey(r);
      if (!groups[key]) {
        groups[key] = { key: key, kcmc: r.kcmc, kcxz: r.kcxz, xf: r.xf, rows: [] };
        order.push(key);
      }
      groups[key].rows.push(r);
    });
    let html = '', ng = 0, nr = 0;
    order.forEach(function (key) {
      const g = groups[key];
      let rows = g.rows;
      if (q) {
        rows = rows.filter(function (r) {
          return (String(r.kcmc) + ' ' + String(r.kch) + ' ' + String(r.js) + ' ' + String(r.fzmc) + ' ' + String(r.ktmc || '')).toLowerCase().indexOf(q) >= 0;
        });
        if (!rows.length) return;
      }
      ng++;
      const hasSel = rows.some(function (r) { return sel[r.id]; });
      const open = !!q || hasSel;
      html += '<div class="pk-g' + (open ? '' : ' pk-cl') + '" data-g="' + esc(key) + '">';
      html += '<div class="pk-gh" data-act="g"><span class="pk-gn">' + esc(g.kcmc) + '</span>' +
        '<span class="pk-tag">' + esc(g.kcxz || '') + '</span>' +
        '<span class="pk-gx">' + esc(g.xf || '') + ' 学分</span>' +
        '<span class="pk-gc">' + rows.length + ' 个班</span>' +
        '<span class="pk-ga">' + (open ? '▾' : '▸') + '</span></div>';
      html += '<div class="pk-grows">';
      rows.forEach(function (r) {
        nr++;
        const on = !!sel[r.id];
        html += '<div class="pk-r' + (on ? ' pk-rs' : '') + '">';
        html += '<div class="pk-rmain"><div class="pk-r1"><b>' + esc(r.fzmc || '-') + '</b> <span class="pk-js">' + esc(r.js || '') + '</span></div>';
        html += '<div class="pk-r2">🕒 ' + esc(r.sksj || '（时间见教务）') + '</div>';
        html += '<div class="pk-r3">📍 ' + esc(r.skdd || '') + (r.xbyq ? ' · 限' + esc(r.xbyq) : '') + (r.xkbz ? ' · ' + esc(r.xkbz) : '') + '</div></div>';
        html += '<button class="pk-add' + (on ? ' pk-on' : '') + '" data-act="add" data-id="' + esc(r.id) + '">' + (on ? '已选 ✓' : '加入') + '</button>';
        html += '</div>';
      });
      html += '</div></div>';
    });
    if (!ng) html = '<div class="pk-empty">没搜到匹配的课程，换个关键词试试。</div>';
    box.innerHTML = html;
    const hint = document.getElementById('pk-hint');
    if (hint) hint.textContent = '共 ' + pkState.rows.length + ' 个教学班 · 当前显示 ' + ng + ' 门 / ' + nr + ' 个班 · 点课程名展开/收起';
  }

  function pkRenderSel() {
    const box = document.getElementById('pk-sel');
    if (!box) return;
    const sel = pkSelRows();
    const tt = pkBuildTimetable(sel, 'all', true);
    const conf = tt.conflictIds || {};
    const list = pkSortRows(sel);
    let credits = 0;
    const seenCr = {};
    list.forEach(function (r) { const k = r.kch || ('N_' + r.kcmc); if (seenCr[k]) return; seenCr[k] = 1; const v = parseFloat(r.xf); if (!isNaN(v)) credits += v; });
    const sum = document.getElementById('pk-sum');
    if (sum) sum.textContent = list.length ? ('（' + list.length + ' 条 · ' + (Math.round(credits * 100) / 100) + ' 学分）') : '（空）';
    let html = '';
    if (tt.conflicts.length) {
      const seen = {};
      tt.conflicts.forEach(function (c) {
        const k = [c.a.row.id, c.b.row.id].sort().join('|') + '|' + c.a.sess.day + '|' + c.a.sess.start;
        if (seen[k]) return;
        seen[k] = 1;
        const d = PK_DAYNAME[c.a.sess.day];
        const p1 = Math.min(c.a.sess.start, c.b.sess.start), p2 = Math.max(c.a.sess.end, c.b.sess.end);
        html += '<div class="pk-warn">✗ 冲突：' + esc(c.a.row.kcmc) + ' × ' + esc(c.b.row.kcmc) + '（' + d + ' 第' + p1 + '-' + p2 + '节）</div>';
      });
    }
    if (!list.length) html += '<div class="pk-empty">还没有选中课程。<br>导入课表后，在左边找到课程点「加入」。</div>';
    list.forEach(function (r) {
      const isConf = conf[r.id];
      html += '<div class="pk-card' + (isConf ? ' pk-cf' : '') + '">';
      html += '<div class="pk-cc1"><b>' + esc(r.kcmc) + '</b><button class="pk-x" data-rm="' + esc(r.id) + '" title="移除">✕</button></div>';
      html += '<div class="pk-cc2">' + esc(r.js || '') + (r.fzmc ? ' · ' + esc(r.fzmc) : '') + '</div>';
      html += '<div class="pk-cc2">' + esc(r.sksj || '') + '</div>';
      html += '<div class="pk-cc3">' + esc(r.skdd || '') + ' · ' + esc(r.xf || '') + ' 学分' + (r.khfs ? ' · ' + esc(r.khfs) : '') + '</div>';
      const bkKey = pkCourseKey(r), rowMapNow = pkRowMap();
      const bkIds = (pkState.backups[bkKey] || []).filter(function (x) { return x !== r.id && rowMapNow[x]; });
      html += '<div class="pk-bk"><span class="pk-bkt">备选：</span>';
      bkIds.forEach(function (bid) {
        const br = rowMapNow[bid];
        html += '<span class="pk-chip" title="' + esc(br.sksj || '') + '">' + esc((br.fzmc || '') + (br.js ? ' ' + br.js : '')) + '<button class="pk-bx" data-rmbk="' + esc(bid) + '" data-key="' + esc(bkKey) + '" title="去掉备选">✕</button></span>';
      });
      const bkCand = pkState.rows.filter(function (x) { return pkCourseKey(x) === bkKey && x.id !== r.id && pkState.selected.indexOf(x.id) < 0 && bkIds.indexOf(x.id) < 0; });
      if (bkIds.length < 3 && bkCand.length) {
        html += '<select class="pk-addbk" data-key="' + esc(bkKey) + '"><option value="">＋ 添加备选…</option>';
        bkCand.slice(0, 20).forEach(function (x) { html += '<option value="' + esc(x.id) + '">' + esc(clip((x.sksj || '') + (x.js ? ' ' + x.js : '') + (x.fzmc ? ' · ' + x.fzmc : ''), 46)) + '</option>'; });
        html += '</select>';
      }
      html += '</div>';
      html += '</div>';
    });
    box.innerHTML = html;
  }

  function pkRenderTt() {
    const ttBox = document.getElementById('pk-tt');
    if (!ttBox) return;
    const sel = pkSelRows();
    const maxW = pkMaxWeek();
    if (pkState.week !== 'all' && +pkState.week > maxW) pkState.week = 'all';
    const wsel = document.getElementById('pk-week');
    if (wsel) {
      const cur = String(pkState.week);
      const sig = maxW + '|' + cur;
      if (wsel.getAttribute('data-sig') !== sig) {
        let opts = '<option value="all">全部周次</option>';
        for (let w = 1; w <= maxW; w++) opts += '<option value="' + w + '">第 ' + w + ' 周</option>';
        wsel.innerHTML = opts;
        wsel.setAttribute('data-sig', sig);
      }
      wsel.value = cur;
    }
    const wend = document.getElementById('pk-weekend');
    if (wend) wend.checked = !!pkState.weekend;
    const tt = pkBuildTimetable(sel, pkState.week, pkState.weekend);
    const sum = document.getElementById('pk-tt-sum');
    if (sum) {
      sum.textContent = (tt.week === 'all' ? '全部周次' : ('第 ' + tt.week + ' 周')) + ' · ' + tt.events.length + ' 节 · ' +
        (tt.conflicts.length ? ('冲突 ' + tt.conflicts.length + ' 处') : '无冲突');
    }
    if (!sel.length) {
      ttBox.innerHTML = '<div class="pk-empty">还没有选课。选好课后这里会画出你的一周课表。</div>';
      return;
    }
    const ROWH = PK_ROWH;
    const h = [];
    h.push('<div class="pk-tt">');
    h.push('<div class="pk-tt-head"><div class="pk-tc">节次</div>' + tt.days.map(function (d) { return '<div>' + PK_DAYNAME[d] + '</div>'; }).join('') + '</div>');
    h.push('<div class="pk-tt-body">');
    h.push('<div class="pk-tt-times" style="height:' + (tt.maxP * ROWH) + 'px">');
    for (let p = 1; p <= tt.maxP; p++) h.push('<div style="height:' + ROWH + 'px">' + p + '</div>');
    h.push('</div>');
    h.push('<div class="pk-tt-days" style="grid-template-columns:repeat(' + tt.days.length + ',minmax(0,1fr))">');
    tt.days.forEach(function (d) {
      const evs = tt.perDay[d] || [];
      h.push('<div class="pk-day" style="height:' + (tt.maxP * ROWH) + 'px">');
      const pkSeen = {};
      evs.forEach(function (e) {
        const pkK = e.row.id + '|' + e.sess.start + '|' + e.sess.end;
        if (pkSeen[pkK]) return;
        pkSeen[pkK] = 1;
        const top = (e.sess.start - 1) * ROWH + 1;
        const hgt = (e.sess.end - e.sess.start + 1) * ROWH - 3;
        const wpc = 100 / e.lanes;
        const left = e.lane * wpc + 1;
        const wid = wpc - 2;
        const cf = tt.conflictIds && tt.conflictIds[e.row.id];
        const c = pkColor(e.row.kch || e.row.kcmc);
        const t1 = esc(pkShortName(e.row.kcmc, 9));
        const t2 = esc(pkShortName(e.row.js || '', 6));
        const t3 = esc(pkShortName(e.row.skdd || '', 8));
        const tip = esc(e.row.kcmc + ' · ' + (e.row.js || '') + '\n' + e.sess.text + '\n' + (e.row.skdd || '') + '\n' + (e.row.fzmc || ''));
        h.push('<div class="pk-ev' + (cf ? ' pk-evc' : '') + '" style="top:' + top + 'px;height:' + hgt + 'px;left:' + left + '%;width:' + wid + '%;background:' + c + '" title="' + tip + '">');
        h.push('<b>' + t1 + '</b>');
        if (t2) h.push('<span>' + t2 + '</span>');
        if (t3 && hgt >= ROWH * 1.5) h.push('<i>' + t3 + '</i>');
        h.push('</div>');
      });
      h.push('</div>');
    });
    h.push('</div></div></div>');
    ttBox.innerHTML = h.join('');
  }

  function pkRenderAll() {
    pkRenderMeta();
    pkRenderList();
    pkRenderSel();
    pkRenderTt();
  }

  function pkOpen() {
    if (!pkState.loaded) pkLoad();
    pkEnsureDom();
    pkRenderAll();
  }
  function pkClose() {
    const w = document.getElementById('pk-wrap');
    if (w) w.style.display = 'none';
    const m = document.getElementById('pk-ai-modal');
    if (m) m.style.display = 'none';
  }

  function pkUseRows(rows, name) {
    pkState.rows = rows;
    pkState.fileName = name || '';
    pkState.importedAt = new Date().toISOString();
    pkState.kcxz = '';
    pkState.q = '';
    const q = document.getElementById('pk-q');
    if (q) q.value = '';
    const ks = document.getElementById('pk-kcxz');
    if (ks) ks.value = '';
    const map = {};
    rows.forEach(function (r) { map[r.id] = 1; });
    const old = pkState.selected.filter(function (id) { return map[id]; });
    if (!old.length) {
      const defIds = [];
      DEFAULT_TARGETS.forEach(function (d) { if (map[d[0]]) defIds.push(d[0]); });
      pkState.selected = defIds;
    } else {
      pkState.selected = old;
    }
    pkSave();
    pkRenderAll();
    const found = DEFAULT_TARGETS.filter(function (d) { return map[d[0]]; }).length;
    pkToast('已导入 ' + rows.length + ' 个教学班' + (name ? '（' + name + '）' : '') + (pkState.selected.length ? '；默认选中 ' + pkState.selected.length + ' 门' : ''));
    try { if (typeof log === 'function') log('课表编排：已导入 ' + rows.length + ' 个教学班（' + (name || '') + '），默认匹配到 ' + found + '/12 个推荐班'); } catch (e) {}
    return { ok: true, count: rows.length, selected: pkState.selected.length, defaultFound: found };
  }

  function pkImportText(text, name) {
    let rows2d;
    try { rows2d = parseCsv(String(text || '').replace(/^\uFEFF/, '')); }
    catch (e) { pkToast('CSV 解析失败：' + (e && e.message ? e.message : e)); return { ok: false, error: String(e) }; }
    const parsed = pkParseTable(rows2d);
    if (!parsed.rows.length) {
      pkToast('导入失败：' + (parsed.error || '表里没有课程'));
      return { ok: false, error: parsed.error || '表里没有课程' };
    }
    return pkUseRows(parsed.rows, name || '');
  }

  function pkLooksLikeSelectedCsv(text) {
    const head = String(text || '').split(/\r?\n/).slice(0, 3).join('\n');
    if (/分组\/教师|分组教师/.test(head)) return true;
    const hasId = /教学班ID|教学班id|jx0404id/i.test(head);
    const hasCatalogCols = /课程性质|上课教师|任课教师|分组名|开课单位|上课地点/.test(head);
    return hasId && !hasCatalogCols;
  }
  function pkLooksLikeSelectedRows(rows2d) {
    if (!Array.isArray(rows2d) || !rows2d.length) return false;
    let head = '';
    for (let i = 0; i < Math.min(rows2d.length, 8); i++) {
      const hs = (rows2d[i] || []).map(pkNormHeader).join('|');
      if (hs.indexOf('教学班id') >= 0 || hs.indexOf('jx0404id') >= 0) { head = hs; break; }
    }
    if (!head) return false;
    if (head.indexOf('分组/教师') >= 0 || head.indexOf('分组教师') >= 0) return true;
    return !/课程性质|上课教师|任课教师|分组名|开课单位|上课地点/.test(head);
  }
  function pkDecodeBytes(u8) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); }
    catch (e) { return new TextDecoder('gbk').decode(u8); }
  }
  function pkColIndex(head, keys) {
    for (let k = 0; k < keys.length; k++) {
      const key = pkNormHeader(keys[k]);
      const exact = head.indexOf(key);
      if (exact >= 0) return exact;
    }
    for (let k = 0; k < keys.length; k++) {
      const key = pkNormHeader(keys[k]);
      for (let i = 0; i < head.length; i++) if (head[i].indexOf(key) >= 0) return i;
    }
    return -1;
  }
  function pkSheetHasId(rows2d) {
    for (let i = 0; i < Math.min((rows2d || []).length, 12); i++) {
      const cells = rows2d[i] || [];
      for (let j = 0; j < cells.length; j++) if (/20\d{13,19}/.test(String(cells[j] == null ? '' : cells[j]))) return true;
    }
    return false;
  }

  function pkImportSelectedIds(ids, name, synth, skipped) {
    const map = pkRowMap();
    (synth || []).forEach(function (row) { if (!map[row.id]) map[row.id] = row; });
    const chosen = [], seenKey = {};
    let dup = 0, noTime = 0;
    (ids || []).forEach(function (id) {
      const row = map[id];
      if (!row) return;
      const key = pkCourseKey(row);
      if (seenKey[key]) { dup++; return; }
      seenKey[key] = 1;
      chosen.push(id);
      if (!pkParseTime(row.sksj).length) noTime++;
    });
    if (!chosen.length) { pkToast('已选课表里的教学班ID都不在当前课表里'); return { ok: false, error: '没有可用的教学班ID' }; }
    if (chosen.length > 40) {
      pkToast('识别到 ' + chosen.length + ' 个教学班，看起来像整份课表而不是“已选课表”；请改用「📥 导入课表」');
      return { ok: false, error: '教学班太多' };
    }
    (synth || []).forEach(function (row) { if (!pkState.rows.some(function (x) { return x.id === row.id; })) pkState.rows.push(row); });
    pkState.selected = chosen;
    pkState.selName = name || '';
    pkSave();
    pkRenderAll();
    let msg = '已导入已选课表：' + chosen.length + ' 个教学班';
    if (synth && synth.length) msg += '（补入 ' + synth.length + ' 个目录外教学班）';
    if (skipped && skipped.length) msg += '；跳过 ' + skipped.length + ' 行无教学班ID的（如手动项）';
    if (dup) msg += '；忽略 ' + dup + ' 个同课程重复班';
    if (noTime) msg += '；' + noTime + ' 个班无上课时间，课表里不显示';
    pkToast(msg);
    try { if (typeof log === 'function') log('课表编排：' + msg); } catch (e) {}
    return { ok: true, count: chosen.length, added: synth ? synth.length : 0, skipped: skipped ? skipped.length : 0, dup: dup, noTime: noTime };
  }

  function pkImportSelectedRows(rows2d, name) {
    if (!Array.isArray(rows2d) || !rows2d.length) { pkToast('已选课表是空的'); return { ok: false, error: '空表' }; }
    let hi = -1, head = [], idCol = -1;
    for (let i = 0; i < Math.min(rows2d.length, 8); i++) {
      const hs = (rows2d[i] || []).map(pkNormHeader);
      let c = -1;
      for (let j = 0; j < hs.length; j++) {
        if (hs[j].indexOf('jx0404id') >= 0 || hs[j].indexOf('教学班id') >= 0 || hs[j].indexOf('教学班编号') >= 0) { c = j; break; }
      }
      if (c >= 0) { hi = i; head = hs; idCol = c; break; }
    }
    if (hi < 0) {
      const loose = [];
      rows2d.forEach(function (row) {
        (row || []).forEach(function (cell) {
          const m = String(cell == null ? '' : cell).match(/(?:^|[^0-9])(20\d{13,19})(?:[^0-9]|$)/);
          if (m && loose.indexOf(m[1]) < 0) loose.push(m[1]);
        });
      });
      if (!loose.length) { pkToast('导入已选课表失败：没找到“教学班ID”'); return { ok: false, error: '没有教学班ID' }; }
      return pkImportSelectedIds(loose, name, [], []);
    }
    const ci = {
      kcmc: pkColIndex(head, ['课程名称', '课程名']),
      kch: pkColIndex(head, ['课程编号', '课程代码']),
      js: pkColIndex(head, ['上课教师', '任课教师']),
      fj: pkColIndex(head, ['分组/教师', '分组教师']),
      fzmc: pkColIndex(head, ['分组名']),
      sksj: pkColIndex(head, ['上课时间']),
      skdd: pkColIndex(head, ['上课地点']),
      xf: pkColIndex(head, ['学分']),
      kcxz: pkColIndex(head, ['课程性质']),
      jx02: pkColIndex(head, ['jx02id', '教学班模块id'])
    };
    const map = pkRowMap();
    const ids = [], synth = [], skipped = [];
    for (let r = hi + 1; r < rows2d.length; r++) {
      const cells = rows2d[r] || [];
      const idCell = String(cells[idCol] == null ? '' : cells[idCol]);
      const idm = idCell.match(/(?:^|[^0-9])(20\d{13,19})(?:[^0-9]|$)/);
      if (!idm) {
        const nm = ci.kcmc >= 0 ? String(cells[ci.kcmc] == null ? '' : cells[ci.kcmc]).trim() : '';
        if (nm) skipped.push(nm);
        continue;
      }
      const id = idm[1];
      if (ids.indexOf(id) >= 0) continue;
      ids.push(id);
      if (!map[id]) {
        const g = function (c) { return c >= 0 ? String(cells[c] == null ? '' : cells[c]).trim() : ''; };
        let js = g(ci.js), fzmc = g(ci.fzmc);
        const fj = g(ci.fj);
        if (fj) {
          const toks = fj.split(/\s+/).filter(Boolean);
          if (toks.length >= 2) { if (!js) js = toks[toks.length - 1]; if (!fzmc) fzmc = toks.slice(0, -1).join(' '); }
          else if (!fzmc) fzmc = fj;
        }
        const row = {
          id: id, jx02: g(ci.jx02), kcmc: g(ci.kcmc) || '（未知课程）', kch: g(ci.kch), kcxz: g(ci.kcxz),
          xf: g(ci.xf), js: js, fzmc: fzmc, sksj: g(ci.sksj), skdd: g(ci.skdd)
        };
        map[id] = row;
        synth.push(row);
      }
    }
    if (!ids.length) { pkToast('已选课表里没找到教学班ID'); return { ok: false, error: '没有教学班ID' }; }
    return pkImportSelectedIds(ids, name, synth, skipped);
  }

  function pkImportSelectedText(text, name) {
    let rows2d;
    try { rows2d = parseCsv(String(text || '').replace(/^\uFEFF/, '')); }
    catch (e) { pkToast('CSV 解析失败：' + (e && e.message ? e.message : e)); return { ok: false, error: String(e) }; }
    return pkImportSelectedRows(rows2d, name || '');
  }

  async function pkImportSelectedFile(file) {
    if (!file) return { ok: false, error: 'no file' };
    const name = file.name || '已选课表';
    try {
      if (/\.xlsx$/i.test(name)) {
        const ab = await file.arrayBuffer();
        const sheets = await pkXlsxRawSheets(ab);
        let pick = sheets.filter(function (s) { return pkLooksLikeSelectedRows(s.rows2d); })[0];
        if (!pick) pick = sheets.filter(function (s) { return pkSheetHasId(s.rows2d); })[0];
        if (!pick) { pkToast('已选课表 xlsx 里没找到“教学班ID”列'); return { ok: false, error: '没有教学班ID' }; }
        return pkImportSelectedRows(pick.rows2d, name + (pick.name ? ' · ' + pick.name : ''));
      }
      const buf = await file.arrayBuffer();
      return pkImportSelectedText(pkDecodeBytes(new Uint8Array(buf)), name);
    } catch (e) {
      pkToast('导入已选课表失败：' + (e && e.message ? e.message : e));
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  // ======================= 备选课列表（标准格式：创建 / 导入，v2.5.0） =======================
  const PK_BK_HEAD = ['序号', '课程名称', '课程编号', '分组/教师', '上课时间', '主选教学班ID', '备选教学班ID', '备注'];

  function pkBackupCsv(selRows) {
    const rows = [PK_BK_HEAD.slice()];
    pkSortRows(selRows || []).forEach(function (r, i) {
      const bk = (pkState.backups[pkCourseKey(r)] || []).filter(function (x) { return x !== r.id; });
      rows.push([String(i + 1), r.kcmc || '', r.kch || '', [r.fzmc, r.js].filter(Boolean).join(' '), r.sksj || '', r.id, bk.join('|'), '']);
    });
    return pkToCsv(rows);
  }

  function pkParseBackupRows(rows2d) {
    const res = { entries: [], error: '', notes: [] };
    if (!Array.isArray(rows2d) || !rows2d.length) { res.error = '空表'; return res; }
    let hi = -1, head = [], idCol = -1, bkCol = -1;
    for (let i = 0; i < Math.min(rows2d.length, 8); i++) {
      const hs = (rows2d[i] || []).map(pkNormHeader);
      let c = -1, b = -1;
      hs.forEach(function (h, j) {
        if (b < 0 && /备选/.test(h)) b = j;
        else if (c < 0 && (/主选/.test(h) || /教学班id|jx0404id/.test(h) || /教学班编号/.test(h))) c = j;
      });
      if (c >= 0) { hi = i; head = hs; idCol = c; bkCol = b; break; }
    }
    if (hi < 0) { res.error = '没找到表头“主选教学班ID”（或旧列名“教学班ID”）'; return res; }
    const ci = {
      kcmc: pkColIndex(head, ['课程名称', '课程名', '教学班名称']),
      kch: pkColIndex(head, ['课程编号', '课程代码']),
      fj: pkColIndex(head, ['分组/教师', '分组教师']),
      sksj: pkColIndex(head, ['上课时间']),
      js: pkColIndex(head, ['上课教师', '任课教师', '教师']),
      fzmc: pkColIndex(head, ['分组名']),
      xf: pkColIndex(head, ['学分']),
      kcxz: pkColIndex(head, ['课程性质']),
      jx02: pkColIndex(head, ['jx02id', '教学班模块id'])
    };
    if (ci.js === ci.fj) ci.js = -1; // “分组/教师”列不能被松散匹配当成教师列
    const get = function (cells, c) { return c >= 0 ? String(cells[c] == null ? '' : cells[c]).trim() : ''; };
    const idRe1 = /(?:^|[^0-9])(20\d{13,19})(?:[^0-9]|$)/;
    for (let r = hi + 1; r < rows2d.length; r++) {
      const cells = rows2d[r] || [];
      const pm = String(cells[idCol] == null ? '' : cells[idCol]).match(idRe1);
      if (!pm) continue;
      const primary = pm[1];
      const bks = [];
      if (bkCol >= 0) {
        const re = new RegExp(ID_RE.source, 'g'); let m;
        while ((m = re.exec(String(cells[bkCol] == null ? '' : cells[bkCol])))) {
          if (m[0] !== primary && bks.indexOf(m[0]) < 0) bks.push(m[0]);
        }
      }
      if (bks.length > 3) { bks.length = 3; res.notes.push(primary + ' 的备选超过 3 个，只取前 3 个'); }
      res.entries.push({
        primary: primary, backups: bks, kcmc: get(cells, ci.kcmc), kch: get(cells, ci.kch),
        fj: get(cells, ci.fj), sksj: get(cells, ci.sksj), js: get(cells, ci.js), fzmc: get(cells, ci.fzmc),
        xf: get(cells, ci.xf), kcxz: get(cells, ci.kcxz), jx02: get(cells, ci.jx02)
      });
    }
    if (!res.entries.length) res.error = '表里没有可用的主选教学班ID（主选列为空）';
    return res;
  }

  function pkImportBackupRows(rows2d, name) {
    const parsed = pkParseBackupRows(rows2d);
    if (parsed.error) { pkToast('备选课列表：' + parsed.error); pkBkSetStatus('✗ ' + parsed.error, true); return { ok: false, error: parsed.error }; }
    const map = pkRowMap();
    const synth = [];
    parsed.entries.forEach(function (e) {
      if (map[e.primary]) return;
      let js = e.js, fzmc = e.fzmc;
      if (e.fj) {
        const toks = e.fj.split(/\s+/).filter(Boolean);
        if (toks.length >= 2) { if (!js) js = toks[toks.length - 1]; if (!fzmc) fzmc = toks.slice(0, -1).join(' '); }
        else if (!fzmc) fzmc = e.fj;
      }
      const row = { id: e.primary, jx02: e.jx02, kcmc: e.kcmc || '（未知课程）', kch: e.kch, kcxz: e.kcxz, xf: e.xf, js: js, fzmc: fzmc, sksj: e.sksj, skdd: '' };
      map[e.primary] = row; synth.push(row);
    });
    const chosen = [], seenKey = {}, nextBk = {};
    let dup = 0, missBk = 0, wrongBk = 0, noTime = 0;
    parsed.entries.forEach(function (e) {
      const row = map[e.primary];
      if (!row) return;
      const key = pkCourseKey(row);
      if (seenKey[key]) { dup++; return; }
      seenKey[key] = 1;
      chosen.push(e.primary);
      const list = [];
      e.backups.forEach(function (bid) {
        let br = map[bid];
        if (!br && row.kcmc && row.kcmc !== '（未知课程）') {
          br = { id: bid, jx02: '', kcmc: row.kcmc, kch: row.kch, kcxz: row.kcxz, xf: row.xf, js: '', fzmc: '', sksj: '', skdd: '' };
          map[bid] = br; synth.push(br);
        }
        if (!br) { missBk++; return; }
        if (pkCourseKey(br) !== key) { wrongBk++; return; }
        if (bid === e.primary || list.indexOf(bid) >= 0 || chosen.indexOf(bid) >= 0) return;
        list.push(bid);
      });
      if (list.length) nextBk[key] = list.slice(0, 3);
    });
    if (!chosen.length) { pkToast('备选课列表里的主选教学班ID都不在当前课表里'); return { ok: false, error: '没有可用的主选教学班ID' }; }
    if (chosen.length > 40) { pkToast('看起来像整份课表而不是“备选课列表”'); return { ok: false, error: '课程太多' }; }
    synth.forEach(function (row) { if (!pkState.rows.some(function (x) { return x.id === row.id; })) pkState.rows.push(row); });
    pkState.selected = chosen;
    pkState.selName = name || '';
    pkState.backups = nextBk;
    pkSave(); pkRenderAll();
    chosen.forEach(function (id) { const rr = map[id]; if (rr && !pkParseTime(rr.sksj).length) noTime++; });
    let nb = 0; Object.keys(nextBk).forEach(function (k) { nb += nextBk[k].length; });
    let msg = '已导入备选课列表：' + chosen.length + ' 门，' + nb + ' 个备选';
    if (dup) msg += '；忽略 ' + dup + ' 门同课程重复';
    if (wrongBk) msg += '；跳过 ' + wrongBk + ' 个不同课程的备选';
    if (missBk) msg += '；' + missBk + ' 个备选不在目录且已跳过';
    if (noTime) msg += '；' + noTime + ' 门无上课时间';
    if (parsed.notes.length) msg += '；' + parsed.notes[0];
    pkToast(msg);
    pkBkSetStatus('✅ ' + msg, false);
    return { ok: true, count: chosen.length, backups: nb, skipped: wrongBk + missBk, dup: dup, noTime: noTime };
  }

  function pkImportBackupText(text, name) {
    let rows2d;
    try { rows2d = parseCsv(String(text || '').replace(/^\uFEFF/, '')); }
    catch (e) { pkToast('CSV 解析失败：' + (e && e.message ? e.message : e)); return { ok: false, error: String(e) }; }
    return pkImportBackupRows(rows2d, name || '');
  }

  async function pkImportBackupFile(file) {
    if (!file) return { ok: false, error: 'no file' };
    const name = file.name || '备选课列表';
    try {
      if (/\.xlsx$/i.test(name)) {
        const sheets = await pkXlsxRawSheets(await file.arrayBuffer());
        let pick = null;
        for (let i = 0; i < sheets.length; i++) {
          if (!pkParseBackupRows(sheets[i].rows2d).error) { pick = sheets[i]; break; }
        }
        if (!pick) { pkToast('备选课列表 xlsx 里没找到“主选教学班ID / 备选教学班ID”表头'); pkBkSetStatus('✗ 没找到表头“主选教学班ID / 备选教学班ID”', true); return { ok: false, error: '没有表头' }; }
        return pkImportBackupRows(pick.rows2d, name + (pick.name ? ' · ' + pick.name : ''));
      }
      const buf = await file.arrayBuffer();
      return pkImportBackupText(pkDecodeBytes(new Uint8Array(buf)), name);
    } catch (e) {
      pkToast('导入备选课列表失败：' + (e && e.message ? e.message : e));
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  }

  function pkExportBackups() {
    const sel = pkSelRows();
    if (!sel.length) { pkToast('还没选课：先从左边把课程「加入」'); return; }
    pkDownload('备选课列表_' + pkStamp() + '.csv', pkBackupCsv(sel));
    pkToast('已导出备选课列表（' + sel.length + ' 门）');
    try { pkBkRender(); } catch (e) {}
  }

  function pkBkEl(id) { return document.getElementById(id); }

  function pkBkSetStatus(t, err) {
    const el = pkBkEl('pk-bk-status');
    if (!el) return;
    el.textContent = t || '';
    el.className = 'pk-bkst' + (err ? ' pk-err' : '');
  }

  function pkBkEnsureDom() {
    if (pkBkEl('pk-bk-modal')) return;
    const wrap = document.getElementById('pk-wrap');
    if (!wrap) return;
    const d = document.createElement('div');
    d.id = 'pk-bk-modal';
    d.innerHTML = [
      '<div class="pk-ai-box">',
      '  <div class="pk-ai-head"><b>📋 备选课列表（创建 / 导入）</b><button id="pk-bk-x">✕</button></div>',
      '  <div class="pk-ai-body">',
      '    <div class="pk-tip">标准表头：<b>课程名称</b>、<b>主选教学班ID</b>、<b>备选教学班ID</b>（多个按尝试顺序用 <b>|</b> 分隔，最多 3 个）；可选列：序号、课程编号、分组/教师、上课时间、备注。旧列名“教学班ID”也当作主选；详细说明见 README「备选课列表标准格式」。</div>',
      '    <div class="pk-ai-row" style="margin-top:8px">',
      '      <button id="pk-bk-export">⬇ 导出当前方案为 CSV（标准格式）</button>',
      '      <button id="pk-bk-import-btn">⬆ 导入备选课列表（CSV / XLSX）</button>',
      '      <input type="file" id="pk-bk-file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none">',
      '    </div>',
      '    <label class="pk-ai-l">或粘贴表格文本（第一行必须是表头，逗号分隔）</label>',
      '    <textarea id="pk-bk-text" rows="4" spellcheck="false"></textarea>',
      '    <div class="pk-ai-row" style="margin-top:6px"><button id="pk-bk-paste-go">解析并导入粘贴内容</button><button id="pk-bk-clear-text">清空文本</button></div>',
      '    <div id="pk-bk-status" class="pk-bkst"></div>',
      '    <div id="pk-bk-list"></div>',
      '  </div>',
      '</div>'
    ].join('\n');
    wrap.appendChild(d);
    pkBkBind();
  }

  function pkBkRender() {
    const box = pkBkEl('pk-bk-list');
    if (!box) return;
    const sel = pkSelRows();
    if (!sel.length) {
      box.innerHTML = '<div class="pk-tip">我的方案：空。先在左边的课程列表里「加入」课程，或在上面导入 / 粘贴备选课列表。</div>';
      return;
    }
    let nb = 0, h = '';
    pkSortRows(sel).forEach(function (r) {
      const key = pkCourseKey(r);
      const bk = (pkState.backups[key] || []).filter(function (x) { return x !== r.id; });
      nb += bk.length;
      h += '<div class="pk-bkr"><b>' + esc(r.kcmc) + '</b> <span class="pk-bkid">主选 ' + esc(r.id) + (r.fzmc ? ' · ' + esc(r.fzmc) : '') + (r.js ? ' · ' + esc(r.js) : '') + '</span>';
      h += '<br><span class="pk-bkid">备选：' + (bk.length ? bk.map(function (x) { return esc(x); }).join(' → ') : '（无）') + '</span></div>';
    });
    box.innerHTML = '<div class="pk-bkst">当前方案：' + sel.length + ' 条 · ' + nb + ' 个备选（导出的 CSV 就是标准格式，发给别人可直接导入）</div>' + h;
  }

  function pkBkBind() {
    const on = function (id, ev, fn) { const el = pkBkEl(id); if (el) el.addEventListener(ev, fn); };
    on('pk-bk-x', 'click', function () { pkBkClose(); });
    on('pk-bk-modal', 'click', function (ev) { if (ev.target === this) pkBkClose(); });
    on('pk-bk-export', 'click', function () { pkExportBackups(); });
    on('pk-bk-import-btn', 'click', function () { const f = pkBkEl('pk-bk-file'); if (f) f.click(); });
    on('pk-bk-file', 'change', async function () {
      const f = this.files && this.files[0];
      if (f) await pkImportBackupFile(f);
      this.value = '';
      try { pkBkRender(); } catch (e) {}
    });
    on('pk-bk-paste-go', 'click', function () {
      const ta = pkBkEl('pk-bk-text');
      const t = ta ? ta.value : '';
      if (!String(t || '').trim()) { pkBkSetStatus('先把表格文本粘贴到上面的框里（第一行要表头）', true); return; }
      const res = pkImportBackupText(t, '粘贴文本');
      if (res && res.ok) { try { pkBkRender(); } catch (e) {} if (ta) ta.value = ''; }
    });
    on('pk-bk-clear-text', 'click', function () { const ta = pkBkEl('pk-bk-text'); if (ta) ta.value = ''; pkBkSetStatus(''); });
  }

  function pkBkOpen() {
    pkBkEnsureDom();
    const m = pkBkEl('pk-bk-modal');
    if (m) m.style.display = 'flex';
    pkBkSetStatus('导入会替换「我的方案」和全部备选；导出会按当前方案生成标准 CSV。');
    pkBkRender();
  }
  function pkBkClose() {
    const m = pkBkEl('pk-bk-modal');
    if (m) m.style.display = 'none';
  }
  // ======================= 备选课列表 · 结束 =======================

  async function pkImportFile(file) {
    if (!file) return;
    const name = file.name || '课表';
    try {
      if (/\.xlsx$/i.test(name)) {
        const ab = await file.arrayBuffer();
        try {
          const sheets = await pkXlsxRawSheets(ab);
          const pick = sheets.filter(function (s) { return pkLooksLikeSelectedRows(s.rows2d); })[0];
          if (pick) { pkImportSelectedRows(pick.rows2d, name + (pick.name ? ' · ' + pick.name : '')); return; }
        } catch (e) {}
        const parsed = await pkParseXlsx(ab);
        if (parsed && parsed.rows && parsed.rows.length) {
          pkUseRows(parsed.rows, name + (parsed.sheet ? ' · ' + parsed.sheet : ''));
          return;
        }
        pkToast('xlsx 里没解析出课程');
      } else {
        const buf = await file.arrayBuffer();
        const text = pkDecodeBytes(new Uint8Array(buf));
        if (pkLooksLikeSelectedCsv(text)) { pkImportSelectedText(text, name); return; }
        pkImportText(text, name);
      }
    } catch (e) {
      pkToast('导入失败：' + (e && e.message ? e.message : e));
    }
  }


  function pkStamp() {
    const d = new Date();
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
  }
  function pkDownload(name, text) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  function pkExportSel() {
    const sel = pkSelRows();
    if (!sel.length) { pkToast('还没选课，没东西可导出'); return; }
    pkDownload('我的选课表_' + pkStamp() + '.csv', pkSelectedCsv(sel));
    pkToast('已导出选课表（' + sel.length + ' 门）');
  }
  function pkExportWeek() {
    const sel = pkSelRows();
    if (!sel.length) { pkToast('还没选课，没东西可导出'); return; }
    const wk = (pkState.week === 'all' ? '全部周次' : ('第' + pkState.week + '周'));
    pkDownload('一周课表_' + wk + '_' + pkStamp() + '.csv', pkWeekCsv(sel, pkState.week, pkState.weekend));
    pkToast('已导出一周课表（' + wk + '）');
  }

  function pkApplyTargets() {
    const sel = pkSelRows();
    if (!sel.length) { pkToast('还没选课：先从左边把课程「加入」'); return; }
    const lines = sel.map(function (r) {
      const bk = (pkState.backups[pkCourseKey(r)] || []).filter(function (x) { return x !== r.id; });
      return [r.id].concat(bk).concat([r.kcmc, r.fzmc, r.js]).filter(Boolean).join(' ');
    });
    state.targetsText = lines.join('\n');
    try { saveState(); } catch (e) {}
    const ta = document.getElementById('rxk-api-targets');
    if (ta) ta.value = state.targetsText;
    pkToast('已把 ' + sel.length + ' 门课写入选课目标：关掉本窗口后点「① 自动准备并选课」');
    try { if (typeof log === 'function') log('课表编排：已把 ' + sel.length + ' 门课写入选课目标'); } catch (e) {}
  }

  // ======================= AI 排课（DeepSeek） =======================
  const AI_KEY = 'rxk_api_ai_v1';
  const AI_URL = 'https://api.deepseek.com/chat/completions';
  const pkAiCfg = { key: '', model: 'deepseek-chat', req: '', noearly: true, nolate: false, noweekend: true };
  const pkAi = { running: false, abort: null, undo: null };

  function pkAiEl(id) { return document.getElementById(id); }

  function pkAiLoad() {
    try {
      const c = JSON.parse(localStorage.getItem(AI_KEY) || 'null');
      if (c && typeof c === 'object') {
        if (typeof c.key === 'string') pkAiCfg.key = c.key;
        if (c.model === 'deepseek-chat' || c.model === 'deepseek-reasoner') pkAiCfg.model = c.model;
        if (typeof c.req === 'string') pkAiCfg.req = c.req;
        pkAiCfg.noearly = !!c.noearly;
        pkAiCfg.nolate = !!c.nolate;
        pkAiCfg.noweekend = !!c.noweekend;
      }
    } catch (e) {}
  }
  function pkAiSave() { try { localStorage.setItem(AI_KEY, JSON.stringify(pkAiCfg)); } catch (e) {} }

  function pkAiCatalogText() {
    return pkState.rows.map(function (r) {
      return [r.id, r.kch || '', r.kcmc || '', r.js || '', r.fzmc || '', r.sksj || '', r.xf || '', r.kcxz || ''].join('|');
    }).join('\n');
  }

  function pkAiPrompt(req) {
    const sel = pkSelRows();
    const planLines = sel.length ? sel.map(function (r) {
      return [r.kcmc || '', [r.js || '', r.fzmc || ''].filter(Boolean).join(' '), r.sksj || '', r.id].join('|');
    }).join('\n') : '（当前方案为空）';
    const hard = [];
    if (pkAiCfg.noearly) hard.push('- 不上早课：不能有从第 1-2 节开始的时间段');
    if (pkAiCfg.nolate) hard.push('- 不上晚课：不能有第 9 节及以后开始的时间段');
    if (pkAiCfg.noweekend) hard.push('- 不排周末：不能有周六、周日的时间段');
    const sys = [
      '你是“海大选课助手”的排课 AI。用户会给你需求、硬约束、当前方案（课程名|教师 分组|上课时间|教学班ID）、可选教学班表（教学班ID|课程编号|课程名称|教师|分组|上课时间|学分|性质）。',
      '请从表中选出一套满足需求的课表。只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字：',
      '{"summary":"一句话说明改动","picks":[{"id":"教学班ID","reason":"20字内理由"}],"remove":["要移除的课程名称或课程编号"],"notes":["提醒/取舍"]}',
      '规则：',
      '1) picks 里的 id 必须逐字来自教学班表，禁止编造；每门课只选一个教学班；工程制图（理论）与工程制图（课内实验）算两门（课程名称含“实验”的算实验类），可各选一个。',
      '2) 时间写法如“1-9,11-16周 星期四 5-6”表示第1-9和第11-16周的周四第5-6节；“9-11”表示第9到第11节连上3节。同一教学班的所有时间段都要满足约束；冲突 = 同一天、节次有重叠、且至少有一周重叠。',
      '3) 当前方案里的课程默认全部保留：没被 remove 的每门课都要在 picks 里给出一个教学班；只有用户明确要求去掉才写进 remove；只有用户明确要求增加/更换的课程才新增。',
      '4) 必须满足【硬约束】。',
      '5) 满足硬约束后，优先：上课天数少、连堂少、空档少、时间规律；用户没点名的课程优先保留当前方案的教学班。',
      '6) remove 里填课程编号（首选）或课程名称（如“体育2”）；notes 写需要学生手动确认的事项。'
    ].join('\n');
    const user = [
      '【学生需求】' + (req || '保持当前方案的课程，只调整教学班，让时间安排尽量舒服'),
      '',
      '【硬约束】' + (hard.length ? '\n' + hard.join('\n') : '（无额外硬约束）'),
      '',
      '【当前方案（' + sel.length + ' 条）】',
      planLines,
      '',
      '【可选教学班表（共 ' + pkState.rows.length + ' 条）】',
      '教学班ID|课程编号|课程名称|教师|分组|上课时间|学分|性质',
      pkAiCatalogText()
    ].join('\n');
    return [{ role: 'system', content: sys }, { role: 'user', content: user }];
  }

  async function pkAiCall(messages, cfg, signal) {
    const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    let abortedByUser = false;
    const onAbort = function () { abortedByUser = true; try { if (ctl) ctl.abort(); } catch (e) {} };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort); }
    const timer = setTimeout(function () { try { if (ctl) ctl.abort(); } catch (e) {} }, 180000);
    let res;
    try {
      res = await fetch(AI_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + String(cfg.key || '').trim() },
        body: JSON.stringify({ model: cfg.model, messages: messages, max_tokens: 4096, stream: false }),
        signal: ctl ? ctl.signal : undefined
      });
    } catch (e) {
      clearTimeout(timer);
      if (e && e.name === 'AbortError') throw new Error(abortedByUser ? '已取消请求' : '请求超时（180 秒），可重试或改用 deepseek-chat');
      throw new Error('网络错误：' + (e && e.message ? e.message : e) + '（检查网络/代理）');
    }
    clearTimeout(timer);
    const text = await res.text();
    if (!res.ok) {
      let msg = '';
      try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || ''; } catch (e) { msg = text.slice(0, 200); }
      if (res.status === 401) throw new Error('API Key 无效或已失效（401）');
      if (res.status === 402) throw new Error('DeepSeek 账户余额不足（402）');
      if (res.status === 429) throw new Error('请求太频繁（429），稍等再试');
      if (res.status === 400 && /context|length|tokens/i.test(msg)) throw new Error('课表太大，超出模型上下文：' + String(msg).slice(0, 120));
      throw new Error('DeepSeek 返回 ' + res.status + '：' + String(msg || '未知错误').slice(0, 200));
    }
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('返回不是 JSON：' + text.slice(0, 120)); }
    const ch = data && data.choices && data.choices[0];
    const content = ch && ch.message && (ch.message.content || '');
    if (!content) throw new Error('DeepSeek 返回内容为空');
    return content;
  }

  function pkAiParseContent(content) {
    let s = String(content || '').trim();
    s = s.replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    let obj = null;
    if (a >= 0 && b > a) { try { obj = JSON.parse(s.slice(a, b + 1)); } catch (e) {} }
    if (!obj) {
      const ids = [];
      const re = /"id"\s*:\s*"(\d{14,19})"/g;
      let m;
      while ((m = re.exec(s))) ids.push(m[1]);
      if (!ids.length) {
        const re2 = /(?:^|[^0-9])(20\d{13,19})(?:[^0-9]|$)/g;
        while ((m = re2.exec(s))) ids.push(m[1]);
      }
      if (!ids.length) throw new Error('AI 返回的不是可解析的 JSON：' + s.slice(0, 100));
      obj = { summary: '（AI 返回格式不规范，已从文本中提取 ID）', picks: ids.map(function (id) { return { id: id, reason: '' }; }), notes: [] };
    }
    const picks = Array.isArray(obj.picks) ? obj.picks : [];
    const notes = Array.isArray(obj.notes) ? obj.notes.map(String) : [];
    const remove = Array.isArray(obj.remove) ? obj.remove.map(String) : [];
    return { summary: obj.summary ? String(obj.summary) : '', picks: picks, notes: notes, remove: remove };
  }

  function pkAiRowWhy(row) {
    const ss = pkParseTime(row.sksj);
    for (let i = 0; i < ss.length; i++) {
      const s = ss[i];
      if (pkAiCfg.noearly && s.start <= 2) return '早课';
      if (pkAiCfg.nolate && s.start >= 9) return '晚课';
      if (pkAiCfg.noweekend && s.day >= 6) return '周末';
    }
    return '';
  }

  function pkAiApply(parsed) {
    const map = pkRowMap();
    const prev = pkSelRows();
    const prevIds = prev.map(function (r) { return r.id; });
    const removed = {};
    (parsed.remove || []).forEach(function (s) {
      s = String(s || '').replace(/\s+/g, '');
      if (!s) return;
      prev.forEach(function (r) {
        const nm = String(r.kcmc || '').replace(/\s+/g, '');
        if ((r.kch && String(r.kch).toLowerCase() === s.toLowerCase()) || nm === s ||
          (nm && s.length >= 2 && (nm.indexOf(s) >= 0 || s.indexOf(nm) >= 0))) removed[r.id] = 1;
      });
    });
    const selected = [];
    const takenKey = {};
    prev.forEach(function (r) { if (!removed[r.id]) { selected.push(r); takenKey[pkCourseKey(r)] = r; } });
    const invalid = [];
    const changes = [];
    prev.forEach(function (r) { if (removed[r.id]) changes.push({ type: '移除', kcmc: r.kcmc, from: r, to: null }); });
    const seenPick = {};
    (parsed.picks || []).forEach(function (p) {
      const raw = String(p && p.id != null ? p.id : '');
      const idm = raw.match(/20\d{13,19}/);
      const id = idm ? idm[0] : '';
      if (!id || !map[id]) { invalid.push(raw || '(空)'); return; }
      if (seenPick[id]) return;
      seenPick[id] = 1;
      const row = map[id];
      const key = pkCourseKey(row);
      const old = takenKey[key];
      const reason = p && p.reason ? String(p.reason) : '';
      if (old && old.id !== id) {
        const idx = selected.indexOf(old);
        if (idx >= 0) selected[idx] = row; else selected.push(row);
        changes.push({ type: '换班', kcmc: row.kcmc, from: old, to: row, reason: reason });
      } else if (!old) {
        selected.push(row);
        changes.push({ type: '新增', kcmc: row.kcmc, from: null, to: row, reason: reason });
      }
      takenKey[key] = row;
    });
    const uniq = [], seenK = {};
    selected.forEach(function (r) { const k = pkCourseKey(r); if (!seenK[k]) { seenK[k] = 1; uniq.push(r); } });
    selected.length = 0;
    selected.push.apply(selected, uniq);

    const frozen = {}, unsolved = [], repaired = [];
    for (let iter = 0; iter < 24; iter++) {
      let target = null, why = '';
      for (let i = 0; i < selected.length; i++) {
        if (frozen[selected[i].id]) continue;
        const w = pkAiRowWhy(selected[i]);
        if (w) { target = selected[i]; why = w; break; }
      }
      if (!target) {
        const tt = pkBuildTimetable(selected, 'all', true);
        let cf = null;
        for (let i = 0; i < tt.conflicts.length; i++) {
          const c = tt.conflicts[i];
          if (!frozen[c.a.row.id] || !frozen[c.b.row.id]) { cf = c; break; }
        }
        if (!cf) break;
        target = !frozen[cf.a.row.id] ? cf.a.row : cf.b.row;
        why = '冲突';
      }
      const key = pkCourseKey(target);
      const others = selected.filter(function (r) { return r.id !== target.id; });
      const cands = pkState.rows.filter(function (r) {
        if (r.id === target.id || pkCourseKey(r) !== key) return false;
        if (pkAiRowWhy(r)) return false;
        return pkBuildTimetable(others.concat([r]), 'all', true).conflicts.length === 0;
      });
      cands.sort(function (a, b) { const x = pkFirstSlot(a), y = pkFirstSlot(b); return x[0] - y[0] || x[1] - y[1] || (a.id < b.id ? -1 : 1); });
      if (!cands.length) { frozen[target.id] = 1; unsolved.push({ row: target, why: why }); continue; }
      const alt = cands[0];
      const idx = selected.indexOf(target);
      selected[idx] = alt;
      repaired.push({ kcmc: target.kcmc, why: why, from: target, to: alt });
    }
    const tt = pkBuildTimetable(selected, 'all', true);
    return {
      selected: selected, selectedIds: selected.map(function (r) { return r.id; }), prevIds: prevIds,
      changes: changes, repaired: repaired, unsolved: unsolved, invalid: invalid,
      summary: parsed.summary || '', notes: parsed.notes || [], conflicts: tt.conflicts.length
    };
  }

  function pkAiCommit(res) {
    pkAi.undo = res.prevIds.slice();
    pkState.selected = res.selectedIds.slice();
    pkSave();
    pkRenderAll();
    const u = pkAiEl('pk-ai-undo');
    if (u) u.style.display = '';
  }

  function pkAiSetStatus(msg, isErr) {
    const el = pkAiEl('pk-ai-status');
    if (!el) return;
    el.textContent = String(msg || '');
    el.className = 'pk-tip' + (isErr ? ' pk-ai-err' : '');
  }

  function pkAiEnsureDom() {
    if (pkAiEl('pk-ai-modal')) return;
    const wrap = document.getElementById('pk-wrap');
    if (!wrap) return;
    const d = document.createElement('div');
    d.id = 'pk-ai-modal';
    d.innerHTML = [
      '<div class="pk-ai-box">',
      '  <div class="pk-ai-head"><b>🤖 AI 排课（DeepSeek）</b><button id="pk-ai-x">✕</button></div>',
      '  <div class="pk-ai-body">',
      '    <label class="pk-ai-l">DeepSeek API Key <span class="pk-tip">（只保存在本机浏览器；在 platform.deepseek.com 创建，形如 sk-…）</span></label>',
      '    <div class="pk-ai-row"><input id="pk-ai-key" type="password" placeholder="sk-xxxxxxxxxxxxxxxx" autocomplete="off" spellcheck="false"><button id="pk-ai-eye" title="显示/隐藏">👁</button><button id="pk-ai-keyclear">清除 Key</button></div>',
      '    <label class="pk-ai-l">模型</label>',
      '    <div class="pk-ai-row"><select id="pk-ai-model"><option value="deepseek-chat">deepseek-chat（快，推荐）</option><option value="deepseek-reasoner">deepseek-reasoner（慢，推理更细）</option></select></div>',
      '    <label class="pk-ai-l">你的需求</label>',
      '    <textarea id="pk-ai-req" rows="3" placeholder="例如：数学要符一平老师的；不要早课；不要晚课；尽量少连堂；把英语换到周三下午"></textarea>',
      '    <div class="pk-ai-row pk-ai-chks">',
      '      <label><input type="checkbox" id="pk-ai-noearly"> 不上早课（第1-2节）</label>',
      '      <label><input type="checkbox" id="pk-ai-nolate"> 不上晚课（第9节起）</label>',
      '      <label><input type="checkbox" id="pk-ai-noweekend"> 不排周末</label>',
      '    </div>',
      '    <div class="pk-ai-row" style="margin-top:8px"><button id="pk-ai-run" class="pk-ai-go">🚀 AI 排课并应用到课表</button><button id="pk-ai-abort" style="display:none">⏹ 取消</button><button id="pk-ai-undo" style="display:none">↩ 撤销上次 AI 修改</button></div>',
      '    <div id="pk-ai-status" class="pk-tip"></div>',
      '    <div id="pk-ai-result"></div>',
      '  </div>',
      '</div>'
    ].join('\n');
    wrap.appendChild(d);
    pkAiBind();
  }

  function pkAiBind() {
    const on = function (id, ev, fn) { const el = pkAiEl(id); if (el) el.addEventListener(ev, fn); };
    on('pk-ai-key', 'input', function () { pkAiCfg.key = this.value.trim(); pkAiSave(); });
    on('pk-ai-eye', 'click', function () { const k = pkAiEl('pk-ai-key'); if (k) k.type = (k.type === 'password' ? 'text' : 'password'); });
    on('pk-ai-keyclear', 'click', function () { const k = pkAiEl('pk-ai-key'); if (k) k.value = ''; pkAiCfg.key = ''; pkAiSave(); pkAiSetStatus('已清除本机保存的 Key'); });
    on('pk-ai-model', 'change', function () { pkAiCfg.model = this.value; pkAiSave(); });
    on('pk-ai-req', 'input', function () { pkAiCfg.req = this.value; pkAiSave(); });
    on('pk-ai-noearly', 'change', function () { pkAiCfg.noearly = !!this.checked; pkAiSave(); });
    on('pk-ai-nolate', 'change', function () { pkAiCfg.nolate = !!this.checked; pkAiSave(); });
    on('pk-ai-noweekend', 'change', function () { pkAiCfg.noweekend = !!this.checked; pkAiSave(); });
    on('pk-ai-x', 'click', function () { pkAiClose(); });
    on('pk-ai-run', 'click', function () { pkAiRun(); });
    on('pk-ai-abort', 'click', function () { if (pkAi.abort) { try { pkAi.abort.abort(); } catch (e) {} } });
    on('pk-ai-undo', 'click', function () { pkAiUndo(); });
    on('pk-ai-modal', 'click', function (ev) { if (ev.target === this) pkAiClose(); });
  }

  function pkAiOpen() {
    pkAiEnsureDom();
    pkAiLoad();
    const k = pkAiEl('pk-ai-key'); if (k) k.value = pkAiCfg.key;
    const m = pkAiEl('pk-ai-model'); if (m) m.value = pkAiCfg.model;
    const r = pkAiEl('pk-ai-req'); if (r) r.value = pkAiCfg.req;
    const c1 = pkAiEl('pk-ai-noearly'); if (c1) c1.checked = !!pkAiCfg.noearly;
    const c2 = pkAiEl('pk-ai-nolate'); if (c2) c2.checked = !!pkAiCfg.nolate;
    const c3 = pkAiEl('pk-ai-noweekend'); if (c3) c3.checked = !!pkAiCfg.noweekend;
    const modal = pkAiEl('pk-ai-modal'); if (modal) modal.style.display = 'flex';
    pkAiSetStatus(pkAiCfg.key ? 'Key 已保存在本机；填需求后点「🚀 AI 排课并应用到课表」。' : '还没有填 API Key。Key 只保存在本机浏览器，请求时只发给 DeepSeek。');
  }

  function pkAiClose() {
    const modal = pkAiEl('pk-ai-modal');
    if (modal) modal.style.display = 'none';
  }

  function pkAiUndo() {
    if (!pkAi.undo) { pkAiSetStatus('没有可撤销的 AI 修改'); return; }
    const map = pkRowMap();
    pkState.selected = pkAi.undo.filter(function (id) { return !!map[id]; });
    pkAi.undo = null;
    pkSave();
    pkRenderAll();
    pkAiSetStatus('↩ 已撤销上次 AI 修改');
    const u = pkAiEl('pk-ai-undo');
    if (u) u.style.display = 'none';
  }

  function pkAiShowResult(res) {
    const box = pkAiEl('pk-ai-result');
    if (!box) return;
    const esc2 = function (s) { return esc(String(s == null ? '' : s)); };
    const desc = function (r) { return r ? (r.kcmc + ' · ' + (r.js || '') + (r.fzmc ? ' ' + r.fzmc : '') + ' · ' + (r.sksj || '')) : ''; };
    const h = [];
    h.push('<div class="pk-ai-res">');
    if (res.summary) h.push('<div><b>AI 说明：</b>' + esc2(res.summary) + '</div>');
    h.push('<div style="margin-top:4px"><b>改动（' + res.changes.length + ' 项）</b></div>');
    if (!res.changes.length) h.push('<div class="pk-tip">AI 没有改动当前方案</div>');
    res.changes.forEach(function (c) {
      const ico = c.type === '换班' ? '🔁 换班' : (c.type === '新增' ? '➕ 新增' : '➖ 移除');
      h.push('<div class="pk-ai-chg">' + ico + ' <b>' + esc2(c.kcmc) + '</b>：' + esc2(desc(c.from) || '（无）') + ' → ' + esc2(desc(c.to) || '（无）') + (c.reason ? '<br><span class="pk-tip">理由：' + esc2(c.reason) + '</span>' : '') + '</div>');
    });
    if (res.repaired.length) {
      h.push('<div style="margin-top:6px"><b>本地自动修正（' + res.repaired.length + ' 项）</b></div>');
      res.repaired.forEach(function (r) {
        h.push('<div class="pk-ai-chg">🔧 <b>' + esc2(r.kcmc) + '</b>（' + esc2(r.why) + '）' + esc2(desc(r.from)) + ' → ' + esc2(desc(r.to)) + '</div>');
      });
    }
    if (res.invalid.length) h.push('<div class="pk-ai-warn">⚠ AI 给出的 ' + res.invalid.length + ' 个教学班ID 不在课表里，已忽略：' + esc2(res.invalid.slice(0, 5).join('、')) + (res.invalid.length > 5 ? '…' : '') + '</div>');
    res.unsolved.forEach(function (u) {
      h.push('<div class="pk-ai-bad">⚠ 需要你手动处理：<b>' + esc2(u.row.kcmc) + '</b>（' + esc2(u.row.js || '') + ' ' + esc2(u.row.fzmc || '') + '）仍存在「' + esc2(u.why) + '」，表里找不到满足全部条件的其他教学班。</div>');
    });
    if (res.conflicts) h.push('<div class="pk-ai-bad">⚠ 仍有 ' + res.conflicts + ' 处时间冲突，请在右侧课表红框处手动换班或放宽条件。</div>');
    if (res.notes && res.notes.length) {
      h.push('<div style="margin-top:6px"><b>AI 提醒</b></div><ul class="pk-ai-notes">');
      res.notes.forEach(function (n) { h.push('<li>' + esc2(n) + '</li>'); });
      h.push('</ul>');
    }
    h.push('</div>');
    box.innerHTML = h.join('');
  }

  async function pkAiRun() {
    if (pkAi.running) return;
    const keyEl = pkAiEl('pk-ai-key'), reqEl = pkAiEl('pk-ai-req');
    if (keyEl) pkAiCfg.key = String(keyEl.value || '').trim();
    if (reqEl) pkAiCfg.req = String(reqEl.value || '');
    pkAiSave();
    if (!pkAiCfg.key) { pkAiSetStatus('请先填 DeepSeek API Key（Key 只保存在本机浏览器）', true); if (keyEl) keyEl.focus(); return; }
    if (!pkState.rows.length) { pkAiSetStatus('先点右上「📥 导入课表 (xlsx/csv)」导入离线课表', true); return; }
    pkAi.running = true;
    pkAi.abort = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const btn = pkAiEl('pk-ai-run'), ab = pkAiEl('pk-ai-abort');
    if (btn) btn.disabled = true;
    if (ab) { ab.style.display = ''; ab.disabled = false; }
    pkAiSetStatus('⏳ 正在请求 DeepSeek（' + pkAiCfg.model + '）… 已发送 ' + pkState.rows.length + ' 个教学班，通常 10–60 秒');
    try {
      const messages = pkAiPrompt(pkAiCfg.req);
      const content = await pkAiCall(messages, pkAiCfg, pkAi.abort ? pkAi.abort.signal : null);
      const parsed = pkAiParseContent(content);
      const res = pkAiApply(parsed);
      if (!res.selectedIds.length) throw new Error('AI 没给出可用的课表（可能返回了空 picks）');
      pkAiCommit(res);
      pkAiShowResult(res);
      pkAiSetStatus('✅ 已应用到课表：' + res.selectedIds.length + ' 条 · ' + (res.conflicts ? '仍有 ' + res.conflicts + ' 处冲突' : '无冲突') + ' · 改动 ' + res.changes.length + ' 项，自动修正 ' + res.repaired.length + ' 项');
    } catch (e) {
      pkAiSetStatus('❌ ' + (e && e.message ? e.message : e), true);
    } finally {
      pkAi.running = false;
      if (btn) btn.disabled = false;
      if (ab) ab.style.display = 'none';
      pkAi.abort = null;
    }
  }

  function pkApi() {
    return {
      open: pkOpen, close: pkClose, importText: pkImportText, importFile: pkImportFile,
      importSelectedText: pkImportSelectedText, importSelectedFile: pkImportSelectedFile,
      getState: function () { return { rows: pkState.rows.length, selected: pkState.selected.slice(), backups: JSON.parse(JSON.stringify(pkState.backups || {})), week: pkState.week, weekend: pkState.weekend, fileName: pkState.fileName, selName: pkState.selName }; },
      getSelectedRows: function () { return pkSelRows(); },
      toggle: pkToggle, remove: pkRemove, clear: pkClear, addBackup: pkAddBackup, removeBackup: pkRemoveBackup,
      exportSel: pkExportSel, exportWeek: pkExportWeek, applyTargets: pkApplyTargets,
      exportBackups: pkExportBackups, backupCsv: function () { if (!pkState.loaded) pkLoad(); return pkBackupCsv(pkSelRows()); },
      importBackupText: pkImportBackupText, importBackupRows: pkImportBackupRows, importBackupFile: pkImportBackupFile,
      parseBackupRows: pkParseBackupRows, openBackups: pkBkOpen,
      setWeek: function (w) { pkState.week = (w === 'all' ? 'all' : (+w || 'all')); pkSave(); pkRenderTt(); },
      setWeekend: function (b) { pkState.weekend = !!b; pkSave(); pkRenderTt(); },
      setQuery: function (q) { pkState.q = String(q || ''); pkRenderList(); },
      parseTime: pkParseTime, build: pkBuildTimetable, selectedCsv: pkSelectedCsv, weekCsv: pkWeekCsv,
      ai: {
        getConfig: function () { return JSON.parse(JSON.stringify(pkAiCfg)); },
        setConfig: function (c) {
          if (c) {
            ['key', 'model', 'req'].forEach(function (k) { if (typeof c[k] === 'string') pkAiCfg[k] = c[k]; });
            ['noearly', 'nolate', 'noweekend'].forEach(function (k) { if (k in c) pkAiCfg[k] = !!c[k]; });
            pkAiSave();
          }
          return JSON.parse(JSON.stringify(pkAiCfg));
        },
        prompt: function (req) { return pkAiPrompt(req || ''); },
        parse: pkAiParseContent, apply: pkAiApply, commit: pkAiCommit,
        open: pkAiOpen, close: pkAiClose, run: pkAiRun
      }
    };
  }
  window.__rxkAPI = window.__rxkAPI || {};
  window.__rxkAPI.openPlanner = pkOpen;
  window.__rxkAPI.pk = pkApi();
  // ======================= 课表编排 · 结束 =======================

  // ======================= 顶层：UI =======================
  function boot() {
    if (!IS_TOP) return;
    if (document.getElementById('rxk-api-panel')) return;
    SINK = recordRequest;
    window.__rxkAPI = window.__rxkAPI || {};
    window.__rxkAPI.push = recordRequest;
    window.__rxkAPI.getState = function () {
      return { template: state.template, listTemplate: state.listTemplate, pageParam: state.pageParam, busy: state.busy, lastCounts: state.lastCounts, recs: H.recs.length, recording: H.recording, targetText: state.targetsText, jitter: state.jitter, plan: state.plan };
    };
    window.__rxkAPI.runBatch = runBatch;
    window.__rxkAPI.crawlDom = crawlDom;
    window.__rxkAPI.crawlApi = crawlApi;
    window.__rxkAPI.apiSelect = apiSelect;
    window.__rxkAPI.armAuto = armAuto;
    window.__rxkAPI.recordRequest = recordRequest;
    window.__rxkAPI.autoPrepare = autoPrepare;
    window.__rxkAPI.runSmart = runSmart;
    window.__rxkAPI.getPlan = function () { return state.plan; };

    const style = document.createElement('style');
    style.textContent = [
      '#rxk-api-panel{position:fixed;right:12px;bottom:12px;width:470px;max-width:calc(100vw - 24px);max-height:88vh;display:flex;flex-direction:column;background:#fff;color:#222;border:1px solid #c9d2dd;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.18);z-index:2147483646;font:12px/1.5 -apple-system,"Microsoft YaHei",sans-serif;text-align:left}',
      '#rxk-api-head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1f6feb;color:#fff;border-radius:9px 9px 0 0;font-size:13px;flex:none}',
      '#rxk-api-head .rxk-r{margin-left:auto}',
      '#rxk-api-head button{cursor:pointer;border:0;background:rgba(255,255,255,.2);color:#fff;border-radius:4px;padding:1px 8px;font-size:12px}',
      '#rxk-api-body{padding:8px 10px;overflow:auto}',
      '.rxk-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:4px 0}',
      '.rxk-row button{cursor:pointer;border:1px solid #c9d2dd;background:#f6f8fa;border-radius:5px;padding:3px 8px;font-size:12px;color:#222}',
      '.rxk-row button:hover{background:#eef3fb}',
      '#rxk-api-run.rxk-main{background:#1f6feb;color:#fff;border-color:#1f6feb}',
      '#rxk-api-body select{flex:1;min-width:0;padding:2px;font-size:12px}',
      '#rxk-api-body textarea{width:100%;height:96px;box-sizing:border-box;font:12px/1.4 Consolas,monospace;border:1px solid #c9d2dd;border-radius:5px;padding:4px;resize:vertical}',
      '.rxk-tpl{background:#f3f6fa;border:1px solid #e3e8ef;border-radius:5px;padding:4px 6px;margin:4px 0;font:11px/1.4 Consolas,monospace;word-break:break-all;color:#334}',
      '.rxk-tip{color:#666;font-size:11px;margin:2px 0 4px}',
      '.rxk-chk{font-size:12px;display:flex;gap:3px;align-items:center}',
      '#rxk-api-log{background:#0f172a;color:#cbd5e1;border-radius:5px;padding:6px;height:150px;overflow:auto;font:11px/1.45 Consolas,monospace;white-space:pre-wrap;word-break:break-all;margin:6px 0 0}',
      '.rxk-det summary{cursor:pointer;font-size:12px;color:#1f6feb;margin:4px 0}',
      '.rxk-big{display:flex;flex-direction:column;gap:6px;margin:6px 0}',
      '.rxk-big button{cursor:pointer;border:1px solid #1f6feb;border-radius:6px;padding:7px 10px;font-size:13px;font-weight:600;color:#1f6feb;background:#eef4ff;text-align:left}',
      '.rxk-big button.rxk-go{background:#1f6feb;color:#fff}',
      '.rxk-big button:disabled{opacity:.5}',
      '#rxk-api-status{background:#f3f6fa;border:1px solid #e3e8ef;border-radius:5px;padding:4px 6px;margin:4px 0;font-size:12px;color:#334}',
      '.rxk-plan{width:100%;border-collapse:collapse;font-size:11px;margin:4px 0;table-layout:fixed}',
      '.rxk-plan th,.rxk-plan td{border-bottom:1px solid #e3e8ef;padding:2px 3px;vertical-align:top;text-align:left;word-break:break-all}',
      '.rxk-plan th{background:#f6f8fa;font-weight:600}',
      '.rxk-plan th:nth-child(1),.rxk-plan td:nth-child(1){width:24%}',
      '.rxk-plan th:nth-child(3),.rxk-plan td:nth-child(3){width:16%}',
      '.rxk-plan th:nth-child(4),.rxk-plan td:nth-child(4){width:28%}',
      '.rxk-plan select{width:100%;font-size:11px}',
      '.rxk-st-ok{color:#1a7f37;font-weight:600}',
      '.rxk-st-bad{color:#d93025;font-weight:600}',
      '.rxk-st-warn{color:#b45309;font-weight:600}',
      '.rxk-adv{background:#fff7e6;border:1px solid #f5d08a;border-radius:5px;padding:4px 6px;margin:4px 0;font-size:11px;color:#5c3d00}',
      '.rxk-adv ul{margin:2px 0 0 16px;padding:0}',
      '#rxk-api-panel.rxk-fold #rxk-api-body{display:none}',
      '#rxk-api-panel input[type=number]{width:52px;font-size:12px}'
    ].join('\n');
    document.head.appendChild(style);

    const panel = document.createElement('div');
    panel.id = 'rxk-api-panel';
    panel.innerHTML = [
      '<div id="rxk-api-head"><b>一键选课 · 傻瓜版</b><span style="opacity:.8">v' + VER + '</span><span class="rxk-r"><button id="rxk-api-fold" title="收起/展开">—</button></span></div>',
      '<div id="rxk-api-body">',
      '  <div class="rxk-big">',
      '    <button id="rxk-api-prep">① 自动准备并选课：边扫列表边匹配，匹配到立刻选</button>',
      '    <button id="rxk-api-go" class="rxk-go">② 一键选课：失败自动换班，并告诉你怎么办</button>',
      '    <button id="rxk-api-planner" style="display:block;width:100%;margin-top:4px;padding:8px;background:#2563eb;color:#fff;border:0;border-radius:6px;font-weight:700;cursor:pointer;font-size:13px">📅 课表编排 · 离线选课（导入表格 → 选课 → 排周课表 → 导出）</button>',
      '  </div>',
      '  <div id="rxk-api-status">还没开始：点 ①（边扫边选，大约 1 分钟，保持已登录的选课中心页面打开）。</div>',
      '  <div id="rxk-api-plan"></div>',
      '  <div id="rxk-api-advice"></div>',
      '  <div class="rxk-row">',
      '    <button id="rxk-api-stop">停止</button>',
      '    <button id="rxk-api-diag">复制诊断</button>',
      '    <span class="rxk-tip">定时开抢在下面“高级设置”里</span>',
      '  </div>',
      '  <pre id="rxk-api-log"></pre>',
      '  <details class="rxk-det">',
      '    <summary>高级设置 / 手动模式（一般不用动）</summary>',
      '    <div class="rxk-row">',
      '      <button id="rxk-api-rec">开始录制</button>',
      '      <button id="rxk-api-clearrec">清空记录</button>',
      '      <label class="rxk-chk"><input type="checkbox" id="rxk-api-dry">演练</label>',
      '    </div>',
      '    <div class="rxk-tip">手动模式：开始录制 → 在选课页手动点一次“选课”捕获模板 → 停止录制 → 批量</div>',
      '    <div class="rxk-row"><select id="rxk-api-recs"></select></div>',
      '    <div class="rxk-row">',
      '      <button id="rxk-api-setxz">设为选课模板</button>',
      '      <button id="rxk-api-setlb">设为列表模板</button>',
      '      <button id="rxk-api-guess">填入正方默认模板</button>',
      '    </div>',
      '    <div class="rxk-tpl" id="rxk-api-tpl">选课模板：未捕获</div>',
      '    <div class="rxk-tpl" id="rxk-api-ltpl">列表翻页：未识别</div>',
      '    <div class="rxk-row">',
      '      参数 <input type="text" id="rxk-api-pp" placeholder="page" style="width:64px">',
      '      <select id="rxk-api-ppw" style="flex:none;width:64px"><option value="query">query</option><option value="body">body</option></select>',
      '      起始 <input type="number" id="rxk-api-pps" min="0" max="999" style="width:48px">',
      '      <button id="rxk-api-ppset">手动设翻页参数</button>',
      '    </div>',
      '    <details class="rxk-det">',
      '      <summary>目标清单（每行：主选ID 备选ID… 名称；可导入“备选课列表”CSV/XLSX）</summary>',
      '      <textarea id="rxk-api-targets" spellcheck="false"></textarea>',
      '      <div class="rxk-row">',
        '        <input type="file" id="rxk-api-file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">',
        '        <button id="rxk-api-default">恢复默认</button>',
        '        <button id="rxk-api-bkexport" title="把当前目标清单导出为“备选课列表”标准格式 CSV">导出备选课列表</button>',
      '      </div>',
      '    </details>',
      '    <div class="rxk-row">',
      '      间隔 <input type="number" id="rxk-api-int" min="0" max="5000" step="50"> ms',
      '      重试 <input type="number" id="rxk-api-ret" min="0" max="5">',
      '      翻页上限 <input type="number" id="rxk-api-maxp" min="1" max="200">',
      '    </div>',
      '    <div class="rxk-row">',
      '      网络抖动 <input type="number" id="rxk-api-jitter" min="0" max="3000" step="50" style="width:64px"> ms（每次选课请求前随机等 0~N 毫秒，模拟网络抖动）',
      '    </div>',
      '    <div class="rxk-row">',
      '      定时 <input type="text" id="rxk-api-at" placeholder="12:00:00" style="width:74px">',
      '      <label class="rxk-chk"><input type="checkbox" id="rxk-api-refresh">到点先刷新</label>',
      '      <button id="rxk-api-arm">到点自动开始</button>',
      '    </div>',
      '    <div class="rxk-row">',
      '      <button id="rxk-api-scan">DOM 翻页扫描</button>',
      '      <button id="rxk-api-scanapi">API 翻页扫描</button>',
      '    </div>',
      '    <div class="rxk-row">',
      '      <button id="rxk-api-run" class="rxk-main">开始 API 批量选课（旧版）</button>',
      '      <button id="rxk-api-one">试选第 1 个</button>',
      '      <button id="rxk-api-csv">下载扫描结果CSV</button>',
      '    </div>',
      '  </details>',
      '</div>'
    ].join('\n');
    document.body.appendChild(panel);
    bindPanel();
    try {
      const pkBtn = document.getElementById('rxk-api-planner');
      if (pkBtn) pkBtn.onclick = function () { pkOpen(); };
    } catch (e) {}
    renderRecs(); renderTpl(); renderBtn(); renderPlan(); renderAdvice();
    log('脚本已加载 v' + VER + '：点「① 自动准备并选课」开始：边扫列表边匹配，匹配到就立刻选（高级设置里是手动模式）');
    setInterval(drainQueues, 700);
    try {
      if (sessionStorage.getItem('rxk_api_autorun') === '1') {
        sessionStorage.removeItem('rxk_api_autorun');
        log('⏰ 刷新完成，自动开始…');
        setTimeout(function () { autoPrepare(); }, 250);
      }
    } catch (e) {}
  }

  function $(id) { return document.getElementById(id); }

  function setRecording(on) {
    H.recording = !!on;
    try { sessionStorage.setItem(RECORDING_KEY, H.recording ? '1' : '0'); } catch (e) {}
    renderBtn();
    log(H.recording ? '● 录制中：去选课页手动点一次“选课”' : '○ 已停止录制');
  }

  function bindPanel() {
    $('rxk-api-prep').onclick = function () { autoPrepare(); };
    $('rxk-api-go').onclick = function () { runSmart(); };
    $('rxk-api-fold').onclick = function () {
      const p = $('rxk-api-panel');
      p.classList.toggle('rxk-fold');
      this.textContent = p.classList.contains('rxk-fold') ? '＋' : '—';
    };
    $('rxk-api-rec').onclick = function () { setRecording(!H.recording); };
    $('rxk-api-clearrec').onclick = function () { H.recs = []; persistRecs(); renderRecs(); log('已清空请求记录'); };
    $('rxk-api-dry').onchange = function () { state.dryRun = this.checked; saveState(); };
    $('rxk-api-setxz').onclick = function () {
      const r = selectedRec(); if (!r) return log('没有可用的记录：先录制并手动点一次“选课”');
      const cand = findIdCandidate((r.body || '') + ' ' + (r.url || ''));
      if (!cand) return log('这条记录里找不到教学班ID，不能当模板');
      setSelectTemplate(makeSelectTemplate(r, cand), false);
      log('已设为选课模板（原 ID ' + cand + '，' + r.method + '）');
    };
    $('rxk-api-setlb').onclick = function () {
      const r = selectedRec(); if (!r) return log('先选一条记录');
      const found = detectListPairFor(r);
      if (!found) return log('没找到与它配对的另一页请求：录制状态下在列表 AJAX 翻页两次');
      applyListTemplate(found, false);
      log('已设为列表模板，翻页参数：' + found.pageParam.where + '.' + found.pageParam.name + ' 起 ' + found.pageParam.start);
    };
    $('rxk-api-guess').onclick = function () {
      setSelectTemplate({
        method: 'GET',
        url: location.origin + '/jsxsd/xsxkkc/bxxkOper?kcid={{KCID}}&cfbs={{CFBS}}&jx0404id={{ID}}&xkzy=&trjf=',
        body: '',
        headers: { 'Accept': '*/*', 'X-Requested-With': 'XMLHttpRequest' },
        origId: '', savedAt: Date.now(), guess: true
      }, false);
      log('已填入海大 bxxkOper 默认模板（GET，kcid/cfbs 从扫描到的列表行自动取）；建议先用“试选第 1 个”验证');
    };
    $('rxk-api-file').onchange = async function (ev) {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      let lines = [];
      try {
        if (/\.xlsx$/i.test(f.name || '')) {
          const sheets = await pkXlsxRawSheets(await f.arrayBuffer());
          for (let i = 0; i < sheets.length; i++) {
            const ls = targetsFromRows(sheets[i].rows2d);
            if (ls.length) { lines = ls; break; }
          }
        } else {
          lines = targetsFromRows(parseCsv(pkDecodeBytes(new Uint8Array(await f.arrayBuffer()))));
        }
      } catch (e) { ev.target.value = ''; return log('读取目标表格失败：' + (e && e.message ? e.message : e)); }
      ev.target.value = '';
      if (!lines.length) return log('表里没找到教学班ID（需要“主选教学班ID / 教学班ID”列；“备选教学班ID”列多个用 | 分隔）');
      const nBk = lines.reduce(function (n, l) { return n + Math.max(0, (l.match(/20\d{13,19}/g) || []).length - 1); }, 0);
      $('rxk-api-targets').value = lines.join('\n');
      state.targetsText = lines.join('\n'); state.plan = null; saveState();
      log('已导入 ' + lines.length + ' 个目标' + (nBk ? '（含 ' + nBk + ' 个备选）' : ''));
    };
    $('rxk-api-bkexport').onclick = function () {
      const ts = parseTargetsText($('rxk-api-targets').value || state.targetsText || '');
      if (!ts.length) return log('清单为空');
      const rows = [['序号', '课程名称', '课程编号', '分组/教师', '上课时间', '主选教学班ID', '备选教学班ID', '备注']];
      ts.forEach(function (t, i) { rows.push([String(i + 1), t.name || '', '', '', '', t.id, (t.backups || []).join('|'), '']); });
      pkDownload('备选课列表_' + pkStamp() + '.csv', pkToCsv(rows));
      log('已导出备选课列表 CSV（' + ts.length + ' 门）到下载目录');
    };
    $('rxk-api-default').onclick = function () {
      const t = DEFAULT_TARGETS.map(function (x) { return x.join(' '); }).join('\n');
      $('rxk-api-targets').value = t; state.targetsText = t; state.plan = null; saveState(); log('已恢复默认清单（12 个）');
    };
    $('rxk-api-int').onchange = function () { state.interval = Math.min(5000, Math.max(0, +this.value || 0)); saveState(); };
    $('rxk-api-jitter').onchange = function () { state.jitter = Math.min(3000, Math.max(0, +this.value || 0)); saveState(); };
    $('rxk-api-ret').onchange = function () { state.retries = Math.min(5, Math.max(0, +this.value || 0)); saveState(); };
    $('rxk-api-maxp').onchange = function () { state.maxPages = Math.min(200, Math.max(1, +this.value || 30)); saveState(); };
    $('rxk-api-scan').onclick = function () { if (state.busy) return log('任务进行中'); state.busy = true; crawlDom().catch(function (e) { log('扫描出错：' + e); }).then(function () { state.busy = false; }); };
    $('rxk-api-scanapi').onclick = function () { if (state.busy) return log('任务进行中'); state.busy = true; crawlApi().catch(function (e) { log('扫描出错：' + e); }).then(function () { state.busy = false; }); };
    $('rxk-api-at').value = state.autoAt || '';
    $('rxk-api-at').onchange = function () { state.autoAt = this.value.trim(); saveState(); };
    $('rxk-api-refresh').checked = !!state.autoRefresh;
    $('rxk-api-refresh').onchange = function () { state.autoRefresh = this.checked; saveState(); };
    $('rxk-api-arm').onclick = function () { armAuto(!autoArmed); };
    $('rxk-api-run').onclick = function () { runBatch(); };
    $('rxk-api-one').onclick = function () {
      const ts = parseTargetsText($('rxk-api-targets').value);
      if (!ts.length) return log('清单为空');
      const t = [ts[0]];
      state.dryRun = $('rxk-api-dry').checked;
      runBatch(t);
    };
    $('rxk-api-stop').onclick = function () { state.abort = true; log('收到停止指令…'); };
    $('rxk-api-csv').onclick = function () { downloadCsv(); };
    $('rxk-api-diag').onclick = function () {
      const firstRow = Object.keys(SCAN_ROWS || {})[0];
      const logEl = $('rxk-api-log');
      const diag = JSON.stringify({
        ver: VER, url: location.href, recording: H.recording, jitter: state.jitter,
        template: state.template, listTemplate: state.listTemplate, pageParam: state.pageParam,
        scanned: Object.keys(SCAN_ROWS || {}).length,
        plan: (state.plan || []).map(function (it) { return { id: it.id, name: it.name, done: !!it.done, status: it.status || '', msg: it.msg || '' }; }),
        rowSample: firstRow ? SCAN_ROWS[firstRow] : null,
        recs: H.recs.map(function (r) { return { m: r.method, u: clip(r.url, 300), b: clip(r.body, 300), s: r.status, r: clip(r.resp, 300) }; }),
        logs: logEl ? String(logEl.textContent || '').split('\n').slice(-40) : []
      });
      copyText(diag).then(function () { log('诊断已复制到剪贴板（把内容发给分享脚本的人）'); }).catch(function (e) { log('复制失败：' + e); });
    };
    $('rxk-api-targets').onchange = function () { state.targetsText = this.value; state.plan = null; saveState(); };
    $('rxk-api-ppset').onclick = function () {
      if (!state.listTemplate) return log('先选一条列表请求并“设为列表模板”，再设翻页参数');
      const name = ($('rxk-api-pp').value || '').trim();
      const where = $('rxk-api-ppw').value === 'body' ? 'body' : 'query';
      const start = Math.max(0, +($('rxk-api-pps').value || 0));
      if (!name) return log('翻页参数名不能为空，例如 page');
      let step = 1;
      if (/^iDisplayStart$/i.test(name)) {
        const tpl = state.listTemplate;
        let len = '';
        try { len = new URL(tpl.url).searchParams.get('iDisplayLength') || ''; } catch (e) {}
        if (!len && tpl.body) { try { len = new URLSearchParams(tpl.body).get('iDisplayLength') || ''; } catch (e) {} }
        step = Math.max(1, +len || 10);
      }
      applyListTemplate({ tpl: state.listTemplate, pageParam: { where: where, name: name, start: start, step: step } }, false);
      log('已手动设翻页参数：' + where + '.' + name + ' 从 ' + start + '（步长 ' + step + '）');
    };
    $('rxk-api-dry').checked = !!state.dryRun;
    $('rxk-api-int').value = state.interval;
    $('rxk-api-jitter').value = state.jitter;
    $('rxk-api-ret').value = state.retries;
    $('rxk-api-maxp').value = state.maxPages;
    $('rxk-api-targets').value = state.targetsText || '';
    $('rxk-api-pp').value = state.pageParam ? state.pageParam.name : 'page';
    $('rxk-api-ppw').value = state.pageParam ? state.pageParam.where : 'query';
    $('rxk-api-pps').value = state.pageParam ? state.pageParam.start : 0;
    if (!state.listTemplate || !state.pageParam) { try { autoDetectList(); } catch (e) {} }
  }

  function renderBtn() {
    const b = $('rxk-api-rec'); if (!b) return;
    b.textContent = H.recording ? '■ 停止录制' : '● 开始录制';
    b.style.background = H.recording ? '#d93025' : '#f6f8fa';
    b.style.color = H.recording ? '#fff' : '#222';
  }

  function renderRecs() {
    const sel = $('rxk-api-recs'); if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '';
    if (!H.recs.length) {
      const o = document.createElement('option'); o.value = '-1'; o.textContent = '（还没有请求记录）';
      sel.appendChild(o); return;
    }
    H.recs.forEach(function (r, i) {
      const o = document.createElement('option');
      o.value = String(i);
      let path = clip(r.url, 60);
      try { const u = new URL(r.url); path = u.pathname + (u.search ? u.search.slice(0, 50) : ''); } catch (e) {}
      o.textContent = '#' + i + ' ' + r.method + ' ' + clip(path, 80) + (r.status ? ' [' + r.status + ']' : '') + (r.body ? ' ' + clip(r.body, 40) : '');
      sel.appendChild(o);
    });
    if (prev && prev !== '-1' && +prev < H.recs.length) sel.value = prev;
    else sel.value = String(H.recs.length - 1);
  }

  function renderTpl() {
    const a = $('rxk-api-tpl'), b = $('rxk-api-ltpl');
    if (a) {
      const t = state.template;
      a.textContent = t ? ('选课模板：' + t.method + ' ' + clip(t.url, 90) + (t.body ? '  |  ' + clip(t.body, 120) : '') + (t.guess ? '（默认猜测，未验证）' : '')) : '选课模板：未捕获';
    }
    if (b) {
      const t = state.listTemplate, p = state.pageParam;
      b.textContent = (t && p) ? ('列表翻页：' + t.method + ' ' + clip(t.url, 80) + (t.body ? '  |  ' + clip(t.body, 90) : '') + '  → ' + p.where + '.' + p.name + ' 从 ' + p.start) : '列表翻页：未识别';
    }
  }

  function log(msg) {
    if (!IS_TOP) return;
    const el = $('rxk-api-log'); if (!el) return;
    const d = new Date();
    const line = '[' + d.toTimeString().slice(0, 8) + '] ' + msg;
    el.textContent += (el.textContent ? '\n' : '') + line;
    const lines = el.textContent.split('\n');
    if (lines.length > 300) el.textContent = lines.slice(-300).join('\n');
    el.scrollTop = el.scrollHeight;
  }

  function downloadCsv() {
    if (!lastScan || !lastScan.length) return log('还没有扫描结果：先点“DOM 翻页扫描”或“API 翻页扫描”');
    const rows = ['教学班ID,页面/摘要'];
    lastScan.forEach(function (x) { rows.push(x.id + ',"' + String(x.text || '').replace(/"/g, '""') + '"'); });
    const blob = new Blob(['\ufeff' + rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '选课扫描_' + Date.now() + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    log('已下载扫描结果 CSV（' + lastScan.length + ' 条）');
  }

  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t);
    return new Promise(function (res, rej) {
      try {
        const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); res();
      } catch (e) { rej(e); }
    });
  }

  function drainQueues() {
    if (!IS_TOP) return;
    (function walk(doc) {
      try {
        doc.querySelectorAll('iframe').forEach(function (f) {
          try {
            const w = f.contentWindow;
            if (w && w.__rxkQueue && w.__rxkQueue.length) {
              const q = w.__rxkQueue.splice(0);
              q.forEach(function (rec) { try { recordRequest(rec); } catch (e) {} });
            }
            if (f.contentDocument) walk(f.contentDocument);
          } catch (e) {}
        });
      } catch (e) {}
    })(document);
  }

  // ======================= 启动 =======================
  if (!IS_TOP) {
    SINK = function (rec) {
      try {
        const t = window.top;
        if (t && t.__rxkAPI && t.__rxkAPI.push) t.__rxkAPI.push(rec);
        else (window.__rxkQueue = window.__rxkQueue || []).push(rec);
      } catch (e) {}
    };
  } else {
    loadRecs();
  }
  installHooks();

  if (IS_TOP) {
    window.__rxkAPI = window.__rxkAPI || {};
    window.__rxkAPI.push = recordRequest;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }
})();
