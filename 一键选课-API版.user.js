// ==UserScript==
// @name         海大教务 · API 选课助手
// @namespace    https://jxgl.hainanu.edu.cn/
// @version      2.2.0
// @description  一键选课（含离线课表编排：导入表格→可视化选课→一周课表→导出表格）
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
  const VER = '2.2.0';

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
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
    ['202620272018315', '高等数学A1下 分组22 刘勇'],
    ['202620272018727', '大学物理A（上） 分组02 卢岩'],
    ['202620272018187', '概率统计A1 分组02 林海婵'],
    ['202620272017599', '工程制图（理论） 分组03 饶小双'],
    ['202620272017601', '工程制图（实验） 分组04 饶小双'],
    ['202620272018595', '大学物理实验（上） 分组01 何金戈'],
    ['202620272017506', '大学英语2 海甸模块6 夏美丽'],
    ['202620272022172', '体育2 海甸6班男生 彭祚琼'],
    ['202620272006825', '马克思主义经典著作选读 15班 王熙雯'],
    ['202620272005969', '大学生思想文化素养 2026C 冯歌'],
    ['202620272021936', '大学生生涯规划 分组09 翁浚溥'],
    ['202620272022881', '劳动教育实践2 清洁绿化及保洁']
  ];

  const state = Object.assign({
    template: null, listTemplate: null, pageParam: null, listKey: '',
    interval: 700, retries: 2, maxPages: 30, dryRun: false,
    autoAt: '12:00:00', autoRefresh: true,
    plan: null, rowCache: {},
    targetsText: DEFAULT_TARGETS.map(function (t) { return t.join(' '); }).join('\n')
  }, (IS_TOP ? loadJson(localStorage, STORE_KEY) : null) || {});
  state.busy = false; state.abort = false; state.lastCounts = null;
  if (!state.rowCache || typeof state.rowCache !== 'object') state.rowCache = {};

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

  function normRow(r, id) {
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
      kcid: r.kcid == null ? '' : String(r.kcid),
      cfbs: (r.cfbs === undefined ? null : r.cfbs)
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
    const dayRe = /(?:星期|周)\s*([一二三四五六日天])/g;
    const days = [];
    let dm;
    while ((dm = dayRe.exec(str))) days.push({ day: dayMap[dm[1]], s: dm.index, e: dm.index + dm[0].length });
    function weeksOf(t) {
      const set = new Set();
      const wm = t.match(/(\d+(?:\s*[-~]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-~]\s*\d+)?)*)\s*周/);
      if (wm) {
        wm[1].split(',').forEach(function (p) {
          const q = p.split(/[-~]/).map(function (x) { return +x.trim(); });
          const s0 = q[0], b0 = q[1] || q[0];
          for (let w = s0; w <= b0 && w <= 30; w++) set.add(w);
        });
      }
      return set;
    }
    const globalWeeks = weeksOf(str);
    for (let i = 0; i < days.length; i++) {
      const from = i > 0 ? days[i - 1].e : 0;
      const to = i + 1 < days.length ? days[i + 1].s : str.length;
      const win = str.slice(from, days[i].s) + ' ' + str.slice(days[i].e, to);
      let weeks = weeksOf(win);
      if (!weeks.size) weeks = globalWeeks;
      const pm = win.match(/(\d+)\s*(?:[-~]\s*(\d+))?\s*节/) || win.match(/(\d+)\s*[-~]\s*(\d+)/);
      if (!pm) continue;
      const p1 = +pm[1], p2 = pm[2] ? +pm[2] : p1;
      out.push({ weeks: weeks, day: days[i].day, start: Math.min(p1, p2), end: Math.max(p1, p2) });
    }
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

  function altCandidates(it) {
    const out = [];
    matchedCandidates(it).forEach(function (r) {
      if (!r.id || r.id === it.id) return;
      if (it.tried && it.tried.indexOf(r.id) >= 0) return;
      if (conflictsWithPlan(r, it)) return;
      out.push(r);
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
    try {
      if (state.targetsText) {
        const custom = parseTargetsText(state.targetsText);
        if (custom.length) defs = custom.map(function (t) { return [t.id, t.name]; });
      }
    } catch (e) {}
    const plan = defs.map(function (d) {
      const presetId = d[0], label = d[1];
      const row = findPresetRow(presetId, label);
      const p = prev[presetId] || {};
      return {
        id: row ? row.id : presetId, presetId: presetId, name: label,
        short: String(label).split(/\s+/)[0], kch: row ? row.kch : '',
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
      const info = r ? esc(rowLabel(r)) : '<span style="color:#b45309">列表里没找到这个班，先点「① 自动准备」</span>';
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
        const wait = 1200 + 800 * tries + Math.max(0, +state.interval || 0);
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
          log('  ↪ ' + courseShort(it) + ' ' + why + ' → 自动换班：' + rowLabel(alt));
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
      await sleep(Math.max(150, +state.interval || 0));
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
    const list = matchedCandidates(it);
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (it.tried && it.tried.indexOf(r.id) >= 0) continue;
      if (conflictsWithPlan(r, it)) continue;
      return r;
    }
    return null;
  }

  // 对一个候选班立刻发选课请求：成功→done；失败→记入 tried，交给调用方继续换下一个班
  async function trySelectOnce(it, row) {
    it.id = row.id; it.kch = row.kch || it.kch; it.msg = '';
    log('  → 匹配到：' + courseShort(it) + '  ' + rowLabel(row) + '（' + row.id + '），立即选课');
    let r;
    try { r = await apiSelect(row.id); } catch (e) { r = { kind: 'error', msg: String(e) }; }
    let tries = 0;
    while ((r.kind === 'error' || r.kind === 'unknown') && !state.abort && tries < Math.max(0, +state.retries || 0)) {
      tries++;
      const wait = 1200 + 800 * tries + Math.max(0, +state.interval || 0);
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
        await sleep(Math.max(100, +state.interval || 0));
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
      const m = line.match(ID_RE);
      if (!m) return;
      const id = m[0];
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id: id, name: clip(line.replace(id, '').replace(/^[\s,，\t]+/, ''), 40) });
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
  function targetsFromCsv(text) {
    const rows = parseCsv(text);
    if (!rows.length) return [];
    let idCol = -1, nameCol = -1;
    const head = rows[0].map(function (s) { return String(s).trim(); });
    head.forEach(function (h, i) {
      if (/教学班\s*id|jx0404id|教学班ID/i.test(h)) idCol = i;
      if (/课程名称|课程名|教学班名称|名称/i.test(h)) nameCol = i;
    });
    const out = [], seen = new Set();
    const start = idCol >= 0 ? 1 : 0;
    for (let r = start; r < rows.length; r++) {
      const cells = rows[r];
      let id = '', name = '';
      if (idCol >= 0) {
        const cell = String(cells[idCol] || '').trim();
        const m = cell.match(ID_RE); if (m) id = m[0];
      } else {
        const m = String(cells.join(' ')).match(ID_RE); if (m) id = m[0];
      }
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (nameCol >= 0) name = String(cells[nameCol] || '').trim();
      if (!name) {
        for (const c of cells) { const s = String(c || '').trim(); if (s && !ID_RE.test(s) && /[\u4e00-\u9fa5]/.test(s)) { name = s; break; } }
      }
      out.push(id + (name ? ' ' + clip(name, 40) : ''));
    }
    return out;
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

  function pkParseTime(str) {
    const out = [];
    String(str || '').split(/[;；\n\r]+/).forEach(function (seg) {
      seg = String(seg).trim();
      if (!seg) return;
      const wm = seg.match(/(\d[\d,，、\s\-~～至]*)\s*周\s*(?:[（(]\s*(单|双)\s*[）)])?/);
      if (!wm) return;
      const dm = seg.match(/星期([一二三四五六日天])|周([一二三四五六日天])/);
      if (!dm) return;
      const day = PK_DAY[dm[1] || dm[2]];
      if (!day) return;
      const weeks = pkParseWeekTokens(wm[1], wm[2] || '');
      if (!weeks.length) return;
      const rest = seg.slice((dm.index || 0) + dm[0].length);
      let a = 0, b = 0;
      const pm = rest.match(/(\d+)\s*[-~～至]\s*(\d+)/);
      if (pm) { a = +pm[1]; b = +pm[2]; }
      else {
        const sm = rest.match(/\d+/);
        if (!sm) return;
        a = b = +sm[0];
      }
      if (b < a) { const t = a; a = b; b = t; }
      if (a < 1 || b > 20) return;
      const wset = {};
      weeks.forEach(function (w) { wset[w] = 1; });
      out.push({ day: day, start: a, end: b, weeks: weeks, wset: wset, text: seg });
    });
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
  // ======================= 课表编排 · 纯逻辑结束 =======================

  // ======================= 课表编排 · UI（离线课表选择 / 周课表 / 导出） =======================
  const PK_KEY = 'rxk_api_planner_v1';
  const PK_ROWH = 48;
  const pkState = { rows: [], selected: [], fileName: '', importedAt: '', week: 'all', weekend: false, q: '', kcxz: '', loaded: false };
  let pkMaxWeekCache = { n: -1, v: 17 };
  let pkToastTimer = 0;

  function pkLoad() {
    try {
      const s = JSON.parse(localStorage.getItem(PK_KEY) || 'null');
      if (s && Array.isArray(s.rows)) {
        pkState.rows = s.rows;
        pkState.selected = Array.isArray(s.selected) ? s.selected.filter(function (id) { return typeof id === 'string'; }) : [];
        pkState.fileName = s.fileName || '';
        pkState.importedAt = s.importedAt || '';
        pkState.week = (s.week === 'all' || s.week == null) ? 'all' : (+s.week || 'all');
        pkState.weekend = !!s.weekend;
      }
    } catch (e) {}
    pkState.loaded = true;
  }
  function pkSave() {
    try {
      localStorage.setItem(PK_KEY, JSON.stringify({
        rows: pkState.rows, selected: pkState.selected, fileName: pkState.fileName,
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
    '#pk-toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#fff;padding:8px 14px;border-radius:8px;font-size:12px;display:none;max-width:80vw;box-shadow:0 6px 20px rgba(0,0,0,.25)}'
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
        '    <div id="pk-hint" class="pk-tip">先点右上「📥 导入课表」，选 xlsx 或 csv。</div>',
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
    w.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') pkClose(); });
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
      const t = ev.target && ev.target.closest ? ev.target.closest('[data-rm]') : null;
      if (t) pkRemove(t.getAttribute('data-rm'));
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
    }
    pkSave();
    pkRenderAll();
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

  async function pkImportFile(file) {
    if (!file) return;
    const name = file.name || '课表';
    try {
      if (/\.xlsx$/i.test(name)) {
        const ab = await file.arrayBuffer();
        const parsed = await pkParseXlsx(ab);
        if (parsed && parsed.rows && parsed.rows.length) {
          pkUseRows(parsed.rows, name + (parsed.sheet ? ' · ' + parsed.sheet : ''));
          return;
        }
        pkToast('xlsx 里没解析出课程');
      } else {
        const buf = await file.arrayBuffer();
        const u8 = new Uint8Array(buf);
        let text = '';
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); }
        catch (e) { text = new TextDecoder('gbk').decode(u8); }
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
    const lines = sel.map(function (r) { return [r.id, r.kcmc, r.fzmc, r.js].filter(Boolean).join(' '); });
    state.targetsText = lines.join('\n');
    try { saveState(); } catch (e) {}
    const ta = document.getElementById('rxk-api-targets');
    if (ta) ta.value = state.targetsText;
    pkToast('已把 ' + sel.length + ' 门课写入选课目标：关掉本窗口后点「① 自动准备并选课」');
    try { if (typeof log === 'function') log('课表编排：已把 ' + sel.length + ' 门课写入选课目标'); } catch (e) {}
  }

  function pkApi() {
    return {
      open: pkOpen, close: pkClose, importText: pkImportText, importFile: pkImportFile,
      getState: function () { return { rows: pkState.rows.length, selected: pkState.selected.slice(), week: pkState.week, weekend: pkState.weekend, fileName: pkState.fileName }; },
      getSelectedRows: function () { return pkSelRows(); },
      toggle: pkToggle, remove: pkRemove, clear: pkClear,
      exportSel: pkExportSel, exportWeek: pkExportWeek, applyTargets: pkApplyTargets,
      setWeek: function (w) { pkState.week = (w === 'all' ? 'all' : (+w || 'all')); pkSave(); pkRenderTt(); },
      setWeekend: function (b) { pkState.weekend = !!b; pkSave(); pkRenderTt(); },
      setQuery: function (q) { pkState.q = String(q || ''); pkRenderList(); },
      parseTime: pkParseTime, build: pkBuildTimetable, selectedCsv: pkSelectedCsv, weekCsv: pkWeekCsv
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
      return { template: state.template, listTemplate: state.listTemplate, pageParam: state.pageParam, busy: state.busy, lastCounts: state.lastCounts, recs: H.recs.length, recording: H.recording, targetText: state.targetsText };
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
      '      <summary>目标清单（教学班ID，每行一个，可带名称）</summary>',
      '      <textarea id="rxk-api-targets" spellcheck="false"></textarea>',
      '      <div class="rxk-row">',
      '        <input type="file" id="rxk-api-file" accept=".csv,text/csv">',
      '        <button id="rxk-api-default">恢复默认</button>',
      '      </div>',
      '    </details>',
      '    <div class="rxk-row">',
      '      间隔 <input type="number" id="rxk-api-int" min="0" max="5000" step="50"> ms',
      '      重试 <input type="number" id="rxk-api-ret" min="0" max="5">',
      '      翻页上限 <input type="number" id="rxk-api-maxp" min="1" max="200">',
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
        method: 'POST',
        url: location.origin + '/jsxsd/xsxk/xsxk',
        body: 'jx0404id={{ID}}&xkzy=1',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
        origId: '', savedAt: Date.now(), guess: true
      }, false);
      log('已填入正方常见默认模板（猜测）：先用“试选第 1 个”验证，或改为你录制到的真实模板');
    };
    $('rxk-api-file').onchange = async function (ev) {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      let text = '';
      try { text = await f.text(); } catch (e) { return log('读取 CSV 失败：' + e); }
      const lines = targetsFromCsv(text);
      if (!lines.length) return log('CSV 里没找到教学班ID（列名“教学班ID”或包含 14~18 位数字的列）');
      $('rxk-api-targets').value = lines.join('\n');
      state.targetsText = lines.join('\n'); saveState();
      log('已导入 ' + lines.length + ' 个目标');
      ev.target.value = '';
    };
    $('rxk-api-default').onclick = function () {
      const t = DEFAULT_TARGETS.map(function (x) { return x.join(' '); }).join('\n');
      $('rxk-api-targets').value = t; state.targetsText = t; saveState(); log('已恢复默认清单（12 个）');
    };
    $('rxk-api-int').onchange = function () { state.interval = Math.min(5000, Math.max(0, +this.value || 0)); saveState(); };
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
      const diag = JSON.stringify({
        ver: VER, url: location.href, recording: H.recording,
        template: state.template, listTemplate: state.listTemplate, pageParam: state.pageParam,
        recs: H.recs.map(function (r) { return { m: r.method, u: clip(r.url, 300), b: clip(r.body, 300), s: r.status, r: clip(r.resp, 300) }; })
      });
      copyText(diag).then(function () { log('诊断已复制到剪贴板（把内容发给分享脚本的人）'); }).catch(function (e) { log('复制失败：' + e); });
    };
    $('rxk-api-targets').onchange = function () { state.targetsText = this.value; saveState(); };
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
