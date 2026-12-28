/* =========================================================
   KPI 2027 – Khối IID : Logic ứng dụng
   - Phân quyền 4 cấp nghiêm ngặt (Data Scoping & Privacy):
     + Admin (Giám đốc Khối): Xem & quản trị toàn bộ
     + Manager (Trưởng Bộ phận): Chỉ quản lý trong phạm vi Bộ phận của mình
     + Leader (Trưởng nhóm): Quản lý nhóm & thành viên trực thuộc
     + Staff (Nhân viên): Chỉ xem KPI của mình, bảng nhập liệu của mình,
       review của mình và mục tiêu chung phòng ban để đóng góp
   - Thiết lập KPI theo từng tháng (Set KPI tháng cho đến từng cá nhân):
     + Bổ sung Tháng 12/2026 (Chạy thử hệ thống) + 12 tháng năm 2027
     + Cho phép set mục tiêu từng tháng (monthlyTargets) cho Khối, Bộ phận và từng Cá nhân
     + Tự động Roll-up cả Mục tiêu tháng (monthlyTargets) và Thực tế tháng (monthly)
   - Lưu trữ localStorage, xuất / nhập JSON
   ========================================================= */
(() => {
  'use strict';

  const STORE = 'kpi2027_iid_v5';
  const STORE_BACKUP = 'kpi2027_iid_v5_backup';
  const STORAGE_OVERRIDE_KEY = 'kpi2027_storage_override_v1';
  const ADMIN_ORIGIN_KEY = 'kpi2027_admin_origin';
  const AUTH_SESSION_KEY = 'kpi2027_auth_session_v1';
  const SESSION_TIMEOUT_MS = 30 * 60 * 1000; // Tự động hết hạn phiên sau 30 phút không hoạt động
  const PREVIEW_SESSION_KEY = 'kpi2027_preview_uid_v1';
  const UI_PREFS_KEY = 'kpi2027_ui_prefs_v1';
  const DIRTY_KEY = 'kpi2027_dirty_v1';
  const REVIEW_STATUS = [
    ['todo', 'Chưa bắt đầu', ''],
    ['self', 'Đã tự đánh giá', 'warn'],
    ['mgr', 'Quản lý đã review', 'iid'],
    ['done', 'Đã chốt', 'good']
  ];
  const RATING_COLOR = { A: '#10b981', B: '#0068b7', C: '#f59e0b', D: '#ef4444', NA: '#94a3b8' };

  /* ---------- Helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sum = a => a.reduce((x, y) => x + (+y || 0), 0);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const isNum = v => v !== null && v !== '' && v !== undefined && !isNaN(v);
  const fmt = (n, d = 2) => (n === null || n === undefined || isNaN(n)) ? '–' : (+n).toLocaleString('vi-VN', { maximumFractionDigits: d });
  const pctTxt = p => p === null || p === undefined ? '–' : fmt(p, 1) + '%';
  const fmtShort = v => v >= 1000 ? fmt(v / 1000, 1) + 'k' : fmt(v, v < 10 ? 2 : 0);
  const inRange = (v, [lo, hi]) => v >= lo - 1e-9 && v <= hi + 1e-9;
  const fmtRange = (r, unit = '%') => r[0] === r[1] ? `= ${r[0]}${unit}` : `${r[0]}–${r[1]}${unit}`;
  const fmtRangePlain = (r, unit = '%') => r[0] === r[1] ? `${r[0]}${unit}` : `${r[0]}–${r[1]}${unit}`;
  const fmtRuleReq = (r, unit = '%') => r[0] === r[1] ? `phải bằng ${r[0]}${unit}` : `phải trong ${r[0]}–${r[1]}${unit}`;
  const qOf = m => (+m <= 0 ? 0 : Math.ceil(+m / 3));
  const monthShort = m => MONTHS[+m] || ('T' + m);
  const monthFull = m => (typeof MONTH_NAMES !== 'undefined' && MONTH_NAMES[+m]) ? MONTH_NAMES[+m] : monthShort(m);

  /* ---------- State ---------- */
  let S = load();
  let isLoggedIn = false;
  const UI = {
    view: 'dashboard', selDept: null, selEmp: null, empFilter: 'all',
    trackLevel: 'emp', trackMode: 'actual', trackDept: null, trackEmp: 'all',
    reviewMode: 'month', reviewM: null, reviewQ: null, reviewFilter: 'all',
    r360Q: null, r360Tab: null, r360Dept: 'all', r360Search: ''
  };

  function defaultMonthTarget(k) {
    if (!k) return 0;
    const t = +k.target || 0;
    if (!t) return 0;
    return k.aggregation === 'sum' ? Math.round((t / 12) * 100) / 100 : t;
  }

  function valid(d) { return d && Array.isArray(d.iid) && Array.isArray(d.depts) && Array.isArray(d.emps); }

  function normKpi(k, isLegacy12 = false) {
    k.weight = +k.weight || 0;
    k.target = +k.target || 0;
    k.rollupMode = k.rollupMode || 'manual';

    const totalM = MONTHS.length; // 13 tháng (0: T12/26, 1..12: T1..T12/2027)
    let m = Array.isArray(k.monthly) ? k.monthly.slice() : [];
    if (isLegacy12 && m.length === 12) {
      m = [null, ...m];
    }
    m = m.slice(0, totalM);
    while (m.length < totalM) m.push(null);
    k.monthly = m.map(v => isNum(v) ? +v : null);

    const defMt = defaultMonthTarget(k);
    let mt = Array.isArray(k.monthlyTargets) ? k.monthlyTargets.slice() : [];
    if (isLegacy12 && mt.length === 12) {
      mt = [defMt, ...mt];
    }
    mt = mt.slice(0, totalM);
    while (mt.length < totalM) mt.push(defMt);
    k.monthlyTargets = mt.map(v => isNum(v) ? +v : defMt);

    return k;
  }

  function normReviews360(raw) {
    const out = {};
    const src = (raw && typeof raw === 'object') ? raw : {};
    const maxA = (typeof REVIEW_360_LIMITS !== 'undefined' && REVIEW_360_LIMITS.adminMax) || 5;
    const maxS = (typeof REVIEW_360_LIMITS !== 'undefined' && REVIEW_360_LIMITS.selfMax) || 5;
    Object.keys(src).forEach(pk => {
      const p = src[pk];
      if (!p || typeof p !== 'object') return;
      const assignments = {};
      if (p.assignments && typeof p.assignments === 'object') {
        Object.keys(p.assignments).forEach(rid => {
          const a = p.assignments[rid];
          if (!a || typeof a !== 'object') return;
          const adminSet = new Set();
          const adminReviewers = [];
          (Array.isArray(a.adminReviewers) ? a.adminReviewers : []).forEach(id => {
            if (!id || id === rid || adminSet.has(id) || adminReviewers.length >= maxA) return;
            adminSet.add(id);
            adminReviewers.push(id);
          });
          const selfSet = new Set();
          const selfReviewers = [];
          (Array.isArray(a.selfReviewers) ? a.selfReviewers : []).forEach(id => {
            if (!id || id === rid || adminSet.has(id) || selfSet.has(id) || selfReviewers.length >= maxS) return;
            selfSet.add(id);
            selfReviewers.push(id);
          });
          assignments[rid] = {
            adminReviewers,
            selfReviewers,
            _adminUpdatedAt: +a._adminUpdatedAt || 0,
            _selfUpdatedAt: +a._selfUpdatedAt || 0
          };
        });
      }
      const responses = {};
      if (p.responses && typeof p.responses === 'object') {
        Object.keys(p.responses).forEach(rk => {
          const r = p.responses[rk];
          if (!r || typeof r !== 'object') return;
          const sc = clamp(Math.round(+r.score || 0), 1, 5);
          if (!isNum(r.score) || +r.score < 1 || +r.score > 5) return;
          responses[rk] = {
            revieweeId: String(r.revieweeId || ''),
            reviewerId: String(r.reviewerId || ''),
            score: sc,
            strengths: String(r.strengths || ''),
            improvements: String(r.improvements || ''),
            updatedAt: r.updatedAt || '',
            _updatedAt: +r._updatedAt || (r.updatedAt ? Date.parse(r.updatedAt) || 0 : 0)
          };
        });
      }
      out[pk] = {
        locked: Boolean(p.locked),
        _lockedUpdatedAt: +p._lockedUpdatedAt || 0,
        assignments,
        responses
      };
    });
    return out;
  }

  function normalize(d) {
    const isLegacy12 = (d.version || 5) < 6;
    d.version = 6;
    d.reviews = d.reviews || {};
    d.reviews360 = normReviews360(d.reviews360);
    d.deleted = {
      kpis: { ...(d.deleted?.kpis || {}) },
      depts: { ...(d.deleted?.depts || {}) },
      emps: { ...(d.deleted?.emps || {}) },
      users: { ...(d.deleted?.users || {}) }
    };

    if (isLegacy12) {
      d.currentMonth = 0;
      d.selectedMonths = [0];
    } else {
      d.currentMonth = isNum(d.currentMonth) ? clamp(+d.currentMonth, 0, MONTHS.length - 1) : 0;
      if (!Array.isArray(d.selectedMonths) || !d.selectedMonths.length) {
        d.selectedMonths = [d.currentMonth];
      } else {
        d.selectedMonths = d.selectedMonths
          .filter(isNum)
          .map(Number)
          .filter(m => m >= 0 && m < MONTHS.length)
          .sort((a, b) => a - b);
        if (!d.selectedMonths.length) d.selectedMonths = [d.currentMonth];
      }
    }

    d.users = d.users || [];
    const existingAdmin = d.users.find(u => u.id === 'u_admin' || (u.email && u.email.toLowerCase() === 'director.iid@gmo.vn'));
    const hasDucTam = d.users.some(u => u.email && u.email.toLowerCase() === 'ductam@runsystem.net');
    if (existingAdmin && !hasDucTam) {
      existingAdmin.id = 'u_admin';
      existingAdmin.email = 'ductam@runsystem.net';
      existingAdmin.password = 'Tenten2026@1';
      existingAdmin.role = 'admin';
    } else if (!hasDucTam) {
      d.users.unshift({
        id: 'u_admin',
        name: 'Giám đốc Khối IID',
        email: 'ductam@runsystem.net',
        password: 'Tenten2026@1',
        role: 'admin',
        title: 'Giám đốc Khối IID',
        deptId: null,
        empId: null
      });
    }
    d.users.forEach(u => {
      u.email = String(u.email || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').trim();
      u.name = String(u.name || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
      u.password = String(u.password || '').replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim();
      if (u.email.toLowerCase() === 'ductam@runsystem.net') {
        u.role = 'admin';
        if (!u.password || u.password === 'password123') u.password = 'Tenten2026@1';
      } else {
        u.password = u.password || 'password123';
      }
    });
    d.currentUserId = d.currentUserId || (d.users[0]?.id || 'u_admin');
    d.iid.forEach(k => normKpi(k, isLegacy12));
    d.depts.forEach(x => {
      x.iidLinks = x.iidLinks || [];
      x.kpis = (x.kpis || []).map(k => normKpi(k, isLegacy12));
    });
    d.emps.forEach(x => {
      x.iidLinks = x.iidLinks || [];
      x.deptLinks = x.deptLinks || [];
      x.kpis = (x.kpis || []).map(k => normKpi(k, isLegacy12));
    });
    // Đồng bộ liên kết giữa danh sách Tài khoản (d.users) và Hồ sơ nhân sự (d.emps)
    const validDeptIds = new Set(d.depts.map(x => x.id));
    d.users.forEach(u => {
      let e = u.empId ? d.emps.find(x => x.id === u.empId) : null;
      if (!e && u.name) {
        e = d.emps.find(x => !d.users.some(o => o !== u && o.empId === x.id) && String(x.name || '').toLowerCase() === u.name.toLowerCase()) || null;
      }
      const mSet = new Set();
      if (Array.isArray(u.managedDeptIds)) {
        u.managedDeptIds.forEach(id => { if (validDeptIds.has(id)) mSet.add(id); });
      } else if (e && Array.isArray(e.managedDeptIds)) {
        e.managedDeptIds.forEach(id => { if (validDeptIds.has(id)) mSet.add(id); });
      } else if (u.deptId && validDeptIds.has(u.deptId)) {
        mSet.add(u.deptId);
      }
      if (u.role !== 'admin') {
        if (mSet.size === 0 && u.deptId && validDeptIds.has(u.deptId)) {
          mSet.add(u.deptId);
        }
        if (u.deptId && !mSet.has(u.deptId) && mSet.size > 0) {
          u.deptId = [...mSet][0];
        } else if (!u.deptId && mSet.size > 0) {
          u.deptId = [...mSet][0];
        }
      }
      if (e) {
        u.empId = e.id;
        if (u.deptId) e.deptId = u.deptId;
        else if (u.deptId === undefined && e.deptId && u.role !== 'admin') {
          u.deptId = e.deptId;
          if (validDeptIds.has(e.deptId)) mSet.add(e.deptId);
        }
        // Đồng bộ triệt để vai trò, họ tên, chức danh từ tài khoản phân quyền sang hồ sơ nhân sự
        if (u.role && u.role !== 'admin') e.role = u.role;
        if (u.name) e.name = u.name;
        if (u.title) e.title = u.title;
      }
      // Nếu tài khoản đang được gán là managerId của bộ phận nào mà chưa có managedDeptIds tường minh thì tự bổ sung
      if (!Array.isArray(u.managedDeptIds) && (u.role === 'manager' || u.role === 'leader')) {
        d.depts.forEach(dep => {
          if (dep.managerId === u.id && validDeptIds.has(dep.id)) mSet.add(dep.id);
        });
      }
      u.managedDeptIds = [...mSet];
      if (e) e.managedDeptIds = [...mSet];
    });
    return d;
  }

  function isImpersonating() {
    return false;
  }

  function loadUiPrefs() {
    try {
      const raw = localStorage.getItem(UI_PREFS_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      if (!p || typeof p !== 'object') return null;
      const months = Array.isArray(p.selectedMonths)
        ? p.selectedMonths.filter(isNum).map(Number).filter(m => m >= 0 && m < MONTHS.length).sort((a, b) => a - b)
        : [];
      const cur = isNum(p.currentMonth) ? clamp(+p.currentMonth, 0, MONTHS.length - 1) : (months.length ? Math.max(...months) : null);
      return {
        currentMonth: cur,
        selectedMonths: months.length ? months : (cur !== null ? [cur] : null)
      };
    } catch (_) {
      return null;
    }
  }

  function applyUiPrefs(d) {
    const prefs = loadUiPrefs();
    if (!prefs || !d) return d;
    if (Array.isArray(prefs.selectedMonths) && prefs.selectedMonths.length) {
      d.selectedMonths = prefs.selectedMonths.slice();
    }
    if (isNum(prefs.currentMonth)) {
      d.currentMonth = clamp(+prefs.currentMonth, 0, MONTHS.length - 1);
    }
    return d;
  }

  function saveUiPrefs() {
    try {
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify({
        currentMonth: S.currentMonth,
        selectedMonths: S.selectedMonths
      }));
    } catch (_) {}
    try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
    updateBadge();
    updateUserWidget();
  }

  function isDirty() {
    try { return localStorage.getItem(DIRTY_KEY) === '1'; } catch (_) { return false; }
  }

  function setDirty(flag) {
    SYNC.dirty = Boolean(flag);
    try {
      if (flag) localStorage.setItem(DIRTY_KEY, '1');
      else localStorage.removeItem(DIRTY_KEY);
    } catch (_) {}
  }

  function nextTs() {
    const ts = Math.max(Date.now(), (+S?.updatedAt || 0) + 1);
    if (S) S.updatedAt = ts;
    return ts;
  }

  function markDeleted(bucket, id, ts = nextTs()) {
    if (!id) return;
    if (!S.deleted) S.deleted = { kpis: {}, depts: {}, emps: {}, users: {} };
    if (!S.deleted[bucket]) S.deleted[bucket] = {};
    S.deleted[bucket][id] = ts;
  }

  function load() {
    try {
      ['kpi2027_iid_v4', 'kpi2027_iid_v3', 'kpi2027_iid_v2', 'kpi2027_iid_v1', 'kpi2027_admin_origin', 'kpi2027_admin_impersonating'].forEach(k => {
        try { localStorage.removeItem(k); } catch (_) {}
      });
      const raw = localStorage.getItem(STORE);
      if (raw) {
        const d = JSON.parse(raw);
        if (valid(d)) return applyUiPrefs(normalize(d));
      }
    } catch (e) { /* ignore */ }
    return applyUiPrefs(normalize(typeof buildCleanData === 'function' ? buildCleanData() : buildSampleData()));
  }

  /* ---------- Hợp nhất dữ liệu đa người dùng (Per-entity Merge + Tombstone) ----------
     Tránh tình trạng người dùng A (Admin/Leader) lưu dữ liệu cũ đè mất KPI mà Leader B vừa cập nhật cho Staff. */
  function mergeDeletedMaps(rd, ld) {
    const out = { kpis: {}, depts: {}, emps: {}, users: {} };
    ['kpis', 'depts', 'emps', 'users'].forEach(bucket => {
      const a = rd?.[bucket] || {};
      const b = ld?.[bucket] || {};
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      keys.forEach(k => {
        const ts = Math.max(+a[k] || 0, +b[k] || 0);
        if (ts > 0) out[bucket][k] = ts;
      });
    });
    return out;
  }

  function mergeKpiList(rList, lList, deletedKpis, preferLocalOnTie) {
    const rMap = new Map((rList || []).map(k => [k.id, k]));
    const lMap = new Map((lList || []).map(k => [k.id, k]));
    const order = [];
    const seen = new Set();
    (rList || []).forEach(k => { if (!seen.has(k.id)) { seen.add(k.id); order.push(k.id); } });
    (lList || []).forEach(k => { if (!seen.has(k.id)) { seen.add(k.id); order.push(k.id); } });

    const out = [];
    order.forEach(id => {
      const rk = rMap.get(id);
      const lk = lMap.get(id);
      const delTs = +(deletedKpis?.[id]) || 0;
      const rTs = +(rk?._updatedAt) || 0;
      const lTs = +(lk?._updatedAt) || 0;
      if (rk && !lk) {
        if (delTs > 0 && delTs >= rTs) return;
        out.push(rk);
      } else if (lk && !rk) {
        if (delTs > 0 && delTs >= lTs) return;
        out.push(lk);
      } else if (rk && lk) {
        if (delTs > 0 && delTs >= Math.max(rTs, lTs)) return;
        if (lTs > rTs) out.push(lk);
        else if (rTs > lTs) out.push(rk);
        else out.push(preferLocalOnTie ? lk : rk);
      }
    });
    return out;
  }

  function mergeStates(remoteRaw, localRaw, preferLocalOverride = null) {
    const r = normalize(JSON.parse(JSON.stringify(remoteRaw)));
    const l = normalize(JSON.parse(JSON.stringify(localRaw)));
    const preferLocalOnTie = preferLocalOverride === null
      ? ((+l.updatedAt || 0) >= (+r.updatedAt || 0))
      : Boolean(preferLocalOverride);
    const deleted = mergeDeletedMaps(r.deleted, l.deleted);

    const iid = mergeKpiList(r.iid, l.iid, deleted.kpis, preferLocalOnTie);

    // Merge Departments
    const rDeptMap = new Map(r.depts.map(d => [d.id, d]));
    const lDeptMap = new Map(l.depts.map(d => [d.id, d]));
    const deptIds = [];
    const seenD = new Set();
    r.depts.forEach(d => { if (!seenD.has(d.id)) { seenD.add(d.id); deptIds.push(d.id); } });
    l.depts.forEach(d => { if (!seenD.has(d.id)) { seenD.add(d.id); deptIds.push(d.id); } });
    const depts = [];
    deptIds.forEach(id => {
      const rd = rDeptMap.get(id);
      const ld = lDeptMap.get(id);
      const delTs = +(deleted.depts?.[id]) || 0;
      const rTs = +(rd?._updatedAt) || 0;
      const lTs = +(ld?._updatedAt) || 0;
      if (rd && !ld) {
        if (delTs > 0 && delTs >= rTs) return;
        depts.push(rd);
      } else if (ld && !rd) {
        if (delTs > 0 && delTs >= lTs) return;
        depts.push(ld);
      } else if (rd && ld) {
        if (delTs > 0 && delTs >= Math.max(rTs, lTs)) return;
        const base = lTs > rTs ? ld : (rTs > lTs ? rd : (preferLocalOnTie ? ld : rd));
        const rLinkTs = +(rd._iidLinksUpdatedAt ?? rd._updatedAt) || 0;
        const lLinkTs = +(ld._iidLinksUpdatedAt ?? ld._updatedAt) || 0;
        const iidLinks = lLinkTs > rLinkTs ? ld.iidLinks : (rLinkTs > lLinkTs ? rd.iidLinks : (preferLocalOnTie ? ld.iidLinks : rd.iidLinks));
        depts.push({
          ...base,
          iidLinks,
          _iidLinksUpdatedAt: Math.max(rLinkTs, lLinkTs),
          _updatedAt: Math.max(rTs, lTs),
          kpis: mergeKpiList(rd.kpis, ld.kpis, deleted.kpis, preferLocalOnTie)
        });
      }
    });

    // Merge Employees
    const rEmpMap = new Map(r.emps.map(e => [e.id, e]));
    const lEmpMap = new Map(l.emps.map(e => [e.id, e]));
    const empIds = [];
    const seenE = new Set();
    r.emps.forEach(e => { if (!seenE.has(e.id)) { seenE.add(e.id); empIds.push(e.id); } });
    l.emps.forEach(e => { if (!seenE.has(e.id)) { seenE.add(e.id); empIds.push(e.id); } });
    const emps = [];
    empIds.forEach(id => {
      const re = rEmpMap.get(id);
      const le = lEmpMap.get(id);
      const delTs = +(deleted.emps?.[id]) || 0;
      const rTs = +(re?._updatedAt) || 0;
      const lTs = +(le?._updatedAt) || 0;
      if (re && !le) {
        if (delTs > 0 && delTs >= rTs) return;
        emps.push(re);
      } else if (le && !re) {
        if (delTs > 0 && delTs >= lTs) return;
        emps.push(le);
      } else if (re && le) {
        if (delTs > 0 && delTs >= Math.max(rTs, lTs)) return;
        const base = lTs > rTs ? le : (rTs > lTs ? re : (preferLocalOnTie ? le : re));
        const rIidTs = +(re._iidLinksUpdatedAt ?? re._updatedAt) || 0;
        const lIidTs = +(le._iidLinksUpdatedAt ?? le._updatedAt) || 0;
        const iidLinks = lIidTs > rIidTs ? le.iidLinks : (rIidTs > lIidTs ? re.iidLinks : (preferLocalOnTie ? le.iidLinks : re.iidLinks));
        const rDeptTs = +(re._deptLinksUpdatedAt ?? re._updatedAt) || 0;
        const lDeptTs = +(le._deptLinksUpdatedAt ?? le._updatedAt) || 0;
        const deptLinks = lDeptTs > rDeptTs ? le.deptLinks : (rDeptTs > lDeptTs ? re.deptLinks : (preferLocalOnTie ? le.deptLinks : re.deptLinks));
        emps.push({
          ...base,
          iidLinks,
          deptLinks,
          _iidLinksUpdatedAt: Math.max(rIidTs, lIidTs),
          _deptLinksUpdatedAt: Math.max(rDeptTs, lDeptTs),
          _updatedAt: Math.max(rTs, lTs),
          kpis: mergeKpiList(re.kpis, le.kpis, deleted.kpis, preferLocalOnTie)
        });
      }
    });

    // Merge Users
    const rUserMap = new Map(r.users.map(u => [u.id, u]));
    const lUserMap = new Map(l.users.map(u => [u.id, u]));
    const userIds = [];
    const seenU = new Set();
    r.users.forEach(u => { if (!seenU.has(u.id)) { seenU.add(u.id); userIds.push(u.id); } });
    l.users.forEach(u => { if (!seenU.has(u.id)) { seenU.add(u.id); userIds.push(u.id); } });
    const users = [];
    userIds.forEach(id => {
      const ru = rUserMap.get(id);
      const lu = lUserMap.get(id);
      const delTs = +(deleted.users?.[id]) || 0;
      const rTs = +(ru?._updatedAt) || 0;
      const lTs = +(lu?._updatedAt) || 0;
      if (ru && !lu) {
        if (delTs > 0 && delTs >= rTs) return;
        users.push(ru);
      } else if (lu && !ru) {
        if (delTs > 0 && delTs >= lTs) return;
        users.push(lu);
      } else if (ru && lu) {
        if (delTs > 0 && delTs >= Math.max(rTs, lTs)) return;
        users.push(lTs > rTs ? lu : (rTs > lTs ? ru : (preferLocalOnTie ? lu : ru)));
      }
    });

    // Merge Reviews
    const reviews = {};
    const revKeys = new Set([...Object.keys(r.reviews || {}), ...Object.keys(l.reviews || {})]);
    revKeys.forEach(k => {
      const rr = r.reviews?.[k];
      const lr = l.reviews?.[k];
      if (rr && !lr) reviews[k] = rr;
      else if (lr && !rr) reviews[k] = lr;
      else if (rr && lr) {
        const rTs = +(rr._updatedAt) || (rr.updatedAt ? Date.parse(rr.updatedAt) || 0 : 0);
        const lTs = +(lr._updatedAt) || (lr.updatedAt ? Date.parse(lr.updatedAt) || 0 : 0);
        reviews[k] = lTs > rTs ? lr : (rTs > lTs ? rr : (preferLocalOnTie ? lr : rr));
      }
    });

    // Merge Reviews 360 (granular: per period lock, per reviewee admin/self lists, per response)
    const reviews360 = {};
    const r360Keys = new Set([...Object.keys(r.reviews360 || {}), ...Object.keys(l.reviews360 || {})]);
    r360Keys.forEach(pk => {
      const rp = r.reviews360?.[pk] || { locked: false, _lockedUpdatedAt: 0, assignments: {}, responses: {} };
      const lp = l.reviews360?.[pk] || { locked: false, _lockedUpdatedAt: 0, assignments: {}, responses: {} };
      const rLockTs = +rp._lockedUpdatedAt || 0;
      const lLockTs = +lp._lockedUpdatedAt || 0;
      const locked = lLockTs > rLockTs ? lp.locked : (rLockTs > lLockTs ? rp.locked : (preferLocalOnTie ? lp.locked : rp.locked));

      const assignments = {};
      const aKeys = new Set([...Object.keys(rp.assignments || {}), ...Object.keys(lp.assignments || {})]);
      aKeys.forEach(rid => {
        const ra = rp.assignments?.[rid];
        const la = lp.assignments?.[rid];
        if (ra && !la) assignments[rid] = ra;
        else if (la && !ra) assignments[rid] = la;
        else if (ra && la) {
          const rATs = +ra._adminUpdatedAt || 0;
          const lATs = +la._adminUpdatedAt || 0;
          const adminReviewers = lATs > rATs ? la.adminReviewers : (rATs > lATs ? ra.adminReviewers : (preferLocalOnTie ? la.adminReviewers : ra.adminReviewers));
          const rSTs = +ra._selfUpdatedAt || 0;
          const lSTs = +la._selfUpdatedAt || 0;
          const selfReviewers = lSTs > rSTs ? la.selfReviewers : (rSTs > lSTs ? ra.selfReviewers : (preferLocalOnTie ? la.selfReviewers : ra.selfReviewers));
          assignments[rid] = {
            adminReviewers: [...adminReviewers],
            selfReviewers: [...selfReviewers],
            _adminUpdatedAt: Math.max(rATs, lATs),
            _selfUpdatedAt: Math.max(rSTs, lSTs)
          };
        }
      });

      const responses = {};
      const respKeys = new Set([...Object.keys(rp.responses || {}), ...Object.keys(lp.responses || {})]);
      respKeys.forEach(rk => {
        const rr = rp.responses?.[rk];
        const lr = lp.responses?.[rk];
        if (rr && !lr) responses[rk] = rr;
        else if (lr && !rr) responses[rk] = lr;
        else if (rr && lr) {
          const rTs = +rr._updatedAt || 0;
          const lTs = +lr._updatedAt || 0;
          responses[rk] = lTs > rTs ? lr : (rTs > lTs ? rr : (preferLocalOnTie ? lr : rr));
        }
      });

      reviews360[pk] = {
        locked,
        _lockedUpdatedAt: Math.max(rLockTs, lLockTs),
        assignments,
        responses
      };
    });

    const merged = normalize({
      ...r,
      version: 6,
      iid,
      depts,
      emps,
      users,
      reviews,
      reviews360,
      deleted,
      currentMonth: l.currentMonth,
      selectedMonths: l.selectedMonths,
      currentUserId: l.currentUserId,
      replaceAt: Math.max(+l.replaceAt || 0, +r.replaceAt || 0),
      updatedAt: Math.max(+l.updatedAt || 0, +r.updatedAt || 0)
    });
    return applyUiPrefs(merged);
  }

  /* ---------- Đồng bộ dữ liệu bền vững với Kho lưu trữ bên ngoài (Google Apps Script + Drive / Firebase Realtime DB / PHP) ----------
     - Dành cho Hosting tĩnh (Plesk không bật được PHP): cấu hình trong file js/storage-config.js.
     - Lưu trữ VĨNH VIỄN (KHÔNG hết hạn sau 3 giờ như ntfy.sh), có khóa đồng thời, kiểm soát xung đột (conflict → auto-merge) và sao lưu theo giờ.
     - Không bao giờ ghi đè mù quáng localStorage khi tải về: luôn hợp nhất (merge) trừ khi Admin chủ động Reset/Import. */
  const SYNC = {
    ok: null,
    status: 'idle', // 'idle' | 'syncing' | 'synced' | 'dirty' | 'not_configured' | 'php_disabled' | 'error'
    lastError: '',
    warned: false,
    pushing: null,
    pending: false,
    phpDisabled: false,
    notConfigured: false,
    dirty: isDirty(),
    replacePending: false,
    lastServerUpdatedAt: 0,
    lastFirebaseEtag: '',
    lastSyncAt: 0,
    pushTimer: null,
    retryTimer: null,
    lastFocusSyncAt: 0
  };

  function getLocalStorageOverride() {
    try {
      const raw = localStorage.getItem(STORAGE_OVERRIDE_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      return (p && typeof p === 'object') ? p : null;
    } catch (_) {
      return null;
    }
  }

  function setLocalStorageOverride(cfg) {
    try {
      if (!cfg) localStorage.removeItem(STORAGE_OVERRIDE_KEY);
      else localStorage.setItem(STORAGE_OVERRIDE_KEY, JSON.stringify(cfg));
    } catch (_) {}
  }

  function getStorageConfig() {
    const fileCfg = (typeof window !== 'undefined' && window.KPI_STORAGE_CONFIG && typeof window.KPI_STORAGE_CONFIG === 'object')
      ? window.KPI_STORAGE_CONFIG
      : {};
    const fileMode = String(fileCfg.mode || 'gas').trim().toLowerCase();
    const fileGasUrl = String(fileCfg.gasUrl || '').trim();
    const fileFbUrl = String(fileCfg.firebaseUrl || '').trim().replace(/\/+$/, '');

    // Nếu file js/storage-config.js đã điền URL chính thức thì luôn ưu tiên file config chung cho toàn khối
    if (fileMode === 'gas' && fileGasUrl) {
      return { mode: 'gas', gasUrl: fileGasUrl, gasSecret: String(fileCfg.gasSecret || '').trim(), firebaseUrl: '', firebaseAuth: '', fromOverride: false };
    }
    if (fileMode === 'firebase' && fileFbUrl) {
      return { mode: 'firebase', gasUrl: '', gasSecret: '', firebaseUrl: fileFbUrl, firebaseAuth: String(fileCfg.firebaseAuth || '').trim(), fromOverride: false };
    }
    if (fileMode === 'php') {
      return { mode: 'php', gasUrl: '', gasSecret: '', firebaseUrl: '', firebaseAuth: '', fromOverride: false };
    }

    // Cho phép Admin cấu hình test tạm trên máy này trước khi dán vào js/storage-config.js
    const ov = getLocalStorageOverride();
    if (ov) {
      const ovMode = String(ov.mode || 'gas').trim().toLowerCase();
      const ovGas = String(ov.gasUrl || '').trim();
      const ovFb = String(ov.firebaseUrl || '').trim().replace(/\/+$/, '');
      if (ovMode === 'gas' && ovGas) {
        return { mode: 'gas', gasUrl: ovGas, gasSecret: String(ov.gasSecret || '').trim(), firebaseUrl: '', firebaseAuth: '', fromOverride: true };
      }
      if (ovMode === 'firebase' && ovFb) {
        return { mode: 'firebase', gasUrl: '', gasSecret: '', firebaseUrl: ovFb, firebaseAuth: String(ov.firebaseAuth || '').trim(), fromOverride: true };
      }
    }

    return { mode: fileMode || 'gas', gasUrl: fileGasUrl, gasSecret: String(fileCfg.gasSecret || '').trim(), firebaseUrl: fileFbUrl, firebaseAuth: String(fileCfg.firebaseAuth || '').trim(), fromOverride: false };
  }

  function storageLabel(cfg = getStorageConfig()) {
    if (cfg.mode === 'gas') return 'Google Cloud';
    if (cfg.mode === 'firebase') return 'Firebase DB';
    return 'Server PHP';
  }

  function isStorageConfigured(cfg = getStorageConfig()) {
    if (cfg.mode === 'gas') return /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec(\?.*)?$/i.test(cfg.gasUrl) || /^https?:\/\/.+/.test(cfg.gasUrl);
    if (cfg.mode === 'firebase') return /^https?:\/\/.+/.test(cfg.firebaseUrl);
    if (cfg.mode === 'php') return true;
    return false;
  }

  function apiUrl(qs = '') {
    return 'api.php' + (qs ? '?' + qs : '');
  }

  function buildGasUrl(cfg, params = {}) {
    const base = cfg.gasUrl;
    const sep = base.includes('?') ? '&' : '?';
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    });
    if (cfg.gasSecret) qs.set('secret', cfg.gasSecret);
    return base + sep + qs.toString();
  }

  function buildFirebaseUrl(cfg, path) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    const qs = new URLSearchParams();
    if (cfg.firebaseAuth) qs.set('auth', cfg.firebaseAuth);
    qs.set('_t', String(Date.now()));
    return `${cfg.firebaseUrl}/${cleanPath}.json?${qs.toString()}`;
  }

  function saveLocalBackupSnapshot(stateObj) {
    if (!stateObj || !valid(stateObj)) return;
    try {
      localStorage.setItem(STORE_BACKUP, JSON.stringify({
        savedAt: Date.now(),
        state: stateObj
      }));
    } catch (_) {}
  }

  function hasRealLocalData(d = S) {
    if (!d || !valid(d)) return false;
    // buildCleanData() khởi tạo rỗng không có updatedAt (0) và chỉ có 1 tài khoản admin;
    // dữ liệu thật (đã lưu cục bộ hoặc đã đồng bộ trước đó) luôn có updatedAt > 0 hoặc nhiều hơn 1 tài khoản.
    return (+d.updatedAt > 0) || ((d.users || []).length > 1);
  }

  function canonicalDataSignature(d) {
    if (!d || !valid(d)) return '';
    try {
      return JSON.stringify({
        iid: d.iid || [],
        depts: d.depts || [],
        emps: d.emps || [],
        users: d.users || [],
        reviews: d.reviews || {},
        reviews360: d.reviews360 || {},
        deleted: d.deleted || {}
      }, (k, v) => (k && k.charCodeAt(0) === 95 && !v ? undefined : v));
    } catch (_) {
      return '';
    }
  }

  function formatSyncTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function updateSyncIndicator() {
    const btn = $('#btn-sync-status');
    if (!btn) return;
    const cfg = getStorageConfig();
    const labelName = storageLabel(cfg);
    btn.classList.remove('is-synced', 'is-syncing', 'is-dirty', 'is-error');
    const dot = btn.querySelector('.sync-dot');
    const lbl = btn.querySelector('.sync-label');
    if (SYNC.pushing || SYNC.status === 'syncing') {
      btn.classList.add('is-syncing');
      if (lbl) lbl.textContent = 'Đang đồng bộ...';
      btn.title = `Đang đồng bộ dữ liệu với ${labelName}...`;
    } else if (SYNC.notConfigured || SYNC.status === 'not_configured' || !isStorageConfigured(cfg)) {
      btn.classList.add('is-error');
      if (lbl) lbl.textContent = 'Chưa cấu hình Cloud!';
      btn.title = 'Chưa gắn URL lưu trữ bên ngoài (Google Apps Script hoặc Firebase). Bấm để xem hướng dẫn cài đặt 2 phút!';
    } else if (SYNC.phpDisabled || SYNC.status === 'php_disabled') {
      btn.classList.add('is-error');
      if (lbl) lbl.textContent = 'Chưa bật PHP!';
      btn.title = 'Hosting chưa bật PHP. Hãy chuyển sang lưu trữ bên ngoài (Google Apps Script / Firebase) trong js/storage-config.js!';
    } else if (SYNC.status === 'error' || (SYNC.ok === false && SYNC.lastError)) {
      btn.classList.add('is-error');
      if (lbl) lbl.textContent = 'Lỗi đồng bộ';
      btn.title = `Lỗi đồng bộ ${labelName}: ${SYNC.lastError}. Bấm để kiểm tra & thử lại.`;
    } else if (isDirty() || SYNC.status === 'dirty') {
      btn.classList.add('is-dirty');
      if (lbl) lbl.textContent = 'Chưa đồng bộ';
      btn.title = `Có thay đổi trên máy chưa đẩy lên ${labelName}. Bấm để đồng bộ ngay.`;
    } else if (SYNC.ok === true || SYNC.status === 'synced') {
      btn.classList.add('is-synced');
      if (lbl) lbl.textContent = `Đã lưu ${labelName}`;
      btn.title = `Dữ liệu đã lưu vĩnh viễn trên ${labelName}${SYNC.lastSyncAt ? ' lúc ' + formatSyncTime(SYNC.lastSyncAt) : ''}. Bấm để đồng bộ hoặc xem thông tin.`;
    } else {
      if (lbl) lbl.textContent = `Kiểm tra ${labelName}`;
      btn.title = `Bấm để kiểm tra kết nối ${labelName}`;
    }
    if (dot) dot.setAttribute('aria-hidden', 'true');
  }

  async function checkServerHealth(customCfg = null) {
    const cfg = customCfg || getStorageConfig();
    if (!isStorageConfigured(cfg)) {
      return { ok: false, notConfigured: true, mode: cfg.mode, error: 'Chưa điền URL kho lưu trữ bên ngoài trong js/storage-config.js' };
    }
    try {
      if (cfg.mode === 'gas') {
        const res = await fetchWithTimeout(buildGasUrl(cfg, { action: 'health', _t: Date.now() }), { method: 'GET', redirect: 'follow' }, 12000);
        const data = await readJsonResponse(res, 'gas');
        if (res.ok && data?.ok) return { ok: true, mode: 'gas', ...data };
        return { ok: false, mode: 'gas', error: data?.error || `HTTP ${res.status}` };
      }
      if (cfg.mode === 'firebase') {
        const res = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_meta'), { method: 'GET', cache: 'no-store' }, 10000);
        const data = await readJsonResponse(res, 'firebase');
        if (res.ok) {
          return {
            ok: true,
            mode: 'firebase',
            storage: 'firebase',
            writable: true,
            hasData: Boolean(data && data.updatedAt),
            updatedAt: +(data?.updatedAt) || 0,
            bytes: +(data?.bytes) || 0
          };
        }
        return { ok: false, mode: 'firebase', error: data?.error || `HTTP ${res.status}` };
      }
      const res = await fetchWithTimeout(apiUrl('health=1&_t=' + Date.now()), { cache: 'no-store' }, 8000);
      const data = await readJsonResponse(res, 'php');
      if (res.ok && data?.ok) {
        SYNC.phpDisabled = false;
        return { ok: true, mode: 'php', ...data };
      }
      return { ok: false, mode: 'php', error: data?.error || `HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, mode: cfg.mode, phpDisabled: e.message === 'PHP_DISABLED', error: formatSyncErrorMessage(e, cfg) };
    }
  }

  async function openSyncStatusModal() {
    const cfg = getStorageConfig();
    const health = await checkServerHealth(cfg);
    const labelName = storageLabel(cfg);

    let statusBanner = '';
    if (health.ok && health.writable !== false) {
      const extraInfo = cfg.mode === 'gas'
        ? `Thư mục Google Drive: <code>${esc(health.folder || 'KPI_2027_IID_Storage')}</code> · Dung lượng: <b>${fmt(Math.round((health.bytes || 0) / 1024), 1)} KB</b> · Đang có <b>${health.backups || 0}</b> bản sao lưu tự động.`
        : (cfg.mode === 'firebase'
          ? `Firebase Realtime Database · Dung lượng: <b>${fmt(Math.round((health.bytes || 0) / 1024), 1)} KB</b> · Lưu trữ vĩnh viễn theo thời gian thực.`
          : `PHP ${esc(health.php || '')} · <code>data/kpi_store.json</code> (${fmt(Math.round((health.bytes || 0) / 1024), 1)} KB) · <b>${health.backups || 0}</b> bản backup.`);
      const ovWarn = cfg.fromOverride
        ? `<div class="small" style="margin-top:6px;color:var(--yellow-text)">⚠️ URL này mới đang lưu tạm trên trình duyệt này. Hãy dán URL vào file <code>js/storage-config.js</code> và đẩy lên Plesk để toàn bộ các bộ phận cùng đồng bộ!</div>`
        : '';
      statusBanner = `<div class="sync-diag-box ok"><b>✅ Kết nối ${esc(labelName)} đang hoạt động ổn định</b><div class="small" style="margin-top:4px">${extraInfo}</div>${ovWarn}</div>`;
    } else if (health.notConfigured) {
      statusBanner = `<div class="sync-diag-box err">
        <b>🔴 Chưa cấu hình Kho lưu trữ bên ngoài (Plesk không bật PHP)</b>
        <div class="small" style="margin-top:6px;line-height:1.6">
          Dữ liệu KPI hiện <b>chỉ lưu tạm trên máy tính này</b>. Để lưu vĩnh viễn cho toàn khối (miễn phí 100%, mất 2 phút):<br>
          <b>Cách 1 — Google Apps Script + Google Drive (Khuyên dùng):</b><br>
          1. Mở <b>script.google.com</b> → tạo dự án mới → dán toàn bộ code trong file <code>google-apps-script/Code.gs</code>.<br>
          2. Bấm <b>Deploy → New deployment → Web app</b> (Execute as: <i>Me</i> · Who has access: <i>Anyone</i>) → copy <b>Web app URL</b>.<br>
          3. Dán URL đó vào trường <code>gasUrl</code> trong file <code>js/storage-config.js</code> và đẩy lên Plesk (hoặc test thử ngay ở ô bên dưới).<br>
          <b>Cách 2 — Firebase Realtime Database:</b> tạo DB miễn phí tại <b>console.firebase.google.com</b>, đổi <code>mode: 'firebase'</code> và dán URL vào <code>firebaseUrl</code> trong <code>js/storage-config.js</code>.
        </div>
      </div>`;
    } else {
      statusBanner = `<div class="sync-diag-box err">
        <b>🔴 Chưa kết nối được ${esc(labelName)}</b>
        <div class="small" style="margin-top:6px;line-height:1.6">Chi tiết: <b>${esc(health.error || 'Không rõ nguyên nhân')}</b><br>Kiểm tra lại URL trong <code>js/storage-config.js</code> (với Google Apps Script, đảm bảo quyền truy cập Web App là <b>Anyone</b>).</div>
      </div>`;
    }

    const lastSyncTxt = SYNC.lastSyncAt ? formatSyncTime(SYNC.lastSyncAt) : 'Chưa đồng bộ trong phiên này';
    const localUpdatedTxt = S.updatedAt ? new Date(S.updatedAt).toLocaleString('vi-VN') : 'Chưa có';
    const pendingTxt = isDirty() ? '<b style="color:var(--orange)">Có thay đổi chưa đẩy lên Cloud</b>' : '<b style="color:var(--green)">Tất cả thay đổi đã lưu xong</b>';
    const showQuickConnect = isAdm() || health.notConfigured || cfg.fromOverride;

    openModal('☁ Trạng thái lưu trữ & Đồng bộ Cloud', `
      <div class="field full">${statusBanner}</div>
      <div class="field full">
        <div class="sync-diag-meta">
          <div><span class="muted small">Kho lưu trữ đang dùng:</span> <b>${esc(labelName)}</b> (${esc(cfg.mode.toUpperCase())})</div>
          <div><span class="muted small">Lần đồng bộ gần nhất:</span> <b>${esc(lastSyncTxt)}</b></div>
          <div><span class="muted small">Mốc dữ liệu hiện tại:</span> <b>${esc(localUpdatedTxt)}</b></div>
          <div><span class="muted small">Trạng thái thay đổi cục bộ:</span> ${pendingTxt}</div>
          ${SYNC.lastError ? `<div><span class="muted small">Lỗi gần nhất:</span> <b style="color:var(--red)">${esc(SYNC.lastError)}</b></div>` : ''}
        </div>
      </div>
      ${showQuickConnect ? `
      <div class="field full" style="border:1px solid var(--line);border-radius:10px;padding:12px 14px;background:#f8fafc">
        <b class="small" style="color:var(--navy)">🔧 Kiểm tra nhanh / Gắn URL lưu trữ (Admin)</b>
        <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
          <select id="sync-cfg-mode" style="width:210px">
            <option value="gas" ${cfg.mode === 'gas' ? 'selected' : ''}>Google Apps Script (Drive)</option>
            <option value="firebase" ${cfg.mode === 'firebase' ? 'selected' : ''}>Firebase Realtime DB</option>
          </select>
          <input type="url" id="sync-cfg-url" style="flex:1;min-width:240px" value="${esc(cfg.mode === 'firebase' ? cfg.firebaseUrl : cfg.gasUrl)}" placeholder="Dán URL https://script.google.com/macros/s/.../exec hoặc Firebase URL" />
          <button type="button" class="btn sm" id="btn-modal-test-save-url">🔌 Kết nối & Test</button>
        </div>
        <div id="sync-cfg-feedback" class="small muted" style="margin-top:6px">Sau khi test OK, hãy dán cùng URL này vào <code>js/storage-config.js</code> để áp dụng cho toàn bộ 61 tài khoản.</div>
      </div>` : ''}
      <div class="field full">
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <button type="button" class="btn sm" id="btn-modal-sync-now">🔄 Đồng bộ ngay</button>
          <button type="button" class="btn sm ghost" id="btn-modal-export-backup">⇩ Xuất JSON sao lưu ngay</button>
        </div>
      </div>
    `, () => true, f => {
      const submitBtn = f.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.textContent = 'Đóng';
      $('#btn-modal-sync-now', f)?.addEventListener('click', async () => {
        SYNC.phpDisabled = false;
        SYNC.notConfigured = false;
        SYNC.warned = false;
        closeModal();
        toast(`🔄 Đang đồng bộ với ${storageLabel()}...`);
        const ok = isDirty() ? (await pushServer())?.ok : await syncFromServer({ force: true });
        if (ok) toast(`✅ Đã đồng bộ thành công với ${storageLabel()}!`);
        else toast(`⚠️ Đồng bộ thất bại: ${SYNC.lastError || 'Không kết nối được kho lưu trữ'}`, true);
      });
      $('#btn-modal-export-backup', f)?.addEventListener('click', () => exportJSON());
      $('#btn-modal-test-save-url', f)?.addEventListener('click', async () => {
        const modeVal = $('#sync-cfg-mode', f)?.value || 'gas';
        const urlVal = String($('#sync-cfg-url', f)?.value || '').trim().replace(/\/+$/, '');
        const fb = $('#sync-cfg-feedback', f);
        if (!/^https?:\/\/.+/.test(urlVal)) {
          if (fb) fb.innerHTML = '<span style="color:var(--red)">⚠️ Vui lòng nhập URL hợp lệ bắt đầu bằng https://</span>';
          return;
        }
        if (fb) fb.innerHTML = '⏳ Đang kiểm tra kết nối...';
        const testCfg = modeVal === 'firebase'
          ? { mode: 'firebase', gasUrl: '', gasSecret: '', firebaseUrl: urlVal, firebaseAuth: '' }
          : { mode: 'gas', gasUrl: urlVal, gasSecret: cfg.gasSecret || '', firebaseUrl: '', firebaseAuth: '' };
        const res = await checkServerHealth(testCfg);
        if (res.ok) {
          setLocalStorageOverride(testCfg);
          SYNC.notConfigured = false;
          SYNC.phpDisabled = false;
          SYNC.warned = false;
          if (fb) fb.innerHTML = `<span style="color:var(--green)">✅ Kết nối thành công! Đã lưu tạm trên máy này — hãy dán URL vào <code>js/storage-config.js</code> để cả khối cùng dùng.</span>`;
          updateSyncIndicator();
          if (isLoggedIn) {
            if (isDirty()) pushServer();
            else syncFromServer({ force: true });
          }
        } else {
          if (fb) fb.innerHTML = `<span style="color:var(--red)">❌ Không kết nối được: ${esc(res.error || 'Lỗi không xác định')}</span>`;
        }
      });
    });
  }

  async function fetchWithTimeout(url, opts = {}, timeoutMs = 15000) {
    if (typeof AbortController === 'undefined') return fetch(url, opts);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function scheduleDirtyRetry(delayMs = 15000) {
    if (SYNC.retryTimer) return;
    const wait = Math.max(5000, delayMs);
    SYNC.retryTimer = setTimeout(() => {
      SYNC.retryTimer = null;
      if (isDirty() && isLoggedIn && !SYNC.pushing && isStorageConfigured()) pushServer();
    }, wait);
  }

  async function readJsonResponse(res, mode = 'php') {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (_) {
      const snippet = text.trim().slice(0, 120);
      if (mode === 'php' && (snippet.startsWith('<?php') || snippet.toLowerCase().startsWith('<!doctype') || snippet.startsWith('<html') || res.status === 404 || res.status === 405)) {
        SYNC.phpDisabled = true;
        throw new Error('PHP_DISABLED');
      }
      if (mode === 'gas' && (snippet.toLowerCase().startsWith('<!doctype') || snippet.startsWith('<html'))) {
        throw new Error('Google Apps Script trả về trang HTML (hãy kiểm tra Deploy Web App với quyền "Who has access: Anyone" và dùng đúng link /exec)');
      }
      throw new Error(`Phản hồi không hợp lệ từ ${mode.toUpperCase()} (HTTP ${res.status}).`);
    }
  }

  function formatSyncErrorMessage(err, cfg = getStorageConfig()) {
    const name = storageLabel(cfg);
    if (!err) return `Không kết nối được ${name}`;
    const msg = typeof err === 'string' ? err : (err.message || '');
    if (msg === 'NOT_CONFIGURED') {
      return 'Chưa cấu hình URL kho lưu trữ bên ngoài trong js/storage-config.js (Google Apps Script hoặc Firebase)!';
    }
    if (msg === 'PHP_DISABLED') {
      return 'Hosting chưa bật PHP. Hãy cấu hình Google Apps Script hoặc Firebase trong js/storage-config.js!';
    }
    if (err.name === 'AbortError') {
      return `Kết nối đến ${name} bị quá thời gian chờ (timeout)`;
    }
    return msg || `Không kết nối được ${name}`;
  }

  function reportSyncError(msg, statusOverride = 'error') {
    SYNC.ok = false;
    SYNC.status = statusOverride;
    SYNC.lastError = msg;
    updateSyncIndicator();
    console.warn('[KPI sync]', msg);
    if (isLoggedIn && !SYNC.warned) {
      SYNC.warned = true;
      toast(`⚠️ Chưa lưu được lên Cloud: ${msg}. Dữ liệu tạm giữ trên trình duyệt — bấm vào nút trạng thái góc trên để kiểm tra.`, true);
    }
  }

  function unwrapFirebaseState(raw) {
    if (!raw) return null;
    if (typeof raw === 'object' && typeof raw.json === 'string') {
      try {
        const parsed = JSON.parse(raw.json);
        if (valid(parsed)) return parsed;
      } catch (_) {}
    }
    if (valid(raw)) return raw;
    return null;
  }

  async function remotePushOnce(cfg, stateObj, baseUpdatedAt, isReplace) {
    if (cfg.mode === 'gas') {
      // Dùng text/plain để tránh CORS preflight OPTIONS (Google Apps Script không hỗ trợ OPTIONS)
      const bodyStr = JSON.stringify({
        secret: cfg.gasSecret || '',
        payload: stateObj,
        baseUpdatedAt: baseUpdatedAt || 0,
        replace: Boolean(isReplace)
      });
      const res = await fetchWithTimeout(cfg.gasUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: bodyStr
      }, 25000);
      const data = await readJsonResponse(res, 'gas');
      if (data?.conflict && valid(data.data)) {
        return { ok: false, conflict: true, updatedAt: +data.updatedAt || +data.data.updatedAt || 0, data: data.data };
      }
      if (res.ok && data?.ok) {
        return { ok: true, updatedAt: +data.updatedAt || stateObj.updatedAt };
      }
      return { ok: false, retryable: Boolean(data?.retryable), error: data?.error || `Google Apps Script từ chối lưu (HTTP ${res.status})` };
    }

    if (cfg.mode === 'firebase') {
      // Kiểm tra xung đột trước khi ghi bằng ETag / kpi_meta
      if (!isReplace) {
        const metaRes = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_meta'), { method: 'GET', cache: 'no-store' }, 10000);
        const meta = await readJsonResponse(metaRes, 'firebase');
        const srvTs = +(meta?.updatedAt) || 0;
        if (srvTs > 0 && srvTs > (baseUpdatedAt || 0)) {
          const fullRes = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_store'), {
            method: 'GET',
            headers: { 'X-Firebase-ETag': 'true' },
            cache: 'no-store'
          }, 15000);
          SYNC.lastFirebaseEtag = fullRes.headers?.get?.('ETag') || '';
          const fullRaw = await readJsonResponse(fullRes, 'firebase');
          const fullData = unwrapFirebaseState(fullRaw);
          if (fullData) {
            return { ok: false, conflict: true, updatedAt: srvTs, data: fullData };
          }
        }
      }

      // Lưu dưới dạng chuỗi JSON trong { json, updatedAt, replaceAt } để Firebase KHÔNG làm mất mảng rỗng [] hoặc phần tử null
      const putHeaders = { 'Content-Type': 'application/json' };
      if (!isReplace && SYNC.lastFirebaseEtag) {
        putHeaders['If-Match'] = SYNC.lastFirebaseEtag;
      }
      const wrapped = {
        json: JSON.stringify(stateObj),
        updatedAt: stateObj.updatedAt,
        replaceAt: +stateObj.replaceAt || 0
      };
      const putRes = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_store'), {
        method: 'PUT',
        headers: putHeaders,
        body: JSON.stringify(wrapped)
      }, 20000);

      if (putRes.status === 412) {
        // ETag xung đột: có máy khác vừa ghi trước trong tích tắc → lấy bản mới nhất để merge
        const fullRes = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_store'), {
          method: 'GET',
          headers: { 'X-Firebase-ETag': 'true' },
          cache: 'no-store'
        }, 15000);
        SYNC.lastFirebaseEtag = fullRes.headers?.get?.('ETag') || '';
        const fullRaw = await readJsonResponse(fullRes, 'firebase');
        const fullData = unwrapFirebaseState(fullRaw);
        if (fullData) {
          return { ok: false, conflict: true, updatedAt: +fullData.updatedAt || +(fullRaw?.updatedAt) || 0, data: fullData };
        }
        return { ok: false, retryable: true, error: 'Xung đột đồng thời trên Firebase, đang thử lại...' };
      }

      if (!putRes.ok) {
        const errData = await readJsonResponse(putRes, 'firebase').catch(() => ({}));
        return { ok: false, error: errData?.error || `Firebase từ chối lưu (HTTP ${putRes.status})` };
      }
      SYNC.lastFirebaseEtag = putRes.headers?.get?.('ETag') || '';

      // Cập nhật node meta siêu nhẹ cho polling nhanh
      await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_meta'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updatedAt: stateObj.updatedAt,
          replaceAt: +stateObj.replaceAt || 0,
          bytes: wrapped.json.length
        })
      }, 10000).catch(() => null);

      return { ok: true, updatedAt: stateObj.updatedAt };
    }

    // Chế độ PHP nội bộ (api.php)
    const bodyStr = JSON.stringify({
      payload: stateObj,
      baseUpdatedAt: baseUpdatedAt || 0,
      replace: Boolean(isReplace)
    });
    const res = await fetchWithTimeout(apiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
      cache: 'no-store'
    }, 15000);
    const data = await readJsonResponse(res, 'php');
    if ((res.status === 409 || data?.conflict) && valid(data?.data)) {
      return { ok: false, conflict: true, updatedAt: +data.updatedAt || +data.data.updatedAt || 0, data: data.data };
    }
    if (res.ok && data?.ok) {
      return { ok: true, updatedAt: +data.updatedAt || stateObj.updatedAt };
    }
    const isPhpOff = res.status === 404 || res.status === 405;
    return { ok: false, phpDisabled: isPhpOff, error: data?.error || `Máy chủ từ chối lưu (HTTP ${res.status})` };
  }

  async function doPush() {
    const cfg = getStorageConfig();
    if (!isStorageConfigured(cfg)) {
      SYNC.notConfigured = true;
      reportSyncError(formatSyncErrorMessage({ message: 'NOT_CONFIGURED' }, cfg), 'not_configured');
      return { ok: false, error: SYNC.lastError };
    }

    if (!S.updatedAt) S.updatedAt = Date.now();
    const isReplace = Boolean(SYNC.replacePending);
    SYNC.status = 'syncing';
    updateSyncIndicator();

    let mergedFromRemote = false;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const pushedTs = S.updatedAt;
      try {
        const res = await remotePushOnce(cfg, S, SYNC.lastServerUpdatedAt || 0, isReplace);

        // Có bộ phận khác vừa lưu trước → tự động hợp nhất (merge) theo từng KPI/nhân sự rồi ghi lại
        if (res.conflict && valid(res.data)) {
          saveLocalBackupSnapshot(S);
          const srvTs = +res.updatedAt || +res.data.updatedAt || 0;
          const merged = mergeStates(res.data, S, true);
          const realU = authUser(merged.users);
          if (realU) merged.currentUserId = realU.id;
          merged.updatedAt = Math.max(Date.now(), srvTs + 1, +S.updatedAt || 0);
          SYNC.lastServerUpdatedAt = srvTs;
          S = merged;
          computeRollups();
          try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
          mergedFromRemote = true;
          if (attempt < maxAttempts) continue;
          reportSyncError('Có nhiều người cùng lưu đồng thời, hệ thống sẽ tự thử lại sau vài giây.');
          scheduleDirtyRetry(5000);
          return { ok: false, error: SYNC.lastError };
        }

        if (res.ok) {
          const finalTs = +res.updatedAt || pushedTs;
          SYNC.notConfigured = false;
          SYNC.phpDisabled = false;
          SYNC.ok = true;
          SYNC.status = 'synced';
          SYNC.warned = false;
          SYNC.lastError = '';
          SYNC.replacePending = false;
          SYNC.lastServerUpdatedAt = finalTs;
          SYNC.lastSyncAt = Date.now();
          if (S.updatedAt < finalTs) {
            S.updatedAt = finalTs;
            try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
          }
          if (!SYNC.pending && S.updatedAt <= finalTs) setDirty(false);
          else SYNC.pending = true;
          updateSyncIndicator();
          if (mergedFromRemote && isLoggedIn && !isUserEditing()) {
            updateBadge();
            updateUserWidget();
            render();
          }
          return { ok: true };
        }

        if (res.phpDisabled) {
          SYNC.phpDisabled = true;
          reportSyncError(formatSyncErrorMessage({ message: 'PHP_DISABLED' }, cfg), 'php_disabled');
        } else {
          reportSyncError(res.error || `Không lưu được lên ${storageLabel(cfg)}`, 'error');
        }
        scheduleDirtyRetry(res.retryable ? 6000 : 15000);
        return { ok: false, error: SYNC.lastError };
      } catch (e) {
        const isPhpOff = e.message === 'PHP_DISABLED';
        if (isPhpOff) SYNC.phpDisabled = true;
        reportSyncError(formatSyncErrorMessage(e, cfg), isPhpOff ? 'php_disabled' : 'error');
        scheduleDirtyRetry(15000);
        return { ok: false, error: SYNC.lastError };
      }
    }
    return { ok: false, error: SYNC.lastError };
  }

  // Gộp các lần lưu liên tiếp (debounce ngắn 500ms cho Cloud ngoài, 350ms cho PHP nội bộ)
  function schedulePush(immediate = false) {
    updateSyncIndicator();
    if (immediate) {
      if (SYNC.pushTimer) { clearTimeout(SYNC.pushTimer); SYNC.pushTimer = null; }
      return pushServer();
    }
    if (SYNC.pushTimer) clearTimeout(SYNC.pushTimer);
    const delay = getStorageConfig().mode === 'php' ? 350 : 600;
    SYNC.pushTimer = setTimeout(() => {
      SYNC.pushTimer = null;
      pushServer();
    }, delay);
    return Promise.resolve({ ok: true, queued: true });
  }

  // Gộp các lần lưu liên tiếp, luôn đẩy bản mới nhất
  async function pushServer() {
    if (SYNC.pushTimer) { clearTimeout(SYNC.pushTimer); SYNC.pushTimer = null; }
    if (SYNC.pushing) {
      SYNC.pending = true;
      return SYNC.pushing;
    }
    SYNC.pushing = (async () => {
      let r;
      do {
        SYNC.pending = false;
        r = await doPush();
      } while (SYNC.pending);
      SYNC.pushing = null;
      updateSyncIndicator();
      return r;
    })();
    updateSyncIndicator();
    return SYNC.pushing;
  }

  function isUserEditing() {
    if (!$('#modal')?.hidden) return true;
    const a = document.activeElement;
    return Boolean(a && a.classList?.contains('cell-input'));
  }

  async function fetchStaticDefaultStore() {
    try {
      const rf = await fetchWithTimeout(`data/default_store.json?_t=${Date.now()}`, { cache: 'no-store' }, 8000);
      if (rf.ok) {
        const df = await rf.json();
        if (valid(df)) return df;
      }
    } catch (_) {}
    return null;
  }

  async function fetchRemoteState(localTs, force = false) {
    const cfg = getStorageConfig();
    if (!isStorageConfigured(cfg)) {
      SYNC.notConfigured = true;
      throw new Error('NOT_CONFIGURED');
    }

    if (cfg.mode === 'gas') {
      if (!force) {
        const metaRes = await fetchWithTimeout(buildGasUrl(cfg, { action: 'meta', _t: Date.now() }), { method: 'GET', redirect: 'follow' }, 12000);
        const meta = await readJsonResponse(metaRes, 'gas');
        if (!metaRes.ok || !meta?.ok) throw new Error(meta?.error || `Lỗi kiểm tra Google Drive (HTTP ${metaRes.status})`);
        if (meta.empty) return { source: 'gas', empty: true, updatedAt: 0, data: null };
        const srvTs = +meta.updatedAt || 0;
        const srvReplaceAt = +meta.replaceAt || 0;
        SYNC.lastServerUpdatedAt = srvTs;
        if (localTs > 0 && srvTs <= localTs && srvReplaceAt <= (+S.replaceAt || 0)) {
          return { source: 'gas', empty: false, unchanged: true, updatedAt: srvTs, data: null };
        }
      }
      const res = await fetchWithTimeout(buildGasUrl(cfg, { action: 'get', _t: Date.now() }), { method: 'GET', redirect: 'follow' }, 20000);
      const data = await readJsonResponse(res, 'gas');
      if (!res.ok || data?.ok === false) throw new Error(data?.error || `Lỗi tải dữ liệu Google Drive (HTTP ${res.status})`);
      if (data?.empty) return { source: 'gas', empty: true, updatedAt: 0, data: null };
      if (!valid(data)) throw new Error('Dữ liệu trên Google Drive không đúng định dạng KPI');
      const srvTs = +data.updatedAt || 0;
      SYNC.lastServerUpdatedAt = srvTs;
      return { source: 'gas', empty: false, updatedAt: srvTs, data };
    }

    if (cfg.mode === 'firebase') {
      if (!force) {
        const metaRes = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_meta'), { method: 'GET', cache: 'no-store' }, 10000);
        const meta = await readJsonResponse(metaRes, 'firebase');
        if (!metaRes.ok) throw new Error(meta?.error || `Lỗi kiểm tra Firebase (HTTP ${metaRes.status})`);
        if (!meta || !meta.updatedAt) return { source: 'firebase', empty: true, updatedAt: 0, data: null };
        const srvTs = +meta.updatedAt || 0;
        const srvReplaceAt = +meta.replaceAt || 0;
        SYNC.lastServerUpdatedAt = srvTs;
        if (localTs > 0 && srvTs <= localTs && srvReplaceAt <= (+S.replaceAt || 0)) {
          return { source: 'firebase', empty: false, unchanged: true, updatedAt: srvTs, data: null };
        }
      }
      const res = await fetchWithTimeout(buildFirebaseUrl(cfg, 'kpi_store'), {
        method: 'GET',
        headers: { 'X-Firebase-ETag': 'true' },
        cache: 'no-store'
      }, 15000);
      SYNC.lastFirebaseEtag = res.headers?.get?.('ETag') || '';
      const raw = await readJsonResponse(res, 'firebase');
      if (!res.ok) throw new Error(raw?.error || `Lỗi tải dữ liệu Firebase (HTTP ${res.status})`);
      if (!raw) return { source: 'firebase', empty: true, updatedAt: 0, data: null };
      const data = unwrapFirebaseState(raw);
      if (!data) throw new Error('Dữ liệu trên Firebase không đúng định dạng KPI');
      const srvTs = +data.updatedAt || +(raw?.updatedAt) || 0;
      SYNC.lastServerUpdatedAt = srvTs;
      return { source: 'firebase', empty: false, updatedAt: srvTs, data };
    }

    // Chế độ PHP nội bộ (api.php)
    if (!force) {
      const metaRes = await fetchWithTimeout(apiUrl('meta=1&_t=' + Date.now()), { cache: 'no-store' }, 8000);
      const meta = await readJsonResponse(metaRes, 'php');
      if (!metaRes.ok || !meta?.ok) {
        throw new Error(meta?.error || `Lỗi kiểm tra máy chủ (HTTP ${metaRes.status})`);
      }
      SYNC.phpDisabled = false;
      if (meta.empty) {
        return { source: 'php', empty: true, updatedAt: 0, data: null };
      }
      const srvTs = +meta.updatedAt || 0;
      const srvReplaceAt = +meta.replaceAt || 0;
      SYNC.lastServerUpdatedAt = srvTs;
      if (localTs > 0 && srvTs <= localTs && srvReplaceAt <= (+S.replaceAt || 0)) {
        return { source: 'php', empty: false, unchanged: true, updatedAt: srvTs, data: null };
      }
    }

    const res = await fetchWithTimeout(apiUrl('_t=' + Date.now()), { cache: 'no-store' }, 12000);
    const data = await readJsonResponse(res, 'php');
    if (!res.ok) {
      throw new Error(data?.error || `Lỗi tải dữ liệu từ máy chủ (HTTP ${res.status})`);
    }
    SYNC.phpDisabled = false;
    if (data?.empty) {
      return { source: 'php', empty: true, updatedAt: 0, data: null };
    }
    if (!valid(data)) {
      throw new Error('Dữ liệu trên máy chủ api.php không đúng định dạng KPI');
    }
    const srvTs = +data.updatedAt || 0;
    SYNC.lastServerUpdatedAt = srvTs;
    return { source: 'php', empty: false, updatedAt: srvTs, data };
  }

  // Tải dữ liệu mới từ Cloud/Server về máy – LUÔN hợp nhất (merge) an toàn để không bao giờ xóa nhầm KPI trên máy
  async function syncFromServer({ force = false } = {}) {
    try {
      if (SYNC.pushing) return true; // Đang đẩy dữ liệu mới lên thì không kéo bản cũ về đè
      const cfg = getStorageConfig();
      if (!isStorageConfigured(cfg)) {
        SYNC.notConfigured = true;
        SYNC.ok = false;
        SYNC.status = 'not_configured';
        SYNC.lastError = formatSyncErrorMessage({ message: 'NOT_CONFIGURED' }, cfg);
        // Nếu trình duyệt hoàn toàn trắng và chưa cấu hình Cloud, vẫn nạp danh sách tài khoản khởi tạo từ data/default_store.json để đăng nhập được
        if (!hasRealLocalData(S)) {
          const df = await fetchStaticDefaultStore();
          if (df) {
            const seeded = applyUiPrefs(normalize(df));
            seeded.updatedAt = +df.updatedAt || 1;
            S = seeded;
            try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
            computeRollups();
            updateBadge();
            updateUserWidget();
            if (isLoggedIn) render();
          }
        }
        updateSyncIndicator();
        return false;
      }

      if (isDirty() && isLoggedIn && !force) {
        const pr = await pushServer();
        return Boolean(pr?.ok);
      }

      const localTs = +S.updatedAt || 0;
      const remote = await fetchRemoteState(localTs, force);
      SYNC.notConfigured = false;
      SYNC.ok = true;
      SYNC.lastError = '';
      SYNC.lastSyncAt = Date.now();

      // Trường hợp kho lưu trữ Cloud mới tạo lần đầu còn rỗng
      if (remote.empty) {
        if (hasRealLocalData(S)) {
          // Giữ nguyên dữ liệu thật trên máy (KHÔNG ghi đè bằng default_store.json) và đánh dấu đẩy lên khởi tạo Cloud
          setDirty(true);
          SYNC.status = 'dirty';
          updateSyncIndicator();
          if (isLoggedIn) pushServer();
          return true;
        }
        // Trình duyệt hoàn toàn trắng & Cloud rỗng → nạp dữ liệu khởi tạo ban đầu từ data/default_store.json
        const df = await fetchStaticDefaultStore();
        if (df) {
          const seeded = applyUiPrefs(normalize(df));
          seeded.updatedAt = +df.updatedAt || 1;
          S = seeded;
          try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
          computeRollups();
          updateBadge();
          updateUserWidget();
          if (isLoggedIn) render();
        }
        SYNC.status = 'synced';
        updateSyncIndicator();
        return true;
      }

      if (remote.unchanged) {
        SYNC.status = isDirty() ? 'dirty' : 'synced';
        updateSyncIndicator();
        return true;
      }

      const srvTs = remote.updatedAt;
      if (!remote.data || !valid(remote.data)) {
        SYNC.status = isDirty() ? 'dirty' : 'synced';
        updateSyncIndicator();
        return true;
      }
      if (!force && isUserEditing()) {
        SYNC.status = isDirty() ? 'dirty' : 'synced';
        updateSyncIndicator();
        return true;
      }

      const remoteReplaceAt = +remote.data.replaceAt || 0;
      const localReplaceAt = +S.replaceAt || 0;
      const isIntentionalRemoteReplace = remoteReplaceAt > localReplaceAt && !isDirty();

      let nextState;
      let rescuedLocalChanges = false;
      if (localTs === 0 || !hasRealLocalData(S) || isIntentionalRemoteReplace) {
        nextState = applyUiPrefs(normalize(remote.data));
      } else {
        // Luôn hợp nhất theo từng entity + tombstone (KHÔNG ghi đè mù quáng) để không bao giờ mất KPI đã nhập
        saveLocalBackupSnapshot(S);
        nextState = mergeStates(remote.data, S, isDirty());
        const remoteNorm = normalize(JSON.parse(JSON.stringify(remote.data)));
        if (canonicalDataSignature(nextState) !== canonicalDataSignature(remoteNorm)) {
          rescuedLocalChanges = true;
        }
      }

      const activeAuth = authUser(nextState.users);
      if (activeAuth) {
        nextState.currentUserId = activeAuth.id;
      }
      S = nextState;
      try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
      computeRollups();
      updateBadge();
      updateUserWidget();
      if (isLoggedIn) render();

      if (isDirty() || rescuedLocalChanges) {
        setDirty(true);
        S.updatedAt = Math.max(Date.now(), srvTs + 1, +S.updatedAt || 0);
        try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
        if (isLoggedIn) {
          pushServer();
        } else {
          SYNC.status = 'dirty';
          updateSyncIndicator();
        }
      } else {
        SYNC.status = 'synced';
        updateSyncIndicator();
      }
      return true;
    } catch (e) {
      const cfg = getStorageConfig();
      const isNotCfg = e.message === 'NOT_CONFIGURED';
      const isPhpOff = e.message === 'PHP_DISABLED';
      if (isNotCfg) SYNC.notConfigured = true;
      if (isPhpOff) SYNC.phpDisabled = true;
      SYNC.ok = false;
      SYNC.status = isNotCfg ? 'not_configured' : (isPhpOff ? 'php_disabled' : 'error');
      SYNC.lastError = formatSyncErrorMessage(e, cfg);
      updateSyncIndicator();
      console.warn('[KPI sync]', SYNC.lastError);
      return false;
    }
  }

  function getSavedAuthSession() {
    try {
      const raw = localStorage.getItem(AUTH_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || (!parsed.uid && !parsed.email)) return null;
      const last = +parsed.lastActivity || +parsed.ts || 0;
      if (!last || (Date.now() - last) >= SESSION_TIMEOUT_MS) {
        clearSavedAuthSession();
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  let _lastSessionTouch = 0;
  function setSavedAuthSession(u) {
    if (!u) return;
    const now = Date.now();
    _lastSessionTouch = now;
    try {
      localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify({
        uid: u.id,
        email: String(u.email || '').trim().toLowerCase(),
        ts: now,
        lastActivity: now
      }));
    } catch (_) {}
  }

  function touchAuthSession(force = false) {
    if (!isLoggedIn || isPreviewTab()) return;
    const now = Date.now();
    if (!force && (now - _lastSessionTouch) < 15000) return;
    try {
      const raw = localStorage.getItem(AUTH_SESSION_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || (!parsed.uid && !parsed.email)) return;
      const last = +parsed.lastActivity || +parsed.ts || 0;
      if (!last || (now - last) >= SESSION_TIMEOUT_MS) {
        handleSessionTimeout();
        return;
      }
      parsed.lastActivity = now;
      _lastSessionTouch = now;
      localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(parsed));
    } catch (_) {}
  }

  function handleSessionTimeout() {
    if (!isLoggedIn) return;
    if (isDirty()) {
      try { pushServer(); } catch (_) {}
    }
    closeModal();
    clearSavedAuthSession();
    isLoggedIn = false;
    document.body.classList.add('auth-locked');
    showLoginOverlay();
    const msg = '⏱️ Phiên đăng nhập đã hết hạn sau 30 phút không hoạt động. Vui lòng đăng nhập lại.';
    setLoginError(msg);
    toast(msg, true);
  }

  function checkSessionTimeout() {
    if (!isLoggedIn || isPreviewTab()) return;
    if (!getSavedAuthSession()) {
      handleSessionTimeout();
    }
  }

  function clearSavedAuthSession() {
    try { localStorage.removeItem(AUTH_SESSION_KEY); } catch (_) {}
    try { sessionStorage.removeItem(PREVIEW_SESSION_KEY); } catch (_) {}
    try { localStorage.removeItem(ADMIN_ORIGIN_KEY); } catch (_) {}
  }

  function getPreviewUid() {
    try {
      return sessionStorage.getItem(PREVIEW_SESSION_KEY) || null;
    } catch (_) {
      return null;
    }
  }

  function setPreviewUid(uid) {
    try {
      if (uid) sessionStorage.setItem(PREVIEW_SESSION_KEY, String(uid));
      else sessionStorage.removeItem(PREVIEW_SESSION_KEY);
    } catch (_) {}
  }

  function isPreviewTab() {
    const pUid = getPreviewUid();
    return Boolean(pUid && S.users.some(u => u.id === pUid));
  }

  function authUser(usersList = S.users) {
    const sess = getSavedAuthSession();
    if (!sess || !Array.isArray(usersList)) return null;
    if (sess.uid) {
      const byId = usersList.find(u => u.id === sess.uid);
      if (byId) return byId;
    }
    if (sess.email) {
      const norm = String(sess.email).trim().toLowerCase();
      const byEmail = usersList.find(u => String(u.email || '').trim().toLowerCase() === norm);
      if (byEmail) return byEmail;
    }
    return null;
  }

  function save(syncRemote = true, { replace = false, immediate = false } = {}) {
    if (syncRemote) {
      S.updatedAt = Math.max(Date.now(), (+S.updatedAt || 0) + 1);
      setDirty(true);
      SYNC.status = 'dirty';
      if (replace) {
        SYNC.replacePending = true;
        S.replaceAt = S.updatedAt;
      }
    }
    // Không bao giờ để Tab xem góc nhìn (Preview Tab) ghi đè currentUserId của phiên chính
    const realU = authUser();
    if (realU) S.currentUserId = realU.id;
    try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (e) { toast('Không lưu được dữ liệu vào trình duyệt', true); }
    if (syncRemote && isLoggedIn) schedulePush(immediate || replace);
    updateBadge();
    updateUserWidget();
    updateSyncIndicator();
  }

  /* ---------- Phân quyền & Giới hạn dữ liệu (RBAC Data Scoping) ---------- */
  function curUser() {
    const pUid = getPreviewUid();
    if (pUid) {
      const pu = S.users.find(u => u.id === pUid);
      if (pu) return pu;
    }
    const au = authUser();
    if (au) return au;
    return S.users.find(u => u.id === S.currentUserId) || S.users[0] || {
      id: 'u_admin', name: 'Giám đốc Khối', email: 'ductam@runsystem.net', password: 'Tenten2026@1', role: 'admin', title: 'Giám đốc Khối'
    };
  }
  const roleOf = u => ROLES[u?.role] || ROLES.staff;
  const roleLevel = r => ROLES[r]?.level || 1;
  const isAdm = () => curUser().role === 'admin';
  const isStaff = () => curUser().role === 'staff';

  // Trả về danh sách toàn bộ Bộ phận / Team mà tài khoản u quản lý hoặc trực thuộc
  function userDeptIds(u = curUser()) {
    if (!u) return [];
    if (u.role === 'admin') return S.depts.map(d => d.id);
    const set = new Set();
    if (Array.isArray(u.managedDeptIds)) {
      u.managedDeptIds.forEach(id => { if (id) set.add(id); });
    }
    if (u.deptId) set.add(u.deptId);
    const emp = u.empId ? S.emps.find(x => x.id === u.empId) : S.emps.find(x => x.name && u.name && x.name.toLowerCase() === u.name.toLowerCase());
    if (emp && !Array.isArray(u.managedDeptIds)) {
      if (emp.deptId) set.add(emp.deptId);
      if (Array.isArray(emp.managedDeptIds)) emp.managedDeptIds.forEach(id => { if (id) set.add(id); });
    }
    return [...set].filter(id => S.depts.some(d => d.id === id));
  }

  function empDeptIds(e) {
    if (!e) return [];
    const linkedU = S.users.find(u => u.empId === e.id || (u.name && e.name && u.name.toLowerCase() === e.name.toLowerCase()));
    if (linkedU && Array.isArray(linkedU.managedDeptIds)) {
      return userDeptIds(linkedU);
    }
    const set = new Set();
    if (Array.isArray(e.managedDeptIds)) e.managedDeptIds.forEach(id => { if (id) set.add(id); });
    if (e.deptId) set.add(e.deptId);
    return [...set].filter(id => S.depts.some(d => d.id === id));
  }

  function hasDeptAccess(u, deptId) {
    if (!u || !deptId) return false;
    if (u.role === 'admin') return true;
    return userDeptIds(u).includes(deptId);
  }

  const isMgr = (deptId) => {
    const u = curUser();
    return isAdm() || ((u.role === 'manager' || u.role === 'leader') && (!deptId || hasDeptAccess(u, deptId)));
  };

  function isSelfEmp(u, e) {
    if (!u || !e) return false;
    if (u.empId && u.empId === e.id) return true;
    if (u.name && e.name && u.name.trim().toLowerCase() === e.name.trim().toLowerCase()) return true;
    return false;
  }

  // Kiểm tra nhân sự e có phải là cấp dưới trực thuộc của tài khoản u hay không
  // Nguyên tắc: Quản lý nhân sự thuộc các bộ phận/team mình phụ trách (managedDeptIds) và có cấp bậc (level) thấp hơn mình; tuyệt đối không set KPI cho cấp trên hoặc ngang cấp.
  function isSubordinateEmp(u, e) {
    if (!u || !e) return false;
    if (isSelfEmp(u, e)) return false;
    if (u.role === 'admin') return true;
    const myDepts = userDeptIds(u);
    const eDepts = empDeptIds(e);
    if (!myDepts.length || !eDepts.some(id => myDepts.includes(id))) return false;
    const myLvl = roleLevel(u.role);
    const empLvl = roleLevel(e.role || 'staff');
    return empLvl < myLvl;
  }

  function getVisibleDepts() {
    const u = curUser();
    if (u.role === 'admin') return S.depts;
    const ids = userDeptIds(u);
    return S.depts.filter(d => ids.includes(d.id));
  }

  function getVisibleEmps() {
    const u = curUser();
    if (u.role === 'admin') return S.emps;
    return S.emps.filter(e => isSelfEmp(u, e) || isSubordinateEmp(u, e));
  }

  function canManageIid() { return isAdm(); }
  function canManageDept(deptId) {
    const u = curUser();
    return isAdm() || ((u.role === 'manager' || u.role === 'leader') && Boolean(deptId) && hasDeptAccess(u, deptId));
  }
  function canManageEmp(empId) {
    const u = curUser();
    if (u.role === 'admin') return true;
    const e = empById(empId);
    if (!e) return false;
    // Nhân sự chỉ được set KPI cho bản thân và cấp dưới trực thuộc (không được set KPI cho cấp trên)
    return isSelfEmp(u, e) || isSubordinateEmp(u, e);
  }
  function canEditKpi(scope, eid) {
    if (scope === 'iid') return canManageIid();
    if (scope === 'dept') return canManageDept(eid);
    return canManageEmp(eid);
  }
  function canSetMonthlyTarget(scope, eid, kid) {
    const k = container(scope, eid)?.find(x => x.id === kid);
    if (k && k.rollupMode && k.rollupMode !== 'manual') return false;
    return canEditKpi(scope, eid);
  }
  function canInputMonthly(scope, eid, kid) {
    const k = container(scope, eid)?.find(x => x.id === kid);
    if (k && k.rollupMode && k.rollupMode !== 'manual') return false;
    return canEditKpi(scope, eid);
  }
  function canReviewSelf(type, eid) {
    const u = curUser();
    if (u.role === 'admin') return true;
    if (type === 'dept') return (u.role === 'manager' || u.role === 'leader') && hasDeptAccess(u, eid);
    const e = empById(eid);
    return isSelfEmp(u, e) || isSubordinateEmp(u, e);
  }
  function canReviewMgr(type, eid) {
    const u = curUser();
    if (u.role === 'admin') return true;
    if (type === 'emp') {
      const e = empById(eid);
      return isSubordinateEmp(u, e);
    }
    return false;
  }
  function canFinalizeReview() { return isAdm(); }

  /* ---------- Auto Roll-up Engine (Targets + Monthly Targets + Monthly Actuals) ---------- */
  function computeRollups() {
    const totalM = MONTHS.length;
    S.depts.forEach(d => {
      d.kpis.forEach(k => {
        if (!k.rollupMode || k.rollupMode === 'manual') return;
        const linkedEmpsKpi = [];
        S.emps.filter(e => e.deptId === d.id).forEach(e => {
          e.kpis.filter(ek => ek.linkTo === k.id).forEach(ek => linkedEmpsKpi.push(ek));
        });
        if (!linkedEmpsKpi.length) return;

        if (k.rollupMode === 'rollup_sum') k.target = Math.round(sum(linkedEmpsKpi.map(x => x.target)) * 100) / 100;
        else if (k.rollupMode === 'rollup_avg') k.target = Math.round(sum(linkedEmpsKpi.map(x => x.target)) / linkedEmpsKpi.length * 100) / 100;

        if (!Array.isArray(k.monthlyTargets)) k.monthlyTargets = Array(totalM).fill(null);
        for (let m = 0; m < totalM; m++) {
          // Roll-up Monthly Targets
          const tVals = linkedEmpsKpi.map(x => monthTargetOf(x, m)).filter(isNum).map(Number);
          if (tVals.length) {
            if (k.rollupMode === 'rollup_sum') k.monthlyTargets[m] = Math.round(sum(tVals) * 100) / 100;
            else if (k.rollupMode === 'rollup_avg') k.monthlyTargets[m] = Math.round(sum(tVals) / tVals.length * 100) / 100;
          }
          // Roll-up Monthly Actuals
          const vals = linkedEmpsKpi.map(x => x.monthly[m]).filter(isNum).map(Number);
          if (!vals.length) k.monthly[m] = null;
          else if (k.rollupMode === 'rollup_sum') k.monthly[m] = Math.round(sum(vals) * 100) / 100;
          else if (k.rollupMode === 'rollup_avg') k.monthly[m] = Math.round(sum(vals) / vals.length * 100) / 100;
        }
      });
    });

    S.iid.forEach(k => {
      if (!k.rollupMode || k.rollupMode === 'manual') return;
      const linkedDeptKpi = [];
      S.depts.forEach(d => {
        d.kpis.filter(dk => dk.linkTo === k.id).forEach(dk => linkedDeptKpi.push(dk));
      });
      if (!linkedDeptKpi.length) return;

      if (k.rollupMode === 'rollup_sum') k.target = Math.round(sum(linkedDeptKpi.map(x => x.target)) * 100) / 100;
      else if (k.rollupMode === 'rollup_avg') k.target = Math.round(sum(linkedDeptKpi.map(x => x.target)) / linkedDeptKpi.length * 100) / 100;

      if (!Array.isArray(k.monthlyTargets)) k.monthlyTargets = Array(totalM).fill(null);
      for (let m = 0; m < totalM; m++) {
        // Roll-up Monthly Targets
        const tVals = linkedDeptKpi.map(x => monthTargetOf(x, m)).filter(isNum).map(Number);
        if (tVals.length) {
          if (k.rollupMode === 'rollup_sum') k.monthlyTargets[m] = Math.round(sum(tVals) * 100) / 100;
          else if (k.rollupMode === 'rollup_avg') k.monthlyTargets[m] = Math.round(sum(tVals) / tVals.length * 100) / 100;
        }
        // Roll-up Monthly Actuals
        const vals = linkedDeptKpi.map(x => x.monthly[m]).filter(isNum).map(Number);
        if (!vals.length) k.monthly[m] = null;
        else if (k.rollupMode === 'rollup_sum') k.monthly[m] = Math.round(sum(vals) * 100) / 100;
        else if (k.rollupMode === 'rollup_avg') k.monthly[m] = Math.round(sum(vals) / vals.length * 100) / 100;
      }
    });
  }

  /* ---------- Lookups ---------- */
  const deptById = id => S.depts.find(d => d.id === id);
  const empById = id => S.emps.find(e => e.id === id);
  const getCurEmp = () => {
    const u = curUser();
    if (u.empId) { const e = empById(u.empId); if (e) return e; }
    return S.emps.find(e => e.name.toLowerCase() === u.name.toLowerCase()) || null;
  };
  function findKpi(id) {
    if (!id) return null;
    let k = S.iid.find(x => x.id === id);
    if (k) return { kpi: k, level: 'iid' };
    for (const d of S.depts) { k = d.kpis.find(x => x.id === id); if (k) return { kpi: k, level: 'dept', dept: d }; }
    for (const e of S.emps) { k = e.kpis.find(x => x.id === id); if (k) return { kpi: k, level: 'emp', emp: e }; }
    return null;
  }
  function container(scope, eid) {
    if (scope === 'iid') return S.iid;
    if (scope === 'dept') return deptById(eid)?.kpis;
    return empById(eid)?.kpis;
  }

  /* ---------- Period & Months Filtering Engine (0 = T12/2026, 1..12 = T1..T12/2027) ---------- */
  function getSelectedMonths() {
    if (Array.isArray(S?.selectedMonths) && S.selectedMonths.length) {
      return S.selectedMonths.slice().map(Number).sort((a, b) => a - b);
    }
    const cur = isNum(S?.currentMonth) ? clamp(+S.currentMonth, 0, MONTHS.length - 1) : 0;
    return [cur];
  }

  function resolveMonths(...args) {
    if (!args.length || (args.length === 1 && (args[0] === undefined || args[0] === null))) {
      return getSelectedMonths();
    }
    if (Array.isArray(args[0])) {
      return args[0].slice().map(Number).sort((a, b) => a - b);
    }
    if (args.length === 2 && isNum(args[0]) && isNum(args[1])) {
      const from = Math.min(+args[0], +args[1]), to = Math.max(+args[0], +args[1]);
      const arr = [];
      for (let i = from; i <= to; i++) arr.push(i);
      return arr;
    }
    if (args.every(isNum)) {
      return args.map(Number).sort((a, b) => a - b);
    }
    return getSelectedMonths();
  }

  function formatMonthsLabel(months) {
    const list = resolveMonths(months);
    if (!list.length) return 'Chưa chọn tháng';
    if (list.length === MONTHS.length) return 'Tất cả 13 tháng (T12/26 – T12/27)';
    if (list.length === 12 && list[0] === 1 && list[11] === 12) return 'Cả năm 2027 (T1–T12)';
    if (list.length === 1) {
      return list[0] === 0 ? 'Tháng 12/2026 (Chạy thử)' : `Tháng ${list[0]}/2027`;
    }

    // Kiểm tra có phải là 1 Quý chuẩn của năm 2027 không
    const isQ = (f, t) => list.length === 3 && list[0] === f && list[1] === f + 1 && list[2] === t;
    if (isQ(1, 3)) return 'Quý 1/2027 (T1–T3)';
    if (isQ(4, 6)) return 'Quý 2/2027 (T4–T6)';
    if (isQ(7, 9)) return 'Quý 3/2027 (T7–T9)';
    if (isQ(10, 12)) return 'Quý 4/2027 (T10–T12)';

    // Kiểm tra dãy tháng liên tục
    let isContig = true;
    for (let i = 1; i < list.length; i++) {
      if (list[i] !== list[i - 1] + 1) { isContig = false; break; }
    }
    if (isContig) {
      return `${monthShort(list[0])} – ${monthShort(list[list.length - 1])} (${list.length} tháng)`;
    }

    // Rời rạc
    if (list.length <= 4) return list.map(m => monthShort(m)).join(', ');
    return `${list.slice(0, 3).map(m => monthShort(m)).join(', ')}... (${list.length} tháng)`;
  }

  function isMonthSelected(m) {
    return getSelectedMonths().includes(+m);
  }

  /* ---------- Scoring & Monthly Target Engine ---------- */
  function monthTargetOf(k, m) {
    if (!k) return 0;
    const idx = +m;
    const v = k.monthlyTargets?.[idx];
    if (isNum(v)) return +v;
    return defaultMonthTarget(k);
  }

  function actualOf(k, ...args) {
    if (!k) return null;
    const months = resolveMonths(...args);
    const vals = [];
    months.forEach(m => {
      const v = k.monthly?.[m];
      if (isNum(v)) vals.push(+v);
    });
    if (!vals.length) return null;
    if (k.aggregation === 'sum') return Math.round(sum(vals) * 100) / 100;
    if (k.aggregation === 'avg') return Math.round((sum(vals) / vals.length) * 100) / 100;
    return vals[vals.length - 1];
  }

  function targetOf(k, ...args) {
    if (!k) return 0;
    const months = resolveMonths(...args);
    if (!months.length) return 0;
    const mTargets = months.map(m => monthTargetOf(k, m));
    if (k.aggregation === 'sum') {
      // Nếu chọn đúng 12 tháng năm 2027 và các tháng đang để mặc định chia đều thì trả về đúng k.target để tránh sai số làm tròn
      const def = defaultMonthTarget(k);
      const isFull2027 = months.length === 12 && months[0] === 1 && months[11] === 12;
      const allDefault = mTargets.every(v => Math.abs(v - def) < 1e-3);
      if (isFull2027 && allDefault && +k.target > 0) return +k.target;
      return Math.round(sum(mTargets) * 100) / 100;
    }
    if (k.aggregation === 'avg') {
      return Math.round((sum(mTargets) / mTargets.length) * 100) / 100;
    }
    return mTargets[mTargets.length - 1] ?? (+k.target || 0);
  }

  function pctOf(k, ...args) {
    if (!k) return null;
    const a = actualOf(k, ...args);
    if (a === null) return null;
    const t = targetOf(k, ...args);
    if (!t) return null;
    const p = k.direction === 'down' ? (a <= 0 ? RULES.cap : t / a * 100) : (a / t * 100);
    return clamp(p, 0, RULES.cap);
  }

  // Điểm đóng góp của 1 KPI = Tỷ lệ hoàn thành (tối đa 150%) × Hệ số tỷ trọng (%)
  function weightedPointsOf(k, weight, ...args) {
    const w = +weight || 0;
    if (!k || !(w > 0)) return null;
    const p = pctOf(k, ...args);
    if (p === null) return null;
    return p * (w / 100);
  }

  // Tổng điểm KPI Bộ phận / Cá nhân = Σ (Tỷ lệ hoàn thành [≤ 150%] × Tỷ trọng %)
  // KPI chưa có kết quả thực tế trong kỳ tính 0 điểm; trả về null nếu chưa có KPI nào có số liệu.
  function scoreOf(items, ...args) {
    let total = 0, hasData = false;
    items.forEach(it => {
      if (!it.kpi) return;
      const w = +it.weight || 0;
      if (!(w > 0)) return;
      const p = pctOf(it.kpi, ...args);
      if (p === null) return;
      hasData = true;
      total += p * (w / 100);
    });
    return hasData ? total : null;
  }

  const ytd = () => getSelectedMonths();
  function qRange(q) {
    const Q = QUARTERS.find(x => x.q === +q) || QUARTERS[0];
    return [Q.from, Q.to];
  }
  function rating(score) {
    if (score === null || score === undefined) return { code: 'NA', label: 'Chưa có dữ liệu' };
    return RATINGS.find(r => score >= r.min);
  }

  const iidItems = () => S.iid.map(k => ({ kpi: k, weight: k.weight }));
  function deptItems(d) {
    return [
      ...d.iidLinks.map(l => ({ kind: 'iid', kpi: findKpi(l.kpiId)?.kpi, weight: l.weight, kpiId: l.kpiId })),
      ...d.kpis.map(k => ({ kind: 'own', kpi: k, weight: k.weight }))
    ];
  }
  function empItems(e) {
    return [
      ...e.iidLinks.map(l => ({ kind: 'iid', kpi: findKpi(l.kpiId)?.kpi, weight: l.weight, kpiId: l.kpiId })),
      ...e.deptLinks.map(l => ({ kind: 'dept', kpi: findKpi(l.kpiId)?.kpi, weight: l.weight, kpiId: l.kpiId })),
      ...e.kpis.map(k => ({ kind: 'own', kpi: k, weight: k.weight }))
    ];
  }
  const iidScore = (...args) => scoreOf(iidItems(), ...args);
  const deptScore = (d, ...args) => scoreOf(deptItems(d), ...args);
  const empScore = (e, ...args) => scoreOf(empItems(e), ...args);

  /* ---------- Rules engine ---------- */
  function checkRules() {
    const u = curUser();
    const adminMode = u.role === 'admin';
    const issues = [], oks = [];
    const I = (level, scope, title, msg, nav) => issues.push({ level, scope, title, msg, nav });
    const fieldChecks = (k, sc, nav) => {
      const hasAnyTarget = (+k.target > 0) || (Array.isArray(k.monthlyTargets) && k.monthlyTargets.some(v => +v > 0));
      if (!hasAnyTarget && k.rollupMode === 'manual') I('err', sc, `KPI "${k.name}" chưa có mục tiêu hợp lệ`, 'Cần thiết lập Mục tiêu năm hoặc Mục tiêu tháng lớn hơn 0.', nav);
      if (!(+k.weight > 0)) I('warn', sc, `KPI "${k.name}" có tỷ trọng 0%`, 'KPI không có tỷ trọng sẽ không được tính điểm.', nav);
    };

    let n0 = issues.length;
    if (adminMode) {
      const iw = sum(S.iid.map(k => k.weight));
      const navIid = { view: 'iid' };
      if (!S.iid.length) I('err', 'KPI Tổng IID', 'Chưa có KPI Tổng IID', 'Cần thiết lập KPI cấp Khối.', navIid);
      else if (Math.abs(iw - 100) > .01) I('err', 'KPI Tổng IID', 'Tổng tỷ trọng KPI IID phải bằng 100%', `Hiện tại: ${fmt(iw)}%.`, navIid);
      S.iid.forEach(k => fieldChecks(k, 'KPI Tổng IID', navIid));
      if (issues.length === n0) oks.push(['KPI Tổng IID', `${S.iid.length} KPI · tổng tỷ trọng 100%`]);
    }

    const R = RULES.dept;
    const targetDepts = adminMode ? S.depts : getVisibleDepts();
    targetDepts.forEach(d => {
      n0 = issues.length;
      const nav = { view: 'depts', dept: d.id }, sc = 'Bộ phận: ' + d.name;
      const a = sum(d.iidLinks.map(l => l.weight)), b = sum(d.kpis.map(k => k.weight));
      if (!inRange(a, R.iid)) I('err', sc, `Tỷ trọng nhận từ KPI IID ${fmtRuleReq(R.iid)}`, `Hiện tại: ${fmt(a)}%.`, nav);
      if (!inRange(b, R.dept)) I('err', sc, `Tỷ trọng KPI riêng ${fmtRuleReq(R.dept)}`, `Hiện tại: ${fmt(b)}%.`, nav);
      if (Math.abs(a + b - 100) > .01) I('err', sc, 'Tổng tỷ trọng phải bằng 100%', `Hiện tại: ${fmt(a + b)}%.`, nav);
      if (!inRange(d.kpis.length, R.deptKpiCount)) I('err', sc, `Số KPI riêng của bộ phận phải từ ${R.deptKpiCount[0]}–${R.deptKpiCount[1]}`, `Hiện có ${d.kpis.length} KPI.`, nav);
      d.kpis.forEach(k => fieldChecks(k, sc, nav));
      if (issues.length === n0) oks.push([sc, `IID ${fmt(a)}% · riêng ${fmt(b)}% · ${d.kpis.length} KPI`]);
    });

    const E = RULES.emp;
    const targetEmps = adminMode ? S.emps : getVisibleEmps();
    targetEmps.forEach(e => {
      n0 = issues.length;
      const nav = { view: 'emps', emp: e.id }, sc = 'Cá nhân: ' + e.name;
      const d = deptById(e.deptId);
      if (!d) I('err', sc, 'Nhân sự chưa thuộc bộ phận nào', 'Gán nhân sự vào một bộ phận để cascade KPI.', nav);
      const a = sum(e.iidLinks.map(l => l.weight)), b = sum(e.deptLinks.map(l => l.weight)), c = sum(e.kpis.map(k => k.weight));
      const cnt = e.iidLinks.length + e.deptLinks.length + e.kpis.length;
      if (!inRange(a, E.iid)) I('err', sc, `Tỷ trọng KPI IID ${fmtRuleReq(E.iid)}`, `Hiện tại: ${fmt(a)}%.`, nav);
      if (!inRange(b, E.dept)) I('err', sc, `Tỷ trọng KPI Bộ phận ${fmtRuleReq(E.dept)}`, `Hiện tại: ${fmt(b)}%.`, nav);
      if (!inRange(c, E.own)) I('err', sc, `Tỷ trọng KPI cá nhân ${fmtRuleReq(E.own)}`, `Hiện tại: ${fmt(c)}%.`, nav);
      if (Math.abs(a + b + c - 100) > .01) I('err', sc, 'Tổng tỷ trọng phải bằng 100%', `Hiện tại: ${fmt(a + b + c)}%.`, nav);
      if (cnt > E.maxKpi) I('err', sc, `Tối đa ${E.maxKpi} KPI / cá nhân`, `Hiện có ${cnt} KPI.`, nav);
      e.kpis.forEach(k => fieldChecks(k, sc, nav));
      if (issues.length === n0) oks.push([sc, `IID ${fmt(a)}% · BP ${fmt(b)}% · riêng ${fmt(c)}% · ${cnt} KPI`]);
    });

    return {
      issues, oks,
      errors: issues.filter(i => i.level === 'err').length,
      warns: issues.filter(i => i.level === 'warn').length
    };
  }
  function updateBadge() {
    const r = checkRules(), b = $('#rules-badge');
    if (b) {
      b.textContent = r.errors ? r.errors : '✓';
      b.classList.toggle('ok', !r.errors);
    }
    const b360 = $('#r360-badge');
    if (b360 && typeof get360TodoForReviewer === 'function') {
      const curQ = qOf(isNum(S.currentMonth) ? +S.currentMonth : 0);
      const myPid = curParticipantId();
      const todos = get360TodoForReviewer(curQ, myPid);
      const pending = todos.filter(x => !x.response).length;
      b360.textContent = pending > 0 ? String(pending) : '';
      b360.hidden = pending === 0;
      b360.classList.remove('ok');
    }
  }

  /* ---------- User Widget & Navigation Scoping ---------- */
  function updateUserWidget() {
    const u = curUser();
    const r = roleOf(u);
    const myDepts = getVisibleDepts();
    const d = deptById(u.deptId) || myDepts[0] || null;
    const extraCount = (u.role !== 'admin' && myDepts.length > 1) ? myDepts.length - 1 : 0;
    const deptBadge = d
      ? ` <span class="tag dept" style="font-size:10px;padding:1px 6px" title="${esc(myDepts.map(x => x.name).join(', '))}">${esc(d.name)}${extraCount > 0 ? ` +${extraCount} team` : ''}</span>`
      : '';
    const topName = $('#current-user-name');
    if (topName) topName.textContent = u.name;
    const topAvatar = $('#current-user-avatar');
    if (topAvatar) topAvatar.textContent = userInitials(u);
    const topRole = $('#current-user-role');
    if (topRole) topRole.innerHTML = `<span class="role-pill ${r.id}">${r.badge}</span>${deptBadge}`;

    const sbName = $('#sidebar-user-name');
    if (sbName) sbName.textContent = u.name;
    const sbAvatar = $('#sidebar-user-avatar');
    if (sbAvatar) sbAvatar.textContent = userInitials(u);
    const sbRole = $('#sidebar-user-role');
    if (sbRole) sbRole.innerHTML = `<span class="role-pill ${r.id}">${r.badge}</span>${deptBadge}`;

    const show = (sel, on) => { const el = $(sel); if (el) el.style.display = on ? '' : 'none'; };
    show('#nav-users', isAdm());
    show('#nav-sep-admin', isAdm());
    show('#nav-rules', u.role !== 'staff');
    show('#nav-cascade', u.role !== 'staff');
    show('#btn-export', isAdm());
    show('#btn-import', isAdm());
    show('#btn-reset', isAdm());

    const navEmps = $('#nav-emps');
    if (navEmps) navEmps.innerHTML = `<i>③</i>${u.role === 'staff' ? 'KPI của tôi' : 'KPI Cá nhân'}`;
    const navDepts = $('#nav-depts');
    if (navDepts) navDepts.innerHTML = `<i>②</i>${u.role === 'staff' ? 'Bộ phận của tôi' : 'KPI Bộ phận'}`;

    let banner = $('#preview-tab-banner');
    if (isPreviewTab()) {
      if (!banner) {
        const mainEl = $('.main');
        if (mainEl) {
          banner = document.createElement('div');
          banner.id = 'preview-tab-banner';
          banner.className = 'preview-tab-banner';
          mainEl.insertBefore(banner, mainEl.firstChild);
        }
      }
      if (banner) {
        banner.hidden = false;
        const previewDeptsHtml = (u.role !== 'admin' && myDepts.length)
          ? myDepts.map(x => `<span class="tag dept" style="font-size:10px">${esc(x.name)}</span>`).join(' ')
          : '';
        banner.innerHTML = `
          <div class="preview-banner-text">
            <span>👁 <b>Góc nhìn xem thử (Tab độc lập):</b> Đang truy cập dưới quyền của <b>${esc(u.name)}</b></span>
            <span class="role-pill ${r.id}">${r.badge}</span>
            ${previewDeptsHtml}
            <span class="preview-banner-sub">· Phiên Admin ở Tab gốc vẫn giữ nguyên</span>
          </div>
          <button type="button" class="btn sm preview-exit-btn" data-action="exit-preview-tab">✕ Đóng Tab góc nhìn này</button>
        `;
      }
    } else if (banner) {
      banner.hidden = true;
    }
  }

  function joinUserAsAdmin(uid) {
    const target = S.users.find(u => u.id === uid);
    if (!target) return;
    const url = new URL(window.location.href);
    url.searchParams.set('preview_uid', target.id);
    url.hash = 'dashboard';
    const win = window.open(url.toString(), '_blank');
    if (!win) {
      toast('⚠️ Trình duyệt đã chặn mở Tab mới! Vui lòng cho phép Pop-up trên trình duyệt.', true);
      return;
    }
    toast(`🚀 Đã mở góc nhìn của "${target.name}" (${roleOf(target).badge}) trong Tab mới!`);
  }

  function exitImpersonate() {
    setPreviewUid(null);
    try { localStorage.removeItem(ADMIN_ORIGIN_KEY); } catch (_) {}
    try { window.close(); } catch (_) {}
    const au = authUser() || S.users.find(u => u.id === 'u_admin') || S.users[0];
    if (au) S.currentUserId = au.id;
    UI.selDept = UI.selEmp = null;
    updateUserWidget();
    navigate('dashboard');
    toast('✅ Đã thoát góc nhìn xem thử và quay lại phiên chính');
  }

  /* ---------- UI atoms ---------- */
  function chip(score) {
    const r = rating(score);
    return `<span class="chip r-${r.code}">${r.code === 'NA' ? '–' : r.code} · ${r.label}</span>`;
  }
  function ring(score, lg = false) {
    const r = rating(score);
    return `<div class="ring ${lg ? 'lg' : ''}" style="--p:${score === null ? 0 : Math.min(score, 100)};--c:${RATING_COLOR[r.code]}"><span>${score === null ? '–' : fmt(score, 0)}</span></div>`;
  }
  function pctBar(p) {
    const c = RATING_COLOR[rating(p).code];
    return `<div class="row"><div class="bar" style="flex:1"><span style="width:${p === null ? 0 : Math.min(p, 100)}%;background:${c}"></span></div><b class="small" style="min-width:50px;text-align:right">${pctTxt(p)}</b></div>`;
  }
  function wordInitials(words) { return words.slice(0, 2).map(w => w[0]).join('').toUpperCase(); }
  const letterWords = s => String(s).split(/\s+/).filter(w => /^\p{L}/u.test(w));
  const deptInitials = d => { const w = letterWords(d.name); return w.length > 1 ? wordInitials(w) : (w[0] || '?').slice(0, 2).toUpperCase(); };
  const empInitials = e => { const w = letterWords(e.name); return w.length > 1 ? wordInitials(w.slice(-2)) : (w[0] || '?').slice(0, 2).toUpperCase(); };
  const userInitials = u => {
    if (!u) return '?';
    if (u.id === 'u_admin' || u.role === 'admin') return 'AD';
    const w = letterWords(u.name || '');
    return w.length > 1 ? wordInitials(w.slice(-2)) : (u.name || '?').slice(0, 2).toUpperCase();
  };
  const empColor = e => deptById(e?.deptId)?.color || '#0068b7';
  const avatar = (txt, color = '#0068b7', size = 44) => {
    let c = String(color || '#0068b7').trim();
    if (c.startsWith('var(') || !c) c = '#0068b7';
    return `<div class="avatar" style="background:${c};color:#ffffff;width:${size}px;height:${size}px;min-width:${size}px;min-height:${size}px;font-size:${size < 40 ? 12 : 14}px;border-radius:${size < 40 ? 9 : 12}px;display:grid;place-items:center;font-weight:800;flex-shrink:0">${esc(txt)}</div>`;
  };
  const typeTag = k => `<span class="tag ${k.type}">${k.type === 'activity' ? 'Hoạt động' : 'Kết quả'}</span>`;
  const dirTxt = k => k.direction === 'down' ? '↓ càng thấp càng tốt' : '↑ càng cao càng tốt';
  const rollupBadge = k => {
    if (!k.rollupMode || k.rollupMode === 'manual') return '';
    return `<span class="rollup-tag ${k.rollupMode === 'rollup_sum' ? 'sum' : ''}" title="${ROLLUP_MODES[k.rollupMode]}">${k.rollupMode === 'rollup_sum' ? '⚡ Tổng SUM' : '⚡ TB AVG'}</span>`;
  };

  function weightStat(label, val, range, extra = '') {
    const ok = range ? inRange(val, range) : Math.abs(val - 100) < .01;
    const rng = range ? fmtRange(range) : '= 100%';
    return `<div class="wstat">
      <div class="row small"><span class="muted">${label}</span><span class="spacer"></span><b>${fmt(val)}%</b><span class="tag ${ok ? 'good' : 'bad'}">${rng}</span></div>
      <div class="bar mt-s"><span style="width:${Math.min(val, 100)}%;background:${ok ? 'var(--g-brand)' : 'var(--red)'}"></span></div>${extra}
    </div>`;
  }
  function countStat(label, val, range) {
    const ok = inRange(val, range);
    const rng = range[0] === 0 ? `≤ ${range[1]}` : `${range[0]}–${range[1]}`;
    return `<div class="wstat">
      <div class="row small"><span class="muted">${label}</span><span class="spacer"></span><b>${val}</b><span class="tag ${ok ? 'good' : 'bad'}">${rng}</span></div>
      <div class="bar mt-s"><span style="width:${Math.min(val / range[1] * 100, 100)}%;background:${ok ? 'var(--g-brand)' : 'var(--red)'}"></span></div>
    </div>`;
  }

  /* ---------- Chart (SVG 13 tháng: T12/26 + T1..T12/2027) ---------- */
  function chartSVG(k) {
    const W = 680, H = 220, P = { l: 46, r: 12, t: 18, b: 28 };
    const N = MONTHS.length;
    const mTargets = MONTHS.map((_, i) => monthTargetOf(k, i));
    const vals = k.monthly.map(v => isNum(v) ? +v : null);
    const max = (Math.max(...mTargets, ...vals.filter(v => v !== null)) * 1.18) || 1;
    const iw = W - P.l - P.r, ih = H - P.t - P.b, bw = iw / N;
    let g = '';
    for (let i = 0; i <= 4; i++) {
      const y = P.t + ih * i / 4;
      g += `<line class="grid-line" x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}"/><text x="${P.l - 6}" y="${y + 3}" text-anchor="end">${fmtShort(max * (1 - i / 4))}</text>`;
    }
    const pts = [];
    vals.forEach((v, i) => {
      const mt = mTargets[i];
      const cx = P.l + bw * i + bw / 2;
      const ty = P.t + ih - ih * mt / max;
      pts.push(`${cx},${ty}`);
      const x = P.l + bw * i + bw * .18, w = bw * .64;
      if (v !== null) {
        const h = Math.max(ih * v / max, 1);
        const ok = k.direction === 'down' ? v <= mt : v >= mt;
        g += `<rect class="bar-actual" x="${x}" y="${P.t + ih - h}" width="${w}" height="${h}" rx="4" fill="${ok ? 'url(#gOk)' : 'url(#gBad)'}" opacity="${isMonthSelected(i) ? 1 : .35}"><title>${MONTHS[i]}: Thực tế ${fmt(v)} / Mục tiêu ${fmt(mt)} ${esc(k.unit)}</title></rect>`;
      }
      g += `<text x="${cx}" y="${H - 8}" text-anchor="middle" style="${isMonthSelected(i) ? 'font-weight:700;fill:var(--primary)' : (i === 0 ? 'font-weight:700;fill:#b45309' : 'fill:var(--muted)')}">${MONTHS[i]}</text>`;
    });
    if (pts.length) {
      g += `<polyline points="${pts.join(' ')}" fill="none" stroke="var(--orange)" stroke-width="1.8" stroke-dasharray="5 3"/>`;
      pts.forEach((pt, i) => {
        const [cx, cy] = pt.split(',');
        g += `<circle cx="${cx}" cy="${cy}" r="2.6" fill="var(--orange)"><title>Mục tiêu ${MONTHS[i]}: ${fmt(mTargets[i])} ${esc(k.unit)}</title></circle>`;
      });
    }
    g += `<text x="${W - P.r}" y="${P.t - 4}" text-anchor="end" style="fill:var(--orange);font-weight:600">--- Mục tiêu theo tháng (${fmtShort(mTargets[0])})</text>`;
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Biểu đồ ${esc(k.name)}">
      <defs>
        <linearGradient id="gOk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#26a5e4"/><stop offset="1" stop-color="#0068b7"/></linearGradient>
        <linearGradient id="gBad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f59e0b"/><stop offset="1" stop-color="#ef4444"/></linearGradient>
      </defs>${g}</svg>`;
  }

  /* ---------- KPI items table ---------- */
  function itemsTable(groups, period, scope, eid) {
    let rows = '';
    const canEdit = canEditKpi(scope, eid);
    const months = resolveMonths(period);
    const periodLbl = months.length === 1 ? monthShort(months[0]) : (months.length === 12 && months[0] === 1 ? 'Năm 2027' : `${months.length} tháng`);
    const allItems = groups.flatMap(g => g.items);
    const totalW = sum(allItems.map(i => +i.weight || 0));
    const totalScore = scoreOf(allItems, months);
    groups.forEach(g => {
      const grpW = sum(g.items.map(i => +i.weight || 0));
      const grpPts = scoreOf(g.items, months);
      rows += `<tr class="group-row"><td colspan="10">${g.title} · Tỷ trọng ${fmt(grpW)}%${grpPts !== null ? ` · <b>${fmt(grpPts, 1)} điểm</b>` : ''}</td></tr>`;
      if (!g.items.length) rows += `<tr><td colspan="10" class="muted small">Chưa có KPI trong nhóm này</td></tr>`;
      g.items.forEach(it => {
        const k = it.kpi;
        if (!k) {
          rows += `<tr><td><span class="tag bad">Lỗi</span></td><td colspan="8" class="muted">Liên kết tới KPI không còn tồn tại</td><td class="num">${canEdit ? it.actions || '' : ''}</td></tr>`;
          return;
        }
        const p = pctOf(k, months), a = actualOf(k, months), tPeriod = targetOf(k, months);
        const pts = weightedPointsOf(k, it.weight, months);
        const ptsTitle = p !== null ? `Điểm KPI = ${fmt(p, 1)}% (tối đa ${RULES.cap}%) × ${fmt(it.weight)}% = ${fmt(pts, 2)} điểm` : 'Chưa có kết quả thực tế trong kỳ (tính 0 điểm)';
        rows += `<tr>
          <td class="col-source"><span class="tag ${g.cls}">${g.tag}</span></td>
          <td class="kpi-col-cell">
            <div class="kpi-name">${esc(k.name)} ${rollupBadge(k)}</div>
            ${k.desc ? `<div class="kpi-desc">${esc(k.desc)}</div>` : ''}
            <div class="kpi-meta">${typeTag(k)} <span>👤 ${esc(k.owner || '—')}</span> · <span>📁 ${esc(k.source || '—')}</span></div>
          </td>
          <td class="num col-target">
            <div><b style="color:var(--primary)" title="Mục tiêu kỳ đang chọn (${esc(periodLbl)})">${fmt(tPeriod)}</b> <span class="muted small">${esc(k.unit)}</span></div>
            <div class="small muted" style="font-size:11px">MT năm: ${fmt(k.target)} ${esc(k.unit)}</div>
          </td>
          <td class="num col-weight"><b>${fmt(it.weight)}%</b></td>
          <td class="col-link">${it.link || '<span class="muted small">—</span>'}</td>
          <td class="num col-actual"><b>${fmt(a)}</b> <span class="muted small">${esc(k.unit)}</span></td>
          <td class="col-pct">${pctBar(p)}</td>
          <td class="num col-pts" title="${esc(ptsTitle)}"><b>${pts !== null ? fmt(pts, 1) : '–'}</b>${pts !== null ? ' <span class="muted small">đ</span>' : ''}</td>
          <td class="col-rating">${chip(p)}</td>
          <td class="num col-act" style="white-space:nowrap">${canEdit ? (it.actions || '') : ''}</td>
        </tr>`;
      });
    });
    const footRow = allItems.length ? `<tfoot><tr style="background:var(--surface-2, #f8fafc);font-weight:700;border-top:2px solid var(--line)">
      <td colspan="3">Tổng điểm KPI <span class="muted small" style="font-weight:400">(Σ Tỷ lệ hoàn thành [≤ ${RULES.cap}%] × Hệ số tỷ trọng)</span></td>
      <td class="num">${fmt(totalW)}%</td>
      <td colspan="3" class="muted small" style="font-weight:400;text-align:right">Tổng điểm quy đổi:</td>
      <td class="num" style="color:var(--primary)">${totalScore !== null ? fmt(totalScore, 1) + ' đ' : '–'}</td>
      <td>${chip(totalScore)}</td>
      <td></td>
    </tr></tfoot>` : '';
    return `<div class="table-wrap"><table class="kpi-table">
      <colgroup>
        <col style="width: 76px">
        <col style="min-width: 280px; width: 28%">
        <col style="width: 145px">
        <col style="width: 105px">
        <col style="width: 145px">
        <col style="width: 118px">
        <col style="width: 150px">
        <col style="width: 96px">
        <col style="width: 135px">
        <col style="width: 104px">
      </colgroup>
      <thead><tr>
        <th class="col-source">Nguồn</th>
        <th class="col-kpi">KPI & Mô tả mục tiêu</th>
        <th class="num col-target">MT kỳ (${esc(periodLbl)}) / Năm</th>
        <th class="num col-weight">Hệ số (Tỷ trọng)</th>
        <th class="col-link">Liên kết lên</th>
        <th class="num col-actual">Thực tế kỳ</th>
        <th class="col-pct" title="Tỷ lệ hoàn thành tối đa ${RULES.cap}%">% HT (≤${RULES.cap}%)</th>
        <th class="num col-pts" title="Điểm KPI = % hoàn thành (tối đa ${RULES.cap}%) × Hệ số tỷ trọng">Điểm KPI</th>
        <th class="col-rating">Đánh giá</th>
        <th class="col-act"></th>
      </tr></thead>
      <tbody>${rows}</tbody>${footRow}</table></div>`;
  }
  const kpiActions = (scope, eid, kid) =>
    `<button class="icon-btn" title="Set KPI theo từng tháng" data-action="monthly-kpi-modal" data-scope="${scope}" data-eid="${eid || ''}" data-kid="${kid}">📅</button>` +
    `<button class="icon-btn" title="Sửa KPI" data-action="edit-kpi" data-scope="${scope}" data-eid="${eid || ''}" data-kid="${kid}">✎</button>` +
    `<button class="icon-btn del" title="Xóa KPI" data-action="del-kpi" data-scope="${scope}" data-eid="${eid || ''}" data-kid="${kid}">🗑</button>`;
  const linkName = id => { const f = findKpi(id); return f ? `<span class="tag ${f.level}">${esc(f.kpi.name)}</span>` : (id ? '<span class="tag bad">Không tồn tại</span>' : ''); };

  /* =========================================================
     VIEWS TÙY BIẾN THEO VAI TRÒ
     ========================================================= */
  const VIEWS = {
    dashboard: ['Tổng quan', 'Bảng điều khiển theo dõi tiến độ mục tiêu (Chạy thử từ Tháng 12/2026 & Năm 2027)'],
    iid: ['① KPI Tổng IID', 'Mục tiêu cấp Khối – điểm xuất phát của toàn bộ hệ thống KPI'],
    depts: ['② KPI Bộ phận', 'Mục tiêu cấp bộ phận & thiết lập KPI theo tháng'],
    emps: ['③ KPI Cá nhân', 'Thiết lập KPI năm & KPI theo từng tháng cho đến từng cá nhân'],
    tracking: ['Theo dõi & Set KPI tháng', 'Thiết lập chỉ tiêu KPI theo tháng & nhập số liệu thực tế (T12/2026 – T12/2027)'],
    review: ['Review KPI (Tháng & Quý)', 'Tự đánh giá → Quản lý review → Chốt kết quả hàng tháng (T12/2026 – T12/2027) và hàng quý'],
    review360: ['Review 360° Nội bộ', 'Đánh giá mức độ hài lòng trong tổ chức (Admin chỉ định tối đa 5 + Cá nhân tự chọn tối đa 5)'],
    cascade: ['Cây liên kết KPI', 'Kiểm tra liên kết đa chiều: Cascade mục tiêu & Roll-up thực tế'],
    rules: ['Kiểm tra nguyên tắc', 'Rà soát tỷ trọng, số lượng KPI và liên kết theo quy định'],
    users: ['Phân quyền & Người dùng', 'Quản lý tài khoản, mật khẩu & phân cấp quản lý']
  };

  /* ---------- Dashboard ---------- */
  function viewDashboard() {
    const P = ytd(), m = isNum(S.currentMonth) ? +S.currentMonth : 0, curQ = qOf(m);
    const qLabel = curQ === 0 ? 'T12/26' : ('Q' + curQ);
    const u = curUser();

    if (u.role !== 'admin') {
      const myEmp = getCurEmp();
      if (!myEmp) {
        return `<section class="card empty" style="padding:48px 24px;text-align:center">
          <div style="font-size:42px;margin-bottom:12px">👤</div>
          <h3>Chưa tìm thấy hồ sơ nhân sự liên kết</h3>
          <p class="muted">Tài khoản <b>${esc(u.name)}</b> (${esc(u.email)}) chưa được gắn với mã nhân sự nào trong hệ thống.</p>
          <div class="row mt" style="justify-content:center">
            <button class="btn ghost" data-action="change-pwd-modal">🔑 Đổi mật khẩu</button>
          </div>
        </section>`;
      }

      const myDept = deptById(myEmp.deptId) || (u.deptId ? deptById(u.deptId) : null);

      // 1. KPI Khối (IID)
      const itemsIid = myEmp.iidLinks.map(l => ({ kind: 'iid', kpi: findKpi(l.kpiId)?.kpi, weight: +l.weight || 0, kpiId: l.kpiId }));
      const wIid = sum(itemsIid.map(x => x.weight));
      const rawPtsIid = scoreOf(itemsIid, ...P);
      const ptsIid = rawPtsIid !== null ? Math.round(rawPtsIid * 10) / 10 : (wIid === 0 ? 0 : null);
      const pctIid = (rawPtsIid !== null && wIid > 0) ? (rawPtsIid / wIid * 100) : null;

      // 2. KPI Bộ phận
      const itemsDept = myEmp.deptLinks.map(l => ({ kind: 'dept', kpi: findKpi(l.kpiId)?.kpi, weight: +l.weight || 0, kpiId: l.kpiId }));
      const wDept = sum(itemsDept.map(x => x.weight));
      const rawPtsDept = scoreOf(itemsDept, ...P);
      const ptsDept = rawPtsDept !== null ? Math.round(rawPtsDept * 10) / 10 : (wDept === 0 ? 0 : null);
      const pctDept = (rawPtsDept !== null && wDept > 0) ? (rawPtsDept / wDept * 100) : null;

      // 3. KPI Cá nhân
      const itemsOwn = myEmp.kpis.map(k => ({ kind: 'own', kpi: k, weight: +k.weight || 0 }));
      const wOwn = sum(itemsOwn.map(x => x.weight));
      const rawPtsOwn = scoreOf(itemsOwn, ...P);
      const ptsOwn = rawPtsOwn !== null ? Math.round(rawPtsOwn * 10) / 10 : (wOwn === 0 ? 0 : null);
      const pctOwn = (rawPtsOwn !== null && wOwn > 0) ? (rawPtsOwn / wOwn * 100) : null;

      // Tổng điểm KPI = Σ (Tỷ lệ hoàn thành [tối đa 150%] × Hệ số tỷ trọng %)
      const totalSetPts = Math.round((wIid + wDept + wOwn) * 10) / 10 || 100;
      const empTotalRaw = empScore(myEmp, ...P);
      const totalEarnedPts = empTotalRaw !== null ? Math.round(empTotalRaw * 10) / 10 : 0;
      const overallPct = empTotalRaw;
      const barDenom = Math.max(100, (ptsIid || 0) + (ptsDept || 0) + (ptsOwn || 0));

      // Trạng thái review tháng hiện tại
      const myRev = getReview('emp', myEmp.id, 'month', m);
      const st = REVIEW_STATUS.find(x => x[0] === myRev.status) || REVIEW_STATUS[0];

      const roleMap = {
        manager: { label: '💼 Manager (Trưởng bộ phận)', pillClass: 'manager' },
        leader: { label: '⭐ Leader (Trưởng nhóm)', pillClass: 'leader' },
        staff: { label: '👤 Nhân viên', pillClass: 'staff' }
      };
      const curRoleInfo = roleMap[u.role] || roleMap.staff;

      const myDepts = getVisibleDepts();
      const myDeptsLabel = myDepts.length ? myDepts.map(x => x.name).join(', ') : (myDept?.name || 'Chưa gán bộ phận');
      const deptMembers = (u.role === 'manager' || u.role === 'leader')
        ? getVisibleEmps()
        : [];
      const empRows = deptMembers.map(e => ({ e, s: empScore(e, ...P) })).sort((a, b) => b.s - a.s);

      return `
      <section class="card dash-head">
        <div style="min-width:0">
          <div class="small muted">
            <span class="role-pill ${curRoleInfo.pillClass}">${curRoleInfo.label}</span>
            ${esc(myEmp.title || u.title || '')} · ${esc(myDeptsLabel)}
          </div>
          <h2>Xin chào, ${esc(myEmp.name)}</h2>
        </div>
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <button class="btn ghost" data-action="monthly-kpi-modal" data-scope="emp" data-eid="${myEmp.id}">📅 Set KPI theo tháng</button>
          <button class="btn" data-action="goto" data-view="tracking">▤ Nhập số liệu ${monthShort(m)}</button>
          <button class="btn ghost" data-action="review-edit" data-type="emp" data-eid="${myEmp.id}" data-mode="month" data-val="${m}">★ Tự đánh giá ${monthShort(m)} <span class="tag ${st[2]}" style="margin-left:4px">${st[1]}</span></button>
        </div>
      </section>

      <section class="card mt">
        <div class="score-head">
          <div>
            <div class="label-caps">Tổng điểm KPI · ${formatMonthsLabel(P)}</div>
            <div class="score-big">${totalEarnedPts}<span>/ ${totalSetPts} điểm (tối đa ${RULES.cap}đ)</span></div>
          </div>
          <div style="text-align:right">
            ${chip(overallPct)}
            <div class="small muted" style="margin-top:6px">= Σ (Tỷ lệ HT ≤ ${RULES.cap}% × Hệ số) · Khối ${wIid}% + BP ${wDept}% + CN ${wOwn}%</div>
          </div>
        </div>

        <div class="stacked-kpi-bar" title="Khối: ${ptsIid || 0}đ | Bộ phận: ${ptsDept || 0}đ | Cá nhân: ${ptsOwn || 0}đ">
          <div class="stacked-seg iid" style="width:${Math.max(0, ((ptsIid || 0) / barDenom * 100))}%" title="KPI Khối: ${ptsIid || 0}/${wIid} điểm">
            ${(ptsIid || 0) >= 8 ? `Khối: ${ptsIid}đ` : ''}
          </div>
          <div class="stacked-seg dept" style="width:${Math.max(0, ((ptsDept || 0) / barDenom * 100))}%" title="KPI Bộ phận: ${ptsDept || 0}/${wDept} điểm">
            ${(ptsDept || 0) >= 8 ? `Bộ phận: ${ptsDept}đ` : ''}
          </div>
          <div class="stacked-seg own" style="width:${Math.max(0, ((ptsOwn || 0) / barDenom * 100))}%" title="KPI Cá nhân: ${ptsOwn || 0}/${wOwn} điểm">
            ${(ptsOwn || 0) >= 8 ? `Cá nhân: ${ptsOwn}đ` : ''}
          </div>
        </div>

        <div class="stacked-legend">
          <div class="stacked-legend-item">
            <span class="stacked-dot" style="background:var(--primary)"></span>
            <span><b>KPI Khối:</b> ${ptsIid !== null ? ptsIid : '—'} / ${wIid} đ (${pctTxt(pctIid)})</span>
          </div>
          <div class="stacked-legend-item">
            <span class="stacked-dot" style="background:var(--teal)"></span>
            <span><b>KPI Bộ phận:</b> ${ptsDept !== null ? ptsDept : '—'} / ${wDept} đ (${pctTxt(pctDept)})</span>
          </div>
          <div class="stacked-legend-item">
            <span class="stacked-dot" style="background:var(--sky)"></span>
            <span><b>KPI Cá nhân:</b> ${ptsOwn !== null ? ptsOwn : '—'} / ${wOwn} đ (${pctTxt(pctOwn)})</span>
          </div>
        </div>
      </section>

      <section class="pillar-grid">
        <div class="pillar-card iid">
          <div class="pillar-head">
            <div class="pillar-badge-title">
              <span class="section-num iid" style="margin:0">1</span>
              <span>KPI Khối IID</span>
            </div>
            <span class="pillar-target-weight">Tỷ trọng: ${wIid} điểm</span>
          </div>
          <div class="pillar-metric-row">
            <div>
              <div class="pillar-big-score">${ptsIid !== null ? ptsIid : '—'} <span style="font-size:14px;color:var(--muted)">/ ${wIid} đ</span></div>
              <div class="pillar-pct-tag" style="margin-top:2px">Hoàn thành: <b>${pctTxt(pctIid)}</b> ${chip(pctIid)}</div>
            </div>
          </div>
          <div class="pillar-foot">
            <span class="small muted">${itemsIid.length} chỉ số</span>
            <button class="btn ghost sm" data-action="goto" data-view="iid">Xem chi tiết →</button>
          </div>
        </div>

        <div class="pillar-card dept">
          <div class="pillar-head">
            <div class="pillar-badge-title">
              <span class="section-num dept" style="margin:0">2</span>
              <span>KPI Bộ phận</span>
            </div>
            <span class="pillar-target-weight">Tỷ trọng: ${wDept} điểm</span>
          </div>
          <div class="pillar-metric-row">
            <div>
              <div class="pillar-big-score">${ptsDept !== null ? ptsDept : '—'} <span style="font-size:14px;color:var(--muted)">/ ${wDept} đ</span></div>
              <div class="pillar-pct-tag" style="margin-top:2px">Hoàn thành: <b>${pctTxt(pctDept)}</b> ${chip(pctDept)}</div>
            </div>
          </div>
          <div class="pillar-foot">
            <span class="small muted">${itemsDept.length} chỉ số</span>
            <button class="btn ghost sm" data-action="goto" data-view="depts" ${myDept ? `data-dept="${myDept.id}"` : ''}>Xem chi tiết →</button>
          </div>
        </div>

        <div class="pillar-card own">
          <div class="pillar-head">
            <div class="pillar-badge-title">
              <span class="section-num emp" style="margin:0">3</span>
              <span>KPI Cá nhân</span>
            </div>
            <span class="pillar-target-weight">Tỷ trọng: ${wOwn} điểm</span>
          </div>
          <div class="pillar-metric-row">
            <div>
              <div class="pillar-big-score">${ptsOwn !== null ? ptsOwn : '—'} <span style="font-size:14px;color:var(--muted)">/ ${wOwn} đ</span></div>
              <div class="pillar-pct-tag" style="margin-top:2px">Hoàn thành: <b>${pctTxt(pctOwn)}</b> ${chip(pctOwn)}</div>
            </div>
          </div>
          <div class="pillar-foot">
            <span class="small muted">${itemsOwn.length} chỉ số</span>
            <button class="btn ghost sm" data-action="goto" data-view="emps" data-emp="${myEmp.id}">Xem & Set KPI tháng →</button>
          </div>
        </div>
      </section>

      ${deptMembers.length > 0 ? `
      <section class="card mt">
        <div class="card-head">
          <div>
            <div class="row" style="gap:8px;flex-wrap:wrap">
              <span class="section-num dept">👥</span>
              <h2>Nhân sự thuộc phạm vi quản lý (${esc(myDeptsLabel)})</h2>
              <span class="tag">${deptMembers.length} thành viên</span>
            </div>
          </div>
          <div class="row" style="gap:8px">
            <button class="btn ghost sm" data-action="goto-track-targets" data-level="emp">📅 Set KPI tháng cho team</button>
            <button class="btn ghost sm" data-action="goto" data-view="review">★ Đánh giá ${monthShort(m)} cho team</button>
          </div>
        </div>
        <div class="dept-list mt">
          ${empRows.map(r => `<div class="row person" data-action="goto" data-view="emps" data-emp="${r.e.id}">
            ${avatar(empInitials(r.e), empColor(r.e), 34)}
            <div style="flex:1;min-width:0">
              <div class="kpi-name">${esc(r.e.name)}</div>
              <div class="kpi-meta">${esc(r.e.title || '')} · <span class="tag dept" style="font-size:10px;padding:1px 6px">${esc(deptById(r.e.deptId)?.name || '—')}</span></div>
            </div>
            <button class="btn ghost sm" data-action="monthly-kpi-modal" data-scope="emp" data-eid="${r.e.id}" title="Set KPI theo tháng cho ${esc(r.e.name)}">📅 Set KPI tháng</button>
            <b class="small">${pctTxt(r.s)}</b>${chip(r.s)}
          </div>`).join('')}
        </div>
      </section>
      ` : ''}
      `;
    }

    // 3. GÓC NHÌN ADMIN (GIÁM ĐỐC KHỐI)
    const sIid = iidScore(...P);
    const rr = checkRules();
    const deptKpiN = sum(S.depts.map(d => d.kpis.length));
    const dScores = S.depts.map(d => deptScore(d, ...P)).filter(v => v !== null);
    const empRows = S.emps.map(e => ({ e, s: empScore(e, ...P) }));

    const dist = { A: 0, B: 0, C: 0, D: 0, NA: 0 };
    empRows.forEach(r => dist[rating(r.s).code]++);
    const total = S.emps.length || 1, R0 = 60, C = 2 * Math.PI * R0;
    let off = 0, circles = '';
    ['A', 'B', 'C', 'D', 'NA'].forEach(code => {
      const len = dist[code] / total * C;
      if (len > 0) circles += `<circle cx="75" cy="75" r="${R0}" stroke="${RATING_COLOR[code]}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}"/>`;
      off += len;
    });
    const rngTxt = { A: '≥ 100%', B: '90 – <100%', C: '75 – <90%', D: '< 75%', NA: 'Chưa có số liệu' };
    const legend = [...RATINGS.map(r => r.code), 'NA'].filter(c => c !== 'NA' || dist.NA).map(code => {
      const r = RATINGS.find(x => x.code === code) || { label: 'Chưa có dữ liệu' };
      return `<div class="legend-item ${code === 'D' && dist.D ? 'bad' : ''}"><span class="dot" style="background:${RATING_COLOR[code]}"></span><div><div>${code === 'NA' ? '–' : code} · ${r.label}</div><div class="rng">${rngTxt[code]}</div></div><b>${dist[code]}</b></div>`;
    }).join('');

    const sorted = empRows.filter(r => r.s !== null).sort((a, b) => b.s - a.s);
    const personRow = r => `<div class="row person" data-action="goto" data-view="emps" data-emp="${r.e.id}">
        ${avatar(empInitials(r.e), empColor(r.e), 34)}
        <div style="flex:1;min-width:0"><div class="kpi-name">${esc(r.e.name)}</div><div class="kpi-meta">${esc(r.e.title)} · ${esc(deptById(r.e.deptId)?.name || '—')}</div></div>
        <b class="small">${pctTxt(r.s)}</b>${chip(r.s)}
      </div>`;

    return `
    <section class="card dash-head">
      <div style="min-width:0">
        <div class="small muted">Xin chào, <b>${esc(u.name)}</b> · Kỳ dữ liệu đang xem: <b style="color:var(--primary)">${formatMonthsLabel(P)}</b></div>
        <h2>Tổng quan Khối IID</h2>
      </div>
      <div class="row" style="flex-wrap:wrap;gap:8px">
        <button class="btn ghost" data-action="goto-track-targets" data-level="emp">🎯 Set KPI theo tháng (Cá nhân)</button>
        <button class="btn" data-action="goto" data-view="tracking" id="hero-tracking">▤ Nhập số liệu ${monthShort(m)}</button>
        <button class="btn ghost" data-action="goto" data-view="review" id="hero-review">★ Review ${monthShort(m)}</button>
      </div>
    </section>

    <section class="grid g-4 mt">
      <div class="card stat"><span class="glow" style="background:var(--blue)"></span><div class="label">Điểm KPI Tổng IID</div><div class="value">${pctTxt(sIid)}</div><div class="hint">${formatMonthsLabel(P)} · ${chip(sIid)}</div></div>
      <div class="card stat"><span class="glow" style="background:var(--teal)"></span><div class="label">Bộ phận</div><div class="value">${S.depts.length}</div><div class="hint">${deptKpiN} KPI riêng · điểm TB ${pctTxt(dScores.length ? sum(dScores) / dScores.length : null)}</div></div>
      <div class="card stat"><span class="glow" style="background:var(--sky)"></span><div class="label">Nhân sự & Tài khoản</div><div class="value">${S.emps.length}</div><div class="hint">${S.users.length} tài khoản · Set KPI đến từng cá nhân</div></div>
      <div class="card stat entity" data-action="goto" data-view="rules"><span class="glow" style="background:${rr.errors ? 'var(--red)' : 'var(--green)'}"></span><div class="label">Nguyên tắc</div><div class="value" style="color:${rr.errors ? 'var(--red)' : 'var(--green)'}">${rr.errors ? rr.errors + ' lỗi' : 'Đạt'}</div><div class="hint">${rr.warns} cảnh báo · bấm để xem chi tiết</div></div>
    </section>

    <section class="grid g-21 mt">
      <div class="card">
        <div class="card-head"><span class="section-num">1</span><h2>KPI Tổng IID – tiến độ theo kỳ chọn</h2><span class="tag">${formatMonthsLabel(P)}</span></div>
        <div class="kpi-list">
          ${S.iid.map(k => {
            const p = pctOf(k, ...P), a = actualOf(k, ...P), tP = targetOf(k, ...P);
            return `<div class="kpi-line">
            <div class="row"><div style="flex:1;min-width:0">
              <div class="kpi-name">${esc(k.name)} ${rollupBadge(k)}</div>
              <div class="kpi-meta" style="margin-top:3px">MT kỳ: <b style="color:var(--primary)">${fmt(tP)} ${esc(k.unit)}</b> (MT năm: ${fmt(k.target)} ${esc(k.unit)}) · Thực tế kỳ: <b>${fmt(a)} ${esc(k.unit)}</b> · Tỷ trọng: <b>${fmt(k.weight)}%</b></div>
            </div>${chip(p)}</div>
            <div class="mt-s">${pctBar(p)}</div></div>`;
          }).join('') || '<div class="empty">Chưa có KPI IID</div>'}
        </div>
      </div>
      <div class="card">
        <div class="card-head"><span class="section-num emp">3</span><h2>Phân bố xếp loại cá nhân</h2></div>
        ${S.emps.length ? `
        <div class="donut-wrap">
          <div class="donut"><svg viewBox="0 0 150 150"><circle cx="75" cy="75" r="${R0}" stroke="#e2e8f0"/>${circles}</svg>
            <div class="center"><div><b>${S.emps.length}</b><small>nhân sự</small></div></div></div>
          <div class="legend">${legend}</div>
        </div>` : `
        <div style="padding:22px 12px;text-align:center">
          <div style="font-size:32px;margin-bottom:8px">👥</div>
          <h3 style="font-size:15px;color:var(--navy);font-weight:700">Hệ thống sẵn sàng chạy thử từ Tháng 12/2026</h3>
          <p class="muted small" style="margin:6px auto 16px;max-width:320px;line-height:1.5">Chưa có hồ sơ nhân sự nào. Bạn có thể thêm nhân sự, Import file CSV hoặc nạp dữ liệu mẫu để bắt đầu set KPI theo tháng cho từng cá nhân.</p>
          <div class="row" style="justify-content:center;gap:8px;flex-wrap:wrap">
            <button class="btn sm" data-action="import-users-modal">📥 Import nhân sự</button>
            <button class="btn sm ghost" data-action="goto" data-view="emps">③ Set KPI Cá nhân</button>
          </div>
        </div>`}
      </div>
    </section>

    <section class="grid g-2 mt">
      <div class="card">
        <div class="card-head"><span class="section-num dept">2</span><h2>Điểm KPI theo bộ phận</h2><span class="tag">${formatMonthsLabel(P)}</span></div>
        <div class="dept-list">
          ${S.depts.map(d => { const s = deptScore(d, ...P); return `<div class="row person" data-action="goto" data-view="depts" data-dept="${d.id}">
            ${ring(s)}<div style="flex:1;min-width:0"><div class="kpi-name">${esc(d.name)}</div><div class="kpi-meta">${esc(d.leader || 'Chưa gán trưởng BP')} · ${d.kpis.length} KPI riêng · ${S.emps.filter(e => e.deptId === d.id).length} nhân sự</div>
            <div class="bar mt-s"><span style="width:${s === null ? 0 : Math.min(s, 100)}%;background:${d.color}"></span></div></div>${chip(s)}</div>`; }).join('') || '<div class="empty">Chưa có bộ phận</div>'}
        </div>
      </div>
      <div class="card">
        <div class="card-head"><span class="section-num emp">3</span><h2>Nhân sự nổi bật & cần hỗ trợ</h2></div>
        ${S.emps.length ? `
        <div class="small muted" style="margin-bottom:8px">▲ Dẫn đầu</div>
        ${sorted.slice(0, 3).map(personRow).join('') || '<div class="empty">Chưa có dữ liệu</div>'}
        <div class="small muted" style="margin:14px 0 8px">▼ Cần hỗ trợ</div>
        ${sorted.length > 3 ? sorted.slice(-3).reverse().map(personRow).join('') : '<div class="muted small">—</div>'}
        ` : `
        <div style="padding:28px 12px;text-align:center" class="muted small">
          <div style="font-size:26px;margin-bottom:8px">📊</div>
          <div>Bảng xếp hạng nhân sự dẫn đầu và cần hỗ trợ sẽ tự động hiển thị tại đây khi có dữ liệu đánh giá.</div>
        </div>`}
      </div>
    </section>`;
  }

  /* ---------- KPI Tổng IID ---------- */
  function viewIid() {
    const P = ytd(), s = iidScore(...P), tw = sum(S.iid.map(k => k.weight));
    const periodLbl = P.length === 1 ? monthShort(P[0]) : `${P.length} tháng`;
    const linkedCount = k => {
      const d = S.depts.filter(x => x.iidLinks.some(l => l.kpiId === k.id) || x.kpis.some(y => y.linkTo === k.id)).length;
      const e = S.emps.filter(x => x.iidLinks.some(l => l.kpiId === k.id)).length;
      return `<span class="tag dept">${d} BP</span> <span class="tag emp">${e} CN</span>`;
    };
    const canManage = canManageIid();
    const rows = S.iid.map(k => {
      const p = pctOf(k, ...P), tP = targetOf(k, ...P), pts = weightedPointsOf(k, k.weight, ...P);
      const ptsTitle = p !== null ? `Điểm KPI = ${fmt(p, 1)}% (tối đa ${RULES.cap}%) × ${fmt(k.weight)}% = ${fmt(pts, 2)} điểm` : 'Chưa có kết quả thực tế trong kỳ';
      return `<tr>
        <td class="kpi-col-cell">
          <div class="kpi-name">${esc(k.name)} ${rollupBadge(k)}</div>
          ${k.desc ? `<div class="kpi-desc">${esc(k.desc)}</div>` : ''}
          <div class="kpi-meta">👤 ${esc(k.owner || '—')} · 📁 ${esc(k.source || '—')}</div>
        </td>
        <td class="col-type">${typeTag(k)}</td>
        <td class="num col-target">
          <div><b style="color:var(--primary)">${fmt(tP)}</b> <span class="muted small">${esc(k.unit)}</span></div>
          <div class="small muted" style="font-size:11px">MT năm: ${fmt(k.target)} ${esc(k.unit)}</div>
        </td>
        <td class="num col-weight"><b>${fmt(k.weight)}%</b></td>
        <td class="small muted col-calc">${AGGREGATIONS[k.aggregation]}<br>${dirTxt(k)}</td>
        <td class="num col-actual"><b>${fmt(actualOf(k, ...P))}</b> <span class="muted small">${esc(k.unit)}</span></td>
        <td class="col-pct">${pctBar(p)}</td>
        <td class="num col-pts" title="${esc(ptsTitle)}"><b>${pts !== null ? fmt(pts, 1) : '–'}</b>${pts !== null ? ' <span class="muted small">đ</span>' : ''}</td>
        <td class="col-rating">${chip(p)}</td>
        <td class="col-cascade">${linkedCount(k)}</td>
        <td class="num col-act" style="white-space:nowrap">${canManage ? kpiActions('iid', '', k.id) : '<span class="muted small">Xem</span>'}</td></tr>`;
    }).join('');

    return `
    <section class="grid g-12">
      <div class="card">
        <div class="card-head"><span class="section-num">1</span><h2>Điểm KPI Tổng IID</h2></div>
        <div class="row" style="gap:18px">${ring(s, true)}
          <div><div style="font-size:13px" class="muted">Kỳ đang xem: <b>${formatMonthsLabel(getSelectedMonths())}</b></div><div class="mt-s">${chip(s)}</div>
          <div class="small muted mt-s">${S.iid.length} KPI · tổng tỷ trọng <b style="color:${Math.abs(tw - 100) < .01 ? 'var(--green)' : 'var(--red)'}">${fmt(tw)}%</b></div></div>
        </div>
        <div class="mt">${weightStat('Tổng tỷ trọng KPI IID', tw, null)}</div>
      </div>
      <div class="card">
        <div class="card-head"><h2>Cơ chế Setup, Roll-up & Tính điểm KPI</h2></div>
        <div class="small muted" style="display:grid;gap:8px">
          <div>• <b>Quy tắc tính điểm</b>: Tỷ lệ hoàn thành từng KPI tối đa <b>${RULES.cap}%</b>, nhân với hệ số tỷ trọng (%) của từng KPI rồi cộng tổng thành điểm KPI Khối / Bộ phận / Cá nhân.</div>
          <div>• <b>⚡ Tự động Roll-up</b>: Tự động cộng dồn cả mục tiêu tháng và kết quả thực tế từ các phòng ban.</div>
          <div>• <b>Quyền hạn</b>: ${canManage ? '<span class="tag good">Bạn có quyền Admin để điều chỉnh mục tiêu khối</span>' : '<span class="tag">Chế độ xem định hướng chung</span>'}</div>
        </div>
      </div>
    </section>

    <section class="card mt">
      <div class="card-head" style="flex-wrap:wrap;gap:8px">
        <h2>Danh sách KPI Tổng IID</h2>
        <span class="spacer"></span>
        ${canManage ? `
          <button class="btn ghost" data-action="monthly-kpi-modal" data-scope="iid" data-eid="">📅 Set KPI theo tháng (Khối IID)</button>
          <button class="btn" data-action="add-kpi" data-scope="iid" id="btn-add-iid">＋ Thêm KPI IID</button>
        ` : ''}
      </div>
      <div class="table-wrap"><table class="kpi-table">
        <colgroup>
          <col style="min-width: 280px; width: 26%">
          <col style="width: 95px">
          <col style="width: 145px">
          <col style="width: 105px">
          <col style="width: 130px">
          <col style="width: 118px">
          <col style="width: 150px">
          <col style="width: 96px">
          <col style="width: 135px">
          <col style="width: 112px">
          <col style="width: 104px">
        </colgroup>
        <thead><tr>
          <th class="col-kpi">KPI Tổng IID & Mô tả</th>
          <th class="col-type">Loại</th>
          <th class="num col-target">MT kỳ (${esc(periodLbl)}) / Năm</th>
          <th class="num col-weight">Hệ số (Tỷ trọng)</th>
          <th class="col-calc">Cách tính</th>
          <th class="num col-actual">Thực tế kỳ</th>
          <th class="col-pct" title="Tỷ lệ hoàn thành tối đa ${RULES.cap}%">% HT (≤${RULES.cap}%)</th>
          <th class="num col-pts" title="Điểm KPI = % hoàn thành (tối đa ${RULES.cap}%) × Hệ số tỷ trọng">Điểm KPI</th>
          <th class="col-rating">Đánh giá</th>
          <th class="col-cascade">Được cascade</th>
          <th class="col-act"></th>
        </tr></thead>
        <tbody>${rows || '<tr><td colspan="11" class="empty">Chưa có KPI IID</td></tr>'}</tbody>
      </table></div>
    </section>

    <section class="grid g-2 mt">
      ${S.iid.map(k => `<div class="card"><div class="card-head"><h3>${esc(k.name)} ${rollupBadge(k)}</h3><span class="tag">${esc(k.unit)}</span>${chip(pctOf(k, ...P))}</div>${chartSVG(k)}</div>`).join('')}
    </section>`;
  }

  /* ---------- KPI Bộ phận ---------- */
  function deptCard(d, P) {
    const s = deptScore(d, ...P);
    const a = sum(d.iidLinks.map(l => l.weight)), b = sum(d.kpis.map(k => k.weight));
    const segs = deptItems(d).map(it => `<span style="width:${it.weight}%;background:${it.kind === 'iid' ? 'var(--blue)' : d.color};opacity:${it.kind === 'iid' ? .9 : .65};border-right:1px solid var(--bg)"></span>`).join('');
    return `<div class="card entity ${UI.selDept === d.id ? 'selected' : ''}" data-action="sel-dept" data-eid="${d.id}" id="dept-${d.id}">
      <div class="entity-top">${avatar(deptInitials(d), d.color)}<div style="flex:1;min-width:0"><h3>${esc(d.name)}</h3><div class="sub">${esc(d.leader || '—')}</div></div>${ring(s)}</div>
      <div class="mini-weights">${segs}</div>
      <div class="entity-foot"><span class="tag iid">IID ${fmt(a)}%</span><span class="tag dept">Riêng ${fmt(b)}%</span><span class="tag">${d.kpis.length} KPI</span>${chip(s)}</div>
    </div>`;
  }
  function viewDepts() {
    const P = ytd();
    const visibleDepts = getVisibleDepts();
    if (!UI.selDept || !visibleDepts.some(d => d.id === UI.selDept)) {
      UI.selDept = visibleDepts[0]?.id || null;
    }
    const d = deptById(UI.selDept);
    let detail = '<div class="card mt empty">Chưa có thông tin bộ phận.</div>';
    if (d) {
      const canManage = canManageDept(d.id);
      const a = sum(d.iidLinks.map(l => l.weight)), b = sum(d.kpis.map(k => k.weight));
      const items = deptItems(d);
      const groups = [
        { title: 'Nhận từ KPI Tổng IID', cls: 'iid', tag: 'IID', items: items.filter(i => i.kind === 'iid').map(i => ({ ...i, actions: canManage ? `<button class="icon-btn" title="Sửa liên kết" data-action="dept-links" data-eid="${d.id}">⚙</button>` : '' })) },
        { title: 'KPI riêng của bộ phận', cls: 'dept', tag: 'Bộ phận', items: d.kpis.map(k => ({ kind: 'own', kpi: k, weight: k.weight, link: linkName(k.linkTo), actions: kpiActions('dept', d.id, k.id) })) }
      ];
      const members = getVisibleEmps().filter(e => empDeptIds(e).includes(d.id));
      const totalDeptEmps = S.emps.filter(e => empDeptIds(e).includes(d.id)).length;
      detail = `
      <section class="card mt">
        <div class="card-head" style="flex-wrap:wrap">
          ${avatar(deptInitials(d), d.color)}
          <div><h2 style="font-size:17px">${esc(d.name)}</h2><div class="small muted">Trưởng bộ phận: ${esc(d.leader || '—')} · ${totalDeptEmps} nhân sự</div></div>
          <span class="spacer"></span>
          ${canManage ? `
            <button class="btn ghost sm" data-action="team-staff-modal" data-eid="${d.id}">👥 Quản lý nhân sự nhóm</button>
            <button class="btn ghost sm" data-action="edit-dept" data-eid="${d.id}">✎ Sửa BP</button>
            <button class="btn ghost sm" data-action="dept-links" data-eid="${d.id}">⚙ Liên kết KPI IID</button>
            <button class="btn ghost sm" data-action="monthly-kpi-modal" data-scope="dept" data-eid="${d.id}">📅 Set KPI theo tháng</button>
            <button class="btn sm" data-action="add-kpi" data-scope="dept" data-eid="${d.id}">＋ KPI bộ phận</button>
            ${isAdm() ? `<button class="btn ghost sm danger-hover" data-action="del-dept" data-eid="${d.id}">🗑</button>` : ''}
          ` : '<span class="tag">Mục tiêu chung phòng ban</span>'}
        </div>
        <div class="grid g-4">
          ${weightStat('Nhận từ KPI IID', a, RULES.dept.iid)}
          ${weightStat('KPI riêng bộ phận', b, RULES.dept.dept)}
          ${countStat('Số KPI riêng', d.kpis.length, RULES.dept.deptKpiCount)}
          ${weightStat('Tổng tỷ trọng', a + b, null)}
        </div>
        <div class="mt">${itemsTable(groups, P, 'dept', d.id)}</div>
        <div class="row mt" style="flex-wrap:wrap;gap:8px"><span class="small muted">Nhân sự trong phòng:</span>
          ${members.map(e => `<button class="tag emp" data-action="goto" data-view="emps" data-emp="${e.id}">${esc(e.name)} · ${pctTxt(empScore(e, ...P))}</button>`).join('') || '<span class="small muted">Chưa có</span>'}
        </div>
      </section>`;
    }
    return `
    <div class="row" style="margin-bottom:16px">
      <span class="muted small">${isAdm() ? 'Danh sách các bộ phận trong Khối IID' : 'Bộ phận của bạn'}</span>
      <span class="spacer"></span>
      ${isAdm() ? '<button class="btn" data-action="add-dept" id="btn-add-dept">＋ Thêm bộ phận</button>' : ''}
    </div>
    <section class="grid ${visibleDepts.length > 2 ? 'g-4' : 'g-2'}">${visibleDepts.map(x => deptCard(x, P)).join('')}</section>
    ${detail}`;
  }

  /* ---------- KPI Cá nhân ---------- */
  function empCard(e, P) {
    const s = empScore(e, ...P), color = empColor(e);
    const a = sum(e.iidLinks.map(l => l.weight)), b = sum(e.deptLinks.map(l => l.weight)), c = sum(e.kpis.map(k => k.weight));
    const cnt = e.iidLinks.length + e.deptLinks.length + e.kpis.length;
    const segColor = { iid: 'var(--blue)', dept: 'var(--teal)', own: 'var(--sky)' };
    const segs = empItems(e).map(it => `<span style="width:${it.weight}%;background:${segColor[it.kind]};border-right:1px solid var(--bg)"></span>`).join('');
    const r = ROLES[e.role] || ROLES.staff;
    return `<div class="card entity ${UI.selEmp === e.id ? 'selected' : ''}" data-action="sel-emp" data-eid="${e.id}" id="emp-${e.id}">
      <div class="entity-top">${avatar(empInitials(e), color)}<div style="flex:1;min-width:0"><h3>${esc(e.name)}</h3><div class="sub"><span class="role-pill ${r.id}" style="font-size:10px;padding:1px 5px">${r.badge}</span> ${esc(e.title || '—')}</div></div>${ring(s)}</div>
      <div class="mini-weights">${segs}</div>
      <div class="entity-foot"><span class="tag iid">IID ${fmt(a)}%</span><span class="tag dept">BP ${fmt(b)}%</span><span class="tag emp">Riêng ${fmt(c)}%</span><span class="tag ${cnt > RULES.emp.maxKpi ? 'bad' : ''}">${cnt} KPI</span></div>
    </div>`;
  }
  function viewEmps() {
    const P = ytd();
    const allVisible = getVisibleEmps();
    const myDepts = getVisibleDepts();
    if (UI.empFilter !== 'all' && !myDepts.some(d => d.id === UI.empFilter)) {
      UI.empFilter = 'all';
    }
    const visibleEmps = ((isAdm() || myDepts.length > 1) && UI.empFilter !== 'all')
      ? allVisible.filter(e => empDeptIds(e).includes(UI.empFilter))
      : allVisible;
    if (!UI.selEmp || !visibleEmps.some(e => e.id === UI.selEmp)) {
      UI.selEmp = visibleEmps[0]?.id || null;
    }
    const e = empById(UI.selEmp);
    let detail = '<div class="card mt empty">Không có dữ liệu nhân sự.</div>';
    if (e) {
      const canManage = canManageEmp(e.id);
      const d = deptById(e.deptId);
      const empManagedDepts = empDeptIds(e).map(id => deptById(id)).filter(Boolean);
      const deptTagsHtml = empManagedDepts.length > 1
        ? empManagedDepts.map(x => `<span class="tag dept" style="font-size:10.5px">${esc(x.name)}</span>`).join(' ')
        : esc(d?.name || 'Chưa có bộ phận');
      const a = sum(e.iidLinks.map(l => l.weight)), b = sum(e.deptLinks.map(l => l.weight)), c = sum(e.kpis.map(k => k.weight));
      const cnt = e.iidLinks.length + e.deptLinks.length + e.kpis.length;
      const items = empItems(e);
      const linkBtn = canManage ? `<button class="icon-btn" title="Sửa liên kết" data-action="emp-links" data-eid="${e.id}">⚙</button>` : '';
      const groups = [
        { title: 'Nhận từ KPI Tổng IID', cls: 'iid', tag: 'IID', items: items.filter(i => i.kind === 'iid').map(i => ({ ...i, actions: linkBtn })) },
        { title: 'Nhận từ KPI Bộ phận', cls: 'dept', tag: 'Bộ phận', items: items.filter(i => i.kind === 'dept').map(i => ({ ...i, actions: linkBtn })) },
        { title: 'KPI riêng của cá nhân', cls: 'emp', tag: 'Cá nhân', items: e.kpis.map(k => ({ kind: 'own', kpi: k, weight: k.weight, link: linkName(k.linkTo), actions: kpiActions('emp', e.id, k.id) })) }
      ];
      detail = `
      <section class="card mt">
        <div class="card-head" style="flex-wrap:wrap;gap:8px">
          ${avatar(empInitials(e), empColor(e))}
          <div><h2 style="font-size:17px">${esc(e.name)}</h2><div class="small muted">${esc(e.title || '—')} · ${deptTagsHtml} · <span class="role-pill ${e.role || 'staff'}">${ROLES[e.role || 'staff']?.badge}</span></div></div>
          <span class="spacer"></span>
          ${canManage ? `
            ${isAdm() || ((curUser().role === 'manager' || curUser().role === 'leader') && isSubordinateEmp(curUser(), e)) ? `<button class="btn ghost sm" data-action="edit-emp" data-eid="${e.id}">✎ Sửa thông tin</button>` : ''}
            <button class="btn ghost sm" data-action="emp-links" data-eid="${e.id}">⚙ Liên kết KPI</button>
            <button class="btn sm" style="background:var(--teal);border-color:var(--teal)" data-action="monthly-kpi-modal" data-scope="emp" data-eid="${e.id}">📅 Set KPI theo tháng</button>
            <button class="btn sm" data-action="add-kpi" data-scope="emp" data-eid="${e.id}">＋ KPI cá nhân</button>
            ${isAdm() || ((curUser().role === 'manager' || curUser().role === 'leader') && isSubordinateEmp(curUser(), e)) ? `<button class="btn ghost sm danger-hover" data-action="del-emp" data-eid="${e.id}" title="Xóa nhân sự khỏi nhóm & danh sách tổng">🗑</button>` : ''}
          ` : '<span class="tag">Chế độ xem</span>'}
        </div>
        <div class="grid g-4">
          ${weightStat('KPI Tổng IID', a, RULES.emp.iid)}
          ${weightStat('KPI Bộ phận', b, RULES.emp.dept)}
          ${weightStat('KPI cá nhân', c, RULES.emp.own)}
          <div class="wstat-stack">${weightStat('Tổng tỷ trọng', a + b + c, null)}${countStat('Số KPI', cnt, [0, RULES.emp.maxKpi])}</div>
        </div>
        <div class="mt">${itemsTable(groups, P, 'emp', e.id)}</div>
        ${e.kpis.length ? `
        <div class="grid g-2 mt">
          ${e.kpis.map(k => `<div class="card"><div class="card-head"><h3>${esc(k.name)}</h3><span class="tag">${esc(k.unit)}</span>${chip(pctOf(k, ...P))}</div>${chartSVG(k)}</div>`).join('')}
        </div>` : ''}
      </section>`;
    }

    if (isStaff()) return detail;

    const tabs = (isAdm() || myDepts.length > 1)
      ? [['all', 'Tất cả'], ...myDepts.map(x => [x.id, x.name])].map(([v, l]) => `<button class="${UI.empFilter === v ? 'active' : ''}" data-action="emp-filter" data-val="${v}">${esc(l)}</button>`).join('')
      : '';

    const contentHtml = visibleEmps.length
      ? `<section class="grid g-4">${visibleEmps.map(x => empCard(x, P)).join('')}</section>${detail}`
      : `<section class="card empty" style="padding:40px 20px;text-align:center">
          <div style="font-size:36px;margin-bottom:10px">👥</div>
          <h3>Chưa có hồ sơ nhân sự nào</h3>
          <p class="muted small" style="max-width:540px;margin:6px auto 16px">Hệ thống đang ở trạng thái sạch sẵn sàng áp dụng từ <b>Tháng 12/2026</b>. Bạn có thể thêm từng nhân sự, Import danh sách hàng loạt từ file Excel/CSV hoặc nạp dữ liệu mẫu để bắt đầu set KPI theo tháng cho từng cá nhân.</p>
          <div class="row" style="justify-content:center;gap:10px;flex-wrap:wrap">
            <button class="btn" data-action="add-emp">＋ Thêm nhân sự</button>
            <button class="btn ghost" data-action="import-users-modal">📥 Import danh sách nhân sự</button>
            <button class="btn ghost" data-action="do-sample-reset">📦 Nạp dữ liệu demo mẫu</button>
          </div>
        </section>`;

    return `
    <div class="row" style="margin-bottom:16px;flex-wrap:wrap;gap:8px">
      ${tabs ? `<div class="tabs">${tabs}</div>` : `<span class="small muted">Danh sách nhân sự thuộc ${esc(myDepts[0]?.name || 'đơn vị')}</span>`}
      <span class="spacer"></span>
      ${visibleEmps.length ? `<button class="btn ghost" data-action="goto-track-targets" data-level="emp">📅 Bảng Set KPI tháng (Toàn bộ cá nhân)</button>` : ''}
      ${isAdm() || curUser().role === 'manager' || curUser().role === 'leader' ? `<button class="btn ghost" data-action="team-staff-modal" data-eid="${esc(UI.empFilter !== 'all' ? UI.empFilter : (myDepts[0]?.id || ''))}">👥 Quản lý nhân sự Team</button>` : ''}
      ${isAdm() || curUser().role === 'manager' || curUser().role === 'leader' ? '<button class="btn" data-action="add-emp" id="btn-add-emp">＋ Thêm nhân sự</button>' : ''}
    </div>
    ${contentHtml}`;
  }

  /* ---------- Theo dõi & Set KPI hàng tháng (T12/2026 & T1–T12/2027) ---------- */
  function trackTarget() {
    const u = curUser();
    if (u.role === 'staff') {
      const e = getCurEmp();
      return e ? { scope: 'emp', eid: e.id, kpis: e.kpis, items: empItems(e), name: `Cá nhân: ${e.name}`, emp: e } : null;
    }
    if (u.role === 'manager' || u.role === 'leader') {
      if (UI.trackLevel === 'iid') return { scope: 'iid', eid: '', kpis: S.iid, items: iidItems(), name: 'KPI Tổng IID (Xem)' };
      if (UI.trackLevel === 'dept') {
        const myDepts = getVisibleDepts();
        if (!UI.trackDept || !myDepts.some(x => x.id === UI.trackDept)) {
          UI.trackDept = myDepts[0]?.id || u.deptId;
        }
        const d = deptById(UI.trackDept);
        return d ? { scope: 'dept', eid: d.id, kpis: d.kpis, items: deptItems(d), name: d.name } : null;
      }
      const myEmps = getVisibleEmps();
      if (UI.trackEmp === 'all') {
        return { scope: 'emp_all', eid: 'all', emps: myEmps, kpis: myEmps.flatMap(e => e.kpis), items: myEmps.flatMap(e => empItems(e)), name: `Bản thân & cấp dưới trực thuộc (${myEmps.length} cá nhân)` };
      }
      if (!myEmps.some(e => e.id === UI.trackEmp)) UI.trackEmp = myEmps[0]?.id || 'all';
      if (UI.trackEmp === 'all') {
        return { scope: 'emp_all', eid: 'all', emps: myEmps, kpis: myEmps.flatMap(e => e.kpis), items: myEmps.flatMap(e => empItems(e)), name: `Bản thân & cấp dưới trực thuộc` };
      }
      const e = empById(UI.trackEmp);
      return e ? { scope: 'emp', eid: e.id, kpis: e.kpis, items: empItems(e), name: e.name, emp: e } : null;
    }
    if (UI.trackLevel === 'iid') return { scope: 'iid', eid: '', kpis: S.iid, items: iidItems(), name: 'KPI Tổng IID' };
    if (UI.trackLevel === 'dept') {
      if (!deptById(UI.trackDept)) UI.trackDept = S.depts[0]?.id;
      const d = deptById(UI.trackDept);
      return d ? { scope: 'dept', eid: d.id, kpis: d.kpis, items: deptItems(d), name: d.name } : null;
    }
    if (UI.trackEmp === 'all') {
      return { scope: 'emp_all', eid: 'all', emps: S.emps, kpis: S.emps.flatMap(e => e.kpis), items: S.emps.flatMap(e => empItems(e)), name: `Tất cả nhân sự (${S.emps.length} cá nhân)` };
    }
    if (!empById(UI.trackEmp)) UI.trackEmp = S.emps[0]?.id || 'all';
    if (UI.trackEmp === 'all') {
      return { scope: 'emp_all', eid: 'all', emps: S.emps, kpis: S.emps.flatMap(e => e.kpis), items: S.emps.flatMap(e => empItems(e)), name: `Tất cả nhân sự (${S.emps.length} cá nhân)` };
    }
    const e = empById(UI.trackEmp);
    return e ? { scope: 'emp', eid: e.id, kpis: e.kpis, items: empItems(e), name: e.name, emp: e } : null;
  }

  function trackSummary(T) {
    const P = ytd();
    let s;
    if (T.scope === 'emp_all') {
      const empScores = (T.emps || []).map(e => empScore(e, ...P)).filter(v => v !== null);
      s = empScores.length ? sum(empScores) / empScores.length : null;
    } else {
      s = scoreOf(T.items, ...P);
    }
    let filled = 0, need = 0;
    T.kpis.forEach(k => { P.forEach(m => { need++; if (isNum(k.monthly[m])) filled++; }); });
    const comp = need ? filled / need * 100 : 0;
    return `<div class="row" style="gap:18px;flex-wrap:wrap">${ring(s, true)}
      <div style="flex:1;min-width:200px"><div class="kpi-name">${esc(T.name)}</div><div class="small muted">Điểm tổng hợp kỳ <b>${formatMonthsLabel(P)}</b> (bao gồm cả chỉ số liên kết & tự động Roll-up)</div><div class="mt-s">${chip(s)}</div></div>
      <div style="min-width:220px"><div class="row small"><span class="muted">Tiến độ nhập thực tế (${formatMonthsLabel(P)})</span><span class="spacer"></span><b>${fmt(comp, 0)}%</b></div>
      <div class="bar lg mt-s"><span style="width:${comp}%"></span></div><div class="small muted mt-s">${filled}/${need} ô thực tế đã nhập</div></div>
    </div>`;
  }

  function trackRowCells(k) {
    const P = ytd(), p = pctOf(k, ...P);
    return {
      ytd: `<b>${fmt(actualOf(k, ...P))}</b><div class="kpi-meta">MT kỳ: <b style="color:var(--primary)">${fmt(targetOf(k, ...P))}</b></div>`,
      pct: pctBar(p)
    };
  }

  function renderTrackKpiRow(k, scope, eid, mode) {
    const c = trackRowCells(k);
    const isRollup = k.rollupMode && k.rollupMode !== 'manual';
    const canInputAct = canInputMonthly(scope, eid, k.id);
    const canInputTgt = canSetMonthlyTarget(scope, eid, k.id);

    const cells = MONTHS.map((_, m) => {
      const vAct = k.monthly[m];
      const vTgt = monthTargetOf(k, m);
      const isSel = isMonthSelected(m);
      const pilotCls = m === 0 ? 'pilot-cell' : '';

      if (mode === 'target') {
        if (isRollup) {
          return `<td class="${pilotCls}"><input type="text" class="cell-input target-input rollup-locked filled" value="${isNum(vTgt) ? vTgt : ''}" readonly title="⚡ Mục tiêu tháng tự động tổng hợp từ cấp dưới" /></td>`;
        }
        return `<td class="${pilotCls}">
          <input type="text" inputmode="decimal" class="cell-input target-input ${isNum(vTgt) ? 'filled' : ''}" value="${isNum(vTgt) ? vTgt : ''}" ${canInputTgt ? '' : 'disabled title="Bạn không có quyền sửa mục tiêu này"'} data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" data-m="${m}" aria-label="Mục tiêu ${esc(k.name)} ${MONTHS[m]}"/>
        </td>`;
      }

      if (mode === 'both') {
        return `<td class="${pilotCls}">
          <div class="dual-cell-wrap">
            <div class="dual-cell-row" title="Mục tiêu ${MONTHS[m]}">
              <span class="dual-cell-lbl t">MT</span>
              <input type="text" inputmode="decimal" class="cell-input target-input ${isRollup ? 'rollup-locked' : ''} ${isNum(vTgt) ? 'filled' : ''}" style="width:68px;padding:3px 6px;font-size:11.5px" value="${isNum(vTgt) ? vTgt : ''}" ${(!canInputTgt || isRollup) ? 'readonly' : ''} data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" data-m="${m}"/>
            </div>
            <div class="dual-cell-row" title="Thực tế ${MONTHS[m]}">
              <span class="dual-cell-lbl a">TT</span>
              <input type="text" inputmode="decimal" class="cell-input ${isRollup ? 'rollup-locked' : ''} ${isNum(vAct) ? 'filled' : ''} ${isSel ? '' : 'future'}" style="width:68px;padding:3px 6px;font-size:11.5px" value="${isNum(vAct) ? vAct : ''}" ${(!canInputAct || isRollup) ? 'readonly' : ''} data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" data-m="${m}"/>
            </div>
          </div>
        </td>`;
      }

      // mode === 'actual' (default)
      const actInp = isRollup
        ? `<input type="text" class="cell-input rollup-locked ${isNum(vAct) ? 'filled' : ''}" value="${isNum(vAct) ? vAct : ''}" readonly title="⚡ Số liệu tự động tổng hợp từ cấp dưới" />`
        : `<input type="text" inputmode="decimal" class="cell-input ${isNum(vAct) ? 'filled' : ''} ${isSel ? '' : 'future'}" value="${isNum(vAct) ? vAct : ''}" ${canInputAct ? '' : 'disabled title="Bạn không có quyền nhập ô này"'} data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" data-m="${m}" aria-label="Thực tế ${esc(k.name)} ${MONTHS[m]}"/>`;

      return `<td class="${pilotCls}">
        ${actInp}
        <div class="cell-target-sub" title="Mục tiêu ${MONTHS[m]}">MT: <b>${fmt(vTgt)}</b></div>
      </td>`;
    }).join('');

    const annualCell = (mode === 'target' && canInputTgt && !isRollup)
      ? `<td class="num">
          <input type="text" inputmode="decimal" class="cell-input annual-target-input" style="width:76px;font-weight:700" value="${k.target || ''}" data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" title="Mục tiêu năm 2027" />
          <div style="margin-top:4px;display:flex;gap:3px;justify-content:flex-end">
            <button type="button" class="btn-xs" data-action="distribute-kpi-target" data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" title="Chia đều MT năm sang 13 tháng (T12/26 – T12/27)">⚡ Chia đều</button>
            <button type="button" class="btn-xs" data-action="sum-kpi-target" data-scope="${scope}" data-eid="${eid}" data-kid="${k.id}" title="Cập nhật MT năm = Tổng/TB 12 tháng 2027">∑ Năm</button>
          </div>
        </td>`
      : `<td class="num"><b>${fmt(k.target)}</b><div class="kpi-meta" style="justify-content:flex-end">${esc(k.unit)}</div></td>`;

    return `<tr data-kid="${k.id}" data-scope="${scope}" data-eid="${eid}">
      <td class="sticky-col">
        <div class="kpi-name">${esc(k.name)} ${rollupBadge(k)}</div>
        <div class="kpi-meta">${esc(k.unit)} · ${AGGREGATIONS[k.aggregation]} · ${k.direction === 'down' ? '↓' : '↑'}</div>
      </td>
      ${annualCell}
      ${cells}
      <td class="num ytd">${c.ytd}</td>
      <td class="pct" style="min-width:140px">${c.pct}</td>
    </tr>`;
  }

  function viewTracking() {
    const u = curUser();
    const mode = UI.trackMode || 'actual';

    const modeTabs = [
      ['actual', '▤ Nhập Thực tế tháng (Actual)'],
      ['target', '🎯 Set KPI theo tháng (Target)'],
      ['both', '⇅ Song song (MT & Thực tế)']
    ].map(([v, l]) => `<button class="${mode === v ? 'active' : ''}" data-action="track-mode" data-val="${v}">${l}</button>`).join('');

    const thMonths = MONTHS.map((m, i) => `<th class="num ${i === 0 ? 'pilot-col' : ''} ${isMonthSelected(i) ? 'cur-month' : ''}" title="${monthFull(i)}">${i === 0 ? '🚀 ' + m : m}</th>`).join('');

    if (u.role === 'staff') {
      const T = trackTarget();
      if (!T) return `<div class="card empty">Chưa tìm thấy dữ liệu cá nhân.</div>`;
      const rows = T.kpis.map(k => renderTrackKpiRow(k, T.scope, T.eid, mode)).join('');
      return `
      <div class="row" style="flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <div class="tabs">${modeTabs}</div>
        <span class="spacer"></span>
        <button class="btn sm ghost" data-action="monthly-kpi-modal" data-scope="emp" data-eid="${T.eid}">📅 Mở bảng Set KPI tháng chi tiết</button>
      </div>
      <section class="card" id="track-summary">${trackSummary(T)}</section>
      <section class="card mt">
        <div class="card-head" style="flex-wrap:wrap;gap:8px">
          <h2>${mode === 'target' ? '🎯 Thiết lập chỉ tiêu KPI theo tháng của bạn' : '▤ Nhập số liệu thực tế hàng tháng của bạn'}</h2>
          <span class="tag">T12/2026 (Chạy thử) & Năm ${S.year || 2027}</span>
        </div>
        <div class="table-wrap"><table class="track-table">
          <thead><tr><th class="sticky-col">KPI cá nhân</th><th class="num">MT năm</th>${thMonths}<th class="num">Thực tế / MT kỳ</th><th>% hoàn thành</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="17" class="empty">Chưa có KPI riêng</td></tr>`}</tbody>
        </table></div>
        <div class="small muted mt-s">💡 Cột <b>🚀 T12/26</b> là kỳ chạy thử hệ thống tháng 12/2026. Chuyển qua tab <b>🎯 Set KPI theo tháng</b> để đặt mục tiêu riêng cho từng tháng.</div>
      </section>`;
    }

    let tabs = '';
    if (isAdm()) {
      tabs = [['iid', '① KPI Tổng IID'], ['dept', '② Bộ phận'], ['emp', '③ Cá nhân (Set đến từng người)']]
        .map(([v, l]) => `<button class="${UI.trackLevel === v ? 'active' : ''}" data-action="track-level" data-val="${v}">${l}</button>`).join('');
    } else {
      if (UI.trackLevel === 'iid') UI.trackLevel = 'emp';
      tabs = [['dept', '② Bộ phận của tôi'], ['emp', '③ Nhân sự trong phòng']]
        .map(([v, l]) => `<button class="${UI.trackLevel === v ? 'active' : ''}" data-action="track-level" data-val="${v}">${l}</button>`).join('');
    }

    let picker = '';
    if (UI.trackLevel === 'dept') {
      const myDepts = getVisibleDepts();
      if (isAdm() || myDepts.length > 1) {
        if (!UI.trackDept || !myDepts.some(d => d.id === UI.trackDept)) UI.trackDept = myDepts[0]?.id;
        picker = `<select id="track-entity">${myDepts.map(d => `<option value="${d.id}" ${d.id === UI.trackDept ? 'selected' : ''}>🏢 ${esc(d.name)}</option>`).join('')}</select>`;
      }
    } else if (UI.trackLevel === 'emp') {
      const myEmps = getVisibleEmps();
      picker = `<select id="track-entity">
        <option value="all" ${UI.trackEmp === 'all' ? 'selected' : ''}>👥 Tất cả (${myEmps.length} cá nhân)</option>
        ${myEmps.map(e => `<option value="${e.id}" ${e.id === UI.trackEmp ? 'selected' : ''}>👤 ${esc(e.name)} (${esc(deptById(e.deptId)?.name || e.title || '')})</option>`).join('')}
      </select>`;
    }

    const T = trackTarget();
    let body = (UI.trackLevel === 'emp' && !S.emps.length)
      ? `<div class="card mt empty" style="padding:36px 16px;text-align:center">
          <h3>Chưa có nhân sự nào trong hệ thống</h3>
          <p class="muted small" style="margin:6px auto 14px;max-width:480px">Vui lòng thêm nhân sự, Import danh sách hoặc nạp dữ liệu mẫu để bắt đầu set KPI theo tháng cho đến từng cá nhân.</p>
          <div class="row" style="justify-content:center;gap:8px">
            <button class="btn sm" data-action="add-emp">＋ Thêm nhân sự</button>
            <button class="btn sm ghost" data-action="import-users-modal">📥 Import nhân sự</button>
            <button class="btn sm ghost" data-action="do-sample-reset">📦 Nạp dữ liệu mẫu</button>
          </div>
        </div>`
      : '<div class="card mt empty">Không có dữ liệu.</div>';

    if (T && (T.scope !== 'emp_all' || T.emps.length > 0)) {
      let rows = '';
      if (T.scope === 'emp_all') {
        rows = T.emps.map(e => {
          const d = deptById(e.deptId);
          const canEditEmp = canEditKpi('emp', e.id);
          const empHeader = `<tr class="emp-group-header">
            <td colspan="17">
              <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
                <div class="row" style="gap:10px">
                  ${avatar(empInitials(e), empColor(e), 28)}
                  <b>${esc(e.name)}</b>
                  <span class="muted small">${esc(e.title || '')} · ${esc(d?.name || '')}</span>
                  <span class="tag emp">${e.kpis.length} KPI cá nhân</span>
                </div>
                ${canEditEmp ? `<div class="row" style="gap:6px">
                  <button type="button" class="btn sm ghost" data-action="monthly-kpi-modal" data-scope="emp" data-eid="${e.id}">📅 Set KPI tháng (${esc(e.name)})</button>
                  <button type="button" class="btn sm ghost" data-action="add-kpi" data-scope="emp" data-eid="${e.id}">＋ Thêm KPI</button>
                </div>` : '<span class="tag">Chế độ xem</span>'}
              </div>
            </td>
          </tr>`;
          const kpiRows = e.kpis.length
            ? e.kpis.map(k => renderTrackKpiRow(k, 'emp', e.id, mode)).join('')
            : `<tr><td colspan="17" class="muted small" style="padding:10px 16px">Nhân sự này chưa có KPI riêng.${canEditEmp ? ` Bấm <b>＋ Thêm KPI</b> để thiết lập KPI cho ${esc(e.name)}.` : ''}</td></tr>`;
          return empHeader + kpiRows;
        }).join('');
      } else {
        rows = T.kpis.map(k => renderTrackKpiRow(k, T.scope, T.eid, mode)).join('');
      }

      const headerActionBtn = (T.scope !== 'emp_all' && canEditKpi(T.scope, T.eid))
        ? `<button class="btn sm" style="background:var(--teal);border-color:var(--teal)" data-action="monthly-kpi-modal" data-scope="${T.scope}" data-eid="${T.eid}">📅 Mở cửa sổ Set KPI tháng</button>`
        : '';

      body = `
      <section class="card mt" id="track-summary">${trackSummary(T)}</section>
      <section class="card mt">
        <div class="card-head" style="flex-wrap:wrap;gap:8px">
          <h2>${mode === 'target' ? '🎯 Thiết lập KPI theo từng tháng' : (mode === 'both' ? '⇅ Đối chiếu & Nhập Mục tiêu / Thực tế tháng' : '▤ Số liệu thực tế theo tháng')} – ${esc(T.name)}</h2>
          <span class="spacer"></span>
          ${headerActionBtn}
          <span class="tag">T12/2026 – T12/2027</span>
        </div>
        <div class="table-wrap"><table class="track-table">
          <thead><tr><th class="sticky-col">KPI</th><th class="num">MT năm</th>${thMonths}<th class="num">Thực tế / MT kỳ</th><th>% hoàn thành</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="17" class="empty">Chưa có KPI riêng ở cấp này</td></tr>`}</tbody>
        </table></div>
        <div class="small muted mt-s">💡 Chọn tab <b>🎯 Set KPI theo tháng (Target)</b> để đặt chỉ tiêu cho từng tháng (từ <b>T12/26</b> chạy thử đến <b>T12/27</b>) cho từng cá nhân. Hệ thống tự động lưu và Roll-up lên Bộ phận & Khối.</div>
      </section>`;
    }

    return `
    <div class="row" style="flex-wrap:wrap;gap:10px">
      <div class="tabs">${tabs}</div>
      ${picker}
      <span class="spacer"></span>
      <div class="tabs">${modeTabs}</div>
    </div>
    ${body}`;
  }

  function refreshTrackRowUI(inp, k) {
    const tr = inp.closest('tr'), c = trackRowCells(k);
    if (tr) {
      const ytdEl = tr.querySelector('.ytd');
      const pctEl = tr.querySelector('.pct');
      if (ytdEl) ytdEl.innerHTML = c.ytd;
      if (pctEl) pctEl.innerHTML = c.pct;
    }
    const T = trackTarget(), box = $('#track-summary');
    if (T && box) box.innerHTML = trackSummary(T);
  }

  function onCellChange(inp) {
    const { scope, eid, kid, m } = inp.dataset;
    const k = container(scope, eid)?.find(x => x.id === kid);
    if (!k) return;
    if (!canEditKpi(scope, eid)) {
      toast('Bạn chỉ được phép thiết lập / nhập KPI cho bản thân và cấp dưới trực thuộc!', true);
      render();
      return;
    }
    const raw = inp.value.trim().replace(/\s/g, '').replace(',', '.');
    const v = raw === '' ? null : Number(raw);
    if (raw !== '' && isNaN(v)) { inp.classList.add('invalid'); toast('Giá trị không hợp lệ – vui lòng nhập số', true); return; }
    inp.classList.remove('invalid');

    if (inp.classList.contains('target-input')) {
      if (!Array.isArray(k.monthlyTargets)) k.monthlyTargets = Array(MONTHS.length).fill(defaultMonthTarget(k));
      k.monthlyTargets[+m] = v;
      inp.classList.toggle('filled', v !== null);
      // Nếu mục tiêu năm đang = 0 và người dùng đặt KPI tháng thì tự động cập nhật mục tiêu năm tạm tính
      if (!(+k.target > 0) && v !== null && v > 0) {
        const y27 = k.monthlyTargets.slice(1, 13).filter(isNum).map(Number);
        if (y27.length) {
          k.target = k.aggregation === 'sum' ? Math.round(sum(y27) * 100) / 100 : Math.round((sum(y27) / y27.length) * 100) / 100;
        } else {
          k.target = k.aggregation === 'sum' ? Math.round(v * 12 * 100) / 100 : v;
        }
      }
      k._updatedAt = nextTs();
      computeRollups();
      save();
      refreshTrackRowUI(inp, k);
      toast(`Đã lưu KPI mục tiêu ${MONTHS[+m]} cho "${k.name}": ${v !== null ? fmt(v) + ' ' + k.unit : 'Mặc định'}`);
      return;
    }

    if (inp.classList.contains('annual-target-input')) {
      if (v === null || v <= 0) { inp.classList.add('invalid'); toast('Mục tiêu năm phải lớn hơn 0', true); return; }
      k.target = v;
      k._updatedAt = nextTs();
      computeRollups();
      save();
      refreshTrackRowUI(inp, k);
      toast(`Đã cập nhật Mục tiêu năm cho "${k.name}": ${fmt(v)} ${k.unit}`);
      return;
    }

    k.monthly[+m] = v;
    k._updatedAt = nextTs();
    inp.classList.toggle('filled', v !== null);

    computeRollups();
    save();
    refreshTrackRowUI(inp, k);
  }

  /* ---------- Review hàng tháng & hàng quý (T12/2026 – T12/2027) ---------- */
  const reviewKey = (type, id, modeOrQ, val) => {
    if (modeOrQ === 'month') return `${type}_${id}_M${val}`;
    if (modeOrQ === 'quarter') return `${type}_${id}_Q${val}`;
    return `${type}_${id}_Q${modeOrQ}`;
  };
  const getReview = (type, id, modeOrQ, val) => S.reviews[reviewKey(type, id, modeOrQ, val)] || { status: 'todo', self: '', mgr: '', plan: '', adjust: '' };
  const statusIdx = s => REVIEW_STATUS.findIndex(x => x[0] === s);
  function viewReview() {
    const mode = UI.reviewMode === 'quarter' ? 'quarter' : 'month';
    const curM = isNum(S.currentMonth) ? +S.currentMonth : 0;
    if (UI.reviewM === null || UI.reviewM === undefined) UI.reviewM = curM;
    if (UI.reviewQ === null || UI.reviewQ === undefined) UI.reviewQ = qOf(curM);

    const m = clamp(+UI.reviewM || 0, 0, MONTHS.length - 1);
    const q = +UI.reviewQ;
    const Q = QUARTERS.find(x => x.q === q) || QUARTERS[0];
    const prevQ = QUARTERS.find(x => x.q === q - 1);

    const periodVal = mode === 'month' ? m : q;
    const R = mode === 'month' ? [m, m] : qRange(q);
    const prevR = mode === 'month' ? (m > 0 ? [m - 1, m - 1] : null) : (prevQ ? [prevQ.from, prevQ.to] : null);
    const periodTitle = mode === 'month'
      ? monthFull(m)
      : (q === 0 ? 'Tháng 12/2026 (Chạy thử)' : `Quý ${q}/2027`);
    const u = curUser();

    let ents = [];
    if (u.role === 'staff') {
      getVisibleEmps().forEach(e => {
        ents.push({ type: 'emp', id: e.id, name: e.name, sub: `${e.title || ''} · ${deptById(e.deptId)?.name || ''}`, av: avatar(empInitials(e), empColor(e), 34), score: empScore(e, ...R), prev: prevR ? empScore(e, ...prevR) : null });
      });
    } else if (u.role === 'manager' || u.role === 'leader') {
      getVisibleDepts().forEach(d => {
        ents.push({ type: 'dept', id: d.id, name: d.name, sub: 'Trưởng BP: ' + (d.leader || '—'), av: avatar(deptInitials(d), d.color, 34), score: deptScore(d, ...R), prev: prevR ? deptScore(d, ...prevR) : null });
      });
      getVisibleEmps().forEach(e => {
        ents.push({ type: 'emp', id: e.id, name: e.name, sub: `${e.title || ''} · ${deptById(e.deptId)?.name || ''}`, av: avatar(empInitials(e), empColor(e), 34), score: empScore(e, ...R), prev: prevR ? empScore(e, ...prevR) : null });
      });
    } else {
      ents = [
        ...S.depts.map(d => ({ type: 'dept', id: d.id, name: d.name, sub: 'Trưởng BP: ' + (d.leader || '—'), av: avatar(deptInitials(d), d.color, 34), score: deptScore(d, ...R), prev: prevR ? deptScore(d, ...prevR) : null })),
        ...S.emps.map(e => ({ type: 'emp', id: e.id, name: e.name, sub: `${e.title || ''} · ${deptById(e.deptId)?.name || ''}`, av: avatar(empInitials(e), empColor(e), 34), score: empScore(e, ...R), prev: prevR ? empScore(e, ...prevR) : null }))
      ];
    }

    const shown = (u.role === 'staff') ? ents : ents.filter(x => UI.reviewFilter === 'all' || x.type === UI.reviewFilter);
    const finalCode = (x, r) => r.adjust || rating(x.score).code;
    const rows = shown.map(x => {
      const r = getReview(x.type, x.id, mode, periodVal), st = REVIEW_STATUS[Math.max(0, statusIdx(r.status))];
      const fc = finalCode(x, r);
      const delta = x.score !== null && x.prev !== null ? x.score - x.prev : null;
      const trend = delta === null ? '<span class="muted">–</span>' : `<span style="color:${delta >= 0 ? 'var(--green)' : 'var(--red)'}">${delta >= 0 ? '▲' : '▼'} ${fmt(Math.abs(delta), 1)}</span>`;
      const btnText = (u.role === 'staff') ? '★ Tự đánh giá' : (u.role === 'manager' && x.type === 'emp' ? '★ Quản lý Review' : '★ Đánh giá');
      return `<tr>
        <td><div class="row">${x.av}<div><div class="kpi-name">${esc(x.name)}</div><div class="kpi-meta">${esc(x.sub)}</div></div></div></td>
        <td><span class="tag ${x.type}">${x.type === 'dept' ? 'Bộ phận' : 'Cá nhân'}</span></td>
        <td class="num"><b>${pctTxt(x.score)}</b></td>
        <td class="num small">${trend}</td>
        <td>${chip(x.score)}</td>
        <td>${fc === 'NA' ? '<span class="muted">–</span>' : `<span class="chip r-${fc}">${fc}${r.adjust ? ' · điều chỉnh' : ''}</span>`}</td>
        <td><span class="tag ${st[2]}">${st[1]}</span></td>
        <td class="num"><button class="btn ghost sm" data-action="review-edit" data-type="${x.type}" data-eid="${x.id}" data-mode="${mode}" data-val="${periodVal}">${btnText}</button></td>
      </tr>`;
    }).join('');

    const modeTabs = `
      <button class="${mode === 'month' ? 'active' : ''}" data-action="review-mode" data-val="month">📅 Review hàng tháng</button>
      <button class="${mode === 'quarter' ? 'active' : ''}" data-action="review-mode" data-val="quarter">📊 Review hàng quý</button>`;
    const periodTabs = mode === 'month'
      ? MONTHS.map((lbl, idx) => `<button class="${idx === m ? 'active' : ''}" data-action="review-m" data-val="${idx}" title="${esc(MONTH_NAMES[idx])}">${idx === 0 ? '🚀 ' + lbl : lbl}</button>`).join('')
      : QUARTERS.map(x => `<button class="${x.q === q ? 'active' : ''}" data-action="review-q" data-val="${x.q}">${x.q === 0 ? '🚀 T12/2026 (Chạy thử)' : 'Quý ' + x.q}</button>`).join('');
    const fTabs = (u.role === 'staff') ? '' : [['all', 'Tất cả'], ['dept', 'Bộ phận'], ['emp', 'Cá nhân']].map(([v, l]) => `<button class="${UI.reviewFilter === v ? 'active' : ''}" data-action="review-filter" data-val="${v}">${l}</button>`).join('');
    const prevColLabel = mode === 'month' ? 'So tháng trước' : 'So quý trước';

    return `
    <div class="row" style="flex-wrap:wrap;gap:8px">
      <div class="tabs">${modeTabs}</div>
      <span class="spacer"></span>
      ${fTabs ? `<div class="tabs">${fTabs}</div>` : ''}
    </div>
    <div class="row mt-s" style="flex-wrap:wrap;gap:8px">
      <div class="tabs" style="flex-wrap:wrap">${periodTabs}</div>
    </div>
    <section class="card mt">
      <div class="card-head">
        <h2>${u.role === 'staff' ? `Đánh giá ${periodTitle} của bạn` : `Kết quả đánh giá ${periodTitle}`}</h2>
        <span class="tag ${mode === 'month' ? 'iid' : 'dept'}">${mode === 'month' ? 'Review tháng' : 'Review quý'}</span>
        <span class="tag">${shown.length} đối tượng</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Đối tượng</th><th>Cấp</th><th class="num">Điểm kỳ</th><th class="num">${prevColLabel}</th><th>Xếp loại theo điểm</th><th>Xếp loại cuối</th><th>Trạng thái</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="8" class="empty">Không có dữ liệu</td></tr>'}</tbody>
      </table></div>
    </section>`;
  }

  function reviewModal(type, id, modeOverride, valOverride) {
    const mode = (modeOverride === 'month' || modeOverride === 'quarter') ? modeOverride : (UI.reviewMode === 'quarter' ? 'quarter' : 'month');
    const curM = isNum(S.currentMonth) ? +S.currentMonth : 0;
    const periodVal = (valOverride !== undefined && valOverride !== null && valOverride !== '')
      ? +valOverride
      : (mode === 'month' ? (UI.reviewM ?? curM) : (UI.reviewQ ?? qOf(curM)));
    const R = mode === 'month' ? [periodVal, periodVal] : qRange(periodVal);
    const periodTitle = mode === 'month'
      ? monthFull(periodVal)
      : (+periodVal === 0 ? 'Tháng 12/2026 (Chạy thử)' : `Quý ${periodVal}`);
    const ent = type === 'dept' ? deptById(id) : empById(id);
    if (!ent) return;
    const score = type === 'dept' ? deptScore(ent, ...R) : empScore(ent, ...R);
    const auto = rating(score), r = getReview(type, id, mode, periodVal);
    const items = type === 'dept' ? deptItems(ent) : empItems(ent);
    const breakdown = items.filter(i => i.kpi).map(i => {
      const p = pctOf(i.kpi, ...R);
      const pts = weightedPointsOf(i.kpi, i.weight, ...R);
      return `<div class="row small" style="padding:4px 0;border-bottom:1px solid var(--line);gap:8px"><span style="flex:1">${esc(i.kpi.name)}</span><span class="muted">MT kỳ: ${fmt(targetOf(i.kpi, ...R))} ${esc(i.kpi.unit)} · Hệ số ${fmt(i.weight)}%</span><span style="min-width:56px;text-align:right">${pctTxt(p)}</span><b style="min-width:56px;text-align:right;color:var(--primary)">${pts !== null ? fmt(pts, 1) + ' đ' : '0 đ'}</b></div>`;
    }).join('');

    const canSelf = canReviewSelf(type, id);
    const canMgr = canReviewMgr(type, id);
    const canFinal = canFinalizeReview();

    openModal(`★ Review ${periodTitle} – ${ent.name}`, `
      <div class="weight-preview">
        <div class="row">${ring(score)}<div><b>Tổng điểm KPI: ${score !== null ? fmt(score, 1) + ' điểm' : '–'}</b><div class="small muted">Σ (Tỷ lệ HT [≤ ${RULES.cap}%] × Hệ số tỷ trọng)</div><div class="mt-s">${chip(score)}</div></div></div>
        <div class="mt">${breakdown || '<span class="muted">Chưa có KPI</span>'}</div>
      </div>
      <div class="field full"><label for="rv-self">Tự đánh giá (Nhân sự tự điền) ${canSelf ? '' : '<span class="tag">Chỉ đọc</span>'}</label>
        <textarea id="rv-self" name="self" ${canSelf ? '' : 'readonly'}>${esc(r.self)}</textarea></div>
      <div class="field full"><label for="rv-mgr">Nhận xét của quản lý ${canMgr ? '' : '<span class="tag">Chỉ đọc</span>'}</label>
        <textarea id="rv-mgr" name="mgr" ${canMgr ? '' : 'readonly'}>${esc(r.mgr)}</textarea></div>
      <div class="field"><label for="rv-adjust">Xếp loại cuối ${canMgr ? '' : '<span class="tag">Chỉ đọc</span>'}</label>
        <select id="rv-adjust" name="adjust" ${canMgr ? '' : 'disabled'}>
          <option value="">Theo điểm (${auto.code === 'NA' ? '–' : auto.code})</option>
          ${RATINGS.map(x => `<option value="${x.code}" ${r.adjust === x.code ? 'selected' : ''}>${x.code} · ${x.label}</option>`).join('')}
        </select></div>
      <div class="field"><label for="rv-status">Trạng thái phê duyệt</label>
        <select id="rv-status" name="status">
          ${REVIEW_STATUS.map(s => {
            const dis = (s[0] === 'done' && !canFinal) ? 'disabled' : '';
            return `<option value="${s[0]}" ${r.status === s[0] ? 'selected' : ''} ${dis}>${s[1]}</option>`;
          }).join('')}
        </select></div>
      <div class="field full"><label for="rv-plan">Kế hoạch hành động ${mode === 'month' ? 'tháng tiếp theo' : 'kỳ tiếp theo'}</label>
        <textarea id="rv-plan" name="plan">${esc(r.plan)}</textarea></div>
    `, fd => {
      const v = Object.fromEntries(fd);
      if (v.adjust && v.adjust !== auto.code && !v.mgr?.trim()) {
        toast('Vui lòng ghi nhận xét của quản lý khi điều chỉnh xếp loại', true);
        return false;
      }
      S.reviews[reviewKey(type, id, mode, periodVal)] = {
        status: v.status || r.status,
        self: v.self ?? r.self,
        mgr: v.mgr ?? r.mgr,
        plan: v.plan ?? r.plan,
        adjust: v.adjust ?? r.adjust,
        updatedAt: new Date().toISOString(),
        _updatedAt: nextTs()
      };
      save(); render(); toast('Đã lưu đánh giá ' + periodTitle);
    });
  }

  /* =========================================================
     REVIEW 360° NỘI BỘ (ĐÁNH GIÁ MỨC ĐỘ HÀI LÒNG)
     - Admin chỉ định tối đa 5 người đánh giá cho mỗi cá nhân
     - Cá nhân tự chọn thêm tối đa 5 người ngoài DS Admin đã chọn
     - Biểu mẫu: 1 điểm hài lòng tổng thể (1–5) + Điểm mạnh & Cần cải thiện
     - Ẩn danh với người được đánh giá; Admin xem đầy đủ chi tiết & tiến độ
     - Theo kỳ hệ thống (T12/2026 & Q1–Q4/2027), Admin có thể mở/khóa kỳ
     ========================================================= */
  const R360_ADMIN_MAX = (typeof REVIEW_360_LIMITS !== 'undefined' && REVIEW_360_LIMITS.adminMax) || 5;
  const R360_SELF_MAX = (typeof REVIEW_360_LIMITS !== 'undefined' && REVIEW_360_LIMITS.selfMax) || 5;

  function r360PeriodKey(q) {
    return 'q' + clamp(+q || 0, 0, QUARTERS.length - 1);
  }
  function r360PeriodTitle(q) {
    const n = clamp(+q || 0, 0, QUARTERS.length - 1);
    return n === 0 ? 'Tháng 12/2026 (Chạy thử)' : `Quý ${n}/2027`;
  }
  function get360Period(q, create = false) {
    S.reviews360 = S.reviews360 || {};
    const pk = r360PeriodKey(q);
    if (!S.reviews360[pk]) {
      if (!create) return { locked: false, _lockedUpdatedAt: 0, assignments: {}, responses: {} };
      S.reviews360[pk] = { locked: false, _lockedUpdatedAt: 0, assignments: {}, responses: {} };
    }
    return S.reviews360[pk];
  }
  function get360Participants() {
    const list = [];
    const seen = new Set();
    S.emps.forEach(e => {
      seen.add(e.id);
      const d = deptById(e.deptId);
      list.push({
        id: e.id,
        name: e.name,
        title: e.title || (ROLES[e.role]?.title || ''),
        deptId: e.deptId || '',
        deptName: d ? d.name : 'Chưa gán bộ phận',
        role: e.role || 'staff',
        color: empColor(e),
        initials: empInitials(e),
        isAdminAccount: false
      });
    });
    S.users.forEach(u => {
      const pid = u.empId || u.id;
      if (!pid || seen.has(pid)) return;
      seen.add(pid);
      const d = deptById(u.deptId);
      list.push({
        id: pid,
        name: u.name,
        title: u.title || (ROLES[u.role]?.title || ''),
        deptId: u.deptId || '',
        deptName: d ? d.name : (u.role === 'admin' ? 'Ban Giám đốc Khối' : 'Chưa gán bộ phận'),
        role: u.role || 'staff',
        color: u.role === 'admin' ? '#0f172a' : (d?.color || '#0068b7'),
        initials: userInitials(u),
        isAdminAccount: u.role === 'admin'
      });
    });
    return list;
  }
  function participantById(pid) {
    return get360Participants().find(p => p.id === pid) || null;
  }
  function curParticipantId() {
    const u = curUser();
    return u.empId || u.id;
  }
  function get360Assignment(q, revieweeId) {
    const P = get360Period(q, false);
    const raw = P.assignments?.[revieweeId];
    const validIds = new Set(get360Participants().map(p => p.id));
    const adminSet = new Set();
    const adminReviewers = [];
    (raw?.adminReviewers || []).forEach(id => {
      if (!id || id === revieweeId || !validIds.has(id) || adminSet.has(id) || adminReviewers.length >= R360_ADMIN_MAX) return;
      adminSet.add(id);
      adminReviewers.push(id);
    });
    const selfSet = new Set();
    const selfReviewers = [];
    (raw?.selfReviewers || []).forEach(id => {
      if (!id || id === revieweeId || !validIds.has(id) || adminSet.has(id) || selfSet.has(id) || selfReviewers.length >= R360_SELF_MAX) return;
      selfSet.add(id);
      selfReviewers.push(id);
    });
    return {
      adminReviewers,
      selfReviewers,
      allReviewers: [...adminReviewers, ...selfReviewers],
      adminSet,
      selfSet
    };
  }
  function r360RespKey(revieweeId, reviewerId) {
    return `${revieweeId}__${reviewerId}`;
  }
  function get360Response(q, revieweeId, reviewerId) {
    const P = get360Period(q, false);
    return P.responses?.[r360RespKey(revieweeId, reviewerId)] || null;
  }
  function satInfo(score) {
    if (!isNum(score) || +score <= 0) return { score: 0, label: 'Chưa có đánh giá', short: '—', color: '#94a3b8' };
    const idx = clamp(Math.round(+score) - 1, 0, 4);
    const levels = (typeof SATISFACTION_LEVELS !== 'undefined' && SATISFACTION_LEVELS.length === 5)
      ? SATISFACTION_LEVELS
      : [
          { score: 1, label: 'Rất không hài lòng', short: 'Rất kém', color: '#ef4444' },
          { score: 2, label: 'Chưa hài lòng', short: 'Chưa tốt', color: '#f97316' },
          { score: 3, label: 'Bình thường', short: 'Ổn định', color: '#f59e0b' },
          { score: 4, label: 'Hài lòng', short: 'Tốt', color: '#0284c7' },
          { score: 5, label: 'Rất hài lòng', short: 'Xuất sắc', color: '#10b981' }
        ];
    return levels[idx];
  }
  function renderStars(score, size = 14) {
    const val = isNum(score) ? clamp(+score, 0, 5) : 0;
    const full = Math.round(val);
    let html = `<span class="r360-stars" style="font-size:${size}px" aria-label="${fmt(val, 2)} trên 5 sao">`;
    for (let i = 1; i <= 5; i++) {
      html += `<span class="r360-star ${i <= full ? 'on' : ''}">★</span>`;
    }
    return html + '</span>';
  }
  function get360StatsForReviewee(q, revieweeId) {
    const asg = get360Assignment(q, revieweeId);
    const responses = [];
    const dist = [0, 0, 0, 0, 0];
    asg.allReviewers.forEach(revId => {
      const resp = get360Response(q, revieweeId, revId);
      if (resp && isNum(resp.score)) {
        const sc = clamp(Math.round(+resp.score), 1, 5);
        dist[sc - 1]++;
        responses.push({
          ...resp,
          score: sc,
          source: asg.adminSet.has(revId) ? 'admin' : 'self'
        });
      }
    });
    const completedCount = responses.length;
    const totalAssigned = asg.allReviewers.length;
    const avgScore = completedCount ? (sum(responses.map(r => r.score)) / completedCount) : null;
    return {
      assignment: asg,
      totalAssigned,
      completedCount,
      pendingCount: Math.max(0, totalAssigned - completedCount),
      avgScore,
      dist,
      responses
    };
  }
  function get360TodoForReviewer(q, reviewerId) {
    if (!reviewerId) return [];
    const participants = get360Participants();
    const list = [];
    participants.forEach(p => {
      if (p.id === reviewerId) return;
      const asg = get360Assignment(q, p.id);
      let source = null;
      if (asg.adminSet.has(reviewerId)) source = 'admin';
      else if (asg.selfSet.has(reviewerId)) source = 'self';
      if (!source) return;
      const response = get360Response(q, p.id, reviewerId);
      list.push({ reviewee: p, source, response });
    });
    // Sort pending first, then by name
    list.sort((a, b) => (a.response ? 1 : 0) - (b.response ? 1 : 0) || a.reviewee.name.localeCompare(b.reviewee.name, 'vi'));
    return list;
  }
  function anonHashSortKey(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function viewReview360() {
    const curM = isNum(S.currentMonth) ? +S.currentMonth : 0;
    if (UI.r360Q === null || UI.r360Q === undefined) UI.r360Q = qOf(curM);
    const q = clamp(+UI.r360Q || 0, 0, QUARTERS.length - 1);
    const P = get360Period(q, false);
    const periodTitle = r360PeriodTitle(q);
    const isLocked = Boolean(P.locked);
    const myPid = curParticipantId();
    const myParticipant = participantById(myPid);
    const todos = get360TodoForReviewer(q, myPid);
    const pendingTodo = todos.filter(x => !x.response).length;

    if (!UI.r360Tab || (UI.r360Tab === 'admin' && !isAdm())) {
      UI.r360Tab = isAdm() ? 'admin' : (pendingTodo > 0 ? 'todo' : 'mine');
    }
    const tab = UI.r360Tab;

    const periodTabs = QUARTERS.map(x =>
      `<button class="${x.q === q ? 'active' : ''}" data-action="r360-q" data-val="${x.q}">${x.q === 0 ? '🚀 T12/2026 (Chạy thử)' : 'Quý ' + x.q}</button>`
    ).join('');

    const subTabs = `
      <button class="${tab === 'todo' ? 'active' : ''}" data-action="r360-tab" data-val="todo">📝 Cần tôi đánh giá ${pendingTodo > 0 ? `<span class="r360-pill-count">${pendingTodo}</span>` : `<span class="muted small">(${todos.length})</span>`}</button>
      <button class="${tab === 'mine' ? 'active' : ''}" data-action="r360-tab" data-val="mine">🎯 Kết quả 360° của tôi</button>
      ${isAdm() ? `<button class="${tab === 'admin' ? 'active' : ''}" data-action="r360-tab" data-val="admin">👑 Quản trị & Tổng hợp 360°</button>` : ''}
    `;

    const lockControls = isAdm() ? `
      ${q > 0 ? `<button class="btn ghost sm" data-action="r360-copy-prev" data-q="${q}" title="Sao chép danh sách người đánh giá từ kỳ trước sang kỳ này">📋 Sao chép DS kỳ trước</button>` : ''}
      <button class="btn ${isLocked ? '' : 'ghost'} sm" data-action="r360-toggle-lock" data-q="${q}">
        ${isLocked ? '🔓 Mở lại kỳ đánh giá' : '🔒 Khóa kỳ đánh giá'}
      </button>
    ` : '';

    let bodyHtml = '';

    /* ----- TAB 1: CẦN TÔI ĐÁNH GIÁ ----- */
    if (tab === 'todo') {
      const doneTodo = todos.length - pendingTodo;
      const todoRows = todos.map(item => {
        const p = item.reviewee;
        const r = item.response;
        const si = r ? satInfo(r.score) : null;
        const srcTag = item.source === 'admin'
          ? '<span class="tag iid">👑 Admin chỉ định</span>'
          : '<span class="tag dept">🙋 Đồng nghiệp tự chọn</span>';
        const statusHtml = r
          ? `<div class="row" style="gap:6px">${renderStars(r.score, 13)}<b style="color:${si.color}">${r.score}/5</b><span class="tag good">Đã gửi</span></div>`
          : `<span class="tag warn">Chưa đánh giá</span>`;
        const btnLabel = isLocked
          ? (r ? '👁 Xem lại' : '🔒 Đã khóa')
          : (r ? '✎ Sửa đánh giá' : '★ Đánh giá ngay');
        const btnDisabled = isLocked && !r ? 'disabled' : '';
        return `<tr>
          <td><div class="row">${avatar(p.initials, p.color, 34)}<div><div class="kpi-name">${esc(p.name)}</div><div class="kpi-meta">${esc(p.title)} · ${esc(p.deptName)}</div></div></div></td>
          <td>${srcTag}</td>
          <td>${statusHtml}</td>
          <td class="small muted">${r?.updatedAt ? esc(new Date(r.updatedAt).toLocaleDateString('vi-VN')) : '—'}</td>
          <td class="num"><button class="btn ${r ? 'ghost' : ''} sm" data-action="r360-rate" data-q="${q}" data-rid="${esc(p.id)}" ${btnDisabled}>${btnLabel}</button></td>
        </tr>`;
      }).join('');

      bodyHtml = `
      <section class="card mt">
        <div class="card-head">
          <h2>Danh sách đồng nghiệp cần bạn đánh giá · ${periodTitle}</h2>
          <span class="tag ${pendingTodo > 0 ? 'warn' : 'good'}">${doneTodo}/${todos.length} đã hoàn thành</span>
        </div>
        <div class="r360-notice">
          🛡️ <b>Cam kết bảo mật & ẩn danh:</b> Mọi điểm số và nhận xét của bạn sẽ được <b>ẩn danh hoàn toàn</b> đối với người được đánh giá (họ chỉ xem được điểm hài lòng trung bình và nhận xét ẩn danh).
        </div>
        <div class="table-wrap mt-s"><table>
          <thead><tr><th>Người được đánh giá</th><th>Nguồn chỉ định</th><th>Trạng thái</th><th>Cập nhật</th><th class="num">Thao tác</th></tr></thead>
          <tbody>${todoRows || '<tr><td colspan="5" class="empty">Hiện chưa có ai được chỉ định cho bạn đánh giá trong kỳ này.</td></tr>'}</tbody>
        </table></div>
      </section>`;
    }

    /* ----- TAB 2: KẾT QUẢ 360° CỦA TÔI ----- */
    else if (tab === 'mine') {
      const stats = get360StatsForReviewee(q, myPid);
      const asg = stats.assignment;
      const si = satInfo(stats.avgScore);

      const renderChips = (ids, emptyTxt) => {
        if (!ids.length) return `<div class="small muted" style="padding:6px 0">${emptyTxt}</div>`;
        return `<div class="r360-chip-list">${ids.map(id => {
          const p = participantById(id);
          if (!p) return '';
          return `<span class="r360-person-chip">${avatar(p.initials, p.color, 22)}<span>${esc(p.name)}</span></span>`;
        }).join('')}</div>`;
      };

      const distRows = [5, 4, 3, 2, 1].map(star => {
        const cnt = stats.dist[star - 1] || 0;
        const pct = stats.completedCount ? Math.round((cnt / stats.completedCount) * 100) : 0;
        const lv = satInfo(star);
        return `<div class="r360-dist-row">
          <span class="r360-dist-lbl">${star} ★</span>
          <div class="r360-dist-bar"><div class="r360-dist-fill" style="width:${pct}%;background:${lv.color}"></div></div>
          <span class="r360-dist-cnt">${cnt} <span class="muted">(${pct}%)</span></span>
        </div>`;
      }).join('');

      // Sort anonymous feedback by deterministic hash so order does not reveal reviewer identity
      const anonFeedback = [...stats.responses]
        .filter(r => (r.strengths && r.strengths.trim()) || (r.improvements && r.improvements.trim()))
        .sort((a, b) => anonHashSortKey(`${q}_${myPid}_${a.reviewerId}`) - anonHashSortKey(`${q}_${myPid}_${b.reviewerId}`));

      const feedbackHtml = anonFeedback.length
        ? anonFeedback.map((r, i) => `
          <div class="r360-fb-card">
            <div class="r360-fb-head">
              <span class="tag">💬 Phản hồi ẩn danh #${i + 1}</span>
            </div>
            ${r.strengths && r.strengths.trim() ? `<div class="r360-fb-block good"><b>✨ Điểm mạnh</b><p>${esc(r.strengths).replace(/\n/g, '<br>')}</p></div>` : ''}
            ${r.improvements && r.improvements.trim() ? `<div class="r360-fb-block warn"><b>🚀 Điểm cần cải thiện</b><p>${esc(r.improvements).replace(/\n/g, '<br>')}</p></div>` : ''}
          </div>`).join('')
        : `<div class="empty" style="padding:28px 12px">${stats.completedCount ? 'Các lượt đánh giá chưa có nhận xét chi tiết.' : 'Chưa có phản hồi 360° nào trong kỳ này.'}</div>`;

      bodyHtml = `
      <section class="card mt">
        <div class="card-head">
          <h2>Thiết lập người đánh giá bạn · ${periodTitle}</h2>
          <span class="tag">${asg.allReviewers.length}/${R360_ADMIN_MAX + R360_SELF_MAX} người đánh giá</span>
          ${isAdm() ? `<button class="btn ghost sm" data-action="r360-assign-admin" data-q="${q}" data-rid="${esc(myPid)}">👑 Admin set (${asg.adminReviewers.length}/${R360_ADMIN_MAX})</button>` : ''}
          <button class="btn sm" data-action="r360-assign-self" data-q="${q}" data-rid="${esc(myPid)}" ${isLocked && !isAdm() ? 'disabled title="Kỳ đánh giá đã bị khóa bởi Admin"' : ''}>
            🙋 Tự chọn người đánh giá (${asg.selfReviewers.length}/${R360_SELF_MAX})
          </button>
        </div>
        <div class="grid g-2 mt-s">
          <div class="r360-slot-box">
            <div class="r360-slot-head">
              <b>👑 Admin chỉ định</b>
              <span class="tag iid">${asg.adminReviewers.length} / ${R360_ADMIN_MAX}</span>
            </div>
            ${renderChips(asg.adminReviewers, 'Admin chưa chỉ định người đánh giá nào trong kỳ này.')}
          </div>
          <div class="r360-slot-box">
            <div class="r360-slot-head">
              <b>🙋 Bạn tự chọn thêm (ngoài danh sách Admin)</b>
              <span class="tag dept">${asg.selfReviewers.length} / ${R360_SELF_MAX}</span>
            </div>
            ${renderChips(asg.selfReviewers, 'Bạn chưa tự chọn thêm người đánh giá nào. Bấm "Tự chọn người đánh giá" để chọn tối đa 5 đồng nghiệp.')}
          </div>
        </div>
      </section>

      <section class="card mt">
        <div class="card-head">
          <h2>Kết quả mức độ hài lòng 360° của bạn ${myParticipant ? `· ${esc(myParticipant.name)}` : ''}</h2>
          <span class="tag ${stats.completedCount ? 'good' : ''}">${stats.completedCount}/${stats.totalAssigned} lượt đã đánh giá</span>
        </div>
        <div class="r360-notice">
          🛡️ <b>Chế độ ẩn danh:</b> Hệ thống chỉ hiển thị điểm hài lòng trung bình, biểu đồ phân bổ và các nhận xét ẩn danh. Danh tính người đánh giá được bảo mật tuyệt đối.
        </div>
        <div class="grid g-2 mt-s" style="align-items:center">
          <div class="r360-score-hero">
            <div class="r360-score-num" style="color:${si.color}">${stats.avgScore !== null ? fmt(stats.avgScore, 2) : '–'}<span class="r360-score-max"> / 5.0</span></div>
            <div class="mt-xs">${renderStars(stats.avgScore || 0, 22)}</div>
            <div class="r360-score-label" style="color:${si.color}">${esc(si.label)}</div>
            <div class="small muted mt-xs">Dựa trên <b>${stats.completedCount}</b> / ${stats.totalAssigned} người đánh giá đã hoàn thành</div>
          </div>
          <div class="r360-dist-wrap">
            <div class="small muted" style="font-weight:700;margin-bottom:8px">Phân bổ mức độ hài lòng</div>
            ${distRows}
          </div>
        </div>
        <div class="mt">
          <h3 style="font-size:14px;margin:0 0 10px">💬 Nhận xét ẩn danh (${anonFeedback.length})</h3>
          <div class="r360-fb-grid">${feedbackHtml}</div>
        </div>
      </section>`;
    }

    /* ----- TAB 3: ADMIN QUẢN TRỊ & TỔNG HỢP ----- */
    else if (tab === 'admin' && isAdm()) {
      const participants = get360Participants();
      let orgTotalAssigned = 0, orgTotalDone = 0, orgScoreSum = 0, orgScoreCnt = 0, configuredCnt = 0, highSatCnt = 0, lowSatCnt = 0;

      const enriched = participants.map(p => {
        const st = get360StatsForReviewee(q, p.id);
        orgTotalAssigned += st.totalAssigned;
        orgTotalDone += st.completedCount;
        if (st.totalAssigned > 0) configuredCnt++;
        if (st.avgScore !== null) {
          orgScoreSum += st.avgScore * st.completedCount;
          orgScoreCnt += st.completedCount;
          if (st.avgScore >= 4) highSatCnt++;
          else if (st.avgScore < 3.5) lowSatCnt++;
        }
        return { p, st };
      });

      const orgAvg = orgScoreCnt ? (orgScoreSum / orgScoreCnt) : null;
      const orgSi = satInfo(orgAvg);
      const completionPct = orgTotalAssigned ? Math.round((orgTotalDone / orgTotalAssigned) * 100) : 0;

      const deptFilter = UI.r360Dept || 'all';
      const searchKw = String(UI.r360Search || '').trim().toLowerCase();
      const filtered = enriched.filter(({ p }) => {
        if (deptFilter !== 'all' && p.deptId !== deptFilter) return false;
        if (searchKw && !`${p.name} ${p.title} ${p.deptName}`.toLowerCase().includes(searchKw)) return false;
        return true;
      });

      const deptOpts = `<option value="all" ${deptFilter === 'all' ? 'selected' : ''}>Tất cả bộ phận (${participants.length})</option>` +
        S.depts.map(d => `<option value="${esc(d.id)}" ${deptFilter === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('');

      const rows = filtered.map(({ p, st }) => {
        const asg = st.assignment;
        const si = satInfo(st.avgScore);
        const pct = st.totalAssigned ? Math.round((st.completedCount / st.totalAssigned) * 100) : 0;
        const miniNames = ids => {
          if (!ids.length) return '<span class="small muted">Chưa chọn</span>';
          const names = ids.map(id => participantById(id)?.name).filter(Boolean);
          const preview = names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
          return `<div class="small muted" title="${esc(names.join(', '))}" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(preview)}</div>`;
        };
        return `<tr>
          <td><div class="row">${avatar(p.initials, p.color, 34)}<div><div class="kpi-name">${esc(p.name)}</div><div class="kpi-meta">${esc(p.title)} · ${esc(p.deptName)}</div></div></div></td>
          <td>
            <div class="row" style="gap:6px;flex-wrap:wrap">
              <span class="tag ${asg.adminReviewers.length ? 'iid' : ''}">${asg.adminReviewers.length}/${R360_ADMIN_MAX}</span>
              <button class="btn ghost xs" data-action="r360-assign-admin" data-q="${q}" data-rid="${esc(p.id)}">⚙ Set</button>
            </div>
            ${miniNames(asg.adminReviewers)}
          </td>
          <td>
            <div class="row" style="gap:6px;flex-wrap:wrap">
              <span class="tag ${asg.selfReviewers.length ? 'dept' : ''}">${asg.selfReviewers.length}/${R360_SELF_MAX}</span>
              <button class="btn ghost xs" data-action="r360-assign-self" data-q="${q}" data-rid="${esc(p.id)}" title="Admin có thể xem/hỗ trợ chỉnh danh sách tự chọn">✎ Sửa</button>
            </div>
            ${miniNames(asg.selfReviewers)}
          </td>
          <td>
            <div class="small"><b>${st.completedCount}/${st.totalAssigned}</b> <span class="muted">(${pct}%)</span></div>
            <div class="r360-mini-bar"><div style="width:${pct}%;background:${pct === 100 && st.totalAssigned ? 'var(--green)' : 'var(--primary)'}"></div></div>
          </td>
          <td class="num">
            ${st.avgScore !== null
              ? `<div style="font-weight:800;color:${si.color}">${fmt(st.avgScore, 2)} ★</div><div class="small muted">${esc(si.short)}</div>`
              : '<span class="muted">–</span>'}
          </td>
          <td class="num">
            <button class="btn ghost sm" data-action="r360-detail" data-q="${q}" data-rid="${esc(p.id)}">👁 Chi tiết</button>
          </td>
        </tr>`;
      }).join('');

      bodyHtml = `
      <div class="grid g-4 mt">
        <div class="stat">
          <div class="stat-label">Điểm hài lòng TB tổ chức</div>
          <div class="stat-val" style="color:${orgSi.color}">${orgAvg !== null ? fmt(orgAvg, 2) + ' / 5' : '–'}</div>
          <div class="stat-sub">${orgAvg !== null ? renderStars(orgAvg, 13) + ' ' + esc(orgSi.label) : 'Chưa có lượt đánh giá'}</div>
        </div>
        <div class="stat">
          <div class="stat-label">Tiến độ hoàn thành</div>
          <div class="stat-val">${completionPct}%</div>
          <div class="stat-sub"><b>${orgTotalDone}</b> / ${orgTotalAssigned} lượt đã nộp</div>
        </div>
        <div class="stat">
          <div class="stat-label">Đã thiết lập người đánh giá</div>
          <div class="stat-val">${configuredCnt} / ${participants.length}</div>
          <div class="stat-sub">Nhân sự có ít nhất 1 người đánh giá</div>
        </div>
        <div class="stat">
          <div class="stat-label">Mức độ hài lòng (≥ 4★ / &lt; 3.5★)</div>
          <div class="stat-val"><span style="color:var(--green)">${highSatCnt}</span> <span class="muted" style="font-size:16px">/</span> <span style="color:var(--red)">${lowSatCnt}</span></div>
          <div class="stat-sub">Cá nhân đạt cao vs cần lưu ý</div>
        </div>
      </div>

      <section class="card mt">
        <div class="card-head" style="flex-wrap:wrap;gap:8px">
          <h2>Quản trị thiết lập & Kết quả 360° · ${periodTitle}</h2>
          <span class="spacer"></span>
          <select id="r360-dept-filter" class="r360-select">${deptOpts}</select>
          <input type="search" id="r360-search-input" class="r360-search" value="${esc(UI.r360Search || '')}" placeholder="🔍 Tìm nhân sự..." />
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Nhân sự</th><th>Admin chỉ định (≤5)</th><th>Tự chọn thêm (≤5)</th><th>Tiến độ</th><th class="num">Hài lòng TB</th><th class="num">Chi tiết</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">Không tìm thấy nhân sự phù hợp.</td></tr>'}</tbody>
        </table></div>
      </section>`;
    }

    return `
    <div class="row" style="flex-wrap:wrap;gap:8px">
      <div class="tabs" style="flex-wrap:wrap">${periodTabs}</div>
      <span class="spacer"></span>
      <span class="tag ${isLocked ? 'bad' : 'good'}">${isLocked ? '🔒 Kỳ đã khóa' : '🟢 Đang mở đánh giá'}</span>
      ${lockControls}
    </div>
    <div class="row mt-s" style="flex-wrap:wrap;gap:8px">
      <div class="tabs">${subTabs}</div>
    </div>
    ${bodyHtml}`;
  }

  /* ---------- Modal Thiết lập người đánh giá 360° (Admin <= 5 | Tự chọn <= 5) ---------- */
  function r360AssignModal(q, revieweeId, mode) {
    const isAdminMode = mode === 'admin';
    if (isAdminMode && !isAdm()) {
      toast('Chỉ Admin mới có quyền thiết lập danh sách Admin chỉ định!', true);
      return;
    }
    const P = get360Period(q, false);
    if (!isAdminMode && P.locked && !isAdm()) {
      toast('Kỳ đánh giá này đã bị khóa, không thể thay đổi danh sách người đánh giá.', true);
      return;
    }
    const myPid = curParticipantId();
    if (!isAdminMode && !isAdm() && revieweeId !== myPid) {
      toast('Bạn chỉ có thể tự chọn người đánh giá cho chính mình!', true);
      return;
    }
    const reviewee = participantById(revieweeId);
    if (!reviewee) return;

    const maxLimit = isAdminMode ? R360_ADMIN_MAX : R360_SELF_MAX;
    const asg = get360Assignment(q, revieweeId);
    const currentList = isAdminMode ? asg.adminReviewers : asg.selfReviewers;
    const currentSet = new Set(currentList);
    const candidates = get360Participants().filter(p => p.id !== revieweeId);

    const deptOpts = `<option value="all">Tất cả bộ phận</option>` +
      S.depts.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');

    const itemsHtml = candidates.map(p => {
      const lockedByAdmin = !isAdminMode && asg.adminSet.has(p.id);
      const inSelfAlready = isAdminMode && asg.selfSet.has(p.id);
      const checked = lockedByAdmin ? false : currentSet.has(p.id);
      const searchStr = `${p.name} ${p.title} ${p.deptName}`.toLowerCase();
      return `<label class="r360-pick-item ${checked ? 'checked' : ''} ${lockedByAdmin ? 'locked' : ''}" data-dept="${esc(p.deptId)}" data-search="${esc(searchStr)}">
        <input type="checkbox" name="reviewers" value="${esc(p.id)}" ${checked ? 'checked' : ''} ${lockedByAdmin ? 'disabled' : ''} />
        ${avatar(p.initials, p.color, 30)}
        <div class="r360-pick-meta">
          <div class="r360-pick-name">${esc(p.name)}</div>
          <div class="r360-pick-sub">${esc(p.title)} · ${esc(p.deptName)}</div>
        </div>
        ${lockedByAdmin ? '<span class="tag iid" style="font-size:10.5px">👑 Admin đã chọn</span>' : ''}
        ${inSelfAlready ? '<span class="tag dept" style="font-size:10.5px" title="Nếu Admin chọn, người này sẽ chuyển sang DS Admin chỉ định và trả lại 1 slot tự chọn cho nhân sự">🙋 Đang tự chọn</span>' : ''}
      </label>`;
    }).join('');

    const title = isAdminMode
      ? `👑 Admin chỉ định người đánh giá 360° · ${reviewee.name}`
      : `🙋 Tự chọn người đánh giá 360° · ${reviewee.name}`;

    const intro = isAdminMode
      ? `Chọn tối đa <b>${maxLimit}</b> người đánh giá cho <b>${esc(reviewee.name)}</b> trong kỳ <b>${r360PeriodTitle(q)}</b>. Nếu chọn người đã nằm trong danh sách tự chọn của cá nhân, hệ thống sẽ tự động chuyển sang danh sách Admin chỉ định.`
      : `Chọn tối đa <b>${maxLimit}</b> đồng nghiệp mà bạn muốn nhận đánh giá trong kỳ <b>${r360PeriodTitle(q)}</b> (ngoài danh sách ${asg.adminReviewers.length} người Admin đã chỉ định).`;

    const html = `
      <div class="field full">
        <div class="r360-notice">${intro}</div>
      </div>
      <div class="field full">
        <div class="r360-pick-toolbar">
          <input type="search" id="r360-pick-search" placeholder="🔍 Tìm theo tên, chức danh, bộ phận..." />
          <select id="r360-pick-dept">${deptOpts}</select>
          <span class="tag good" id="r360-pick-counter">Đã chọn ${currentList.length} / ${maxLimit}</span>
        </div>
        <div class="r360-pick-list" id="r360-pick-list">${itemsHtml || '<div class="empty">Chưa có nhân sự nào khác trong hệ thống.</div>'}</div>
      </div>`;

    const updatePickerState = f => {
      const cbs = $$('.r360-pick-item:not(.locked) input[name="reviewers"]', f);
      const checkedCbs = cbs.filter(c => c.checked);
      const cnt = checkedCbs.length;
      const counter = $('#r360-pick-counter', f);
      if (counter) {
        counter.textContent = `Đã chọn ${cnt} / ${maxLimit}`;
        counter.className = `tag ${cnt >= maxLimit ? 'warn' : (cnt > 0 ? 'good' : '')}`;
      }
      cbs.forEach(c => {
        const lbl = c.closest('.r360-pick-item');
        if (lbl) lbl.classList.toggle('checked', c.checked);
        c.disabled = !c.checked && cnt >= maxLimit;
      });
      const kw = String($('#r360-pick-search', f)?.value || '').trim().toLowerCase();
      const dep = $('#r360-pick-dept', f)?.value || 'all';
      $$('.r360-pick-item', f).forEach(lbl => {
        const okDept = dep === 'all' || lbl.dataset.dept === dep;
        const okKw = !kw || (lbl.dataset.search || '').includes(kw);
        lbl.style.display = (okDept && okKw) ? '' : 'none';
      });
    };

    openModal(title, html, (fd, f) => {
      const picked = $$('input[name="reviewers"]:checked', f).map(c => c.value).filter(id => id && id !== revieweeId);
      if (picked.length > maxLimit) {
        toast(`Chỉ được chọn tối đa ${maxLimit} người đánh giá!`, true);
        return false;
      }
      const period = get360Period(q, true);
      const curAsg = period.assignments[revieweeId] || { adminReviewers: [], selfReviewers: [], _adminUpdatedAt: 0, _selfUpdatedAt: 0 };
      const now = nextTs();
      if (isAdminMode) {
        curAsg.adminReviewers = [...new Set(picked)].slice(0, R360_ADMIN_MAX);
        curAsg._adminUpdatedAt = now;
        const adminSet = new Set(curAsg.adminReviewers);
        const filteredSelf = (curAsg.selfReviewers || []).filter(id => !adminSet.has(id) && id !== revieweeId);
        if (filteredSelf.length !== (curAsg.selfReviewers || []).length) {
          curAsg.selfReviewers = filteredSelf;
          curAsg._selfUpdatedAt = now;
        }
      } else {
        const adminSet = new Set(curAsg.adminReviewers || []);
        const validSelf = [...new Set(picked)].filter(id => !adminSet.has(id) && id !== revieweeId).slice(0, R360_SELF_MAX);
        curAsg.selfReviewers = validSelf;
        curAsg._selfUpdatedAt = now;
      }
      period.assignments[revieweeId] = curAsg;
      save(); render();
      toast(isAdminMode
        ? `Đã cập nhật ${curAsg.adminReviewers.length}/${R360_ADMIN_MAX} người đánh giá (Admin set) cho ${reviewee.name}`
        : `Đã lưu ${curAsg.selfReviewers.length}/${R360_SELF_MAX} người đánh giá tự chọn cho ${reviewee.name}`);
    }, f => {
      updatePickerState(f);
    }, { saveText: 'Lưu danh sách' });
  }

  /* ---------- Modal Chấm điểm hài lòng 360° (1-5 + Điểm mạnh / Cần cải thiện) ---------- */
  function r360RateModal(q, revieweeId) {
    const reviewerId = curParticipantId();
    const reviewee = participantById(revieweeId);
    if (!reviewee || revieweeId === reviewerId) return;

    const asg = get360Assignment(q, revieweeId);
    if (!asg.adminSet.has(reviewerId) && !asg.selfSet.has(reviewerId)) {
      toast('Bạn không nằm trong danh sách đánh giá nhân sự này!', true);
      return;
    }

    const P = get360Period(q, false);
    const isLocked = Boolean(P.locked);
    const existing = get360Response(q, revieweeId, reviewerId);
    const curScore = existing?.score || 0;
    const levels = (typeof SATISFACTION_LEVELS !== 'undefined' && SATISFACTION_LEVELS.length === 5)
      ? SATISFACTION_LEVELS
      : [1, 2, 3, 4, 5].map(s => satInfo(s));

    const scoreCards = levels.map(lv => `
      <label class="r360-rate-opt ${curScore === lv.score ? 'active' : ''}" style="--lv-color:${lv.color}">
        <input type="radio" name="score" value="${lv.score}" ${curScore === lv.score ? 'checked' : ''} ${isLocked ? 'disabled' : ''} />
        <div class="r360-rate-num">${lv.score} ★</div>
        <div class="r360-rate-lbl">${esc(lv.label)}</div>
      </label>`).join('');

    const html = `
      <div class="field full">
        <div class="r360-target-banner">
          ${avatar(reviewee.initials, reviewee.color, 42)}
          <div>
            <div style="font-weight:800;font-size:15px">${esc(reviewee.name)}</div>
            <div class="small muted">${esc(reviewee.title)} · ${esc(reviewee.deptName)} · Kỳ: <b>${r360PeriodTitle(q)}</b></div>
          </div>
          <span class="spacer"></span>
          <span class="tag ${asg.adminSet.has(reviewerId) ? 'iid' : 'dept'}">${asg.adminSet.has(reviewerId) ? '👑 Admin chỉ định' : '🙋 Đồng nghiệp đề xuất'}</span>
        </div>
      </div>
      <div class="field full">
        <div class="r360-notice">🛡️ Đánh giá này được <b>ẩn danh hoàn toàn</b> với ${esc(reviewee.name)}. Vui lòng chia sẻ khách quan và mang tính xây dựng.</div>
      </div>
      <div class="field full">
        <label>Mức độ hài lòng tổng thể (thang 1 – 5) *</label>
        <div class="r360-rate-grid">${scoreCards}</div>
      </div>
      ${field('✨ Điểm mạnh nổi bật', `<textarea name="strengths" rows="3" ${isLocked ? 'readonly' : ''} placeholder="Ví dụ: Phối hợp nhanh, hỗ trợ đồng nghiệp nhiệt tình, chủ động giải quyết vấn đề...">${esc(existing?.strengths || '')}</textarea>`, true)}
      ${field('🚀 Điểm cần cải thiện', `<textarea name="improvements" rows="3" ${isLocked ? 'readonly' : ''} placeholder="Ví dụ: Cần cập nhật tiến độ sớm hơn, chia sẻ thông tin rõ ràng hơn khi phối hợp liên phòng ban...">${esc(existing?.improvements || '')}</textarea>`, true)}
    `;

    openModal(
      `★ Đánh giá 360° · ${reviewee.name}`,
      html,
      isLocked ? null : (fd, f) => {
        const sc = +fd.get('score');
        if (!sc || sc < 1 || sc > 5) {
          toast('Vui lòng chọn mức độ hài lòng từ 1 đến 5 sao!', true);
          return false;
        }
        const period = get360Period(q, true);
        period.responses[r360RespKey(revieweeId, reviewerId)] = {
          revieweeId,
          reviewerId,
          score: clamp(Math.round(sc), 1, 5),
          strengths: String(fd.get('strengths') || '').trim(),
          improvements: String(fd.get('improvements') || '').trim(),
          updatedAt: new Date().toISOString(),
          _updatedAt: nextTs()
        };
        save(); render();
        toast(`Đã gửi đánh giá 360° (${sc}/5 ★) cho ${reviewee.name}`);
      },
      f => {
        $$('.r360-rate-opt', f).forEach(lbl => {
          const inp = $('input', lbl);
          lbl.classList.toggle('active', Boolean(inp?.checked));
        });
      },
      { viewOnly: isLocked, saveText: existing ? 'Cập nhật đánh giá' : 'Gửi đánh giá 360°' }
    );
  }

  /* ---------- Modal Xem chi tiết 360° (Dành riêng cho Admin) ---------- */
  function r360DetailModal(q, revieweeId) {
    if (!isAdm()) return;
    const reviewee = participantById(revieweeId);
    if (!reviewee) return;
    const stats = get360StatsForReviewee(q, revieweeId);
    const asg = stats.assignment;
    const si = satInfo(stats.avgScore);

    const rows = asg.allReviewers.map(revId => {
      const rev = participantById(revId);
      const isAdminSrc = asg.adminSet.has(revId);
      const resp = get360Response(q, revieweeId, revId);
      const rsi = resp ? satInfo(resp.score) : null;
      return `<tr>
        <td><div class="row">${rev ? avatar(rev.initials, rev.color, 28) : ''}<div><div style="font-weight:700">${esc(rev?.name || revId)}</div><div class="small muted">${esc(rev?.deptName || '')}</div></div></div></td>
        <td><span class="tag ${isAdminSrc ? 'iid' : 'dept'}">${isAdminSrc ? '👑 Admin set' : '🙋 Tự chọn'}</span></td>
        <td class="num">${resp ? `<b style="color:${rsi.color}">${resp.score}/5 ★</b>` : '<span class="tag warn">Chưa nộp</span>'}</td>
        <td class="small">${resp?.strengths ? esc(resp.strengths).replace(/\n/g, '<br>') : '<span class="muted">—</span>'}</td>
        <td class="small">${resp?.improvements ? esc(resp.improvements).replace(/\n/g, '<br>') : '<span class="muted">—</span>'}</td>
      </tr>`;
    }).join('');

    const html = `
      <div class="field full">
        <div class="r360-target-banner">
          ${avatar(reviewee.initials, reviewee.color, 44)}
          <div>
            <div style="font-weight:800;font-size:16px">${esc(reviewee.name)}</div>
            <div class="small muted">${esc(reviewee.title)} · ${esc(reviewee.deptName)} · Kỳ: <b>${r360PeriodTitle(q)}</b></div>
          </div>
          <span class="spacer"></span>
          <div style="text-align:right">
            <div style="font-size:20px;font-weight:800;color:${si.color}">${stats.avgScore !== null ? fmt(stats.avgScore, 2) + ' / 5 ★' : '–'}</div>
            <div class="small muted">${stats.completedCount}/${stats.totalAssigned} lượt hoàn thành · ${esc(si.label)}</div>
          </div>
        </div>
      </div>
      <div class="field full">
        <div class="table-wrap"><table>
          <thead><tr><th>Người đánh giá (Góc nhìn Admin)</th><th>Nguồn</th><th class="num">Điểm</th><th>Điểm mạnh</th><th>Cần cải thiện</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5" class="empty">Chưa thiết lập người đánh giá nào cho nhân sự này.</td></tr>'}</tbody>
        </table></div>
      </div>`;

    openModal(`👁 Chi tiết Review 360° · ${reviewee.name}`, html, null, null, { viewOnly: true, xl: true });
  }

  /* ---------- Cây liên kết KPI ---------- */
  function viewCascade() {
    const P = ytd();
    const pct = k => { const p = pctOf(k, ...P); return `<b class="small" style="color:${RATING_COLOR[rating(p).code]}">${pctTxt(p)}</b>`; };
    const leaf = (cls, tag, name, extra) => `<div class="tree-node"><div class="tn-head"><span class="tag ${cls}">${tag}</span><span style="flex:1">${name}</span>${extra || ''}</div></div>`;

    const visibleDepts = getVisibleDepts();
    const iidNodes = S.iid.map(k => {
      const kids = [];
      visibleDepts.forEach(d => {
        const l = d.iidLinks.find(x => x.kpiId === k.id);
        if (l) kids.push(leaf('dept', 'BP nhận trực tiếp', `<b>${esc(d.name)}</b>`, `<span class="tag">${fmt(l.weight)}%</span>`));
      });
      visibleDepts.forEach(d => d.kpis.filter(dk => dk.linkTo === k.id).forEach(dk => {
        const sub = [];
        const visibleEmps = getVisibleEmps().filter(e => e.deptId === d.id);
        visibleEmps.forEach(e => {
          const l = e.deptLinks.find(x => x.kpiId === dk.id);
          if (l) sub.push(leaf('emp', 'CN nhận trực tiếp', `<b>${esc(e.name)}</b> <span class="muted small">${esc(e.title)}</span>`, `<span class="tag">${fmt(l.weight)}%</span>`));
          e.kpis.filter(ek => ek.linkTo === dk.id).forEach(ek => sub.push(leaf('emp', 'KPI cá nhân', `${esc(ek.name)} <span class="muted small">– ${esc(e.name)} (MT kỳ: ${fmt(targetOf(ek, ...P))} ${esc(ek.unit)})</span>`, `<span class="tag">${fmt(ek.weight)}%</span>${pct(ek)}`)));
        });
        kids.push(`<div class="tree-node ${sub.length ? 'open' : ''}"><div class="tn-head" data-action="toggle"><span class="caret">${sub.length ? '▶' : '•'}</span><span class="tag dept">KPI bộ phận</span><span style="flex:1">${esc(dk.name)} ${rollupBadge(dk)} <span class="muted small">– ${esc(d.name)}</span></span><span class="tag">${fmt(dk.weight)}%</span>${pct(dk)}<span class="tag ${sub.length ? 'good' : 'warn'}">${sub.length} liên kết</span></div>
          ${sub.length ? `<div class="tree-children">${sub.join('')}</div>` : ''}</div>`);
      }));
      return `<div class="tree-node open"><div class="tn-head" data-action="toggle"><span class="caret">▶</span><span class="tag iid">KPI IID</span><b style="flex:1">${esc(k.name)} ${rollupBadge(k)}</b><span class="tag">${fmt(k.weight)}%</span>${pct(k)}<span class="tag ${kids.length ? 'good' : 'bad'}">${kids.length} liên kết</span></div>
        <div class="tree-children">${kids.join('') || '<div class="small muted">⚠ Chưa có bộ phận liên kết</div>'}</div></div>`;
    }).join('');

    return `
    <section class="card">
      <div class="card-head">
        <h2>Cây liên kết đa chiều (Cascade & Roll-up · ${formatMonthsLabel(P)})</h2>
        <span class="spacer"></span>
        <button class="btn ghost sm" data-action="tree-all" data-val="open">Mở tất cả</button>
        <button class="btn ghost sm" data-action="tree-all" data-val="close">Thu gọn</button>
      </div>
      <div class="tree">
        <div class="tree-node tn-root open"><div class="tn-head" data-action="toggle"><span class="caret">▶</span><div class="brand-logo" style="width:32px;height:32px;border-radius:9px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg></div><b style="flex:1">Khối IID – Mục tiêu Khối (${formatMonthsLabel(P)})</b>${ring(iidScore(...P))}</div>
          <div class="tree-children">${iidNodes || '<div class="muted">Chưa có KPI IID</div>'}</div></div>
      </div>
    </section>`;
  }

  /* ---------- Kiểm tra nguyên tắc ---------- */
  function viewRules() {
    if (isStaff()) return `<div class="card empty">Trang kiểm tra nguyên tắc dành cho cấp Quản lý và Giám đốc Khối.</div>`;
    const u = curUser();
    const myDepts = getVisibleDepts();
    const scopeLabel = isAdm()
      ? 'Toàn Khối IID (Tất cả bộ phận & nhân sự)'
      : (myDepts.length ? `Bộ phận: ${myDepts.map(d => d.name).join(', ')}` : 'Phạm vi cá nhân & cấp dưới trực thuộc');
    const r = checkRules();
    const sorted = [...r.issues].sort((a, b) => (a.level === 'err' ? 0 : 1) - (b.level === 'err' ? 0 : 1));
    const navAttrs = n => n ? `data-action="goto" data-view="${n.view}" ${n.dept ? `data-dept="${n.dept}"` : ''} ${n.emp ? `data-emp="${n.emp}"` : ''}` : '';
    const list = sorted.map(i => `<div class="rule ${i.level}"><span class="ic">${i.level === 'err' ? '!' : '⚠'}</span>
      <div style="flex:1"><h4>${esc(i.title)}</h4><p><b>${esc(i.scope)}</b> · ${esc(i.msg)}</p></div>
      <button class="btn ghost sm" ${navAttrs(i.nav)}>Sửa →</button></div>`).join('');
    const oks = r.oks.map(o => `<div class="rule ok"><span class="ic">✓</span><div><h4>${esc(o[0])}</h4><p>${esc(o[1])}</p></div></div>`).join('');
    return `
    <section class="grid g-3">
      <div class="card stat"><span class="glow" style="background:var(--red)"></span><div class="label">Lỗi bắt buộc sửa</div><div class="value" style="color:${r.errors ? 'var(--red)' : 'var(--green)'}">${r.errors}</div><div class="hint">Vi phạm quy định tỷ trọng / số lượng / liên kết</div></div>
      <div class="card stat"><span class="glow" style="background:var(--yellow)"></span><div class="label">Cảnh báo</div><div class="value" style="color:var(--yellow)">${r.warns}</div><div class="hint">Khuyến nghị để KPI chất lượng hơn</div></div>
      <div class="card stat"><span class="glow" style="background:var(--green)"></span><div class="label">Đạt toàn bộ</div><div class="value" style="color:var(--green)">${r.oks.length}</div><div class="hint">đối tượng tuân thủ 100% nguyên tắc</div></div>
    </section>
    <section class="card mt">
      <div class="card-head" style="flex-wrap:wrap;gap:8px">
        <h2>📐 Quy tắc tỷ trọng & tính điểm KPI</h2>
        <span class="tag good">Trần hoàn thành: tối đa ${RULES.cap}%</span>
      </div>
      <div class="small" style="display:grid;gap:8px;line-height:1.55">
        <div>1. <b>Tỷ lệ hoàn thành từng KPI</b>: tính theo <code>Thực tế / Mục tiêu × 100%</code> (hoặc <code>Mục tiêu / Thực tế × 100%</code> với KPI càng thấp càng tốt), <b>tối đa ghi nhận ${RULES.cap}%</b>.</div>
        <div>2. <b>Điểm từng KPI (sau khi nhân hệ số)</b>: <code>Điểm KPI = Tỷ lệ hoàn thành (≤ ${RULES.cap}%) × Hệ số tỷ trọng (%)</code>. Các KPI chưa có kết quả thực tế trong kỳ được tính <b>0 điểm</b>.</div>
        <div>3. <b>Tổng điểm KPI Bộ phận / Cá nhân</b>: <code>Tổng điểm = Σ (Điểm từng KPI)</code> (tối đa ${RULES.cap} điểm khi tổng tỷ trọng = 100%).</div>
        <div>4. <b>Xếp loại tự động</b>: <b>A</b> (≥ 100%) · <b>B</b> (90 – &lt;100%) · <b>C</b> (75 – &lt;90%) · <b>D</b> (&lt; 75%).</div>
        <div>5. <b>Cơ cấu tỷ trọng KPI</b>: <b>Bộ phận</b> (${fmtRangePlain(RULES.dept.iid)} KPI IID · ${fmtRangePlain(RULES.dept.dept)} KPI riêng, ${RULES.dept.deptKpiCount[0]}–${RULES.dept.deptKpiCount[1]} KPI) · <b>Cá nhân</b> (<b>${fmtRangePlain(RULES.emp.iid)}</b> KPI IID · <b>${fmtRangePlain(RULES.emp.dept)}</b> KPI Bộ phận · <b>${fmtRangePlain(RULES.emp.own)}</b> KPI cá nhân, tối đa ${RULES.emp.maxKpi} KPI), tổng 100%.</div>
      </div>
    </section>
    <section class="card mt">
      <div class="card-head" style="flex-wrap:wrap;gap:8px">
        <h2>Vấn đề cần xử lý</h2>
        <span class="tag dept">${esc(scopeLabel)}</span>
        <span class="spacer"></span>
        <span class="tag ${r.errors ? 'bad' : 'good'}">${r.issues.length}</span>
      </div>
      ${list || '<div class="empty">🎉 Không có vấn đề nào trong phạm vi bộ phận của bạn – KPI tuân thủ đầy đủ nguyên tắc.</div>'}
    </section>
    <section class="card mt"><div class="card-head"><h2>Đã đạt nguyên tắc (${esc(scopeLabel)})</h2><span class="tag good">${r.oks.length}</span></div>${oks}</section>`;
  }

  /* ---------- Phân quyền, Tài khoản & Mật khẩu ---------- */
  function isUserPasswordChanged(u) {
    if (!u) return false;
    if (u.id === 'u_admin' || u.role === 'admin') return true;
    if (u.pwdChanged) return true;
    const pwd = String(u.password || 'password123').replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim();
    return Boolean(pwd && pwd !== 'password123');
  }

  function viewUsers() {
    if (!isAdm()) return `<div class="card empty">Tính năng quản trị người dùng chỉ dành cho Admin (Giám đốc Khối).</div>`;
    const rolesList = Object.values(ROLES);
    const curId = curUser().id;
    const userRows = S.users.map(u => {
      const r = roleOf(u);
      const d = deptById(u.deptId);
      const uDepts = u.role === 'admin' ? [] : userDeptIds(u).map(id => deptById(id)).filter(Boolean);
      const deptCellHtml = u.role === 'admin'
        ? '<span class="muted small">Toàn Khối (Khối IID)</span>'
        : (uDepts.length
            ? `<div style="display:flex;flex-wrap:wrap;gap:4px">${uDepts.map(x => `<span class="tag dept">${esc(x.name)}</span>`).join('')}</div>`
            : '<span class="muted small">Chưa gán</span>');
      const isCur = u.id === curId;
      const pwdMasked = isUserPasswordChanged(u);
      const pwdCellHtml = pwdMasked
        ? `<div class="row" style="gap:6px"><code>••••••••</code>${u.id !== 'u_admin' ? '<span class="tag good" style="font-size:10.5px;padding:1px 6px" title="Mật khẩu đã được thay đổi và tự động ẩn bảo mật">🔒 Đã đổi MK</span>' : ''}</div>`
        : `<code>${esc(u.password || 'password123')}</code>`;
      return `<tr>
        <td>
          <div class="row">
            ${avatar((u.name || '?').slice(0, 2).toUpperCase(), d?.color || 'var(--blue)', 34)}
            <div><div class="kpi-name">${esc(u.name)} ${isCur ? '<span class="tag good">Đang dùng</span>' : ''}</div>
            <div class="kpi-meta">${esc(u.email || '—')}</div></div>
          </div>
        </td>
        <td><span class="role-pill ${r.id}">${r.badge}</span></td>
        <td>${esc(u.title || '—')}</td>
        <td>${deptCellHtml}</td>
        <td>${pwdCellHtml}</td>
        <td class="num" style="white-space:nowrap">
          ${!isCur ? `<button class="btn sm" data-action="admin-join-user" data-uid="${u.id}" title="Mở Tab mới để xem góc nhìn của tài khoản này (giữ nguyên phiên Admin hiện tại)">🚀 Join / Xem góc nhìn ↗</button>` : '<span class="tag good" style="font-weight:700">✓ Đang dùng</span>'}
          ${u.role !== 'admin' ? `<button class="btn ghost sm" title="Gán 1 hoặc nhiều Bộ phận / Team quản lý cho tài khoản này" data-action="assign-teams" data-uid="${u.id}">🏢 Gán Team (${uDepts.length})</button>` : ''}
          <button class="btn ghost sm" title="Đặt lại mật khẩu về password123" data-action="admin-reset-pwd" data-uid="${u.id}">Reset MK</button>
          <button class="icon-btn" title="Sửa tài khoản" data-action="edit-user" data-uid="${u.id}">✎</button>
          ${(!isCur && u.id !== 'u_admin') ? `<button class="icon-btn del" title="Xóa tài khoản" data-action="del-user" data-uid="${u.id}">🗑</button>` : ''}
        </td>
      </tr>`;
    }).join('');

    return `
    <section class="card hero">
      <div>
        <h2>Quản lý Tài khoản & Phân quyền</h2>
        <p>Cấp tài khoản theo Email và Mật khẩu cho từng nhân sự. Cho phép import danh sách nhân sự hàng loạt theo file mẫu Excel/CSV để khởi tạo hệ thống nhanh chóng.</p>
        <div class="row mt" style="flex-wrap:wrap;gap:8px">
          <button class="btn" data-action="add-user">＋ Cấp tài khoản mới</button>
          <button class="btn ghost" data-action="import-users-modal" id="btn-import-users">📥 Import danh sách nhân sự</button>
          <button class="btn ghost" data-action="download-user-template">📋 Tải file mẫu CSV</button>
          <button class="btn ghost" data-action="account-modal">👤 Tài khoản của tôi</button>
        </div>
      </div>
      <div class="principles">
        ${rolesList.map(r => `<div class="principle">
          <span class="role-pill ${r.id}" style="margin-right:6px">${r.badge}</span>
          <div><b>${r.title}</b><br><span class="muted" style="font-size:11px">${r.desc}</span></div>
        </div>`).join('')}
      </div>
    </section>
    <section class="card mt">
      <div class="card-head" style="flex-wrap:wrap;gap:8px">
        <h2>Danh sách tài khoản cấp Email & Mật khẩu</h2>
        <span class="spacer"></span>
        <button class="btn sm ghost" data-action="sync-server" title="Đồng bộ tài khoản & dữ liệu KPI lên Server">🔄 Đồng bộ Server</button>
        <button class="btn sm ghost" data-action="download-user-template">📋 Tải mẫu CSV</button>
        <button class="btn sm" data-action="import-users-modal">📥 Import nhân sự</button>
        <span class="tag" style="margin-left:4px">${S.users.length} tài khoản</span>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th>Họ tên & Email</th><th>Vai trò</th><th>Chức danh</th><th>Đơn vị phụ trách</th><th>Mật khẩu</th><th class="num">Thao tác</th></tr></thead>
        <tbody>${userRows}</tbody>
      </table></div>
    </section>`;
  }

  const RENDER = {
    dashboard: viewDashboard, iid: viewIid, depts: viewDepts, emps: viewEmps,
    tracking: viewTracking, review: viewReview, review360: viewReview360, cascade: viewCascade,
    rules: viewRules, users: viewUsers
  };

  function render(animate = false) {
    computeRollups();
    updateUserWidget();
    updateMonthFilterWidget();
    if (!RENDER[UI.view]) UI.view = 'dashboard';
    $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === UI.view));
    const [t, s] = VIEWS[UI.view];
    $('#page-title').textContent = t;
    $('#page-sub').textContent = s;
    document.title = `${t} | KPI 2027 – Khối IID`;
    const v = $('#view');
    const y = window.scrollY;
    v.innerHTML = RENDER[UI.view]();
    if (animate) { v.style.animation = 'none'; void v.offsetHeight; v.style.animation = ''; window.scrollTo(0, 0); }
    else window.scrollTo(0, y);
    updateBadge();
  }
  function navigate(view) {
    UI.view = view;
    if (location.hash.slice(1) !== view) history.replaceState(null, '', '#' + view);
    $('#sidebar').classList.remove('open');
    $('#sidebar-backdrop')?.classList.remove('show');
    render(true);
  }

  /* =========================================================
     MODAL & FORMS (ĐỔI MẬT KHẨU, ACCOUNT, SET KPI THÁNG, V.V.)
     ========================================================= */
  let modalSubmit = null, modalInput = null;
  function openModal(title, html, onSubmit, onInput, opts = {}) {
    $('#modal-title').textContent = title;
    const dlg = $('#modal-dialog') || $('.modal', $('#modal'));
    if (dlg) dlg.classList.toggle('modal-xl', Boolean(opts.xl));
    const f = $('#modal-form');
    const isViewOnly = Boolean(opts.viewOnly || !onSubmit);
    const saveText = opts.saveText || 'Lưu';

    let actionsHtml = '';
    if (isViewOnly) {
      actionsHtml = `<div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal" id="modal-cancel">Đóng</button></div>`;
    } else {
      actionsHtml = `<div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal" id="modal-cancel">Hủy</button><button type="submit" class="btn" id="modal-save">${saveText}</button></div>`;
    }

    f._kpiModalWired = false;
    f._monthlyModalWired = false;
    f._tsWired = false;
    f.innerHTML = html + actionsHtml;
    modalSubmit = isViewOnly ? null : onSubmit;
    modalInput = onInput || null;
    $('#modal').hidden = false;
    if (modalInput) modalInput(f);
    setTimeout(() => f.querySelector('input:not([type=hidden]):not([readonly]), textarea:not([readonly]), select:not([disabled])')?.focus(), 50);
  }
  function closeModal() {
    $('#modal').hidden = true;
    const dlg = $('#modal-dialog') || $('.modal', $('#modal'));
    if (dlg) dlg.classList.remove('modal-xl');
    modalSubmit = modalInput = null;
  }

  const field = (label, inner, full = false, help = '') => `<div class="field ${full ? 'full' : ''}"><label>${label}</label>${inner}${help ? `<span class="help">${help}</span>` : ''}</div>`;
  const opt = (v, l, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(l)}</option>`;

  /* ---------- Modal Quản lý Tài khoản Cá nhân ---------- */
  function accountModal() {
    const u = curUser();
    const r = roleOf(u);
    const myDepts = getVisibleDepts();
    const d = deptById(u.deptId) || myDepts[0] || null;
    const c = d?.color || '#0068b7';
    const deptsBadges = u.role === 'admin'
      ? '<span class="tag iid">Toàn Khối IID</span>'
      : (myDepts.length
          ? myDepts.map(x => `<span class="tag dept">${esc(x.name)}</span>`).join('')
          : '<span class="tag">Chưa gán bộ phận</span>');

    openModal('👤 Tài khoản của bạn', `
      <div class="field full">
        <div class="profile-modal-card">
          ${avatar(userInitials(u), c, 48)}
          <div style="flex:1;min-width:0">
            <h3 style="font-size:16px;font-weight:700;color:var(--text)">${esc(u.name)}</h3>
            <div class="small muted" style="margin-top:2px">${esc(u.email)}</div>
            <div class="row" style="margin-top:6px;gap:6px;flex-wrap:wrap">
              <span class="role-pill ${r.id}">${r.badge}</span>
              <span class="tag">${esc(u.title || '')}</span>
              ${deptsBadges}
            </div>
          </div>
        </div>
      </div>
      <div class="field full">
        <div class="profile-actions-grid" style="${isAdm() ? '' : 'grid-template-columns:1fr'}">
          <button type="button" class="btn" data-action="change-pwd-modal">🔑 Đổi mật khẩu của tôi</button>
          ${isAdm() ? '<button type="button" class="btn ghost" data-action="switch-user-modal">👥 Mở góc nhìn nhân sự (Tab mới)</button>' : ''}
          ${isPreviewTab() ? '<button type="button" class="btn ghost" data-action="exit-preview-tab" style="grid-column: 1 / -1">✕ Đóng Tab xem góc nhìn này</button>' : ''}
          <button type="button" class="btn ghost danger-hover" data-action="do-logout" style="grid-column: 1 / -1">${isPreviewTab() ? '🚪 Thoát góc nhìn xem thử' : '🚪 Đăng xuất khỏi hệ thống'}</button>
        </div>
      </div>
    `, null, null, { viewOnly: true });
  }

  /* ---------- Modal Đổi Mật Khẩu ---------- */
  function changePasswordModal() {
    const u = curUser();
    openModal('🔑 Đổi mật khẩu cá nhân', `
      <div class="field full"><span class="help">Đổi mật khẩu cho tài khoản <b>${esc(u.email)}</b> (${esc(u.name)}).</span></div>
      ${field('Mật khẩu hiện tại *', `<input type="password" name="oldPassword" required placeholder="Nhập mật khẩu hiện tại" autocomplete="current-password" id="f-old-pwd">`, true)}
      ${field('Mật khẩu mới (tối thiểu 6 ký tự) *', `<input type="password" name="newPassword" required minlength="6" placeholder="Nhập mật khẩu mới" autocomplete="new-password" id="f-new-pwd">`, true)}
      ${field('Xác nhận mật khẩu mới *', `<input type="password" name="confirmPassword" required minlength="6" placeholder="Nhập lại mật khẩu mới" autocomplete="new-password" id="f-confirm-pwd">`, true)}
    `, fd => {
      const oldPass = fd.get('oldPassword');
      const newPass = fd.get('newPassword');
      const confirmPass = fd.get('confirmPassword');

      if (oldPass !== u.password) {
        toast('Mật khẩu hiện tại không chính xác!', true);
        return false;
      }
      if (!newPass || newPass.length < 6) {
        toast('Mật khẩu mới phải có ít nhất 6 ký tự!', true);
        return false;
      }
      if (newPass !== confirmPass) {
        toast('Mật khẩu mới và xác nhận mật khẩu không khớp!', true);
        return false;
      }

      u.password = newPass;
      u.pwdChanged = cleanPwdStr(newPass) !== 'password123';
      u._updatedAt = nextTs();
      if (!isPreviewTab() && u.id === S.currentUserId) {
        setSavedAuthSession(u);
      }
      save();
      render();
      toast('✅ Đã đổi mật khẩu thành công! Mật khẩu mới đã được cập nhật và bảo mật.');
      return true;
    });
  }

  /* ---------- Màn hình Đăng nhập ---------- */
  function setLoginError(msg = '', isSuccess = false) {
    const errEl = $('#login-error');
    if (!errEl) return;
    if (!msg) {
      errEl.hidden = true;
      errEl.textContent = '';
      errEl.classList.remove('success');
    } else {
      errEl.hidden = false;
      errEl.textContent = msg;
      errEl.classList.toggle('success', Boolean(isSuccess));
    }
  }

  function showLoginOverlay() {
    const overlay = $('#login-overlay');
    if (!overlay) return;
    overlay.hidden = false;
    overlay.removeAttribute('hidden');
    overlay.style.display = 'flex';

    if (!isLoggedIn) {
      document.body.classList.add('auth-locked');
    }

    const closeBtn = $('#login-close-btn');
    if (closeBtn) {
      closeBtn.hidden = !isLoggedIn;
    }

    setLoginError('');
    const emailInp = $('#login-email');
    const pwdInp = $('#login-password');
    if (emailInp) emailInp.value = '';
    if (pwdInp) {
      pwdInp.value = '';
      pwdInp.type = 'password';
    }

    emailInp?.focus();
  }
  function hideLoginOverlay() {
    if (!isLoggedIn) return;
    const overlay = $('#login-overlay');
    if (overlay) {
      overlay.hidden = true;
      overlay.setAttribute('hidden', '');
      overlay.style.display = 'none';
    }
  }

  const cleanPwdStr = p => String(p ?? '').replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim();

  function findUsersByEmailInput(rawEmail) {
    if (!rawEmail) return [];
    const norm = s => String(s || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
    const clean = norm(rawEmail);
    let list = S.users.filter(x => norm(x.email) === clean);
    if (!list.length && !clean.includes('@')) {
      // Cho phép nhập phần trước @ nếu chỉ có duy nhất 1 tài khoản khớp
      const matches = S.users.filter(x => norm(x.email).split('@')[0] === clean);
      if (matches.length === 1) list = matches;
    }
    return list;
  }

  function setLoginBusy(busy) {
    const btn = $('#btn-do-login');
    if (btn) {
      btn.disabled = busy;
      btn.textContent = busy ? 'Đang kiểm tra...' : 'Đăng nhập';
    }
    const resetBtn = $('#btn-staff-reset-pwd');
    if (resetBtn) resetBtn.disabled = busy;
  }

  async function handleStaffResetPassword() {
    if (loginInFlight) return false;
    setLoginError('');
    const emailInp = $('#login-email');
    const rawEmail = String(emailInp?.value || '').trim();
    const cleanEmail = rawEmail.replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();

    if (!cleanEmail) {
      const msg = '⚠️ Vui lòng nhập Email công việc của bạn trước khi đặt lại mật khẩu mặc định!';
      setLoginError(msg);
      toast(msg, true);
      emailInp?.focus();
      return false;
    }

    loginInFlight = true;
    setLoginBusy(true);
    let serverOk = false;
    try {
      serverOk = await syncFromServer({ force: true });
    } finally {
      loginInFlight = false;
      setLoginBusy(false);
    }

    const candidates = findUsersByEmailInput(cleanEmail);
    if (!candidates.length) {
      const serverNote = serverOk ? '' : ' (Không kết nối được máy chủ để tải danh sách tài khoản mới nhất.)';
      const msg = `❌ Email "${rawEmail}" không tồn tại trong hệ thống! Vui lòng kiểm tra lại chính tả hoặc liên hệ Admin.${serverNote}`;
      setLoginError(msg);
      toast('Email không tồn tại trong hệ thống!', true);
      return false;
    }

    const staffTarget = candidates.find(x => x.role === 'staff') || null;
    if (!staffTarget) {
      const msg = '🔒 Tính năng tự đặt lại mật khẩu mặc định chỉ áp dụng cho tài khoản Staff. Với tài khoản Admin/Manager/Leader, vui lòng liên hệ Admin.';
      setLoginError(msg);
      toast('Chỉ tài khoản Staff mới được tự đặt lại mật khẩu tại màn hình đăng nhập!', true);
      return false;
    }

    if (!confirm(`Xác nhận đặt lại mật khẩu cho tài khoản Staff "${staffTarget.name}" (${staffTarget.email}) về mật khẩu mặc định "password123"?`)) {
      return false;
    }

    loginInFlight = true;
    setLoginBusy(true);
    try {
      const liveUser = S.users.find(x => x.id === staffTarget.id) || staffTarget;
      liveUser.password = 'password123';
      liveUser.pwdChanged = false;
      liveUser._updatedAt = nextTs();
      S.updatedAt = nextTs();
      setDirty(true);
      try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
      await pushServer();
    } finally {
      loginInFlight = false;
      setLoginBusy(false);
    }

    const pwdInp = $('#login-password');
    if (pwdInp) {
      pwdInp.value = '';
      pwdInp.focus();
    }
    const okMsg = `✅ Đã đặt lại mật khẩu cho ${staffTarget.name} (${staffTarget.email}) về mặc định: password123. Vui lòng đăng nhập lại!`;
    setLoginError(okMsg, true);
    toast(`Đã đặt lại mật khẩu của ${staffTarget.name} về "password123"`);
    return true;
  }

  let loginInFlight = false;
  async function handleLogin(email, password) {
    if (loginInFlight) return false;
    setLoginError('');
    const cleanEmail = String(email || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
    const cleanPwd = cleanPwdStr(password);

    if (!cleanEmail || !cleanPwd) {
      const msg = '⚠️ Vui lòng nhập đầy đủ Email công việc và Mật khẩu!';
      setLoginError(msg);
      toast(msg, true);
      return false;
    }

    loginInFlight = true;
    setLoginBusy(true);
    let serverOk = false;
    try {
      // Luôn lấy danh sách tài khoản mới nhất từ Server trước khi xác thực
      serverOk = await syncFromServer({ force: true });
    } finally {
      loginInFlight = false;
      setLoginBusy(false);
    }

    const candidates = findUsersByEmailInput(cleanEmail);
    const u = candidates.find(x => cleanPwdStr(x.password) === cleanPwd) || null;
    const serverNote = serverOk ? '' : ` (Không kết nối được dữ liệu trên Server: ${SYNC.lastError || 'lỗi không xác định'}. Tài khoản do Admin tạo trên máy khác sẽ chưa có ở trình duyệt này.)`;

    if (!candidates.length) {
      const msg = `❌ Email "${String(email || '').trim()}" không tồn tại trong hệ thống! Hãy kiểm tra lại chính tả hoặc liên hệ Admin.${serverNote}`;
      setLoginError(msg);
      toast('Email không tồn tại trong hệ thống!', true);
      return false;
    }
    if (!u) {
      const msg = `❌ Mật khẩu không chính xác! Vui lòng kiểm tra lại (phân biệt chữ hoa/thường).${serverNote}`;
      setLoginError(msg);
      toast('Mật khẩu không chính xác! Vui lòng thử lại.', true);
      return false;
    }

    const emailInp = $('#login-email');
    const pwdInp = $('#login-password');
    if (emailInp) emailInp.value = '';
    if (pwdInp) {
      pwdInp.value = '';
      pwdInp.type = 'password';
    }
    setLoginError('');

    try { localStorage.removeItem(ADMIN_ORIGIN_KEY); } catch (_) {}
    setPreviewUid(null);
    setSavedAuthSession(u);
    isLoggedIn = true;
    SYNC.warned = false;
    document.body.classList.remove('auth-locked');
    S.currentUserId = u.id;
    UI.selDept = u.deptId || null;
    UI.selEmp = u.empId || null;
    save(false); // Đăng nhập chỉ lưu phiên cục bộ, không ghi đè dữ liệu chung trên Server
    if (isDirty()) pushServer(); // Nếu máy có thay đổi cục bộ chưa kịp đồng bộ trước đó thì đẩy lên ngay
    hideLoginOverlay();
    render(true);
    if (!serverOk && isAdm()) {
      toast(`⚠️ Không kết nối được Server: ${SYNC.lastError}. Các thay đổi chỉ lưu trên trình duyệt này!`, true);
    }
    toast(`✅ Đăng nhập thành công! Xin chào ${u.name}`);
    return true;
  }

  /* ---------- Switch User Modal (Chỉ dành cho Admin) ---------- */
  function switchUserModal() {
    if (!isAdm()) {
      return accountModal();
    }
    const curId = curUser().id;
    const items = S.users.map(u => {
      const r = roleOf(u);
      const d = deptById(u.deptId);
      const isCur = u.id === curId;
      const c = d?.color || '#0068b7';
      const av = avatar(userInitials(u), c, 40);
      return `<div class="user-select-item ${isCur ? 'current' : ''}" data-action="switch-user" data-uid="${u.id}">
        ${av}
        <div class="user-select-info">
          <div class="user-select-title-row">
            <span class="user-select-name">${esc(u.name)}</span>
            <span class="role-pill ${r.id}">${r.badge}</span>
          </div>
          <div class="user-select-sub">${esc(u.email)} · ${d ? esc(d.name) : 'Toàn Khối IID'} (${esc(u.title || '')})</div>
        </div>
        ${isCur ? '<span class="tag good">Đang dùng</span>' : '<button type="button" class="btn sm ghost">Mở Tab mới ↗</button>'}
      </div>`;
    }).join('');

    openModal('👥 Xem góc nhìn tài khoản khác (Mở Tab mới)', `
      <div class="field full"><span class="help">Chọn tài khoản để mở góc nhìn kiểm thử trong <b>Tab trình duyệt mới</b>. Phiên đăng nhập Admin tại Tab hiện tại vẫn được giữ nguyên 100%.</span></div>
      <div class="user-select-list">${items}</div>
    `, null, null, { viewOnly: true });
  }

  function buildManagedDeptsFieldHtml(selectedIds = [], primaryDeptId = '') {
    const selSet = new Set(selectedIds);
    if (primaryDeptId) selSet.add(primaryDeptId);
    return `
      <div class="field full" id="managed-depts-field-wrap">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:6px">
          <label style="margin:0">🏢 Các Bộ phận / Team con được phân quyền quản lý (Cho phép chọn nhiều Team)</label>
          <div class="row" style="gap:6px">
            <button type="button" class="btn-xs ghost" id="btn-check-all-depts">Chọn tất cả</button>
            <button type="button" class="btn-xs ghost" id="btn-uncheck-extra-depts">Chỉ giữ Team chính</button>
          </div>
        </div>
        <div class="dept-multi-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px;margin-top:8px;padding:10px;background:#f8fafc;border:1px solid var(--line);border-radius:10px">
          ${S.depts.map(d => {
            const checked = selSet.has(d.id);
            return `<label style="display:flex;align-items:center;gap:8px;padding:6px 10px;background:#fff;border:1px solid ${checked ? 'var(--primary)' : 'var(--line)'};border-radius:8px;cursor:pointer;font-size:12.5px;font-weight:600;user-select:none">
              <input type="checkbox" name="managedDeptIds" value="${esc(d.id)}" class="managed-dept-cb" ${checked ? 'checked' : ''} style="width:15px;height:15px;accent-color:var(--primary)" />
              <span style="width:8px;height:8px;border-radius:50%;background:${d.color || 'var(--primary)'};flex-shrink:0"></span>
              <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(d.name)}">${esc(d.name)}</span>
            </label>`;
          }).join('')}
        </div>
        <span class="help">💡 Nếu là <b>Manager</b> hoặc <b>Leader</b> quản lý nhiều Team con, hãy tick chọn tất cả các Team mà nhân sự này phụ trách.</span>
      </div>`;
  }

  function wireManagedDeptsEvents(f) {
    if (!f || f.dataset.wiredManagedDepts === '1') return;
    f.dataset.wiredManagedDepts = '1';
    const deptSel = f.querySelector('select[name="deptId"]');
    const cbs = () => [...f.querySelectorAll('input.managed-dept-cb')];
    let lastPrimary = deptSel?.value || '';
    const syncBorder = () => {
      cbs().forEach(cb => {
        const lbl = cb.closest('label');
        if (lbl) lbl.style.borderColor = cb.checked ? 'var(--primary)' : 'var(--line)';
      });
    };
    deptSel?.addEventListener('change', () => {
      const val = deptSel.value;
      const checkedNow = cbs().filter(cb => cb.checked);
      // Nếu trước đó chỉ chọn đúng 1 bộ phận chính thì khi đổi Bộ phận trực thuộc chính sẽ tự động bỏ bộ phận cũ và chuyển sang bộ phận mới
      if (checkedNow.length === 1 && checkedNow[0].value === lastPrimary && val !== lastPrimary) {
        checkedNow[0].checked = false;
      }
      if (val) {
        const match = cbs().find(cb => cb.value === val);
        if (match) match.checked = true;
      }
      lastPrimary = val;
      syncBorder();
    });
    cbs().forEach(cb => cb.addEventListener('change', () => {
      const checkedNow = cbs().filter(x => x.checked);
      if (!cb.checked && deptSel && deptSel.value === cb.value) {
        const firstChecked = checkedNow[0]?.value || '';
        deptSel.value = firstChecked;
        lastPrimary = firstChecked;
      } else if (cb.checked && deptSel && (!deptSel.value || checkedNow.length === 1)) {
        deptSel.value = cb.value;
        lastPrimary = cb.value;
      }
      syncBorder();
    }));
    f.querySelector('#btn-check-all-depts')?.addEventListener('click', () => {
      cbs().forEach(cb => { cb.checked = true; });
      if (deptSel && !deptSel.value && cbs()[0]) {
        deptSel.value = cbs()[0].value;
        lastPrimary = deptSel.value;
      }
      syncBorder();
    });
    f.querySelector('#btn-uncheck-extra-depts')?.addEventListener('click', () => {
      const primary = deptSel?.value || cbs().find(x => x.checked)?.value || '';
      if (deptSel && primary) {
        deptSel.value = primary;
        lastPrimary = primary;
      }
      cbs().forEach(cb => { cb.checked = Boolean(primary && cb.value === primary); });
      syncBorder();
    });
  }

  function resolveManagedDeptsFromForm(fd, f, isRoleAdmin = false) {
    if (isRoleAdmin) return { primaryDept: null, managedDeptIds: [] };
    const hasCbs = f && f.querySelectorAll('input.managed-dept-cb').length > 0;
    let primaryDept = fd.get('deptId') || null;
    if (hasCbs) {
      const checkedDepts = fd.getAll('managedDeptIds').filter(Boolean);
      if (checkedDepts.length > 0) {
        if (!primaryDept || !checkedDepts.includes(primaryDept)) {
          primaryDept = checkedDepts[0];
        }
        const ordered = [primaryDept, ...checkedDepts.filter(id => id !== primaryDept)];
        return { primaryDept, managedDeptIds: [...new Set(ordered)] };
      } else {
        // Nếu người dùng đã bỏ tick hết checkbox nhưng vẫn chọn Bộ phận chính ở dropdown thì lấy theo Bộ phận chính
        return {
          primaryDept,
          managedDeptIds: primaryDept ? [primaryDept] : []
        };
      }
    }
    return {
      primaryDept,
      managedDeptIds: primaryDept ? [primaryDept] : []
    };
  }

  function assignTeamsModal(uidToEdit) {
    if (!isAdm()) return;
    const u = S.users.find(x => x.id === uidToEdit);
    if (!u) return;
    const curManaged = userDeptIds(u);
    openModal(`🏢 Phân quyền quản lý nhiều Team – ${u.name}`, `
      <div class="field full">
        <div class="small muted">Tài khoản: <b>${esc(u.name)}</b> (${esc(u.email)}) · Vai trò hiện tại: <span class="role-pill ${roleOf(u).id}">${roleOf(u).badge}</span></div>
      </div>
      ${field('Vai trò phân quyền *', `<select name="role">
        ${Object.values(ROLES).map(r => opt(r.id, `${r.badge} (${r.title})`, u.role === r.id)).join('')}
      </select>`)}
      ${field('Bộ phận / Team trực thuộc chính', `<select name="deptId">
        <option value="">— Chọn Bộ phận chính —</option>
        ${S.depts.map(d => opt(d.id, d.name, d.id === u.deptId)).join('')}
      </select>`)}
      ${buildManagedDeptsFieldHtml(curManaged, u.deptId)}
    `, (fd, f) => {
      const target = S.users.find(x => x.id === uidToEdit);
      if (!target) return false;
      const role = fd.get('role') || target.role;
      const { primaryDept, managedDeptIds } = resolveManagedDeptsFromForm(fd, f, role === 'admin');

      target.role = role;
      target.deptId = primaryDept;
      target.managedDeptIds = managedDeptIds;
      target._updatedAt = nextTs();
      linkUserToEmp(target);
      computeRollups();
      save(); render();
      const names = managedDeptIds.map(id => deptById(id)?.name).filter(Boolean).join(', ') || 'Chưa gán';
      toast(`✅ Đã lưu phân quyền cho "${target.name}": Quản lý ${managedDeptIds.length} Team (${names})!`);
    }, f => wireManagedDeptsEvents(f));
  }

  function userModal(uidToEdit) {
    if (!isAdm()) return;
    const old = uidToEdit ? S.users.find(x => x.id === uidToEdit) : null;
    const u = old || { name: '', email: '', password: 'password123', role: 'staff', title: '', deptId: S.depts[0]?.id, managedDeptIds: S.depts[0]?.id ? [S.depts[0].id] : [] };
    const curManaged = old ? userDeptIds(old) : (u.managedDeptIds || []);

    const pwdChanged = old ? isUserPasswordChanged(old) : false;
    const pwdFieldHtml = old
      ? field(
          'Mật khẩu (để trống nếu giữ nguyên)',
          `<input type="password" name="password" value="" placeholder="${pwdChanged ? '•••••••• (Đã đổi mật khẩu – nhập mới nếu muốn đặt lại)' : '•••••••• (Đang dùng mặc định password123 – nhập mới nếu muốn đổi)'}" autocomplete="new-password">`,
          true,
          'Mật khẩu của nhân sự được che bảo mật khi có thay đổi. Để trống nếu không muốn đổi mật khẩu.'
        )
      : field(
          'Mật khẩu khởi tạo *',
          `<input type="text" name="password" required value="password123" placeholder="Mật khẩu khởi tạo">`,
          true,
          'Người dùng có thể tự đổi mật khẩu sau khi đăng nhập (mật khẩu sau khi đổi sẽ được che bảo mật)'
        );

    openModal(old ? '✎ Sửa thông tin tài khoản' : '＋ Cấp tài khoản mới', `
      ${field('Họ và tên *', `<input type="text" name="name" required value="${esc(u.name)}" placeholder="VD: Nguyễn Văn A">`, true)}
      ${field('Email công việc *', `<input type="email" name="email" required value="${esc(u.email)}" placeholder="VD: an.nv@gmo.vn">`, true)}
      ${pwdFieldHtml}
      ${field('Vai trò phân quyền *', `<select name="role">
        ${Object.values(ROLES).map(r => opt(r.id, `${r.badge} (${r.title})`, u.role === r.id)).join('')}
      </select>`)}
      ${field('Chức danh công việc', `<input type="text" name="title" value="${esc(u.title)}" placeholder="VD: Chuyên viên kinh doanh">`)}
      ${field('Bộ phận trực thuộc chính', `<select name="deptId">
        <option value="">— Toàn Khối (Khối IID) —</option>
        ${S.depts.map(d => opt(d.id, d.name, d.id === u.deptId)).join('')}
      </select>`, true)}
      ${buildManagedDeptsFieldHtml(curManaged, u.deptId)}
    `, (fd, f) => {
      const v = Object.fromEntries(fd);
      const name = String(v.name || '').trim();
      const email = String(v.email || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
      const rawPwdInput = cleanPwdStr(v.password);
      if (!name || !email || (!old && !rawPwdInput)) {
        toast('Vui lòng điền đầy đủ Họ tên, Email và Mật khẩu!', true);
        return false;
      }
      if (!email.includes('@')) {
        toast('Email không hợp lệ!', true);
        return false;
      }
      // Luôn lấy lại bản ghi theo id từ dữ liệu hiện hành (tránh sửa nhầm bản ghi cũ nếu dữ liệu vừa được đồng bộ)
      const target = old ? S.users.find(x => x.id === uidToEdit) : null;
      if (old && !target) {
        toast('Tài khoản không còn tồn tại (có thể đã bị xóa ở máy khác). Vui lòng tải lại trang.', true);
        return false;
      }
      const dup = S.users.find(x => String(x.email || '').toLowerCase() === email && x.id !== target?.id);
      if (dup) {
        toast(`Email ${email} đã được dùng cho tài khoản "${dup.name}"!`, true);
        return false;
      }
      const { primaryDept, managedDeptIds } = resolveManagedDeptsFromForm(fd, f, v.role === 'admin');
      const finalPassword = target ? (rawPwdInput || target.password || 'password123') : (rawPwdInput || 'password123');
      const finalPwdChanged = target
        ? (rawPwdInput ? (rawPwdInput !== 'password123') : Boolean(target.pwdChanged || isUserPasswordChanged(target)))
        : (finalPassword !== 'password123');

      const patch = { name, email, password: finalPassword, pwdChanged: finalPwdChanged, role: v.role, title: String(v.title || '').trim(), deptId: primaryDept, managedDeptIds, _updatedAt: nextTs() };
      let acc;
      if (target) {
        Object.assign(target, patch);
        acc = target;
      } else {
        acc = Object.assign({ id: uid('u'), empId: null }, patch);
        S.users.push(acc);
      }
      // Đồng bộ hồ sơ nhân sự (bộ phận, danh sách team quản lý, vai trò, chức danh) để KPI cá nhân & phân quyền ghi nhận ngay
      linkUserToEmp(acc);
      if (acc.id === curUser().id) {
        UI.selDept = acc.deptId || null;
        if (acc.empId) UI.selEmp = acc.empId;
      }
      computeRollups();
      save(); render();
      const deptNames = managedDeptIds.length
        ? managedDeptIds.map(id => deptById(id)?.name).filter(Boolean).join(', ')
        : (acc.deptId ? (deptById(acc.deptId)?.name || '') : 'Toàn Khối IID');
      toast(target
        ? `✅ Đã cập nhật tài khoản "${acc.name}" (Đơn vị: ${deptNames})!`
        : '✅ Đã cấp tài khoản & khởi tạo hồ sơ KPI cá nhân!');
    }, f => wireManagedDeptsEvents(f));
  }

  /* ---------- Liên kết Tài khoản ↔ Hồ sơ nhân sự ----------
     Trả về true nếu nhân sự được chuyển sang bộ phận khác. */
  function linkUserToEmp(u) {
    if (!u) return false;
    let e = u.empId ? empById(u.empId) : null;
    if (!e) {
      e = S.emps.find(x => !S.users.some(o => o !== u && o.empId === x.id) && String(x.name || '').toLowerCase() === String(u.name || '').toLowerCase()) || null;
    }
    const hasExplicitManaged = Array.isArray(u.managedDeptIds);
    const mSet = new Set(hasExplicitManaged ? u.managedDeptIds.filter(Boolean) : (u.deptId ? [u.deptId] : []));
    if (!hasExplicitManaged && u.deptId) mSet.add(u.deptId);
    const managedList = [...mSet].filter(id => S.depts.some(d => d.id === id));
    u.managedDeptIds = managedList;
    if (u.deptId && !managedList.includes(u.deptId)) {
      u.deptId = managedList[0] || null;
    } else if (!u.deptId && managedList.length && u.role !== 'admin') {
      u.deptId = managedList[0];
    }

    // Nếu là tài khoản Admin toàn khối (không gán bộ phận riêng) và chưa có hồ sơ nhân sự thì không tự sinh hồ sơ nhân sự rỗng
    if (!e && u.role === 'admin' && !u.deptId) return false;
    if (!e) {
      e = { id: uid('e'), name: u.name, title: u.title, role: u.role, deptId: u.deptId || null, managedDeptIds: [...managedList], iidLinks: [], deptLinks: [], kpis: [] };
      S.emps.push(e);
    }
    u.empId = e.id;
    let moved = false;
    const nextDeptId = u.deptId || null;
    if (e.deptId !== nextDeptId) {
      const allowedKpiIds = new Set();
      managedList.forEach(did => {
        (deptById(did)?.kpis || []).forEach(k => allowedKpiIds.add(k.id));
      });
      e.deptLinks = (e.deptLinks || []).filter(l => allowedKpiIds.has(l.kpiId));
      (e.kpis || []).forEach(k => { if (k.linkTo && !allowedKpiIds.has(k.linkTo)) k.linkTo = null; });
      e.deptId = nextDeptId;
      moved = true;
    }
    e.managedDeptIds = [...managedList];
    e.name = u.name;
    e.title = u.title;
    e.role = u.role;
    e._updatedAt = nextTs();

    // Cập nhật thông tin Manager / Leader phụ trách trên các Bộ phận (thêm vào team mới và gỡ khỏi team đã bỏ chọn)
    const isDeptHead = u.role === 'manager' || u.role === 'leader';
    S.depts.forEach(d => {
      if (managedList.includes(d.id) && isDeptHead) {
        if (!d.leader || d.managerId === u.id || d.id === u.deptId) {
          d.leader = u.name;
          d.managerId = u.id;
          d._updatedAt = nextTs();
        }
      } else if (d.managerId === u.id || (d.leader && u.name && d.leader.trim().toLowerCase() === u.name.trim().toLowerCase())) {
        // Tìm xem có Leader hoặc Manager nào khác đang phụ trách bộ phận này không
        const otherHead =
          S.users.find(o => o.id !== u.id && o.role === 'leader' && Array.isArray(o.managedDeptIds) && o.managedDeptIds.includes(d.id)) ||
          S.users.find(o => o.id !== u.id && o.role === 'manager' && Array.isArray(o.managedDeptIds) && o.managedDeptIds.includes(d.id));
        d.managerId = otherHead ? otherHead.id : null;
        d.leader = otherHead ? otherHead.name : '';
        d._updatedAt = nextTs();
      }
    });
    return moved;
  }

  // Chiều ngược lại: sửa hồ sơ nhân sự → cập nhật tài khoản đăng nhập liên kết
  function syncUsersFromEmp(e) {
    if (!e) return;
    const hasExplicitManaged = Array.isArray(e.managedDeptIds);
    const mSet = new Set(hasExplicitManaged ? e.managedDeptIds.filter(Boolean) : (e.deptId ? [e.deptId] : []));
    const managedList = [...mSet].filter(id => S.depts.some(d => d.id === id));
    e.managedDeptIds = managedList;
    if (e.deptId && !managedList.includes(e.deptId)) {
      e.deptId = managedList[0] || null;
    }

    S.users.filter(u => u.empId === e.id || String(u.name || '').trim().toLowerCase() === String(e.name || '').trim().toLowerCase()).forEach(u => {
      u.empId = e.id;
      u.deptId = e.deptId || null;
      u.managedDeptIds = [...managedList];
      u.name = e.name;
      u.title = e.title;
      if (u.role !== 'admin') u.role = e.role || u.role;
      u._updatedAt = nextTs();
      linkUserToEmp(u);
    });
  }

  /* ---------- Tải file mẫu danh sách nhân sự (CSV) ---------- */
  function downloadUserTemplate() {
    const header = 'Họ và tên,Email công việc,Chức danh,Phòng ban,Vai trò,Mật khẩu khởi tạo\r\n';
    const sampleRows = [
      'Nguyễn Văn An,an.nv@gmo.vn,Chuyên viên Sales,Kinh doanh (Sales),staff,password123',
      'Trần Thị Bích,bich.tt@gmo.vn,Customer Success Lead,Customer Success & Hỗ trợ,leader,password123',
      'Lê Hoàng Cường,cuong.lh@gmo.vn,Chuyên viên Marketing,Marketing & Tăng trưởng,staff,password123',
      'Phạm Đình Dũng,dung.pd@gmo.vn,Kỹ sư Hệ thống Cloud,Vận hành & Kỹ thuật Hệ thống,staff,password123',
      'Hoàng Mai Hương,huong.hm@gmo.vn,Phó phòng Kinh doanh,Kinh doanh (Sales),manager,password123'
    ].join('\r\n');
    const notes = '\r\n# Hướng dẫn:\r\n# - Phòng ban có thể điền tên phòng hoặc mã: Kinh doanh (Sales), Customer Success & Hỗ trợ, Marketing & Tăng trưởng, Vận hành & Kỹ thuật Hệ thống\r\n# - Vai trò chấp nhận: admin, manager, leader, staff\r\n# - Mật khẩu để trống sẽ tự động lấy mặc định là: password123\r\n';

    const blob = new Blob(['\uFEFF' + header + sampleRows + notes], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Mau_Danh_Sach_Nhan_Su_Tenten_KPI.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('✅ Đã tải file mẫu CSV danh sách nhân sự');
  }

  /* ---------- Modal Import danh sách nhân sự & Cấp tài khoản ---------- */
  function importUsersModal() {
    if (!isAdm()) return;

    let parsedList = [];

    function updatePreviewTable(container) {
      const pCount = container.querySelector('#import-preview-count');
      const pTbody = container.querySelector('#import-preview-tbody');
      const btnSave = $('#modal-save');

      if (!parsedList.length) {
        if (pCount) pCount.textContent = 'Chưa có dữ liệu hợp lệ';
        if (pTbody) pTbody.innerHTML = '<tr><td colspan="6" class="muted small center" style="padding:18px">Dán nội dung bảng tính hoặc chọn tệp CSV để xem trước danh sách...</td></tr>';
        if (btnSave) btnSave.disabled = true;
        return;
      }

      const okN = parsedList.filter(x => x.status === 'ok').length;
      const upN = parsedList.filter(x => x.status === 'update').length;
      const errN = parsedList.filter(x => x.status === 'err').length;

      if (pCount) pCount.innerHTML = `Đã nhận diện <b>${parsedList.length}</b> dòng (${okN} tạo mới, ${upN} cập nhật, ${errN} lỗi)`;

      if (pTbody) {
        pTbody.innerHTML = parsedList.map(item => {
          let badge = '<span class="import-badge-ok">＋ Tạo mới</span>';
          if (item.status === 'update') badge = '<span class="import-badge-warn">✎ Cập nhật</span>';
          if (item.status === 'err') badge = `<span class="import-badge-err">⚠️ ${esc(item.errMsg)}</span>`;
          const dObj = deptById(item.deptId);
          const rObj = ROLES[item.role] || ROLES.staff;

          return `<tr>
            <td><b>${esc(item.name || '—')}</b></td>
            <td><code>${esc(item.email || '—')}</code></td>
            <td>${esc(item.title || '—')}</td>
            <td>${dObj ? `<span class="tag dept">${esc(dObj.name)}</span>` : (item.deptId ? esc(item.deptId) : '<span class="muted small">Toàn Khối</span>')}</td>
            <td><span class="role-pill ${rObj.id}">${rObj.badge}</span></td>
            <td><code>${esc(item.password || 'password123')}</code></td>
            <td>${badge}</td>
          </tr>`;
        }).join('');
      }
      if (btnSave) btnSave.disabled = !parsedList.some(x => x.status !== 'err');
    }

    function isKnownRoleToken(val) {
      const s = String(val || '').trim().toLowerCase();
      if (!s) return false;
      return ['admin', 'manager', 'mgr', 'leader', 'lead', 'staff', 'nhân viên', 'nhan vien', 'chuyên viên', 'chuyen vien', 'trưởng phòng', 'truong phong', 'trưởng bộ phận', 'trưởng nhóm', 'truong nhom', 'giám đốc', 'giam doc'].some(k => s === k || s.includes(k));
    }

    function parseInputText(text) {
      if (!text || !text.trim()) { parsedList = []; return; }
      text = text.replace(/^\uFEFF/, '').trim();

      if (text.startsWith('[') && text.endsWith(']')) {
        try {
          const arr = JSON.parse(text);
          if (Array.isArray(arr)) {
            parsedList = arr.map(mapUserRow);
            return;
          }
        } catch (_) {}
      }

      const lines = text.split(/\r?\n/).map(l => l.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()).filter(l => l && !l.startsWith('#'));
      if (!lines.length) { parsedList = []; return; }

      const first = lines[0];
      let sep = ',';
      if (first.includes('\t')) sep = '\t';
      else if (first.includes(';') && (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length) sep = ';';

      const parseLine = line => {
        if (sep === '\t') return line.split('\t').map(c => c.trim().replace(/^["']|["']$/g, ''));
        const arr = []; let cur = '', inQ = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"' || ch === "'") inQ = !inQ;
          else if (ch === sep && !inQ) { arr.push(cur.trim().replace(/^["']|["']$/g, '')); cur = ''; }
          else cur += ch;
        }
        arr.push(cur.trim().replace(/^["']|["']$/g, ''));
        return arr;
      };

      const rows = lines.map(parseLine);
      const headerRow = rows[0].map(c => (c || '').toLowerCase());
      const isHeader = headerRow.some(h => h.includes('tên') || h.includes('name') || h.includes('email') || h.includes('mail') || h.includes('mật khẩu') || h.includes('password'));
      const dataRows = isHeader ? rows.slice(1) : rows;

      // Tự động nhận diện vị trí cột theo tiêu đề (nếu có)
      let colMap = null;
      if (isHeader) {
        const findCol = (...keys) => headerRow.findIndex(h => keys.some(k => h.includes(k)));
        const cName = findCol('họ và tên', 'họ tên', 'tên', 'name', 'nhân sự', 'nhân viên');
        const cEmail = findCol('email', 'mail', 'tài khoản');
        const cTitle = findCol('chức danh', 'chức vụ', 'vị trí', 'title', 'position');
        const cDept = findCol('phòng ban', 'bộ phận', 'phòng', 'đơn vị', 'dept', 'department');
        const cRole = findCol('vai trò', 'phân quyền', 'quyền', 'role');
        const cPwd = findCol('mật khẩu', 'mat khau', 'password', 'pass', 'mk');
        if (cName >= 0 || cEmail >= 0) {
          colMap = { cName, cEmail, cTitle, cDept, cRole, cPwd };
        }
      }

      parsedList = dataRows.map(rawRow => {
        if (!rawRow || !rawRow.some(c => c && c.trim())) return null;
        let r = rawRow.slice();

        if (colMap && colMap.cEmail >= 0) {
          return mapUserRow({
            name: colMap.cName >= 0 ? r[colMap.cName] : r[0],
            email: r[colMap.cEmail],
            title: colMap.cTitle >= 0 ? r[colMap.cTitle] : '',
            dept: colMap.cDept >= 0 ? r[colMap.cDept] : '',
            role: colMap.cRole >= 0 ? r[colMap.cRole] : 'staff',
            password: colMap.cPwd >= 0 ? r[colMap.cPwd] : 'password123'
          });
        }

        // Nếu cột đầu tiên là số thứ tự (STT: 1, 2, 3...) và cột thứ 3 chứa '@' thì tự động bỏ cột STT
        if (/^\d+$/.test(r[0] || '') && (r[2] || '').includes('@')) {
          r = r.slice(1);
        }

        let roleVal = r[4] || 'staff';
        let pwdVal = r[5] || '';
        // Nếu người dùng chỉ nhập 5 cột (cột thứ 5 không phải là Vai trò mà là Mật khẩu)
        if (!pwdVal && r[4] && !isKnownRoleToken(r[4])) {
          pwdVal = r[4];
          roleVal = 'staff';
        }

        return mapUserRow({
          name: r[0] || '',
          email: r[1] || '',
          title: r[2] || '',
          dept: r[3] || '',
          role: roleVal,
          password: pwdVal || 'password123'
        });
      }).filter(r => r && (r.name || r.email));
    }

    function mapUserRow(r) {
      const name = String(r.name || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
      const email = String(r.email || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
      const title = String(r.title || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
      const deptRaw = String(r.dept || r.department || r.deptId || '').trim();
      const roleRaw = String(r.role || 'staff').trim().toLowerCase();
      const password = String(r.password || 'password123').replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim() || 'password123';

      let deptId = null;
      if (deptRaw) {
        const dLow = deptRaw.toLowerCase();
        const found = S.depts.find(d => d.id.toLowerCase() === dLow || d.name.toLowerCase() === dLow);
        if (found) deptId = found.id;
        else if (dLow.includes('sale') || dLow.includes('kinh doanh')) deptId = 'd_sales';
        else if (dLow.includes('cs') || dLow.includes('customer') || dLow.includes('hỗ trợ') || dLow.includes('support')) deptId = 'd_cs';
        else if (dLow.includes('mkt') || dLow.includes('marketing') || dLow.includes('tăng trưởng')) deptId = 'd_mkt';
        else if (dLow.includes('ops') || dLow.includes('vận hành') || dLow.includes('kỹ thuật')) deptId = 'd_ops';
        else deptId = S.depts[0]?.id || null;
      } else {
        deptId = S.depts[0]?.id || null;
      }

      let role = 'staff';
      if (roleRaw.includes('admin') || roleRaw.includes('giám đốc')) role = 'admin';
      else if (roleRaw.includes('mgr') || roleRaw.includes('manager') || roleRaw.includes('trưởng')) role = 'manager';
      else if (roleRaw.includes('lead') || roleRaw.includes('trưởng nhóm')) role = 'leader';

      let status = 'ok', errMsg = '';
      if (!email || !email.includes('@')) {
        status = 'err'; errMsg = 'Email không hợp lệ';
      } else if (!name) {
        status = 'err'; errMsg = 'Thiếu họ tên';
      } else {
        const exists = S.users.some(u => u.email.toLowerCase() === email);
        if (exists) status = 'update';
      }

      return { name, email, title, deptId, role, password, status, errMsg };
    }

    const defaultSample = [
      'Nguyễn Văn An\tan.nv@gmo.vn\tChuyên viên Sales\tKinh doanh (Sales)\tstaff\tpassword123',
      'Trần Thị Bích\tbich.tt@gmo.vn\tCustomer Success Lead\tCustomer Success & Hỗ trợ\tleader\tpassword123',
      'Lê Hoàng Cường\tcuong.lh@gmo.vn\tChuyên viên Marketing\tMarketing & Tăng trưởng\tstaff\tpassword123',
      'Phạm Đình Dũng\tdung.pd@gmo.vn\tKỹ sư Hệ thống Cloud\tVận hành & Kỹ thuật Hệ thống\tstaff\tpassword123'
    ].join('\n');

    openModal('📥 Import danh sách nhân sự & Cấp tài khoản', `
      <div class="field full">
        <div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <span class="help">Tạo nhanh hàng loạt nhân sự và cấp tài khoản đăng nhập theo định dạng bảng tính.</span>
          <button type="button" class="btn sm ghost" data-action="download-user-template">📋 Tải file mẫu CSV</button>
        </div>
      </div>

      <div class="field full">
        <label>Cách 1: Chọn tệp tải lên (.CSV, .TXT, .JSON)</label>
        <input type="file" id="import-users-file-input" accept=".csv,.txt,.tsv,.json" style="padding:6px;font-size:12.5px" />
      </div>

      <div class="field full">
        <label for="import-users-textarea">Cách 2: Hoặc copy & paste trực tiếp từ bảng tính Excel / Google Sheets</label>
        <textarea id="import-users-textarea" rows="5" style="font-family:monospace;font-size:12px;white-space:pre" placeholder="Họ và tên&#9;Email&#9;Chức danh&#9;Phòng ban&#9;Vai trò&#9;Mật khẩu">${esc(defaultSample)}</textarea>
        <span class="help">Thứ tự cột: <code>Họ và tên</code> · <code>Email công việc</code> · <code>Chức danh</code> · <code>Phòng ban</code> · <code>Vai trò</code> (staff/leader/manager/admin) · <code>Mật khẩu</code> (mặc định: password123)</span>
      </div>

      <div class="field full">
        <label id="import-preview-count">Xem trước danh sách</label>
        <div class="import-preview-wrap" id="import-preview-wrap">
          <table class="import-preview-table">
            <thead>
              <tr>
                <th>Họ và tên</th>
                <th>Email</th>
                <th>Chức danh</th>
                <th>Phòng ban</th>
                <th>Vai trò</th>
                <th>Mật khẩu</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody id="import-preview-tbody"></tbody>
          </table>
        </div>
      </div>
    `, () => {
      const validItems = parsedList.filter(x => x.status !== 'err');
      if (!validItems.length) {
        toast('Không có nhân sự hợp lệ nào để import!', true);
        return false;
      }

      let createdN = 0, updatedN = 0;
      validItems.forEach(item => {
        let u = S.users.find(x => String(x.email || '').toLowerCase() === item.email.toLowerCase());
        if (u) {
          u.name = item.name;
          u.title = item.title || u.title;
          if (u.role !== 'admin' || item.role === 'admin') u.role = item.role;
          if (item.deptId) u.deptId = item.deptId;
          if (item.password) u.password = item.password;
          u._updatedAt = Date.now();
          updatedN++;
        } else {
          u = {
            id: uid('u'),
            name: item.name,
            email: item.email,
            password: item.password || 'password123',
            role: item.role,
            title: item.title,
            deptId: item.deptId || null,
            empId: null,
            _updatedAt: Date.now()
          };
          S.users.push(u);
          createdN++;
        }
        linkUserToEmp(u);
      });

      computeRollups();
      save();
      render();
      toast(`✅ Đã import thành công: ${createdN} tài khoản mới, cập nhật ${updatedN} tài khoản!`);
      return true;
    }, f => {
      const ta = f.querySelector('#import-users-textarea');
      const fi = f.querySelector('#import-users-file-input');

      if (ta) {
        parseInputText(ta.value);
        updatePreviewTable(f);

        ta.addEventListener('input', () => {
          parseInputText(ta.value);
          updatePreviewTable(f);
        });
      }

      if (fi) {
        fi.addEventListener('change', () => {
          const file = fi.files?.[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = ev => {
            const content = ev.target.result;
            if (ta) ta.value = content;
            parseInputText(content);
            updatePreviewTable(f);
            toast(`Đã đọc tệp: ${file.name}`);
          };
          reader.readAsText(file, 'utf-8');
        });
      }
    }, { saveText: 'Tiến hành Import' });
  }

  /* ---------- Modal Thêm/Sửa KPI (Có Thiết lập KPI theo từng tháng) ---------- */
  function kpiModal(scope, eid, kid) {
    if (!canEditKpi(scope, eid)) {
      toast('Bạn chỉ được phép thiết lập KPI cho bản thân và cấp dưới trực thuộc (không được set KPI cho cấp trên)!', true);
      return;
    }
    const list = container(scope, eid);
    if (!list) return;
    const old = kid ? list.find(k => k.id === kid) : null;
    let ownerDefault = '';
    if (scope === 'dept') ownerDefault = deptById(eid)?.leader || '';
    if (scope === 'emp') ownerDefault = empById(eid)?.name || '';
    const k = old || kpi({ owner: ownerDefault });
    let linkOpts = null, linkLabel = '';
    if (scope === 'dept') { linkOpts = S.iid.map(x => [x.id, x.name]); linkLabel = 'Liên kết lên KPI Tổng IID'; }
    if (scope === 'emp') {
      const emp = empById(eid);
      const eDepts = empDeptIds(emp).map(id => deptById(id)).filter(Boolean);
      if (eDepts.length > 1) {
        linkOpts = eDepts.flatMap(d => (d.kpis || []).map(x => [x.id, `[${d.name}] ${x.name}`]));
        linkLabel = `Liên kết lên KPI Bộ phận (${eDepts.length} Team phụ trách)`;
      } else {
        const d = eDepts[0] || deptById(emp?.deptId);
        linkOpts = (d?.kpis || []).map(x => [x.id, x.name]);
        linkLabel = `Liên kết lên KPI Bộ phận${d ? ' (' + d.name + ')' : ''}`;
      }
    }
    const lvl = { iid: 'KPI Tổng IID', dept: 'KPI bộ phận', emp: 'KPI cá nhân' }[scope];

    const calcRollup = (mode) => {
      if (!kid) return null;
      let linked = [];
      if (scope === 'iid') {
        S.depts.forEach(d => d.kpis.filter(dk => dk.linkTo === kid).forEach(dk => linked.push(dk)));
      } else if (scope === 'dept') {
        S.emps.filter(e => e.deptId === eid).forEach(e => e.kpis.filter(ek => ek.linkTo === kid).forEach(ek => linked.push(ek)));
      }
      if (!linked.length) return null;
      if (mode === 'rollup_sum') return sum(linked.map(x => x.target));
      if (mode === 'rollup_avg') return Math.round(sum(linked.map(x => x.target)) / linked.length * 100) / 100;
      return null;
    };

    const monthInputsHtml = MONTHS.map((mName, idx) => {
      const val = old ? monthTargetOf(k, idx) : '';
      const isPilot = idx === 0;
      return `<div class="monthly-kpi-item ${isPilot ? 'pilot' : ''}">
        <label for="f-mt-${idx}">
          <span>${isPilot ? '🚀 ' + mName + ' (Chạy thử)' : mName}</span>
        </label>
        <input type="number" step="any" min="0" name="mt_${idx}" id="f-mt-${idx}" class="f-mt-inp" data-m="${idx}" value="${val !== '' && val !== null ? val : ''}" placeholder="0" />
      </div>`;
    }).join('');

    openModal(`${old ? '✎ Sửa' : '＋ Thêm'} ${lvl}`, `
      ${field('Tên KPI *', `<input type="text" name="name" required value="${esc(k.name)}" placeholder="VD: Doanh thu ký mới" id="f-kpi-name">`, true)}
      ${field('Mô tả chi tiết', `<input type="text" name="desc" value="${esc(k.desc || '')}" placeholder="Mô tả cách đo lường hoặc phạm vi chỉ tiêu">`, true)}
      ${scope !== 'emp' ? field('Cơ chế thiết lập (Roll-up) *', `<select name="rollupMode" id="f-rollup-mode">
        ${Object.entries(ROLLUP_MODES).map(([v, l]) => opt(v, l, (k.rollupMode || 'manual') === v)).join('')}
      </select>`, true, '<span id="f-rollup-help" class="small">Nếu chọn Roll-up, mục tiêu và số liệu hàng tháng sẽ được tự động tính từ các KPI con liên kết lên.</span>') : `<input type="hidden" name="rollupMode" id="f-rollup-mode" value="manual">`}
      ${field('Đơn vị', `<input type="text" name="unit" value="${esc(k.unit)}" placeholder="tỷ, %, KH, HĐ...">`)}
      ${field('Mục tiêu năm 2027 *', `<input type="number" step="any" name="target" id="f-target" value="${k.target || ''}" placeholder="Nhập MT năm hoặc tính từ các tháng"><div id="f-target-hint" class="small" style="margin-top:4px"></div>`)}
      ${field('Tỷ trọng (%)', `<input type="number" step="any" min="0" max="100" name="weight" value="${k.weight || ''}">`)}
      ${field('Chiều hướng', `<select name="direction">${opt('up', '↑ Càng cao càng tốt', k.direction === 'up')}${opt('down', '↓ Càng thấp càng tốt', k.direction === 'down')}</select>`)}
      ${field('Cách tổng hợp', `<select name="aggregation" id="f-aggregation">${Object.entries(AGGREGATIONS).map(([v, l]) => opt(v, l, k.aggregation === v)).join('')}</select>`, false, 'Cộng dồn: cộng lũy kế các tháng; Trung bình: tính TB các tháng')}
      ${field('Loại KPI', `<select name="type">${opt('outcome', 'Kết quả (Outcome)', k.type === 'outcome')}${opt('activity', 'Hoạt động (Activity)', k.type === 'activity')}</select>`)}
      ${field('Tần suất đo', `<select name="frequency">${FREQUENCIES.map(f => opt(f, f, k.frequency === f)).join('')}</select>`)}
      ${field('Người phụ trách', `<input type="text" name="owner" value="${esc(k.owner)}">`)}
      ${field('Nguồn dữ liệu', `<input type="text" name="source" value="${esc(k.source)}" placeholder="CRM, ERP, Báo cáo...">`, true)}
      ${linkOpts ? field(linkLabel, `<select name="linkTo">${opt('', '— Chưa liên kết —', !k.linkTo)}${linkOpts.map(([v, l]) => opt(v, l, k.linkTo === v)).join('')}</select>`, true, 'KPI cấp dưới đóng góp và tự động Roll-up cho KPI cấp trên') : ''}

      <div class="field full">
        <div class="monthly-kpi-box">
          <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
            <div>
              <b style="color:var(--navy);font-size:13px">📅 Thiết lập KPI theo từng tháng (T12/2026 & T1–T12/2027)</b>
              <div class="small muted">Đặt chỉ tiêu cho từng tháng (bao gồm <b>T12/26 chạy thử</b>). Có thể bấm chia đều từ MT năm hoặc nhập từng tháng rồi cộng lên năm.</div>
            </div>
            <div class="row" style="gap:6px;flex-wrap:wrap">
              <button type="button" class="btn-xs" id="btn-modal-distribute">⚡ Chia đều từ MT năm</button>
              <button type="button" class="btn-xs" id="btn-modal-copy-dec">📋 Áp dụng T12/26 cho cả năm</button>
              <button type="button" class="btn-xs" id="btn-modal-sum-year">∑ Cộng T1–T12 lên MT năm</button>
            </div>
          </div>
          <div class="monthly-kpi-grid">
            ${monthInputsHtml}
          </div>
        </div>
      </div>
    `, fd => {
      const v = Object.fromEntries(fd);
      if (!v.name.trim()) { toast('Vui lòng nhập tên KPI', true); return false; }

      const agg = v.aggregation || 'sum';
      const mtArr = MONTHS.map((_, idx) => {
        const raw = v[`mt_${idx}`];
        return isNum(raw) ? +raw : null;
      });

      let targetVal = +v.target || 0;
      // Nếu người dùng chưa điền MT năm nhưng đã điền các tháng thì tự động tính MT năm
      if (!(targetVal > 0)) {
        const valid2027 = mtArr.slice(1, 13).filter(isNum);
        if (valid2027.length) {
          targetVal = agg === 'sum'
            ? Math.round(sum(valid2027) * 100) / 100
            : Math.round((sum(valid2027) / valid2027.length) * 100) / 100;
        } else if (isNum(mtArr[0]) && mtArr[0] > 0) {
          targetVal = agg === 'sum' ? Math.round(mtArr[0] * 12 * 100) / 100 : mtArr[0];
        }
      }

      let rollupMode = v.rollupMode || 'manual';
      const autoVal = calcRollup(rollupMode);
      if (rollupMode !== 'manual' && autoVal !== null && Math.abs(targetVal - autoVal) > 1e-6) {
        rollupMode = 'manual';
      }
      if (!(targetVal > 0) && rollupMode === 'manual') {
        toast('Vui lòng nhập Mục tiêu năm hoặc Mục tiêu tháng lớn hơn 0', true);
        return false;
      }

      const defMt = agg === 'sum' ? Math.round((targetVal / 12) * 100) / 100 : targetVal;
      const finalMonthlyTargets = mtArr.map(val => isNum(val) ? +val : defMt);

      const patch = {
        name: v.name.trim(), desc: (v.desc || '').trim(), unit: v.unit.trim(),
        target: targetVal, weight: +v.weight || 0,
        rollupMode,
        direction: v.direction, aggregation: agg, type: v.type, frequency: v.frequency,
        owner: v.owner.trim(), source: v.source.trim(), linkTo: linkOpts ? (v.linkTo || null) : null,
        monthlyTargets: finalMonthlyTargets,
        _updatedAt: nextTs()
      };
      // Luôn tra cứu lại danh sách KPI hiện tại từ S (tránh tham chiếu cũ nếu sync nền vừa thay thế S khi modal đang mở)
      const liveList = container(scope, eid);
      if (!liveList) { toast('Không tìm thấy đối tượng KPI để lưu, vui lòng thử lại!', true); return false; }
      const liveOld = kid ? liveList.find(x => x.id === kid) : null;
      if (liveOld) Object.assign(liveOld, patch);
      else liveList.push(Object.assign(k, patch));
      computeRollups();
      save(); render();
      toast(liveOld ? 'Đã cập nhật KPI & chỉ tiêu tháng thành công' : 'Đã thêm KPI mới & thiết lập chỉ tiêu tháng');
    }, f => {
      const modeSel = $('#f-rollup-mode', f);
      const targetInp = $('#f-target', f);
      const aggSel = $('#f-aggregation', f);
      const hint = $('#f-target-hint', f);
      const mtInps = $$('.f-mt-inp', f);

      const updateHint = () => {
        if (!hint) return;
        const mode = modeSel?.value || 'manual';
        const auto = calcRollup(mode);
        if (mode !== 'manual' && auto !== null) {
          hint.innerHTML = `<span style="color:var(--blue)">⚡ Tự động tính từ các KPI cấp dưới: <b>${fmt(auto)}</b>.</span>`;
        } else {
          hint.innerHTML = `<span class="muted">Nhập MT năm rồi bấm "⚡ Chia đều" hoặc nhập trực tiếp vào từng tháng bên dưới.</span>`;
        }
      };

      if (f._kpiModalWired) {
        updateHint();
        return;
      }
      f._kpiModalWired = true;

      const distributeFromAnnual = () => {
        const t = +targetInp?.value || 0;
        if (!(t > 0)) return;
        const agg = aggSel?.value || 'sum';
        const perM = agg === 'sum' ? Math.round((t / 12) * 100) / 100 : t;
        mtInps.forEach(inp => { inp.value = perM; });
      };

      const sumToAnnual = () => {
        const agg = aggSel?.value || 'sum';
        const vals27 = mtInps.slice(1, 13).map(i => i.value).filter(isNum).map(Number);
        if (vals27.length) {
          const total = agg === 'sum'
            ? Math.round(sum(vals27) * 100) / 100
            : Math.round((sum(vals27) / vals27.length) * 100) / 100;
          if (targetInp) targetInp.value = total;
        } else if (isNum(mtInps[0]?.value)) {
          const v0 = +mtInps[0].value;
          if (targetInp) targetInp.value = agg === 'sum' ? Math.round(v0 * 12 * 100) / 100 : v0;
        }
      };

      $('#btn-modal-distribute', f)?.addEventListener('click', () => {
        distributeFromAnnual();
        toast('Đã chia đều MT năm cho cả 13 tháng (T12/26 – T12/27)');
      });

      $('#btn-modal-copy-dec', f)?.addEventListener('click', () => {
        const decVal = mtInps[0]?.value;
        if (!isNum(decVal)) { toast('Vui lòng nhập mục tiêu cho T12/26 trước', true); return; }
        mtInps.forEach(inp => { inp.value = +decVal; });
        sumToAnnual();
        toast('Đã áp dụng mức T12/26 cho toàn bộ 12 tháng năm 2027');
      });

      $('#btn-modal-sum-year', f)?.addEventListener('click', () => {
        sumToAnnual();
        toast('Đã cập nhật Mục tiêu năm từ các tháng T1–T12');
      });

      modeSel?.addEventListener('change', () => {
        const mode = modeSel.value;
        const auto = calcRollup(mode);
        if (auto !== null && targetInp) {
          targetInp.value = auto;
          distributeFromAnnual();
        }
        updateHint();
      });

      targetInp?.addEventListener('input', () => {
        // Nếu là KPI tạo mới và các ô tháng chưa chỉnh riêng thì tự động chia đều theo MT năm
        if (!old) distributeFromAnnual();
      });

      updateHint();
    });
  }

  /* ---------- Modal Chuyên biệt: Set KPI theo tháng cho Cá nhân / Bộ phận / Khối ---------- */
  function monthlyKpiModal(scope, eid, focusKid = '') {
    let curScope = scope || 'emp';
    let curEid = eid || '';

    if (curScope === 'emp' && !curEid) {
      curEid = getVisibleEmps()[0]?.id || '';
    } else if (curScope === 'dept' && !curEid) {
      curEid = getVisibleDepts()[0]?.id || '';
    }

    const list = container(curScope, curEid);
    if (!list) {
      toast('Không tìm thấy đối tượng để thiết lập KPI tháng', true);
      return;
    }

    let entTitle = 'Khối IID';
    let subTitle = 'Mục tiêu cấp Khối';
    let selectorHtml = '';

    if (curScope === 'emp') {
      const e = empById(curEid);
      const d = deptById(e?.deptId);
      entTitle = e ? `Cá nhân: ${e.name}` : 'Cá nhân';
      subTitle = e ? `${e.title || ''} · ${d?.name || ''}` : '';
      const visibleEmps = getVisibleEmps();
      if (visibleEmps.length > 1) {
        selectorHtml = `
          <div class="row" style="gap:8px">
            <span class="small muted">Chọn cá nhân:</span>
            <select id="modal-emp-switcher" style="min-width:220px;font-weight:700">
              ${visibleEmps.map(x => `<option value="${x.id}" ${x.id === curEid ? 'selected' : ''}>👤 ${esc(x.name)} (${esc(deptById(x.deptId)?.name || '')})</option>`).join('')}
            </select>
          </div>`;
      }
    } else if (curScope === 'dept') {
      const d = deptById(curEid);
      entTitle = d ? `Bộ phận: ${d.name}` : 'Bộ phận';
      subTitle = d ? `Trưởng BP: ${d.leader || '—'}` : '';
      const visibleDepts = getVisibleDepts();
      if (visibleDepts.length > 1) {
        selectorHtml = `
          <div class="row" style="gap:8px">
            <span class="small muted">Chọn bộ phận:</span>
            <select id="modal-dept-switcher" style="min-width:220px;font-weight:700">
              ${visibleDepts.map(x => `<option value="${x.id}" ${x.id === curEid ? 'selected' : ''}>🏢 ${esc(x.name)}</option>`).join('')}
            </select>
          </div>`;
      }
    }

    const canEdit = canEditKpi(curScope, curEid);
    const thMonths = MONTHS.map((m, i) => `<th class="num ${i === 0 ? 'pilot-col' : ''}" title="${monthFull(i)}">${i === 0 ? '🚀 ' + m : m}</th>`).join('');

    const rowsHtml = list.map(k => {
      const isRollup = k.rollupMode && k.rollupMode !== 'manual';
      const isFocused = focusKid && k.id === focusKid;
      const mCells = MONTHS.map((_, m) => {
        const val = monthTargetOf(k, m);
        return `<td class="${m === 0 ? 'pilot-cell' : ''}">
          <input type="number" step="any" min="0" name="mt_${k.id}_${m}" class="cell-input target-input modal-mt-cell ${isRollup ? 'rollup-locked' : 'filled'}" data-kid="${k.id}" data-m="${m}" value="${isNum(val) ? val : ''}" ${(!canEdit || isRollup) ? 'readonly' : ''} style="width:74px" />
        </td>`;
      }).join('');

      return `<tr data-kid="${k.id}" data-agg="${k.aggregation}" style="${isFocused ? 'background:#eff6ff' : ''}">
        <td class="sticky-col" style="min-width:230px">
          <div class="kpi-name">${esc(k.name)} ${rollupBadge(k)}</div>
          <div class="kpi-meta">${esc(k.unit)} · ${AGGREGATIONS[k.aggregation]} · Tỷ trọng <b>${fmt(k.weight)}%</b></div>
        </td>
        <td class="num">
          <input type="number" step="any" min="0" name="yr_${k.id}" class="cell-input modal-yr-cell" data-kid="${k.id}" value="${k.target || ''}" ${(!canEdit || isRollup) ? 'readonly' : ''} style="width:82px;font-weight:700" />
        </td>
        ${mCells}
        <td class="num" style="white-space:nowrap">
          ${(canEdit && !isRollup) ? `
            <button type="button" class="btn-xs modal-row-dist" data-kid="${k.id}" title="Chia đều MT năm sang 13 tháng">⚡ Chia đều</button>
            <button type="button" class="btn-xs modal-row-copy0" data-kid="${k.id}" title="Lấy mức T12/26 áp dụng cho các tháng 2027">📋 Từ T12/26</button>
            <button type="button" class="btn-xs modal-row-sum" data-kid="${k.id}" title="Cập nhật MT năm từ T1–T12">∑ Năm</button>
          ` : '<span class="muted small">Auto Roll-up</span>'}
        </td>
      </tr>`;
    }).join('');

    // Nếu là Cá nhân, hiển thị thêm các KPI nhận liên kết từ Khối IID & Bộ phận để cá nhân nắm rõ chỉ tiêu tháng toàn diện
    let linkedSectionHtml = '';
    if (curScope === 'emp') {
      const e = empById(curEid);
      const linkedItems = [
        ...(e?.iidLinks || []).map(l => ({ tag: 'IID', cls: 'iid', weight: l.weight, kpi: findKpi(l.kpiId)?.kpi })),
        ...(e?.deptLinks || []).map(l => ({ tag: 'Bộ phận', cls: 'dept', weight: l.weight, kpi: findKpi(l.kpiId)?.kpi }))
      ].filter(x => x.kpi);

      if (linkedItems.length) {
        const linkedRows = linkedItems.map(it => {
          const lk = it.kpi;
          return `<tr>
            <td class="sticky-col"><span class="tag ${it.cls}" style="margin-right:4px">${it.tag}</span> <b>${esc(lk.name)}</b> <span class="muted small">(${fmt(it.weight)}%)</span></td>
            <td class="num"><b>${fmt(lk.target)}</b> <span class="muted small">${esc(lk.unit)}</span></td>
            ${MONTHS.map((_, m) => `<td class="num ${m === 0 ? 'pilot-cell' : ''} small">${fmt(monthTargetOf(lk, m))}</td>`).join('')}
          </tr>`;
        }).join('');
        linkedSectionHtml = `
        <div class="field full" style="margin-top:8px">
          <label>🔗 Chỉ tiêu tháng của các KPI liên kết từ Khối IID & Bộ phận (Đóng góp vào tổng điểm cá nhân)</label>
          <div class="table-wrap"><table class="track-table" style="font-size:12px">
            <thead><tr><th class="sticky-col">KPI liên kết</th><th class="num">MT năm</th>${thMonths}</tr></thead>
            <tbody>${linkedRows}</tbody>
          </table></div>
        </div>`;
      }
    }

    const persistMonthlyForm = (fd, silent = false) => {
      const liveList = container(curScope, curEid) || [];
      if (!canEdit || !liveList.length) return false;
      const v = Object.fromEntries(fd);
      const now = nextTs();
      let changed = false;
      liveList.forEach(k => {
        if (k.rollupMode && k.rollupMode !== 'manual') return;
        const yrRaw = v[`yr_${k.id}`];
        let yrVal = isNum(yrRaw) ? +yrRaw : k.target;
        const mtArr = MONTHS.map((_, m) => {
          const r = v[`mt_${k.id}_${m}`];
          return isNum(r) ? +r : null;
        });
        if (!(yrVal > 0)) {
          const valid27 = mtArr.slice(1, 13).filter(isNum);
          if (valid27.length) {
            yrVal = k.aggregation === 'sum'
              ? Math.round(sum(valid27) * 100) / 100
              : Math.round((sum(valid27) / valid27.length) * 100) / 100;
          } else if (isNum(mtArr[0]) && mtArr[0] > 0) {
            yrVal = k.aggregation === 'sum' ? Math.round(mtArr[0] * 12 * 100) / 100 : mtArr[0];
          }
        }
        const prevTarget = k.target;
        const prevMt = JSON.stringify(k.monthlyTargets || []);
        k.target = yrVal;
        const def = defaultMonthTarget(k);
        k.monthlyTargets = mtArr.map(x => isNum(x) ? +x : def);
        if (k.target !== prevTarget || JSON.stringify(k.monthlyTargets) !== prevMt || !silent) {
          k._updatedAt = now;
          changed = true;
        }
      });
      if (changed) {
        computeRollups();
        save();
        render();
        toast(silent ? `✅ Đã tự động lưu KPI tháng cho ${entTitle}` : `✅ Đã lưu KPI theo tháng cho ${entTitle}!`);
      }
      return changed;
    };

    openModal(`📅 Thiết lập KPI theo tháng – ${entTitle}`, `
      <div class="field full">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:10px;background:#f8fafc;padding:12px 14px;border-radius:10px;border:1px solid var(--line)">
          <div>
            <b style="color:var(--navy)">${esc(entTitle)}</b>
            ${subTitle ? `<span class="muted small" style="margin-left:8px">${esc(subTitle)}</span>` : ''}
            <div class="small muted" style="margin-top:2px">Cột <b>🚀 T12/26</b> dùng để chạy thử hệ thống từ tháng 12/2026; các cột <b>T1 – T12</b> là 12 tháng năm 2027.</div>
          </div>
          <div class="row" style="gap:8px;flex-wrap:wrap">
            ${selectorHtml}
            ${canEdit ? `
              <button type="button" class="btn sm ghost" id="btn-all-distribute">⚡ Chia đều tất cả từ MT năm</button>
              <button type="button" class="btn sm ghost" id="btn-all-copy0">📋 Áp dụng T12/26 cho cả năm</button>
              <button type="button" class="btn sm ghost" id="btn-all-sum">∑ Tính MT năm từ T1–T12</button>
            ` : ''}
          </div>
        </div>
      </div>

      <div class="field full">
        ${list.length ? `
        <div class="table-wrap">
          <table class="track-table">
            <thead>
              <tr>
                <th class="sticky-col">Tên KPI & Đơn vị</th>
                <th class="num">MT năm 2027</th>
                ${thMonths}
                <th class="num">Công cụ nhanh</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>` : `
        <div class="empty" style="padding:24px;border:1px dashed var(--line-2);border-radius:12px">
          <div>Đối tượng này chưa có KPI riêng. Hãy bấm nút bên dưới để thêm KPI trước khi phân bổ tháng.</div>
          <button type="button" class="btn sm mt-s" data-action="add-kpi" data-scope="${curScope}" data-eid="${curEid}">＋ Thêm KPI mới</button>
        </div>`}
      </div>
      ${linkedSectionHtml}
    `, fd => {
      if (!canEdit) return true;
      persistMonthlyForm(fd, false);
      return true;
    }, f => {
      if (f._monthlyModalWired) return;
      f._monthlyModalWired = true;
      const distRow = tr => {
        const agg = tr.dataset.agg || 'sum';
        const yrInp = tr.querySelector('.modal-yr-cell');
        const t = +yrInp?.value || 0;
        if (!(t > 0)) return;
        const perM = agg === 'sum' ? Math.round((t / 12) * 100) / 100 : t;
        tr.querySelectorAll('.modal-mt-cell:not([readonly])').forEach(inp => { inp.value = perM; });
      };

      const copy0Row = tr => {
        const agg = tr.dataset.agg || 'sum';
        const cells = [...tr.querySelectorAll('.modal-mt-cell:not([readonly])')];
        if (!cells.length) return;
        const v0 = cells[0].value;
        if (!isNum(v0)) return;
        cells.forEach(inp => { inp.value = +v0; });
        const yrInp = tr.querySelector('.modal-yr-cell');
        if (yrInp && !yrInp.readOnly) {
          yrInp.value = agg === 'sum' ? Math.round(+v0 * 12 * 100) / 100 : +v0;
        }
      };

      const sumRow = tr => {
        const agg = tr.dataset.agg || 'sum';
        const cells = [...tr.querySelectorAll('.modal-mt-cell')];
        const vals27 = cells.slice(1, 13).map(c => c.value).filter(isNum).map(Number);
        const yrInp = tr.querySelector('.modal-yr-cell');
        if (!yrInp || yrInp.readOnly) return;
        if (vals27.length) {
          yrInp.value = agg === 'sum'
            ? Math.round(sum(vals27) * 100) / 100
            : Math.round((sum(vals27) / vals27.length) * 100) / 100;
        } else if (isNum(cells[0]?.value)) {
          const v0 = +cells[0].value;
          yrInp.value = agg === 'sum' ? Math.round(v0 * 12 * 100) / 100 : v0;
        }
      };

      f.querySelectorAll('.modal-row-dist').forEach(btn => {
        btn.addEventListener('click', () => {
          const tr = btn.closest('tr');
          if (tr) distRow(tr);
        });
      });
      f.querySelectorAll('.modal-row-copy0').forEach(btn => {
        btn.addEventListener('click', () => {
          const tr = btn.closest('tr');
          if (tr) copy0Row(tr);
        });
      });
      f.querySelectorAll('.modal-row-sum').forEach(btn => {
        btn.addEventListener('click', () => {
          const tr = btn.closest('tr');
          if (tr) sumRow(tr);
        });
      });

      $('#btn-all-distribute', f)?.addEventListener('click', () => {
        f.querySelectorAll('tbody tr[data-kid]').forEach(distRow);
        toast('Đã chia đều MT năm sang 13 tháng cho tất cả KPI');
      });
      $('#btn-all-copy0', f)?.addEventListener('click', () => {
        f.querySelectorAll('tbody tr[data-kid]').forEach(copy0Row);
        toast('Đã áp dụng mức T12/26 cho cả 12 tháng năm 2027');
      });
      $('#btn-all-sum', f)?.addEventListener('click', () => {
        f.querySelectorAll('tbody tr[data-kid]').forEach(sumRow);
        toast('Đã tính lại MT năm từ các tháng T1–T12');
      });

      $('#modal-emp-switcher', f)?.addEventListener('change', ev => {
        const nextEid = ev.target.value;
        if (canEdit && list.length) persistMonthlyForm(new FormData(f), true);
        monthlyKpiModal('emp', nextEid);
      });
      $('#modal-dept-switcher', f)?.addEventListener('change', ev => {
        const nextDid = ev.target.value;
        if (canEdit && list.length) persistMonthlyForm(new FormData(f), true);
        monthlyKpiModal('dept', nextDid);
      });
    }, { xl: true, viewOnly: !canEdit || !list.length, saveText: 'Lưu KPI theo tháng' });
  }

  function deleteKpi(scope, eid, kid) {
    if (!canEditKpi(scope, eid)) {
      toast('Bạn không có quyền xóa KPI của cấp trên hoặc đơn vị khác!', true);
      return;
    }
    const list = container(scope, eid);
    const idx = list?.findIndex(k => k.id === kid);
    if (idx === undefined || idx < 0) return;
    const k = list[idx];
    if (!confirm(`Xóa KPI "${k.name}"?\nCác liên kết từ cấp dưới tới KPI này cũng sẽ được gỡ bỏ.`)) return;
    list.splice(idx, 1);
    const delTs = nextTs();
    markDeleted('kpis', kid, delTs);
    let cleaned = 0;
    S.depts.forEach(d => {
      const n = d.iidLinks.length; d.iidLinks = d.iidLinks.filter(l => l.kpiId !== kid);
      if (d.iidLinks.length !== n) { cleaned += n - d.iidLinks.length; d._iidLinksUpdatedAt = delTs; }
      d.kpis.forEach(x => { if (x.linkTo === kid) { x.linkTo = null; x._updatedAt = delTs; cleaned++; } });
    });
    S.emps.forEach(e => {
      const ni = e.iidLinks.length, nd = e.deptLinks.length;
      e.iidLinks = e.iidLinks.filter(l => l.kpiId !== kid); e.deptLinks = e.deptLinks.filter(l => l.kpiId !== kid);
      if (e.iidLinks.length !== ni) { cleaned += ni - e.iidLinks.length; e._iidLinksUpdatedAt = delTs; }
      if (e.deptLinks.length !== nd) { cleaned += nd - e.deptLinks.length; e._deptLinksUpdatedAt = delTs; }
      e.kpis.forEach(x => { if (x.linkTo === kid) { x.linkTo = null; x._updatedAt = delTs; cleaned++; } });
    });
    computeRollups();
    save(); render(); toast(`Đã xóa KPI${cleaned ? ` · gỡ ${cleaned} liên kết liên quan` : ''}`);
  }

  function weightInputs(prefix, kpis, links) {
    return kpis.map(k => {
      const w = links.find(l => l.kpiId === k.id)?.weight || '';
      return `<div class="field"><label title="${esc(k.name)}">${esc(k.name)}</label><input type="number" step="any" min="0" max="100" name="${prefix}${k.id}" value="${w}" placeholder="0" class="w-input"></div>`;
    }).join('');
  }
  const readWeights = (fd, prefix) => [...fd.entries()].filter(([n, v]) => n.startsWith(prefix) && +v > 0).map(([n, v]) => ({ kpiId: n.slice(prefix.length), weight: +v }));
  const previewLine = (label, val, range) => {
    const ok = range ? inRange(val, range) : Math.abs(val - 100) < .01;
    return `<div class="row"><span>${label}</span><span class="spacer"></span><b style="color:${ok ? 'var(--green)' : 'var(--red)'}">${fmt(val)}%</b><span class="muted small" style="min-width:70px;text-align:right">${range ? fmtRange(range) : '= 100%'}</span></div>`;
  };

  function deptLinksModal(id) {
    if (!canManageDept(id)) {
      toast('Chỉ Admin, Manager hoặc Leader phụ trách mới được thiết lập liên kết KPI cho Bộ phận!', true);
      return;
    }
    const d = deptById(id); if (!d) return;
    const own = sum(d.kpis.map(k => k.weight));
    openModal(`⚙ Liên kết KPI IID – ${d.name}`, `
      <div class="field full"><span class="help">Nhập tỷ trọng (%) bộ phận nhận từ từng KPI Tổng IID. Để trống / 0 nếu không nhận.</span></div>
      ${weightInputs('i_', S.iid, d.iidLinks)}
      <div class="weight-preview" id="wp"></div>`,
    fd => {
      const liveDept = deptById(id);
      if (!liveDept) return false;
      liveDept.iidLinks = readWeights(fd, 'i_');
      liveDept._iidLinksUpdatedAt = nextTs();
      save(); render(); toast('Đã cập nhật liên kết KPI IID');
    },
    f => {
      const a = sum($$('input[name^="i_"]', f).map(i => i.value));
      $('#wp', f).innerHTML = previewLine('Nhận từ KPI IID', a, RULES.dept.iid) + previewLine('KPI riêng bộ phận (hiện tại)', own, RULES.dept.dept) + previewLine('Tổng', a + own, null);
    });
  }

  function empLinksModal(id) {
    if (!canManageEmp(id)) {
      toast('Bạn chỉ được thiết lập liên kết KPI cho bản thân và cấp dưới trực thuộc!', true);
      return;
    }
    const e = empById(id); if (!e) return;
    const eDepts = empDeptIds(e).map(did => deptById(did)).filter(Boolean);
    const allDeptKpis = eDepts.length > 1
      ? eDepts.flatMap(d => (d.kpis || []).map(k => ({ ...k, name: `[${d.name}] ${k.name}` })))
      : (eDepts[0]?.kpis || []);
    const deptHeaderLabel = eDepts.length > 1
      ? `– ${eDepts.map(x => esc(x.name)).join(', ')}`
      : (eDepts[0] ? '– ' + esc(eDepts[0].name) : '');
    const own = sum(e.kpis.map(k => k.weight));
    openModal(`⚙ Liên kết KPI – ${e.name}`, `
      <div class="field full"><b class="small">① Nhận từ KPI Tổng IID</b><span class="help">Quy định ${fmtRangePlain(RULES.emp.iid)}</span></div>
      ${weightInputs('i_', S.iid, e.iidLinks)}
      <div class="field full"><b class="small">② Nhận từ KPI Bộ phận ${deptHeaderLabel}</b><span class="help">Quy định ${fmtRangePlain(RULES.emp.dept)}</span></div>
      ${eDepts.length ? weightInputs('d_', allDeptKpis, e.deptLinks) : '<div class="field full muted small">Nhân sự chưa thuộc bộ phận nào.</div>'}
      <div class="weight-preview" id="wp"></div>`,
    fd => {
      const liveEmp = empById(id);
      if (!liveEmp) return false;
      const now = nextTs();
      liveEmp.iidLinks = readWeights(fd, 'i_');
      liveEmp.deptLinks = readWeights(fd, 'd_');
      liveEmp._iidLinksUpdatedAt = now;
      liveEmp._deptLinksUpdatedAt = now;
      save(); render(); toast('Đã cập nhật liên kết KPI');
    },
    f => {
      const iI = $$('input[name^="i_"]', f), dI = $$('input[name^="d_"]', f);
      const a = sum(iI.map(i => i.value)), b = sum(dI.map(i => i.value));
      const cnt = iI.filter(i => +i.value > 0).length + dI.filter(i => +i.value > 0).length + e.kpis.length;
      $('#wp', f).innerHTML = previewLine('KPI Tổng IID', a, RULES.emp.iid) + previewLine('KPI Bộ phận', b, RULES.emp.dept) + previewLine('KPI cá nhân (hiện tại)', own, RULES.emp.own) + previewLine('Tổng', a + b + own, null) +
        `<div class="row"><span>Số KPI</span><span class="spacer"></span><b style="color:${cnt <= RULES.emp.maxKpi ? 'var(--green)' : 'var(--red)'}">${cnt}</b><span class="muted small" style="min-width:70px;text-align:right">≤ ${RULES.emp.maxKpi}</span></div>`;
    });
  }

  function deptModal(id) {
    const old = id ? deptById(id) : null;
    const d = old || { name: '', leader: '', color: DEPT_COLORS[S.depts.length % DEPT_COLORS.length] };
    const mgrUsers = S.users.filter(u => u.role === 'manager' || u.role === 'leader');
    const curMgrUser = old
      ? (mgrUsers.find(u => old.managerId && u.id === old.managerId) ||
         mgrUsers.find(u => old.leader && u.name.trim().toLowerCase() === old.leader.trim().toLowerCase()) ||
         mgrUsers.find(u => userDeptIds(u).includes(old.id)))
      : null;
    openModal(old ? `✎ Sửa bộ phận` : '＋ Thêm bộ phận', `
      ${field('Tên bộ phận / Team *', `<input type="text" name="name" required value="${esc(d.name)}" id="f-dept-name">`, true)}
      ${field('Chọn nhanh Manager / Trưởng nhóm (Leader) phụ trách', `<select name="managerUid" id="f-dept-mgr-uid">
        <option value="">— Tự nhập tên hoặc chọn tài khoản Manager/Leader —</option>
        ${mgrUsers.map(u => `<option value="${esc(u.id)}" data-name="${esc(u.name)}" ${curMgrUser?.id === u.id ? 'selected' : ''}>${esc(u.name)} (${roleOf(u).badge} · ${esc(u.email)})</option>`).join('')}
      </select>`, true, 'Khi chọn một Manager hoặc Leader tại đây, bộ phận này sẽ tự động được gán cho tài khoản đó phụ trách')}
      ${field('Tên Trưởng bộ phận / Leader hiển thị', `<input type="text" name="leader" id="f-dept-leader" value="${esc(d.leader)}">`)}
      ${field('Màu nhận diện', `<div class="swatches">${DEPT_COLORS.map(c => `<label class="swatch" style="background:${c}"><input type="radio" name="color" value="${c}" ${c === d.color ? 'checked' : ''}><span></span></label>`).join('')}</div>`)}
    `, fd => {
      const v = Object.fromEntries(fd);
      if (!v.name.trim()) { toast('Vui lòng nhập tên bộ phận', true); return false; }
      const prevLeaderName = old ? (old.leader || '').trim() : '';
      const typedLeader = (v.leader || '').trim();
      const now = Date.now();
      let targetDept = old;
      if (old) {
        Object.assign(old, { name: v.name.trim(), leader: typedLeader, color: v.color || old.color, _updatedAt: now });
      } else {
        targetDept = { id: uid('d'), name: v.name.trim(), leader: typedLeader, color: v.color || DEPT_COLORS[0], iidLinks: [], kpis: [], _updatedAt: now };
        S.depts.push(targetDept);
        UI.selDept = targetDept.id;
      }
      if (v.managerUid) {
        const mu = S.users.find(x => x.id === v.managerUid);
        if (mu) {
          const curDepts = userDeptIds(mu);
          // Nếu là Leader và trước đó chỉ có 1 bộ phận mặc định thì chuyển sang bộ phận mới; nếu quản lý nhiều team thì thêm vào danh sách
          if (mu.role === 'leader' && curDepts.length <= 1) {
            mu.deptId = targetDept.id;
            mu.managedDeptIds = [targetDept.id];
          } else {
            const mSet = new Set(curDepts);
            mSet.add(targetDept.id);
            mu.managedDeptIds = [...mSet];
            if (!mu.deptId) mu.deptId = targetDept.id;
          }
          mu._updatedAt = now;
          linkUserToEmp(mu);
          targetDept.managerId = mu.id;
          targetDept.leader = (!typedLeader || typedLeader === prevLeaderName) ? mu.name : typedLeader;
          targetDept._updatedAt = now;
        }
      }
      save(); render(); toast(old ? 'Đã cập nhật bộ phận & người phụ trách' : 'Đã thêm bộ phận mới');
    }, f => {
      if (!f || f.dataset.wiredDeptModal === '1') return;
      f.dataset.wiredDeptModal = '1';
      const sel = $('#f-dept-mgr-uid', f);
      const inp = $('#f-dept-leader', f);
      sel?.addEventListener('change', () => {
        const optEl = sel.selectedOptions?.[0];
        const mName = optEl?.dataset?.name;
        if (mName && inp) inp.value = mName;
      });
    });
  }

  function empModal(id) {
    const u = curUser();
    const old = id ? empById(id) : null;
    if (old && !isAdm() && !isSubordinateEmp(u, old)) {
      toast('Bạn chỉ được phép sửa thông tin nhân sự cấp dưới trực thuộc!', true);
      return;
    }
    if (!old && !isAdm() && u.role !== 'manager' && u.role !== 'leader') {
      toast('Chỉ Admin, Manager hoặc Leader mới có quyền thêm nhân sự!', true);
      return;
    }
    const allowedDepts = isAdm() ? S.depts : getVisibleDepts();
    if (!allowedDepts.length) { toast('Cần tạo hoặc được phân quyền bộ phận trước khi thêm nhân sự', true); return; }
    const defaultDept = (UI.empFilter !== 'all' && allowedDepts.some(d => d.id === UI.empFilter)) ? UI.empFilter : allowedDepts[0]?.id;
    const e = old || { name: '', title: '', role: 'staff', deptId: defaultDept };
    const linkedU = old ? S.users.find(x => x.empId === old.id || String(x.name || '').trim().toLowerCase() === String(old.name || '').trim().toLowerCase()) : null;
    const curManaged = old ? empDeptIds(old) : (e.deptId ? [e.deptId] : []);
    const canAssignMultiTeams = isAdm();
    const allowedRoles = isAdm()
      ? Object.values(ROLES)
      : (u.role === 'manager' ? [ROLES.staff, ROLES.leader] : [ROLES.staff]);

    openModal(old ? '✎ Sửa nhân sự' : '＋ Thêm nhân sự mới', `
      ${field('Họ tên *', `<input type="text" name="name" required value="${esc(e.name)}" id="f-emp-name" placeholder="VD: Nguyễn Văn A">`, true)}
      ${field('Email công việc (tự động cấp tài khoản đăng nhập)', `<input type="email" name="email" value="${esc(linkedU?.email || '')}" placeholder="VD: an.nv@runsystem.net">`, true, 'Nhập email để đồng bộ ngay lên danh sách Phân quyền & Người dùng (mật khẩu mặc định: password123).')}
      ${field('Chức danh', `<input type="text" name="title" value="${esc(e.title)}" placeholder="VD: Sales Executive">`)}
      ${field('Vai trò phân quyền', `<select name="role">
        ${allowedRoles.map(r => opt(r.id, `${r.badge} (${r.title})`, (e.role || 'staff') === r.id)).join('')}
      </select>`)}
      ${field('Bộ phận / Team trực thuộc', `<select name="deptId">${allowedDepts.map(d => opt(d.id, d.name, d.id === e.deptId)).join('')}</select>`, !canAssignMultiTeams)}
      ${canAssignMultiTeams ? buildManagedDeptsFieldHtml(curManaged, e.deptId) : ''}
    `, (fd, f) => {
      const v = Object.fromEntries(fd);
      const name = String(v.name || '').trim();
      const email = String(v.email || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
      if (!name) { toast('Vui lòng nhập họ tên', true); return false; }
      if (email && !email.includes('@')) { toast('Email công việc không hợp lệ!', true); return false; }

      const roleVal = allowedRoles.some(r => r.id === v.role) ? v.role : 'staff';
      const { primaryDept: resolvedPrimary, managedDeptIds } = canAssignMultiTeams
        ? resolveManagedDeptsFromForm(fd, f, roleVal === 'admin')
        : { primaryDept: v.deptId || allowedDepts[0]?.id, managedDeptIds: [v.deptId || allowedDepts[0]?.id].filter(Boolean) };
      const primaryDept = resolvedPrimary || allowedDepts[0]?.id;
      if (roleVal !== 'admin' && !managedDeptIds.length) {
        toast('Vui lòng chọn ít nhất 1 Bộ phận / Team quản lý hoặc trực thuộc', true);
        return false;
      }

      if (email) {
        const dup = S.users.find(x => String(x.email || '').toLowerCase() === email && x.id !== linkedU?.id);
        if (dup) {
          toast(`Email ${email} đã được sử dụng cho tài khoản "${dup.name}"!`, true);
          return false;
        }
      }

      const now = nextTs();
      if (old) {
        const target = empById(old.id) || old;
        if (target.deptId !== primaryDept) {
          const allowedKpiIds = new Set();
          managedDeptIds.forEach(did => {
            (deptById(did)?.kpis || []).forEach(k => allowedKpiIds.add(k.id));
          });
          target.deptLinks = (target.deptLinks || []).filter(l => allowedKpiIds.has(l.kpiId));
          target.kpis.forEach(k => { if (k.linkTo && !allowedKpiIds.has(k.linkTo)) k.linkTo = null; });
        }
        Object.assign(target, { name, title: String(v.title || '').trim(), role: roleVal, deptId: primaryDept, managedDeptIds, _updatedAt: now });
        if (email) {
          let acc = S.users.find(x => x.empId === target.id) || S.users.find(x => String(x.email || '').toLowerCase() === email);
          if (acc) {
            acc.email = email;
            acc.empId = target.id;
          } else {
            S.users.push({
              id: uid('u'), name, email, password: 'password123', pwdChanged: false,
              role: roleVal, title: String(v.title || '').trim(), deptId: primaryDept,
              managedDeptIds: [...managedDeptIds], empId: target.id, _updatedAt: now
            });
          }
        }
        syncUsersFromEmp(target);
        if (UI.empFilter !== 'all' && !managedDeptIds.includes(UI.empFilter)) {
          UI.empFilter = primaryDept || 'all';
        }
        UI.selEmp = target.id;
      } else {
        const ne = { id: uid('e'), name, title: String(v.title || '').trim(), role: roleVal, deptId: primaryDept, managedDeptIds, iidLinks: [], deptLinks: [], kpis: [], _updatedAt: now };
        S.emps.push(ne);
        if (email) {
          const acc = {
            id: uid('u'), name, email, password: 'password123', pwdChanged: false,
            role: roleVal, title: String(v.title || '').trim(), deptId: primaryDept,
            managedDeptIds: [...managedDeptIds], empId: ne.id, _updatedAt: now
          };
          S.users.push(acc);
          linkUserToEmp(acc);
        }
        UI.selEmp = ne.id;
      }
      computeRollups();
      save(); render(); toast(old ? 'Đã cập nhật nhân sự & đồng bộ danh sách tổng' : 'Đã thêm nhân sự mới & đồng bộ lên danh sách tổng');
    }, f => wireManagedDeptsEvents(f));
  }

  /* ---------- Modal Quản lý Nhân sự Team dành cho Leader / Manager / Admin ---------- */
  function teamStaffModal(deptId) {
    const u = curUser();
    if (!isAdm() && u.role !== 'manager' && u.role !== 'leader') {
      toast('Chỉ Admin, Manager hoặc Leader mới có quyền quản lý nhân sự nhóm!', true);
      return;
    }
    const myDepts = isAdm() ? S.depts : getVisibleDepts();
    if (!myDepts.length) {
      toast('Bạn chưa được phân quyền quản lý Bộ phận / Team nào!', true);
      return;
    }
    const curDeptId = (deptId && myDepts.some(d => d.id === deptId)) ? deptId : myDepts[0].id;
    const d = deptById(curDeptId);
    if (!d) return;

    const teamMembers = S.emps
      .filter(e => empDeptIds(e).includes(curDeptId))
      .sort((a, b) => roleLevel(b.role || 'staff') - roleLevel(a.role || 'staff') || a.name.localeCompare(b.name, 'vi'));

    const allowedRoles = isAdm()
      ? [ROLES.staff, ROLES.leader, ROLES.manager]
      : (u.role === 'manager' ? [ROLES.staff, ROLES.leader] : [ROLES.staff]);

    const switcherHtml = myDepts.length > 1
      ? `<select id="ts-dept-switcher" class="r360-select" style="font-weight:700">${myDepts.map(x => `<option value="${esc(x.id)}" ${x.id === curDeptId ? 'selected' : ''}>🏢 ${esc(x.name)}</option>`).join('')}</select>`
      : `<span class="tag dept" style="font-size:12.5px">🏢 ${esc(d.name)}</span>`;

    const rowsHtml = teamMembers.map(e => {
      const acc = S.users.find(x => x.empId === e.id || String(x.name || '').trim().toLowerCase() === String(e.name || '').trim().toLowerCase());
      const canDel = isAdm() ? (acc?.id !== 'u_admin' && acc?.id !== u.id) : isSubordinateEmp(u, e);
      const isMe = isSelfEmp(u, e);
      return `<tr>
        <td><div class="row">${avatar(empInitials(e), empColor(e), 30)}<div><div style="font-weight:700">${esc(e.name)} ${isMe ? '<span class="tag good" style="font-size:10px">Bạn</span>' : ''}</div><div class="small muted">${esc(acc?.email || 'Chưa gắn email')}</div></div></div></td>
        <td><span class="role-pill ${e.role || 'staff'}">${ROLES[e.role || 'staff']?.badge || '👤 Staff'}</span></td>
        <td class="small">${esc(e.title || '—')}</td>
        <td class="num small"><b>${(e.kpis || []).length}</b> KPI</td>
        <td class="num" style="white-space:nowrap">
          ${canDel
            ? `<button type="button" class="btn ghost xs danger-hover" data-action="team-staff-del" data-eid="${esc(e.id)}" data-did="${esc(curDeptId)}" title="Xóa nhân sự khỏi nhóm & danh sách tổng">🗑 Xóa</button>`
            : '<span class="small muted">Quản lý nhóm</span>'}
        </td>
      </tr>`;
    }).join('');

    const html = `
      <div class="field full">
        <div class="row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;background:#f8fafc;padding:12px 14px;border-radius:10px;border:1px solid var(--line)">
          <div class="row" style="gap:8px;flex-wrap:wrap">
            ${switcherHtml}
            <span class="tag">${teamMembers.length} thành viên</span>
          </div>
          <span class="small muted">🔄 Mọi thao tác thêm / xóa Staff đều tự động đồng bộ lên <b>Danh sách nhân sự & Tài khoản tổng</b>.</span>
        </div>
      </div>

      <div class="field full">
        <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:12px 14px">
          <b style="font-size:13px;color:#0369a1;display:block;margin-bottom:8px">＋ Thêm Staff mới vào nhóm "${esc(d.name)}"</b>
          <div class="grid g-2" style="gap:8px">
            <input type="text" name="name" id="ts-name" required placeholder="Họ và tên *" />
            <input type="email" name="email" id="ts-email" required placeholder="Email công việc * (VD: an.nv@runsystem.net)" />
            <input type="text" name="title" id="ts-title" placeholder="Chức danh (VD: Sales Executive)" />
            <select name="role" id="ts-role">
              ${allowedRoles.map(r => opt(r.id, `${r.badge} (${r.title})`, r.id === 'staff')).join('')}
            </select>
          </div>
          <div class="row mt-s" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
            <span class="small muted">Mật khẩu mặc định tự tạo: <b>password123</b></span>
            <button type="submit" class="btn sm">＋ Thêm vào nhóm & Đồng bộ</button>
          </div>
        </div>
      </div>

      <div class="field full">
        <div class="table-wrap" style="max-height:320px;overflow-y:auto"><table>
          <thead><tr><th>Thành viên & Email</th><th>Vai trò</th><th>Chức danh</th><th class="num">KPI riêng</th><th class="num">Thao tác</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="5" class="empty">Nhóm hiện chưa có nhân sự nào.</td></tr>'}</tbody>
        </table></div>
      </div>`;

    openModal(`👥 Quản lý nhân sự nhóm – ${d.name}`, html, fd => {
      const name = String(fd.get('name') || '').trim();
      const email = String(fd.get('email') || '').replace(/[\s\u200B-\u200D\uFEFF]/g, '').toLowerCase();
      const title = String(fd.get('title') || '').trim();
      const roleReq = String(fd.get('role') || 'staff');
      const roleVal = allowedRoles.some(r => r.id === roleReq) ? roleReq : 'staff';

      if (!name || !email) {
        toast('Vui lòng nhập đầy đủ Họ tên và Email công việc của Staff!', true);
        return false;
      }
      if (!email.includes('@')) {
        toast('Email công việc không hợp lệ!', true);
        return false;
      }
      const dup = S.users.find(x => String(x.email || '').toLowerCase() === email);
      if (dup) {
        toast(`Email ${email} đã tồn tại trong danh sách tổng (${dup.name})!`, true);
        return false;
      }

      const now = nextTs();
      const acc = {
        id: uid('u'),
        name,
        email,
        password: 'password123',
        pwdChanged: false,
        role: roleVal,
        title: title || (roleVal === 'staff' ? 'Nhân viên' : ROLES[roleVal]?.title || ''),
        deptId: curDeptId,
        managedDeptIds: [curDeptId],
        empId: null,
        _updatedAt: now
      };
      S.users.push(acc);
      linkUserToEmp(acc);
      computeRollups();
      save(); render();
      toast(`✅ Đã thêm "${name}" vào nhóm ${d.name} & đồng bộ lên danh sách tổng!`);
      setTimeout(() => teamStaffModal(curDeptId), 20);
      return false;
    }, f => {
      if (f._tsWired) return;
      f._tsWired = true;
      $('#ts-dept-switcher', f)?.addEventListener('change', ev => {
        teamStaffModal(ev.target.value);
      });
    }, { xl: true, saveText: '＋ Thêm Staff' });
  }

  /* =========================================================
     IMPORT / EXPORT / RESET
     ========================================================= */
  function exportJSON() {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `KPI-2027-IID-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Đã xuất file JSON dữ liệu KPI');
  }
  function importJSON(file) {
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const d = JSON.parse(rd.result);
        if (!valid(d)) throw new Error('bad');
        S = normalize(d);
        UI.selDept = UI.selEmp = null;
        computeRollups();
        save(true, { replace: true }); fillMonthSelect(); render(true);
        toast('Đã nhập dữ liệu JSON thành công');
      } catch (e) { toast('File JSON không hợp lệ hoặc không đúng cấu trúc KPI', true); }
    };
    rd.readAsText(file);
  }
  function resetData() {
    openModal('⚙ Quản lý & Làm sạch dữ liệu', `
      <div class="field full">
        <p class="muted small" style="margin-bottom:14px">Bạn có thể chọn làm sạch toàn bộ dữ liệu mẫu để áp dụng cho đội nhóm thật (bắt đầu từ <b>Tháng 12/2026</b>), hoặc nạp lại dữ liệu demo mẫu để trải nghiệm thử.</p>
        <div style="display:flex;flex-direction:column;gap:12px">
          <div style="border:1px solid var(--line);border-radius:12px;padding:16px;background:#f8fafc;display:flex;align-items:center;justify-content:space-between;gap:12px">
            <div>
              <b style="color:var(--navy);font-size:14px">🧹 Làm sạch dữ liệu để ÁP DỤNG THỰC TẾ (Từ T12/2026)</b>
              <div class="muted small" style="margin-top:4px">Xóa toàn bộ nhân sự mẫu, xóa toàn bộ tài khoản mẫu (chỉ giữ lại tài khoản Admin <code>ductam@runsystem.net</code>), làm trống số liệu thực tế và đặt kỳ mặc định là <b>Tháng 12/2026</b>.</div>
            </div>
            <button type="button" class="btn sm" data-action="do-clean-reset">Làm sạch ngay</button>
          </div>
          <div style="border:1px solid var(--line);border-radius:12px;padding:16px;background:#fff;display:flex;align-items:center;justify-content:space-between;gap:12px">
            <div>
              <b style="color:var(--text);font-size:14px">📦 Nạp lại dữ liệu demo mẫu (Có sẵn nhân sự & KPI tháng)</b>
              <div class="muted small" style="margin-top:4px">Nạp lại 10 tài khoản demo mẫu (Leader, Manager, Staff) cùng chỉ tiêu KPI theo tháng (T12/2026 – T12/2027) để trải nghiệm thử.</div>
            </div>
            <button type="button" class="btn ghost sm" data-action="do-sample-reset">Nạp dữ liệu mẫu</button>
          </div>
        </div>
      </div>
    `, null, null, { viewOnly: true });
  }

  /* ---------- Toast ---------- */
  function toast(msg, err = false) {
    const t = document.createElement('div');
    t.className = 'toast' + (err ? ' err' : '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => { t.style.transition = 'opacity .3s, transform .3s'; t.style.opacity = '0'; t.style.transform = 'translateX(30px)'; }, 2800);
    setTimeout(() => t.remove(), 3200);
  }

  /* ---------- Month Filter Dropdown Widget (Hỗ trợ T12/2026 + 12 tháng 2027) ---------- */
  function updateMonthFilterWidget() {
    const months = getSelectedMonths();
    const label = formatMonthsLabel(months);
    const disp = $('#month-filter-display');
    if (disp) disp.textContent = label;

    const countEl = $('#month-menu-count');
    if (countEl) countEl.textContent = `Đã chọn ${months.length}/${MONTHS.length} tháng`;

    const tagEl = $('#month-summary-tag');
    if (tagEl) {
      if (months.length === 1 && months[0] === 0) tagEl.textContent = '🚀 Đang chạy thử: Tháng 12/2026';
      else if (months.length === 12 && months[0] === 1) tagEl.textContent = '💡 Đang tính cả năm 2027 (T1–T12)';
      else if (months.length === MONTHS.length) tagEl.textContent = '💡 Đang tính toàn bộ 13 tháng (T12/26 – T12/27)';
      else tagEl.textContent = `💡 Đang tính: ${label}`;
    }

    const grid = $('#month-checkbox-grid');
    if (grid) {
      grid.innerHTML = MONTHS.map((name, i) => {
        const checked = months.includes(i);
        if (i === 0) {
          return `<label class="month-check-card pilot-card ${checked ? 'active' : ''}" for="m-cb-0">
            <div class="row" style="gap:8px">
              <input type="checkbox" class="month-cb" id="m-cb-0" data-month="0" ${checked ? 'checked' : ''} />
              <span class="month-name">🚀 Tháng 12/2026</span>
            </div>
            <span class="pilot-badge">Chạy thử hệ thống</span>
          </label>`;
        }
        return `<label class="month-check-card ${checked ? 'active' : ''}" for="m-cb-${i}">
          <input type="checkbox" class="month-cb" id="m-cb-${i}" data-month="${i}" ${checked ? 'checked' : ''} />
          <span class="month-name">${name}</span>
        </label>`;
      }).join('');
    }

    $$('.month-quick-btns button, .month-quarters-row button').forEach(btn => {
      const mode = btn.dataset.mode;
      let isActive = false;
      if (mode === 'pilot') isActive = months.length === 1 && months[0] === 0;
      else if (mode === 'year2027') isActive = months.length === 12 && months[0] === 1 && months[11] === 12;
      else if (mode === 'all') isActive = months.length === MONTHS.length;
      else if (mode === 'q1') isActive = months.length === 3 && months.join(',') === '1,2,3';
      else if (mode === 'q2') isActive = months.length === 3 && months.join(',') === '4,5,6';
      else if (mode === 'q3') isActive = months.length === 3 && months.join(',') === '7,8,9';
      else if (mode === 'q4') isActive = months.length === 3 && months.join(',') === '10,11,12';
      btn.classList.toggle('active', isActive);
    });
  }

  function toggleMonthMenu(force) {
    const pop = $('#month-menu-popover');
    const btn = $('#btn-month-filter');
    if (!pop || !btn) return;
    const isHidden = force !== undefined ? !force : !pop.hidden;
    pop.hidden = isHidden;
    btn.setAttribute('aria-expanded', String(!isHidden));
  }

  function handleMonthToggle(monthNum) {
    if (monthNum === '' || monthNum === null || monthNum === undefined) return;
    const m = +monthNum;
    if (isNaN(m) || m < 0 || m >= MONTHS.length) return;
    let months = getSelectedMonths().slice();
    if (months.includes(m)) {
      if (months.length <= 1) {
        toast('Vui lòng chọn ít nhất 1 tháng để tính KPI', true);
        updateMonthFilterWidget();
        return;
      }
      months = months.filter(x => x !== m);
    } else {
      months.push(m);
      months.sort((a, b) => a - b);
    }
    S.selectedMonths = months;
    S.currentMonth = Math.max(...months);
    saveUiPrefs();
    computeRollups();
    render();
    toast(`Kỳ dữ liệu: ${formatMonthsLabel(months)}`);
  }

  function handleMonthQuick(mode) {
    let list = [];
    switch (mode) {
      case 'pilot':
        list = [0];
        break;
      case 'year2027':
        list = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        break;
      case 'all':
        list = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        break;
      case 'ytd': {
        const now = new Date();
        if (now.getFullYear() <= 2026) {
          list = [0];
        } else {
          const curCal = clamp(now.getMonth() + 1, 1, 12);
          list = [];
          for (let i = 1; i <= curCal; i++) list.push(i);
        }
        break;
      }
      case 'clear':
        list = [isNum(S.currentMonth) ? +S.currentMonth : 0];
        break;
      case 'q1': list = [1, 2, 3]; break;
      case 'q2': list = [4, 5, 6]; break;
      case 'q3': list = [7, 8, 9]; break;
      case 'q4': list = [10, 11, 12]; break;
      default: return;
    }
    if (!list.length) list = [0];
    S.selectedMonths = list;
    S.currentMonth = Math.max(...list);
    saveUiPrefs();
    computeRollups();
    render();
    toast(`Đã chọn: ${formatMonthsLabel(list)}`);
  }

  function fillMonthSelect() {
    const sel = $('#month-select');
    if (sel) {
      sel.innerHTML = MONTHS.map((_, i) => `<option value="${i}" ${i === S.currentMonth ? 'selected' : ''}>${monthFull(i)}</option>`).join('');
    }
    updateMonthFilterWidget();
  }

  /* =========================================================
     EVENTS
     ========================================================= */
  document.addEventListener('click', ev => {
    const pop = $('#month-menu-popover');
    if (pop && !pop.hidden && !ev.target.closest('#month-filter-dropdown')) {
      toggleMonthMenu(false);
    }

    const el = ev.target.closest('[data-action], .nav-item');
    if (!el) {
      if (ev.target.id === 'modal') closeModal();
      if (ev.target.id === 'login-overlay') hideLoginOverlay();
      return;
    }
    if (el.classList.contains('nav-item')) { navigate(el.dataset.view); return; }
    const a = el.dataset.action, ds = el.dataset;
    switch (a) {
      case 'open-login':
        closeModal();
        showLoginOverlay();
        break;
      case 'close-login':
        hideLoginOverlay();
        break;
      case 'staff-reset-pwd':
        handleStaffResetPassword();
        break;
      case 'toggle-month-menu': toggleMonthMenu(); break;
      case 'close-month-menu': toggleMonthMenu(false); break;
      case 'month-quick': handleMonthQuick(ds.mode); break;
      case 'export': exportJSON(); break;
      case 'import': $('#import-file').click(); break;
      case 'reset': resetData(); break;
      case 'sync-status': openSyncStatusModal(); break;
      case 'do-clean-reset': {
        closeModal();
        if (!confirm('Xác nhận làm sạch toàn bộ dữ liệu mẫu?\n- Xóa toàn bộ nhân sự mẫu\n- Chỉ giữ lại duy nhất tài khoản Admin (ductam@runsystem.net)\n- Làm trống số liệu thực tế và đặt kỳ chạy thử mặc định là Tháng 12/2026\n(Hãy "Xuất JSON" nếu bạn cần sao lưu trước khi xóa).')) break;
        S = normalize(typeof buildCleanData === 'function' ? buildCleanData() : buildSampleData());
        UI.selDept = UI.selEmp = null;
        computeRollups();
        save(true, { replace: true }); fillMonthSelect(); render(true);
        toast('Đã làm sạch dữ liệu – Sẵn sàng chạy thử từ Tháng 12/2026!');
        break;
      }
      case 'do-sample-reset': {
        closeModal();
        if (!confirm('Khôi phục dữ liệu demo mẫu (bao gồm chỉ tiêu & số liệu mẫu từ Tháng 12/2026)? Toàn bộ dữ liệu hiện tại sẽ bị thay thế.')) break;
        S = normalize(buildSampleData());
        UI.selDept = UI.selEmp = null;
        computeRollups();
        save(true, { replace: true }); fillMonthSelect(); render(true);
        toast('Đã nạp lại dữ liệu demo mẫu (Kỳ đang chọn: Tháng 12/2026)');
        break;
      }
      case 'close-modal': closeModal(); break;

      // Tài khoản & Mật khẩu
      case 'account-modal': accountModal(); break;
      case 'change-pwd-modal': changePasswordModal(); break;
      case 'switch-user-modal': switchUserModal(); break;
      case 'exit-preview-tab':
        closeModal();
        exitImpersonate();
        break;
      case 'do-logout':
        closeModal();
        if (isPreviewTab()) {
          exitImpersonate();
          break;
        }
        clearSavedAuthSession();
        isLoggedIn = false;
        document.body.classList.add('auth-locked');
        showLoginOverlay();
        toast('Đã đăng xuất khỏi tài khoản.');
        break;
      case 'switch-to-admin':
        exitImpersonate();
        break;
      case 'admin-join-user':
        closeModal();
        if (!isAdm()) {
          toast('Chỉ tài khoản Admin mới có quyền truy cập góc nhìn tài khoản khác!', true);
          break;
        }
        joinUserAsAdmin(ds.uid);
        break;
      case 'switch-user': {
        closeModal();
        if (!isAdm()) {
          toast('Chỉ tài khoản Admin mới có quyền chuyển đổi góc nhìn!', true);
          break;
        }
        if (ds.uid === curUser().id) {
          toast('Bạn đang ở góc nhìn của tài khoản này rồi.');
          break;
        }
        joinUserAsAdmin(ds.uid);
        break;
      }
      case 'admin-reset-pwd': {
        if (!isAdm()) break;
        const u = S.users.find(x => x.id === ds.uid);
        if (u && confirm(`Đặt lại mật khẩu cho tài khoản "${u.name}" (${u.email}) về "password123"?`)) {
          u.password = 'password123';
          u.pwdChanged = false;
          u._updatedAt = nextTs();
          save(); render();
          toast(`Đã đặt lại mật khẩu của ${u.name} về "password123"`);
        }
        break;
      }
      case 'add-user': userModal(); break;
      case 'edit-user': userModal(ds.uid); break;
      case 'assign-teams': assignTeamsModal(ds.uid); break;
      case 'import-users-modal': importUsersModal(); break;
      case 'download-user-template': downloadUserTemplate(); break;
      case 'sync-server': {
        S.updatedAt = nextTs();
        setDirty(true);
        try { localStorage.setItem(STORE, JSON.stringify(S)); } catch (_) {}
        pushServer().then(r => {
          if (r.ok) toast(`✅ Đã đồng bộ ${S.users.length} tài khoản & dữ liệu KPI lên Server!`);
          else toast(`⚠️ Đồng bộ thất bại: ${r.error}`, true);
        });
        break;
      }
      case 'del-user': {
        if (!isAdm()) break;
        const u = S.users.find(x => x.id === ds.uid);
        if (!u) break;
        if (u.id === 'u_admin' || u.id === S.currentUserId) {
          toast('Không thể xóa tài khoản Admin đang hoạt động!', true);
          break;
        }
        if (confirm(`Bạn có chắc muốn xóa tài khoản "${u.name}" (${u.email})?`)) {
          const delTs = nextTs();
          markDeleted('users', u.id, delTs);
          S.users = S.users.filter(x => x.id !== u.id);
          if (u.empId) {
            markDeleted('emps', u.empId, delTs);
            S.emps = S.emps.filter(e => e.id !== u.empId);
            Object.keys(S.reviews).forEach(k => { if (k.startsWith(`emp_${u.empId}_`)) delete S.reviews[k]; });
          }
          save(); render();
          toast(`Đã xóa tài khoản & hồ sơ nhân sự ${u.name}`);
        }
        break;
      }

      // KPI & Set KPI theo tháng
      case 'add-kpi': kpiModal(ds.scope, ds.eid); break;
      case 'edit-kpi': kpiModal(ds.scope, ds.eid, ds.kid); break;
      case 'del-kpi': deleteKpi(ds.scope, ds.eid, ds.kid); break;
      case 'monthly-kpi-modal': monthlyKpiModal(ds.scope, ds.eid, ds.kid); break;
      case 'goto-track-targets':
        UI.trackLevel = ds.level || 'emp';
        UI.trackEmp = ds.eid || 'all';
        UI.trackMode = 'target';
        navigate('tracking');
        break;
      case 'distribute-kpi-target': {
        if (!canEditKpi(ds.scope, ds.eid)) { toast('Bạn không có quyền sửa chỉ tiêu KPI này!', true); break; }
        const k = container(ds.scope, ds.eid)?.find(x => x.id === ds.kid);
        if (!k) break;
        const def = defaultMonthTarget(k);
        k.monthlyTargets = Array(MONTHS.length).fill(def);
        k._updatedAt = nextTs();
        computeRollups();
        save(); render();
        toast(`Đã chia đều MT năm (${fmt(k.target)}) sang 13 tháng cho "${k.name}": ${fmt(def)}/tháng`);
        break;
      }
      case 'sum-kpi-target': {
        if (!canEditKpi(ds.scope, ds.eid)) { toast('Bạn không có quyền sửa chỉ tiêu KPI này!', true); break; }
        const k = container(ds.scope, ds.eid)?.find(x => x.id === ds.kid);
        if (!k) break;
        const vals27 = (k.monthlyTargets || []).slice(1, 13).filter(isNum).map(Number);
        if (vals27.length) {
          k.target = k.aggregation === 'sum'
            ? Math.round(sum(vals27) * 100) / 100
            : Math.round((sum(vals27) / vals27.length) * 100) / 100;
          k._updatedAt = nextTs();
          computeRollups();
          save(); render();
          toast(`Đã cập nhật MT năm cho "${k.name}" = ${fmt(k.target)} ${k.unit}`);
        }
        break;
      }

      case 'add-dept': deptModal(); break;
      case 'edit-dept': deptModal(ds.eid); break;
      case 'del-dept': {
        const d = deptById(ds.eid); if (!d) break;
        if (S.emps.some(e => e.deptId === d.id)) { toast('Bộ phận còn nhân sự – hãy chuyển hoặc xóa nhân sự trước', true); break; }
        if (!confirm(`Xóa bộ phận "${d.name}" cùng ${d.kpis.length} KPI?`)) break;
        markDeleted('depts', d.id, nextTs());
        S.depts = S.depts.filter(x => x !== d); UI.selDept = null;
        save(); render(); toast('Đã xóa bộ phận');
        break;
      }
      case 'sel-dept': UI.selDept = ds.eid; render(); break;
      case 'dept-links': deptLinksModal(ds.eid); break;
      case 'team-staff-modal': teamStaffModal(ds.eid); break;
      case 'team-staff-del': {
        const e = empById(ds.eid);
        if (!e) break;
        const u = curUser();
        const canDel = isAdm() || ((u.role === 'manager' || u.role === 'leader') && isSubordinateEmp(u, e));
        if (!canDel) {
          toast('Bạn chỉ được phép xóa nhân sự cấp dưới trong nhóm mình phụ trách!', true);
          break;
        }
        if (!confirm(`Xác nhận xóa "${e.name}" khỏi nhóm và khỏi danh sách nhân sự & tài khoản tổng?`)) break;
        const delTs = nextTs();
        markDeleted('emps', e.id, delTs);
        S.users.forEach(acc => {
          if (acc.id !== 'u_admin' && acc.role !== 'admin' && (acc.empId === e.id || String(acc.name || '').trim().toLowerCase() === String(e.name || '').trim().toLowerCase())) {
            markDeleted('users', acc.id, delTs);
          }
        });
        S.emps = S.emps.filter(x => x.id !== e.id);
        S.users = S.users.filter(acc => acc.id === 'u_admin' || acc.role === 'admin' || (acc.empId !== e.id && String(acc.name || '').trim().toLowerCase() !== String(e.name || '').trim().toLowerCase()));
        Object.keys(S.reviews).forEach(k => { if (k.startsWith(`emp_${e.id}_`)) delete S.reviews[k]; });
        if (UI.selEmp === e.id) UI.selEmp = null;
        computeRollups();
        save(); render();
        toast(`Đã xóa "${e.name}" khỏi nhóm & đồng bộ danh sách tổng`);
        teamStaffModal(ds.did);
        break;
      }
      case 'add-emp': empModal(); break;
      case 'edit-emp': empModal(ds.eid); break;
      case 'del-emp': {
        const e = empById(ds.eid); if (!e) break;
        const u = curUser();
        const canDel = isAdm() || ((u.role === 'manager' || u.role === 'leader') && isSubordinateEmp(u, e));
        if (!canDel) {
          toast('Bạn chỉ được phép xóa nhân sự cấp dưới trong nhóm mình phụ trách!', true);
          break;
        }
        if (!confirm(`Xóa nhân sự "${e.name}" (cùng tài khoản liên kết) khỏi nhóm & danh sách tổng?`)) break;
        const delTs = nextTs();
        markDeleted('emps', e.id, delTs);
        S.users.forEach(acc => { if (acc.id !== 'u_admin' && acc.role !== 'admin' && acc.empId === e.id) markDeleted('users', acc.id, delTs); });
        S.emps = S.emps.filter(x => x !== e);
        S.users = S.users.filter(acc => acc.id === 'u_admin' || acc.role === 'admin' || acc.empId !== e.id);
        Object.keys(S.reviews).forEach(k => { if (k.startsWith(`emp_${e.id}_`)) delete S.reviews[k]; });
        UI.selEmp = null; computeRollups(); save(); render(); toast('Đã xóa nhân sự & đồng bộ danh sách tổng');
        break;
      }
      case 'sel-emp': UI.selEmp = ds.eid; render(); break;
      case 'emp-links': empLinksModal(ds.eid); break;
      case 'emp-filter': UI.empFilter = ds.val; UI.selEmp = null; render(); break;
      case 'track-level': UI.trackLevel = ds.val; render(); break;
      case 'track-mode': UI.trackMode = ds.val; render(); break;
      case 'review-mode': UI.reviewMode = ds.val === 'quarter' ? 'quarter' : 'month'; render(); break;
      case 'review-m': UI.reviewM = +ds.val; render(); break;
      case 'review-q': UI.reviewQ = +ds.val; render(); break;
      case 'review-filter': UI.reviewFilter = ds.val; render(); break;
      case 'review-edit': reviewModal(ds.type, ds.eid, ds.mode, ds.val); break;

      // Review 360° Nội bộ
      case 'r360-q': UI.r360Q = +ds.val; render(); break;
      case 'r360-tab': UI.r360Tab = ds.val; render(); break;
      case 'r360-toggle-lock': {
        if (!isAdm()) break;
        const qNum = +ds.q;
        const period = get360Period(qNum, true);
        period.locked = !period.locked;
        period._lockedUpdatedAt = nextTs();
        save(); render();
        toast(period.locked
          ? `🔒 Đã khóa kỳ Review 360° ${r360PeriodTitle(qNum)}`
          : `🔓 Đã mở lại kỳ Review 360° ${r360PeriodTitle(qNum)}`);
        break;
      }
      case 'r360-copy-prev': {
        if (!isAdm()) break;
        const qNum = +ds.q;
        if (qNum <= 0) break;
        const prev = get360Period(qNum - 1, false);
        const prevKeys = Object.keys(prev.assignments || {});
        if (!prevKeys.length) {
          toast(`Kỳ trước (${r360PeriodTitle(qNum - 1)}) chưa có danh sách người đánh giá để sao chép.`, true);
          break;
        }
        if (!confirm(`Sao chép danh sách người đánh giá từ "${r360PeriodTitle(qNum - 1)}" sang "${r360PeriodTitle(qNum)}"?\n(Chỉ sao chép cho những nhân sự chưa có danh sách ở kỳ này, không ghi đè dữ liệu đã thiết lập.)`)) break;
        const cur = get360Period(qNum, true);
        const now = Date.now();
        let copied = 0;
        prevKeys.forEach(rid => {
          const srcA = prev.assignments[rid];
          if (!srcA) return;
          const existing = cur.assignments[rid];
          if (existing && ((existing.adminReviewers?.length || 0) > 0 || (existing.selfReviewers?.length || 0) > 0)) return;
          cur.assignments[rid] = {
            adminReviewers: [...(srcA.adminReviewers || [])].slice(0, R360_ADMIN_MAX),
            selfReviewers: [...(srcA.selfReviewers || [])].slice(0, R360_SELF_MAX),
            _adminUpdatedAt: now,
            _selfUpdatedAt: now
          };
          copied++;
        });
        save(); render();
        toast(copied ? `Đã sao chép danh sách người đánh giá cho ${copied} nhân sự.` : 'Tất cả nhân sự ở kỳ này đã có danh sách người đánh giá.');
        break;
      }
      case 'r360-assign-admin': r360AssignModal(+ds.q, ds.rid, 'admin'); break;
      case 'r360-assign-self': r360AssignModal(+ds.q, ds.rid, 'self'); break;
      case 'r360-rate': r360RateModal(+ds.q, ds.rid); break;
      case 'r360-detail': r360DetailModal(+ds.q, ds.rid); break;
      case 'toggle': el.parentElement.classList.toggle('open'); break;
      case 'tree-all': $$('.tree .tree-node').forEach(n => { if (n.querySelector(':scope > .tree-children')) n.classList.toggle('open', ds.val === 'open'); }); break;
      case 'goto':
        if (ds.dept) UI.selDept = ds.dept;
        if (ds.emp) { UI.selEmp = ds.emp; UI.empFilter = 'all'; }
        navigate(ds.view);
        if (ds.dept || ds.emp) setTimeout(() => $(`#${ds.dept ? 'dept-' + ds.dept : 'emp-' + ds.emp}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
        break;
    }
  });

  document.addEventListener('change', ev => {
    const t = ev.target;
    if (t.classList.contains('month-cb')) {
      handleMonthToggle(t.dataset.month);
    }
    else if (t.id === 'month-select') {
      S.currentMonth = +t.value;
      S.selectedMonths = [S.currentMonth];
      saveUiPrefs(); render(); toast(`Kỳ dữ liệu: ${monthFull(S.currentMonth)}`);
    }
    else if (t.id === 'track-entity') { if (UI.trackLevel === 'dept') UI.trackDept = t.value; else UI.trackEmp = t.value; render(); }
    else if (t.id === 'r360-dept-filter') { UI.r360Dept = t.value; render(); }
    else if (t.id === 'import-file') { if (t.files[0]) importJSON(t.files[0]); t.value = ''; }
    else if (t.classList.contains('cell-input') && !t.closest('#modal')) onCellChange(t);
  });

  document.addEventListener('input', ev => {
    const t = ev.target;
    if (t.id === 'r360-search-input') {
      UI.r360Search = t.value;
      const pos = t.selectionStart;
      render();
      const inp = $('#r360-search-input');
      if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) {} }
    }
  });

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      if (!$('#modal').hidden) closeModal();
      if (!$('#login-overlay')?.hidden) hideLoginOverlay();
    }
    if (ev.key === 'Enter' && ev.target.classList?.contains('cell-input') && !ev.target.closest('#modal')) {
      ev.preventDefault();
      ev.target.blur();
    }
  });

  // Login form submission
  $('#login-form')?.addEventListener('submit', ev => {
    ev.preventDefault();
    const email = $('#login-email')?.value;
    const pwd = $('#login-password')?.value;
    handleLogin(email, pwd);
  });
  $('#login-email')?.addEventListener('input', () => setLoginError(''));
  $('#login-password')?.addEventListener('input', () => setLoginError(''));

  // Toggle password visibility
  $('#btn-toggle-pwd')?.addEventListener('click', () => {
    const inp = $('#login-password');
    if (!inp) return;
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  const form = $('#modal-form');
  form.addEventListener('submit', ev => {
    ev.preventDefault();
    if (!modalSubmit) return;
    if (modalSubmit(new FormData(form), form) !== false) closeModal();
  });
  form.addEventListener('input', () => { if (modalInput) modalInput(form); });
  form.addEventListener('change', () => { if (modalInput) modalInput(form); });

  const toggleSidebar = () => {
    if (window.innerWidth <= 1024) {
      const isOpen = $('#sidebar').classList.toggle('open');
      const backdrop = $('#sidebar-backdrop');
      if (backdrop) backdrop.classList.toggle('show', isOpen);
    } else {
      document.body.classList.toggle('sidebar-collapsed');
    }
  };
  $('#menu-btn')?.addEventListener('click', toggleSidebar);
  $('#sidebar-backdrop')?.addEventListener('click', () => {
    $('#sidebar').classList.remove('open');
    $('#sidebar-backdrop')?.classList.remove('show');
  });
  window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (RENDER[h] && h !== UI.view) navigate(h); });

  /* ---------- Init ---------- */
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const previewFromUrl = urlParams.get('preview_uid');
    if (previewFromUrl) {
      setPreviewUid(previewFromUrl);
      urlParams.delete('preview_uid');
      const cleanSearch = urlParams.toString();
      const cleanUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + (window.location.hash || '#dashboard');
      history.replaceState(null, '', cleanUrl);
    }
  } catch (_) {}

  fillMonthSelect();
  computeRollups();
  save(false);
  const h = location.hash.slice(1);
  UI.view = RENDER[h] ? h : 'dashboard';

  if (isPreviewTab() || authUser() || getSavedAuthSession()) {
    isLoggedIn = true;
    document.body.classList.remove('auth-locked');
    const initU = curUser();
    UI.selDept = initU.deptId || null;
    UI.selEmp = initU.empId || null;
    hideLoginOverlay();
    render(true);
  } else {
    isLoggedIn = false;
    render(true);
    showLoginOverlay();
  }

  updateSyncIndicator();
  syncFromServer();
  // Gia hạn phiên khi người dùng có thao tác và kiểm tra tự động hết hạn sau 30 phút không hoạt động
  ['click', 'keydown', 'input', 'change', 'touchstart'].forEach(evName => {
    document.addEventListener(evName, () => touchAuthSession(false), { passive: true, capture: true });
  });
  setInterval(checkSessionTimeout, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkSessionTimeout();
    } else if (isLoggedIn && (SYNC.pushTimer || isDirty())) {
      pushServer();
    }
  });
  window.addEventListener('pagehide', () => {
    if (isLoggedIn && (SYNC.pushTimer || isDirty())) {
      pushServer();
    }
  });
  // Định kỳ kiểm tra cập nhật mới bằng meta siêu nhẹ (120s với Google Apps Script để tiết kiệm quota, 45s với Firebase/PHP)
  const pollIntervalMs = getStorageConfig().mode === 'gas' ? 120000 : 45000;
  setInterval(() => { if (document.visibilityState === 'visible') syncFromServer(); }, pollIntervalMs);
  window.addEventListener('focus', () => {
    checkSessionTimeout();
    const now = Date.now();
    const minGap = getStorageConfig().mode === 'gas' ? 60000 : 20000;
    if (now - (SYNC.lastFocusSyncAt || 0) >= minGap) {
      SYNC.lastFocusSyncAt = now;
      syncFromServer();
    }
  });
  window.addEventListener('online', () => { if (isLoggedIn && isDirty()) pushServer(); else syncFromServer(); });
  window.addEventListener('beforeunload', ev => {
    if (isLoggedIn && (SYNC.pushing || SYNC.pushTimer || isDirty())) {
      pushServer();
      ev.preventDefault();
      ev.returnValue = 'Dữ liệu KPI đang được đồng bộ lên máy chủ. Vui lòng chờ 1 giây trước khi đóng trang.';
    }
  });
})();
