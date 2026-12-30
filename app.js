(function () {
  'use strict';

  const SESSION_KEY = 'nh_director_session_v1';
  const THEME_KEY = 'nh_director_theme_v1';
  const DISCLAIMER_FULL = 'هذا التطبيق هو أداة رقمية مساندة غير رسمية وُضعت لتبسيط الرقابة والمتابعة وتوحيد المواقف وتقليل العبء الإداري، ولا يُعدّ وثيقة رسمية ولا يُغني بأي حال عن الكتب والمخاطبات الرسمية أو السجلات المخزنية المعتمدة. جميع الأرقام والمؤشرات المعروضة فيه استرشادية وتخضع للتدقيق والاعتماد وفق السجلات والكتب الرسمية فقط.';
  const DISCLAIMER_SHORT = 'تنويه: هذا التطبيق أداة رقمية مساندة غير رسمية لتبسيط المتابعة والمواقف، ولا يُغني عن المخاطبات والكتب الرسمية المعتمدة.';

  let cfg = null;
  let session = null;
  let dash = null;
  let catalogItems = [];
  let catalogLoaded = false;
  let activeTab = 'alerts';
  let accSubTab = 'observers';
  let obsFilter = 'all';
  let repFilter = 'all';
  let instSearch = '';
  let inqInstSearch = '';
  let selectedInstIds = new Set();
  let sumSearch = '';
  let toastTimer = null;

  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fmt = (v, d = 0) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('en-US', { maximumFractionDigits: d });
  };
  const sGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const sSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const sDel = (k) => { try { localStorage.removeItem(k); } catch (e) {} };

  function toast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
  }

  function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    sSet(THEME_KEY, dark ? 'dark' : 'light');
  }

  function normalizeEmail(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    if (s.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
    const clean = s.replace(/[^a-z0-9._-]/g, '');
    return clean.length >= 2 ? `${clean}@director.nineveh.local` : '';
  }

  function translateErr(msg) {
    const s = String(msg || '');
    if (/invalid login credentials/i.test(s)) return 'اسم المستخدم أو كلمة المرور غير صحيحة.';
    if (/failed to fetch|network/i.test(s)) return 'تعذر الاتصال بالسحابة — تحقق من الإنترنت.';
    if (/PGRST202|does not exist|schema cache/i.test(s)) return 'يرجى تشغيل تحديث SQL (v2.27.0) في Supabase #2 لتفعيل هذه الميزة.';
    return s;
  }

  async function loadConfig() {
    try {
      const r = await fetch('./director-config.json?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) throw new Error('missing');
      const d = await r.json();
      if (d && d.url && d.anonKey) {
        cfg = { url: String(d.url).replace(/\/+$/, ''), anonKey: String(d.anonKey).trim() };
      }
    } catch (e) { cfg = null; }
  }

  function saveSession(s) {
    session = s;
    if (s) sSet(SESSION_KEY, JSON.stringify(s));
    else sDel(SESSION_KEY);
  }

  function loadStoredSession() {
    try {
      const p = JSON.parse(sGet(SESSION_KEY) || 'null');
      return (p && p.access_token && p.user && p.user.id) ? p : null;
    } catch (e) { return null; }
  }

  async function refreshSession() {
    if (!session || !session.refresh_token || !cfg) return false;
    try {
      const r = await fetch(cfg.url + '/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.refresh_token })
      });
      if (!r.ok) return false;
      const d = await r.json();
      if (d && d.access_token) { saveSession(d); return true; }
    } catch (e) {}
    return false;
  }

  async function sbFetch(path, opts = {}) {
    if (!cfg) throw new Error('إعدادات السحابة غير محمّلة');
    const token = opts.authToken || (session && session.access_token) || cfg.anonKey;
    const headers = {
      apikey: cfg.anonKey,
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      'Accept-Profile': 'public',
      'Content-Profile': 'public'
    };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(cfg.url + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    });
    if (resp.status === 401 && !opts.authToken && session && !opts._retried) {
      if (await refreshSession()) return sbFetch(path, Object.assign({}, opts, { _retried: true }));
    }
    const txt = await resp.text();
    let json = null;
    if (txt) { try { json = JSON.parse(txt); } catch (e) { json = txt; } }
    if (!resp.ok) {
      const msg = (json && (json.error_description || json.msg || json.message)) || (`HTTP ${resp.status}`);
      throw new Error(msg);
    }
    return json;
  }

  async function loadDashboard() {
    const res = await sbFetch('/rest/v1/rpc/nh_director_dashboard', { method: 'POST', body: {} });
    dash = res;
    updateNavBadges();
  }

  async function ensureCatalogLoaded() {
    if (catalogLoaded) return catalogItems;
    try {
      const r = await sbFetch('/rest/v1/rpc/nh_director_get_view', { method: 'POST', body: { p_view_id: 'mobile_catalog' } });
      let items = [];
      if (r && r.payload && Array.isArray(r.payload.items)) {
        items = r.payload.items;
      } else if (r && r.payload && r.payload.encoding === 'gzip-base64' && r.payload.data && typeof DecompressionStream !== 'undefined') {
        const bin = Uint8Array.from(atob(r.payload.data), (c) => c.charCodeAt(0));
        const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
        const txt = await new Response(ds).text();
        const parsed = JSON.parse(txt);
        if (parsed && Array.isArray(parsed.items)) items = parsed.items;
      }
      catalogItems = items.slice(0, 6500);
      catalogLoaded = true;
    } catch (e) {}
    return catalogItems;
  }

  function updateNavBadges() {
    const nav = document.getElementById('bottom-nav');
    if (nav) nav.classList.toggle('hidden', !dash);
    if (!dash) return;
    const pendObs = (dash.observers || []).filter((o) => o.status === 'pending').length;
    const pendReps = (dash.reps || []).filter((r) => r.status === 'pending').length;
    const openAlerts = (dash.alerts || []).filter((a) => a.status === 'open').length;
    const unreadMsgs = (dash.supportMessages || []).filter((m) => m.status === 'unread').length;
    const da = document.getElementById('dot-alerts');
    const totalA = pendObs + pendReps + openAlerts + unreadMsgs;
    if (da) { da.textContent = totalA; da.classList.toggle('hidden', totalA === 0); }
    const dc = document.getElementById('dot-accounts');
    const totalC = pendObs + pendReps;
    if (dc) { dc.textContent = totalC; dc.classList.toggle('hidden', totalC === 0); }
  }

  function updateHeader() {
    const sub = document.getElementById('top-sub');
    const act = document.getElementById('top-actions');
    if (sub) {
      sub.textContent = (dash && dash.director && dash.director.full_name)
        ? `${dash.director.full_name} — دائرة صحة نينوى`
        : 'إدارة المتابعة والاستعلامات (تطبيق مستقل)';
    }
    const common = `
      <button type="button" class="icon-btn" id="btn-about" title="حول التطبيق وإخلاء المسؤولية">ⓘ</button>
      <button type="button" class="icon-btn" id="btn-theme" title="تبديل المظهر">◐</button>
    `;
    act.innerHTML = session
      ? `<button type="button" class="icon-btn" id="btn-refresh" title="تحديث">↻</button>${common}<button type="button" class="icon-btn" id="btn-logout">خروج</button>`
      : common;
    document.getElementById('btn-about').onclick = openAboutModal;
    document.getElementById('btn-theme').onclick = () => applyTheme(!document.documentElement.classList.contains('dark'));
    const rf = document.getElementById('btn-refresh');
    if (rf) rf.onclick = async () => {
      try { await loadDashboard(); render(); toast('تم التحديث ✓'); } catch (e) { toast(translateErr(e.message)); }
    };
    const lo = document.getElementById('btn-logout');
    if (lo) lo.onclick = () => {
      saveSession(null); dash = null; catalogItems = []; catalogLoaded = false; render();
    };
  }

  function openAboutModal() {
    const ov = document.getElementById('dir-about-overlay');
    const body = document.getElementById('dir-about-body');
    if (!ov || !body) return;
    body.innerHTML = `
      <div class="notice n-warn"><strong>⚠ تنويه وإخلاء مسؤولية مهم:</strong><br>${esc(DISCLAIMER_FULL)}</div>
      <div class="item-box" style="font-size:12.5px;line-height:1.8;">
        <div><strong>البرنامج:</strong> لوحة المدير المستقلة (موبايل)</div>
        <div><strong>الإصدار:</strong> <span class="mono">v2.27.0</span></div>
        <div style="margin-top:6px;"><strong>المزايا الرئيسية:</strong></div>
        <ul style="margin:4px 0 0;padding-right:18px;">
          <li>الموافقة على طلبات المراقبين والمخولين أو تجميد الحسابات فوراً.</li>
          <li>تخويل مراقبين محددين لإنشاء استعلامات مباشرة من حساباتهم وإلغاء التخويل في أي وقت.</li>
          <li>إرسال استعلامات عمياء ومقترحات مناقلة استرشادية، ومتابعة ردود المؤسسات (وتُدمج تلقائياً في حاسوب المدير وإحصائيات Excel).</li>
          <li>استلام بلاغات الشحّ والفائض العاجلة ورسائل المستخدمين دون كشف أي بيانات شخصية.</li>
        </ul>
      </div>
    `;
    ov.classList.remove('hidden');
  }

  function openModal(title, html, onBind) {
    document.getElementById('dir-modal-title').textContent = title;
    const body = document.getElementById('dir-modal-body');
    body.innerHTML = html;
    document.getElementById('dir-modal-overlay').classList.remove('hidden');
    if (onBind) onBind(body);
  }
  function closeModal() {
    document.getElementById('dir-modal-overlay').classList.add('hidden');
  }

  function renderAuthView() {
    return `
      <div class="card" style="max-width:460px;margin:14px auto;">
        <div style="text-align:center;margin-bottom:14px;">
          <img src="./assets/icon-192.png?v=20261230" alt="شعار المدير" style="width:74px;height:74px;border-radius:18px;border:2px solid rgba(184,134,11,0.45);background:#fff;box-shadow:0 4px 14px rgba(15,23,42,0.12);">
          <div style="font-size:16px;font-weight:900;margin-top:8px;">لوحة المدير — دخول خاص</div>
          <div style="font-size:12px;color:var(--muted);">مخصّص لإدارة المتابعة والاستعلامات (لا يحتوي التطبيق على أي مفاتيح سرية)</div>
        </div>
        <form id="form-dir-login">
          <div class="field">
            <label>اسم المستخدم أو البريد الإلكتروني</label>
            <input type="text" class="input ltr" id="dl-user" required autocomplete="username" placeholder="مثال: director_admin">
          </div>
          <div class="field">
            <label>كلمة المرور</label>
            <input type="password" class="input ltr" id="dl-pass" required autocomplete="current-password">
          </div>
          <button type="submit" class="btn btn-primary btn-block">دخول إلى لوحة المدير</button>
        </form>
        <div class="notice n-warn" style="margin-top:12px;margin-bottom:8px;font-size:11.5px;">${esc(DISCLAIMER_SHORT)}</div>
        <button type="button" class="btn btn-secondary btn-block" id="btn-auth-about">ⓘ حول التطبيق وإخلاء المسؤولية</button>
      </div>
    `;
  }

  function renderAlertsTab() {
    const pendObs = (dash.observers || []).filter((o) => o.status === 'pending');
    const pendReps = (dash.reps || []).filter((r) => r.status === 'pending');
    const alerts = dash.alerts || [];
    const msgs = dash.supportMessages || [];
    const openAlerts = alerts.filter((a) => a.status === 'open').length;
    const unreadMsgs = msgs.filter((m) => m.status === 'unread').length;

    return `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-lbl">طلبات حسابات معلّقة</div><div class="kpi-val" style="color:var(--warn);">${pendObs.length + pendReps.length}</div></div>
        <div class="kpi-card"><div class="kpi-lbl">بلاغات عاجلة مفتوحة</div><div class="kpi-val" style="color:var(--err);">${openAlerts}</div></div>
        <div class="kpi-card"><div class="kpi-lbl">رسائل غير مقروءة</div><div class="kpi-val" style="color:var(--info);">${unreadMsgs}</div></div>
        <div class="kpi-card"><div class="kpi-lbl">استعلامات مرسلة</div><div class="kpi-val" style="color:var(--teal-text);">${(dash.recentQueries || []).length}</div></div>
      </div>

      ${(pendObs.length || pendReps.length) ? `
        <div class="card">
          <div class="card-head"><h3 class="card-title">👤 طلبات الانضمام المعلّقة (${pendObs.length + pendReps.length})</h3></div>
          ${pendObs.map((o) => `
            <div class="item-box">
              <div><span class="badge b-info">مراقب</span> <strong>${esc(o.full_name)}</strong></div>
              <div style="font-size:11.5px;color:var(--muted);">${esc(o.department || '')} ${esc(o.job_title || '')}</div>
              <div class="row-actions">
                <button type="button" class="btn btn-ok btn-sm" data-acc="observer::${esc(o.user_id)}::approved">موافقة</button>
                <button type="button" class="btn btn-err btn-sm" data-acc="observer::${esc(o.user_id)}::rejected">رفض</button>
              </div>
            </div>
          `).join('')}
          ${pendReps.map((r) => `
            <div class="item-box">
              <div><span class="badge b-teal">مخول مؤسسة</span> <strong>${esc(r.full_name)}</strong></div>
              <div style="font-size:11.5px;color:var(--muted);">${esc(r.institution_name)} — ${esc(r.job_title || '')}</div>
              <div class="row-actions">
                <button type="button" class="btn btn-ok btn-sm" data-acc="rep::${esc(r.user_id)}::approved">موافقة</button>
                <button type="button" class="btn btn-err btn-sm" data-acc="rep::${esc(r.user_id)}::rejected">رفض</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      <div class="card">
        <div class="card-head"><h3 class="card-title">🚨 بلاغات الشحّ والفائض العاجلة (${openAlerts} مفتوح)</h3></div>
        ${alerts.length ? alerts.slice(0, 20).map((al) => `
          <div class="item-box">
            <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
              <strong>${esc(al.material_name)}</strong>
              <span class="badge ${al.alert_type === 'surplus_expiry' ? 'b-ok' : 'b-err'}">${al.alert_type === 'surplus_expiry' ? 'فائض / صلاحية' : 'شحّ عاجل'}</span>
            </div>
            <div style="font-size:12px;color:var(--muted);">${esc(al.institution_name)} — ${esc(al.rep_full_name || '')}</div>
            <div style="font-size:12px;">الكمية: <b>${fmt(al.current_qty, 2)}</b> ${esc(al.unit || '')}${al.expiry_date ? ` • نفاذ: <span class="mono">${esc(al.expiry_date)}</span>` : ''}</div>
            ${al.notes ? `<div style="font-size:12px;">ملاحظة: ${esc(al.notes)}</div>` : ''}
            <div class="row-actions">
              <span class="badge ${al.status === 'open' ? 'b-err' : (al.status === 'reviewed' ? 'b-warn' : 'b-ok')}">${al.status === 'open' ? 'مفتوح' : (al.status === 'reviewed' ? 'مراجَع' : 'معالج')}</span>
              ${al.status === 'open' ? `<button type="button" class="btn btn-secondary btn-sm" data-al="${esc(al.id)}::reviewed">مراجعة</button>` : ''}
              ${al.status !== 'resolved' ? `<button type="button" class="btn btn-ok btn-sm" data-al="${esc(al.id)}::resolved">معالج</button>` : ''}
            </div>
          </div>
        `).join('') : '<div class="empty">لا توجد بلاغات عاجلة حالياً.</div>'}
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">✉️ رسائل المستخدمين (${unreadMsgs} غير مقروءة)</h3></div>
        ${msgs.length ? msgs.slice(0, 25).map((m) => `
          <div class="item-box" style="${m.status === 'unread' ? 'border-color:var(--info);' : ''}">
            <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
              <div><span class="badge ${m.app_kind === 'mobile' ? 'b-info' : 'b-ok'}">${m.app_kind === 'mobile' ? 'مراقب' : 'مخول'}</span> <strong>${esc(m.sender_name)}</strong></div>
              <span class="mono" style="font-size:10.5px;color:var(--muted);">${esc(String(m.created_at || '').slice(0, 10))}</span>
            </div>
            <div style="font-size:11.5px;color:var(--muted);">${esc(m.sender_org || '')}</div>
            <div style="font-size:12.5px;margin-top:4px;white-space:pre-wrap;">${esc(m.message_text)}</div>
            <div class="row-actions">
              ${m.status === 'unread' ? `<button type="button" class="btn btn-ok btn-sm" data-msg="${esc(m.id)}::read">تحديد كمقروء</button>` : '<span class="badge b-teal">مقروءة</span>'}
              <button type="button" class="btn btn-err btn-sm" data-msg-del="${esc(m.id)}">حذف</button>
            </div>
          </div>
        `).join('') : '<div class="empty">لا توجد رسائل حالياً.</div>'}
      </div>
    `;
  }

  function renderInquiriesTab() {
    const insts = (dash.institutions || []).filter((i) => i.active !== false);
    const q = inqInstSearch.trim().toLowerCase();
    const filteredInsts = insts.filter((i) => !q || String(i.name || '').toLowerCase().includes(q));
    const queries = dash.recentQueries || [];
    return `
      <div class="card">
        <div class="card-head">
          <h3 class="card-title">📨 إرسال استعلام أعمى مباشر</h3>
          <button type="button" class="btn btn-gold btn-sm" id="btn-open-transfer">💡 مقترح مناقلة</button>
        </div>
        <form id="form-dir-inquiry">
          <div class="field">
            <label>اسم المادة (مع إكمال تلقائي من القائمة)</label>
            <input type="text" class="input" id="di-mat" list="di-mat-list" required placeholder="ابدأ بكتابة اسم المادة...">
            <datalist id="di-mat-list">${catalogItems.slice(0, 400).map((m) => `<option value="${esc(m.nm || m.name || '')}">`).join('')}</datalist>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field"><label>الوحدة (اختياري)</label><input type="text" class="input" id="di-unit" placeholder="علبة / فيال"></div>
            <div class="field"><label>الرمز (اختياري)</label><input type="text" class="input ltr" id="di-code"></div>
          </div>
          <div class="field">
            <label>نوع الاستعلام</label>
            <select class="select" id="di-src">
              <option value="stock_check">جرد الرصيد الحالي (بدون كمية تحصيص)</option>
              <option value="allocation">تأكيد استلام تحصيص</option>
              <option value="purchase">تأكيد استلام مشتريات</option>
              <option value="transfer">تأكيد استلام مناقلة</option>
            </select>
          </div>
          <div class="field">
            <label>ملاحظة للمخول (اختياري)</label>
            <input type="text" class="input" id="di-note" placeholder="أي توضيح للمؤسسة">
          </div>
          <div class="field">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <label style="margin:0;">المؤسسات المستهدفة (<span id="di-sel-cnt">${selectedInstIds.size}</span>)</label>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn btn-secondary btn-sm" id="di-sel-all">تحديد الكل</button>
                <button type="button" class="btn btn-secondary btn-sm" id="di-clr-all">مسح</button>
              </div>
            </div>
            <input type="search" class="input" id="di-inst-search" placeholder="بحث في أسماء المؤسسات..." value="${esc(inqInstSearch)}" style="margin-bottom:6px;">
            <div class="inst-list" id="di-inst-list">
              ${filteredInsts.map((i) => `<label class="inst-chk"><input type="checkbox" class="di-chk" value="${esc(i.id)}"${selectedInstIds.has(i.id) ? ' checked' : ''}><span>${esc(i.name)}</span></label>`).join('')}
            </div>
          </div>
          <button type="submit" class="btn btn-primary btn-block">إرسال الاستعلام للمؤسسات المحددة</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head"><h3 class="card-title">📋 أحدث الاستعلامات والردود (${queries.length})</h3></div>
        ${queries.length ? queries.slice(0, 40).map((qr) => {
          const answered = qr.status === 'answered' || qr.reported_qty != null;
          const byLbl = qr.created_by_role === 'director' ? 'المدير' : (qr.created_by_role === 'observer' ? `مراقب: ${qr.created_by_name || ''}` : 'الحاسوب');
          return `
            <div class="item-box">
              <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                <strong>${esc(qr.material_name)}</strong>
                <span class="badge ${answered ? 'b-ok' : 'b-warn'}">${answered ? 'تم الرد ✓' : 'بانتظار الرد'}</span>
              </div>
              <div style="font-size:12px;color:var(--muted);">${esc(qr.institution_name)} • <span class="badge b-gold">${esc(byLbl)}</span></div>
              ${answered ? `<div style="font-size:12.5px;margin-top:4px;color:var(--ok);">الكمية المبلّغ عنها: <b>${fmt(qr.reported_qty, 2)}</b> ${esc(qr.unit || '')} (${esc(qr.event_date || '')}) — ${esc(qr.rep_full_name || '')}</div>` : ''}
            </div>
          `;
        }).join('') : '<div class="empty">لا توجد استعلامات بعد.</div>'}
      </div>
    `;
  }

  function renderAccountsTab() {
    const obsAll = dash.observers || [];
    const repsAll = dash.reps || [];
    const insts = (dash.institutions || []).filter((i) => !instSearch.trim() || String(i.name || '').toLowerCase().includes(instSearch.trim().toLowerCase()));
    const obs = obsAll.filter((o) => obsFilter === 'all' || o.status === obsFilter);
    const reps = repsAll.filter((r) => repFilter === 'all' || r.status === repFilter);
    return `
      <div class="tabs" style="grid-template-columns:repeat(3,1fr);">
        <button type="button" class="tab-btn${accSubTab === 'observers' ? ' active' : ''}" data-acc-tab="observers">المراقبون (${obsAll.length})</button>
        <button type="button" class="tab-btn${accSubTab === 'reps' ? ' active' : ''}" data-acc-tab="reps">المخولون (${repsAll.length})</button>
        <button type="button" class="tab-btn${accSubTab === 'insts' ? ' active' : ''}" data-acc-tab="insts">المؤسسات (${(dash.institutions || []).length})</button>
      </div>
      ${accSubTab === 'observers' ? `
        <div class="card">
          <div class="field">
            <select class="select" id="obs-filter">
              <option value="all"${obsFilter === 'all' ? ' selected' : ''}>كل الحالات</option>
              <option value="pending"${obsFilter === 'pending' ? ' selected' : ''}>بانتظار الموافقة</option>
              <option value="approved"${obsFilter === 'approved' ? ' selected' : ''}>مفعّل</option>
              <option value="suspended"${obsFilter === 'suspended' ? ' selected' : ''}>مجمّد</option>
            </select>
          </div>
          ${obs.length ? obs.map((o) => `
            <div class="item-box">
              <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                <strong>${esc(o.full_name)}</strong>
                <div>
                  <span class="badge ${o.status === 'approved' ? 'b-ok' : (o.status === 'pending' ? 'b-warn' : 'b-err')}">${o.status === 'approved' ? 'مفعّل' : (o.status === 'pending' ? 'معلّق' : (o.status === 'suspended' ? 'مجمّد' : 'مرفوض'))}</span>
                  ${o.can_create_inquiry ? '<span class="badge b-info">مخوّل استعلام ✓</span>' : ''}
                </div>
              </div>
              <div style="font-size:11.5px;color:var(--muted);">${esc(o.department || '')} ${esc(o.job_title || '')}</div>
              <div class="row-actions">
                ${o.status !== 'approved' ? `<button type="button" class="btn btn-ok btn-sm" data-acc="observer::${esc(o.user_id)}::approved">موافقة</button>` : ''}
                ${o.status === 'approved' ? `<button type="button" class="btn ${o.can_create_inquiry ? 'btn-primary' : 'btn-secondary'} btn-sm" data-perm="${esc(o.user_id)}::${o.can_create_inquiry ? '0' : '1'}">${o.can_create_inquiry ? 'إلغاء تخويل الاستعلام' : '+ تخويل استعلام'}</button>` : ''}
                ${o.status === 'approved' ? `<button type="button" class="btn btn-warn btn-sm" data-acc="observer::${esc(o.user_id)}::suspended">تجميد</button>` : ''}
                ${o.status === 'pending' ? `<button type="button" class="btn btn-err btn-sm" data-acc="observer::${esc(o.user_id)}::rejected">رفض</button>` : ''}
              </div>
            </div>
          `).join('') : '<div class="empty">لا يوجد مراقبون.</div>'}
        </div>
      ` : (accSubTab === 'reps' ? `
        <div class="card">
          <div class="field">
            <select class="select" id="rep-filter">
              <option value="all"${repFilter === 'all' ? ' selected' : ''}>كل الحالات</option>
              <option value="pending"${repFilter === 'pending' ? ' selected' : ''}>بانتظار الموافقة</option>
              <option value="approved"${repFilter === 'approved' ? ' selected' : ''}>مفعّل</option>
              <option value="suspended"${repFilter === 'suspended' ? ' selected' : ''}>مجمّد</option>
            </select>
          </div>
          ${reps.length ? reps.map((r) => `
            <div class="item-box">
              <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                <strong>${esc(r.full_name)}</strong>
                <span class="badge ${r.status === 'approved' ? 'b-ok' : (r.status === 'pending' ? 'b-warn' : 'b-err')}">${r.status === 'approved' ? 'مفعّل' : (r.status === 'pending' ? 'معلّق' : (r.status === 'suspended' ? 'مجمّد' : 'مرفوض'))}</span>
              </div>
              <div style="font-size:11.5px;color:var(--muted);">${esc(r.institution_name)} — ${esc(r.job_title || '')}</div>
              <div class="row-actions">
                ${r.status !== 'approved' ? `<button type="button" class="btn btn-ok btn-sm" data-acc="rep::${esc(r.user_id)}::approved">موافقة</button>` : ''}
                ${r.status === 'approved' ? `<button type="button" class="btn btn-warn btn-sm" data-acc="rep::${esc(r.user_id)}::suspended">تجميد</button>` : ''}
                ${r.status === 'pending' ? `<button type="button" class="btn btn-err btn-sm" data-acc="rep::${esc(r.user_id)}::rejected">رفض</button>` : ''}
              </div>
            </div>
          `).join('') : '<div class="empty">لا يوجد مخولون.</div>'}
        </div>
      ` : `
        <div class="card">
          <input type="search" class="input" id="inst-search" placeholder="بحث في المؤسسات..." value="${esc(instSearch)}" style="margin-bottom:8px;">
          ${insts.map((i) => `<div class="item-box" style="padding:8px 10px;"><strong>${esc(i.name)}</strong></div>`).join('')}
        </div>
      `)}
    `;
  }

  function renderSummaryTab() {
    const sum = dash.summary || {};
    const m = sum.metrics || {};
    const rows = Array.isArray(sum.items) ? sum.items : (Array.isArray(sum.cycles) ? sum.cycles : []);
    const q = sumSearch.trim().toLowerCase();
    const filtered = rows.filter((x) => !q || `${x.institutionName || ''} ${x.materialName || ''} ${x.materialCode || ''}`.toLowerCase().includes(q));
    return `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-lbl">إجمالي الدورات</div><div class="kpi-val">${fmt(m.totalCycles || rows.length)}</div></div>
        <div class="kpi-card"><div class="kpi-lbl">قريبة النفاذ (≤30ي)</div><div class="kpi-val" style="color:var(--err);">${fmt(m.nearStockout30d)}</div></div>
        <div class="kpi-card"><div class="kpi-lbl">فروقات استلام</div><div class="kpi-val" style="color:var(--warn);">${fmt(m.discrepancyCount)}</div></div>
        <div class="kpi-card"><div class="kpi-lbl">مؤسسات متابَعة</div><div class="kpi-val" style="color:var(--teal-text);">${fmt(m.totalInstitutionsTracked)}</div></div>
      </div>
      <div class="card">
        <input type="search" class="input" id="sum-search" placeholder="بحث باسم المؤسسة أو المادة..." value="${esc(sumSearch)}" style="margin-bottom:10px;">
        ${filtered.length ? filtered.slice(0, 60).map((it) => `
          <div class="item-box">
            <strong>${esc(it.materialName || '—')}</strong>
            <div style="font-size:12px;color:var(--muted);">${esc(it.institutionName || '')}</div>
            <div style="font-size:12px;margin-top:3px;">
              متبقٍ: <b>${fmt(it.lastRemainingQty, 1)}</b> • ADC: <b>${fmt(it.adc, 2)}</b> • تغطية: <b style="color:${Number(it.daysToStockout) <= 30 ? 'var(--err)' : 'var(--ok)'};">${fmt(it.daysToStockout, 0)} يوم</b>
            </div>
          </div>
        `).join('') : '<div class="empty">لا توجد بيانات منشورة مطابقة.</div>'}
      </div>
    `;
  }

  function bindCommonActions() {
    document.querySelectorAll('[data-acc]').forEach((btn) => {
      btn.onclick = async () => {
        const [kind, userId, status] = btn.dataset.acc.split('::');
        btn.disabled = true;
        try {
          await sbFetch('/rest/v1/rpc/nh_director_decide_account', {
            method: 'POST', body: { p_kind: kind, p_user_id: userId, p_status: status }
          });
          toast('تم تحديث حالة الحساب ✓');
          await loadDashboard(); render();
        } catch (e) { toast(translateErr(e.message)); btn.disabled = false; }
      };
    });
    document.querySelectorAll('[data-perm]').forEach((btn) => {
      btn.onclick = async () => {
        const [userId, flag] = btn.dataset.perm.split('::');
        btn.disabled = true;
        try {
          await sbFetch('/rest/v1/rpc/nh_director_set_observer_permission', {
            method: 'POST', body: { p_user_id: userId, p_can_create_inquiry: flag === '1' }
          });
          toast(flag === '1' ? 'تم تخويل المراقب لإنشاء الاستعلامات ✓' : 'تم إلغاء تخويل الاستعلام');
          await loadDashboard(); render();
        } catch (e) { toast(translateErr(e.message)); btn.disabled = false; }
      };
    });
    document.querySelectorAll('[data-al]').forEach((btn) => {
      btn.onclick = async () => {
        const [id, status] = btn.dataset.al.split('::');
        btn.disabled = true;
        try {
          await sbFetch('/rest/v1/rpc/nh_director_update_alert_status', { method: 'POST', body: { p_id: id, p_status: status } });
          toast('تم تحديث حالة البلاغ ✓');
          await loadDashboard(); render();
        } catch (e) { toast(translateErr(e.message)); btn.disabled = false; }
      };
    });
    document.querySelectorAll('[data-msg]').forEach((btn) => {
      btn.onclick = async () => {
        const [id, status] = btn.dataset.msg.split('::');
        btn.disabled = true;
        try {
          await sbFetch('/rest/v1/rpc/nh_director_update_support_status', { method: 'POST', body: { p_id: id, p_status: status, p_delete: false } });
          toast('تم تحديد الرسالة كمقروءة ✓');
          await loadDashboard(); render();
        } catch (e) { toast(translateErr(e.message)); btn.disabled = false; }
      };
    });
    document.querySelectorAll('[data-msg-del]').forEach((btn) => {
      btn.onclick = async () => {
        if (!window.confirm('حذف هذه الرسالة نهائياً؟')) return;
        try {
          await sbFetch('/rest/v1/rpc/nh_director_update_support_status', { method: 'POST', body: { p_id: btn.dataset.msgDel, p_status: 'read', p_delete: true } });
          toast('تم حذف الرسالة ✓');
          await loadDashboard(); render();
        } catch (e) { toast(translateErr(e.message)); }
      };
    });
  }

  function render() {
    updateHeader();
    const main = document.getElementById('app-main');
    if (!cfg) {
      main.innerHTML = '<div class="card empty">إعدادات الاتصال غير مكتملة — يرجى إعادة نشر التطبيق.</div>';
      return;
    }
    if (!session || !dash) {
      updateNavBadges();
      main.innerHTML = renderAuthView();
      document.getElementById('btn-auth-about').onclick = openAboutModal;
      const f = document.getElementById('form-dir-login');
      f.onsubmit = async (e) => {
        e.preventDefault();
        const email = normalizeEmail(document.getElementById('dl-user').value);
        const password = document.getElementById('dl-pass').value;
        if (!email) { toast('يرجى إدخال اسم مستخدم صالح'); return; }
        const btn = f.querySelector('button[type="submit"]');
        btn.disabled = true; btn.textContent = 'جاري الدخول...';
        try {
          const auth = await sbFetch('/auth/v1/token?grant_type=password', {
            method: 'POST', authToken: cfg.anonKey, body: { email, password }
          });
          saveSession(auth);
          await loadDashboard();
          render();
        } catch (err) {
          saveSession(null); dash = null;
          toast(translateErr(err.message));
          btn.disabled = false; btn.textContent = 'دخول إلى لوحة المدير';
        }
      };
      return;
    }

    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === activeTab));
    if (activeTab === 'alerts') main.innerHTML = renderAlertsTab();
    else if (activeTab === 'inquiries') { main.innerHTML = renderInquiriesTab(); ensureCatalogLoaded().then(() => { const dl = document.getElementById('di-mat-list'); if (dl) dl.innerHTML = catalogItems.slice(0, 400).map((m) => `<option value="${esc(m.nm || m.name || '')}">`).join(''); }); }
    else if (activeTab === 'accounts') main.innerHTML = renderAccountsTab();
    else main.innerHTML = renderSummaryTab();

    bindCommonActions();

    const diSearch = document.getElementById('di-inst-search');
    if (diSearch) diSearch.oninput = () => {
      inqInstSearch = diSearch.value;
      const listEl = document.getElementById('di-inst-list');
      const q = inqInstSearch.trim().toLowerCase();
      const filtered = (dash.institutions || []).filter((i) => i.active !== false && (!q || String(i.name || '').toLowerCase().includes(q)));
      if (listEl) {
        listEl.innerHTML = filtered.map((i) => `<label class="inst-chk"><input type="checkbox" class="di-chk" value="${esc(i.id)}"${selectedInstIds.has(i.id) ? ' checked' : ''}><span>${esc(i.name)}</span></label>`).join('');
        listEl.querySelectorAll('.di-chk').forEach((chk) => { chk.onchange = () => { if (chk.checked) selectedInstIds.add(chk.value); else selectedInstIds.delete(chk.value); const c = document.getElementById('di-sel-cnt'); if (c) c.textContent = selectedInstIds.size; }; });
      }
    };
    document.querySelectorAll('.di-chk').forEach((chk) => {
      chk.onchange = () => { if (chk.checked) selectedInstIds.add(chk.value); else selectedInstIds.delete(chk.value); const c = document.getElementById('di-sel-cnt'); if (c) c.textContent = selectedInstIds.size; };
    });
    const selAll = document.getElementById('di-sel-all');
    if (selAll) selAll.onclick = () => {
      document.querySelectorAll('.di-chk').forEach((chk) => { chk.checked = true; selectedInstIds.add(chk.value); });
      const c = document.getElementById('di-sel-cnt'); if (c) c.textContent = selectedInstIds.size;
    };
    const clrAll = document.getElementById('di-clr-all');
    if (clrAll) clrAll.onclick = () => { selectedInstIds.clear(); render(); };
    const fInq = document.getElementById('form-dir-inquiry');
    if (fInq) fInq.onsubmit = async (e) => {
      e.preventDefault();
      if (!selectedInstIds.size) { toast('يرجى اختيار مؤسسة واحدة على الأقل'); return; }
      const mat = document.getElementById('di-mat').value.trim();
      const btn = fInq.querySelector('button[type="submit"]');
      btn.disabled = true; btn.textContent = 'جاري الإرسال...';
      try {
        const r = await sbFetch('/rest/v1/rpc/nh_director_create_inquiry', {
          method: 'POST',
          body: {
            p_institution_ids: Array.from(selectedInstIds),
            p_material_name: mat,
            p_material_code: document.getElementById('di-code').value.trim(),
            p_unit: document.getElementById('di-unit').value.trim(),
            p_source_type: document.getElementById('di-src').value,
            p_prompt_note: document.getElementById('di-note').value.trim(),
            p_year: String(new Date().getFullYear())
          }
        });
        selectedInstIds.clear();
        toast(`تم إرسال الاستعلام إلى ${r.createdCount || 0} مؤسسة ✓`);
        await loadDashboard(); render();
      } catch (err) { toast(translateErr(err.message)); btn.disabled = false; btn.textContent = 'إرسال الاستعلام للمؤسسات المحددة'; }
    };

    const trBtn = document.getElementById('btn-open-transfer');
    if (trBtn) trBtn.onclick = () => {
      const opts = (dash.institutions || []).map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
      openModal('إرسال مقترح مناقلة استرشادي', `
        <div class="notice n-info">رسالة استرشادية باتجاه واحد فقط — أسفلها عبارة «يرجى اتباع الإجراءات المعتمدة في حال رغبتكم بالمناقلة.»</div>
        <div class="field"><label>المؤسسة المستهدفة</label><select class="select" id="tm-rec">${opts}</select></div>
        <div class="field"><label>اسم المادة</label><input type="text" class="input" id="tm-mat" required></div>
        <div class="field"><label>الكمية المقترحة</label><input type="number" min="0" step="any" class="input ltr" id="tm-qty" value="0"></div>
        <div class="field"><label>اسم المؤسسة المانحة (اختياري)</label><input type="text" class="input" id="tm-donor"></div>
        <div class="field"><label>ملاحظة (اختياري)</label><input type="text" class="input" id="tm-note"></div>
        <button type="button" class="btn btn-gold btn-block" id="tm-send">إرسال المقترح</button>
      `, (mb) => {
        mb.querySelector('#tm-send').onclick = async () => {
          const mat = mb.querySelector('#tm-mat').value.trim();
          if (!mat) { toast('أدخل اسم المادة'); return; }
          try {
            await sbFetch('/rest/v1/rpc/nh_director_send_transfer_notice', {
              method: 'POST',
              body: {
                p_recipient_institution_id: mb.querySelector('#tm-rec').value,
                p_material_name: mat,
                p_suggested_qty: Number(mb.querySelector('#tm-qty').value) || 0,
                p_donor_institution_name: mb.querySelector('#tm-donor').value.trim(),
                p_director_note: mb.querySelector('#tm-note').value.trim()
              }
            });
            closeModal(); toast('تم إرسال مقترح المناقلة ✓');
          } catch (e) { toast(translateErr(e.message)); }
        };
      });
    };

    document.querySelectorAll('[data-acc-tab]').forEach((b) => { b.onclick = () => { accSubTab = b.dataset.accTab; render(); }; });
    const of = document.getElementById('obs-filter'); if (of) of.onchange = () => { obsFilter = of.value; render(); };
    const rf = document.getElementById('rep-filter'); if (rf) rf.onchange = () => { repFilter = rf.value; render(); };
    const is = document.getElementById('inst-search'); if (is) is.oninput = () => { instSearch = is.value; render(); };
    const ss = document.getElementById('sum-search'); if (ss) ss.oninput = () => { sumSearch = ss.value; render(); };
  }

  async function init() {
    if (sGet(THEME_KEY) === 'dark') applyTheme(true);
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.onclick = () => { activeTab = b.dataset.tab; render(); };
    });
    const abOv = document.getElementById('dir-about-overlay');
    document.getElementById('dir-about-close').onclick = () => abOv.classList.add('hidden');
    abOv.onclick = (e) => { if (e.target === abOv) abOv.classList.add('hidden'); };
    const mdOv = document.getElementById('dir-modal-overlay');
    document.getElementById('dir-modal-close').onclick = closeModal;
    mdOv.onclick = (e) => { if (e.target === mdOv) closeModal(); };

    if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol)) {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((r) => { try { r.update(); } catch (e) {} }).catch(() => {});
    }
    await loadConfig();
    if (cfg) {
      session = loadStoredSession();
      if (session) {
        try { await loadDashboard(); } catch (e) { saveSession(null); dash = null; toast(translateErr(e.message)); }
      }
    }
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
