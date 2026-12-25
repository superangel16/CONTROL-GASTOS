if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const LS_KEY = 'control_gastos_cfg_v1';
const CHART_COLORS = ['#10b981', '#0ea5e9', '#f59e0b', '#a855f7', '#ec4899', '#14b8a6', '#f97316', '#6366f1', '#84cc16', '#64748b'];

const state = {
  cfg: loadLocalCfg(),
  data: null,
  selectedAccount: '',
  selectedSubcentro: '',
  capturedBase64: '',
  recognition: null,
  isRecording: false,
  saveQueue: [],
  flushingQueue: false,
  flushTimer: null,
  histPreset: 'month',
  chartCurrency: 'DOP',
  movSubView: 'gastos',
  editingTx: null,
  currentEmailSearchQuery: ''
};

function loadLocalCfg() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch (e) { return {}; }
}
function saveLocalCfg(patch) {
  state.cfg = Object.assign({}, state.cfg, patch);
  localStorage.setItem(LS_KEY, JSON.stringify(state.cfg));
}

function toast(msg, ms = 2600) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function fmtMoney(n, mon = 'DOP') {
  const val = Number(n) || 0;
  const sign = val < 0 ? '-' : '';
  const prefix = mon === 'USD' ? 'US$ ' : 'RD$ ';
  return sign + prefix + Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function setSyncStatus(txt) {
  document.getElementById('syncStatus').textContent = txt;
}

// ============================================================================
// TEMA CLARO / OSCURO / AUTOMÁTICO
// ============================================================================
function applyTheme(mode) {
  const m = (mode === 'light' || mode === 'dark') ? mode : 'auto';
  document.documentElement.setAttribute('data-theme', m);
  saveLocalCfg({ theme: m });

  const isLight = m === 'light' || (m === 'auto' && window.matchMedia('(prefers-color-scheme: light)').matches);
  const meta = document.getElementById('metaThemeColor');
  if (meta) meta.setAttribute('content', isLight ? '#ffffff' : '#0b1120');

  const btnQuick = document.getElementById('btnThemeQuick');
  if (btnQuick) btnQuick.textContent = m === 'light' ? '☀️' : (m === 'dark' ? '🌙' : '🌓');

  document.querySelectorAll('#themeSelectorGrid button').forEach(b => {
    b.classList.toggle('selected', b.dataset.themeVal === m);
  });
}

function cycleThemeQuick() {
  const cur = state.cfg.theme || 'auto';
  const next = cur === 'auto' ? 'light' : (cur === 'light' ? 'dark' : 'auto');
  applyTheme(next);
  toast(next === 'auto' ? 'Tema: Automático (teléfono)' : (next === 'light' ? 'Tema: Modo Claro' : 'Tema: Modo Oscuro'), 1800);
}

// ============================================================================
// VISOR INSTANTÁNEO DE CORREO ORIGINAL + ENLACE DIRECTO GMAIL (v1.3)
// ============================================================================
async function openEmailViewer(gmailId) {
  if (!gmailId) { toast('Este movimiento no proviene de un correo.'); return; }
  const modal = document.getElementById('emailModal');
  const subjEl = document.getElementById('emailModalSubj');
  const metaEl = document.getElementById('emailModalMeta');
  const frame = document.getElementById('emailFrame');
  const openBtn = document.getElementById('btnEmailOpenGmail');

  subjEl.textContent = 'Cargando correo original...';
  metaEl.textContent = 'Consultando Gmail...';
  frame.srcdoc = '<div style="font-family:sans-serif;padding:20px;color:#475569;">Cargando contenido exacto del correo...</div>';
  openBtn.href = '#';
  modal.classList.remove('hidden');

  try {
    const mail = await apiCall('getEmailDetail', { gmailId: String(gmailId) });
    subjEl.textContent = mail.subject || '(Sin asunto)';
    metaEl.textContent = `${mail.from} · ${mail.date}`;
    state.currentEmailSearchQuery = mail.searchQuery || mail.subject || '';

    // Construir URL móvil directa de Gmail Web (conversación exacta) con fallback a permalink
    const auth = mail.userEmail ? ('?authuser=' + encodeURIComponent(mail.userEmail)) : '';
    const exactUrl = mail.threadId
      ? `https://mail.google.com/mail/mu/mp/${auth}#cv/All/${encodeURIComponent(mail.threadId)}`
      : (mail.permalink || `https://mail.google.com/mail/${auth}#all/${encodeURIComponent(gmailId)}`);
    openBtn.href = exactUrl;

    // Renderizar HTML limpio en iframe aislado (muestra las tablas exactas de APAP, Promerica, BSC, etc.)
    const safeHtml = mail.htmlBody
      ? `<base target="_blank"><style>body{font-family:-apple-system,sans-serif;font-size:13px;margin:10px;color:#0f172a;word-break:break-word;}img{max-width:100%;height:auto;}table{max-width:100%!important;}</style>${mail.htmlBody.replace(/<script[\s\S]*?<\/script>/gi, '')}`
      : `<pre style="font-family:sans-serif;white-space:pre-wrap;padding:12px;">${escapeHtml(mail.plainBody || '')}</pre>`;
    frame.srcdoc = safeHtml;
  } catch (err) {
    subjEl.textContent = 'No se pudo cargar el correo';
    metaEl.textContent = err.message;
    frame.srcdoc = `<div style="font-family:sans-serif;padding:16px;color:#b91c1c;">${escapeHtml(err.message)}</div>`;
  }
}

// ============================================================================
// COMUNICACIÓN CON GOOGLE APPS SCRIPT
// ============================================================================
async function apiCall(action, payload = {}) {
  if (!state.cfg.url || !state.cfg.token) {
    throw new Error('Configura tu URL y Token en ⚙️ Ajustes.');
  }
  const resp = await fetch(state.cfg.url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: state.cfg.token, action: action, payload: payload })
  });
  const json = await resp.json();
  if (!json.ok) throw new Error(json.error || 'Error en el servidor');
  return json.data;
}

async function syncAll(silent = false) {
  if (!state.cfg.url || !state.cfg.token) {
    document.getElementById('setupBanner').classList.remove('hidden');
    return;
  }
  document.getElementById('setupBanner').classList.add('hidden');
  setSyncStatus('Sincronizando...');
  try {
    state.data = await apiCall('getInitData');
    renderAll();
    const t = new Date().toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });
    setSyncStatus('En línea · ' + t);
    if (!silent) toast('Datos actualizados');
  } catch (err) {
    setSyncStatus('Error de conexión');
    toast(err.message, 4500);
  }
}

// ============================================================================
// CUENTAS Y SUBCUENTAS DINÁMICAS
// ============================================================================
function getCuentasList() {
  return (state.data && state.data.cuentas) || [
    { ID_Cuenta: 'AGUDELO', Nombre: 'Agudelo Construcciones', Usa_Subcentro: 'SI', Subcentros_CSV: 'East Town,Aura Boulevard,Epic River,White Sands Ocean Villas,Hanna Loft,Sunset Garden,General' },
    { ID_Cuenta: 'YORKIS', Nombre: 'Mudanza Yorkis', Usa_Subcentro: 'NO', Subcentros_CSV: '' },
    { ID_Cuenta: 'BREA', Nombre: 'Transporte Brea', Usa_Subcentro: 'NO', Subcentros_CSV: '' },
    { ID_Cuenta: 'PRESTAMOS', Nombre: 'Préstamos / Financiamiento', Usa_Subcentro: 'NO', Subcentros_CSV: '' },
    { ID_Cuenta: 'PERSONAL', Nombre: 'Personal (Ángel)', Usa_Subcentro: 'SI', Subcentros_CSV: 'Comida,Supermercado,Hijo/a,Regalos,Combustible,Vehículo,Hogar / Servicios,Salud / Gym,Suscripciones,Entretenimiento,Otros' }
  ];
}

function getSubcentrosForAccount(accountObj) {
  if (!accountObj) return [];
  if (accountObj.Usa_Subcentro !== 'SI' && !accountObj.Subcentros_CSV) return [];
  return String(accountObj.Subcentros_CSV || '').split(',').map(s => s.trim()).filter(Boolean);
}

function findAccountByName(name) {
  return getCuentasList().find(c => c.Nombre === name) || null;
}

// ============================================================================
// RENDERIZADO GENERAL
// ============================================================================
function renderAll() {
  if (!state.data) return;
  const d = state.data;

  updateBadgesAndKPIs();

  // Banner alertas vencimiento SOLO para cortes realmente IMPAGOS
  const dueBanner = document.getElementById('dueBanner');
  if (d.alertasVencimiento && d.alertasVencimiento.length) {
    dueBanner.innerHTML = d.alertasVencimiento.map(a => {
      const daysTxt = a.diasRestantes < 0 ? `Vencido hace ${Math.abs(a.diasRestantes)}d` : (a.diasRestantes === 0 ? 'Vence HOY' : `En ${a.diasRestantes}d`);
      const parts = [];
      if (a.pendienteDop > 5) parts.push(fmtMoney(a.pendienteDop, 'DOP'));
      if (a.pendienteUsd > 0.5) parts.push(fmtMoney(a.pendienteUsd, 'USD'));
      const label = a.estadoPago === 'Pago_Parcial' ? 'Saldo restante' : 'Pago próximo';
      return `⚠️ <b>${label} (${daysTxt}):</b> ${escapeHtml(a.banco)} *${a.ultimos4} vence ${a.fechaLimite} · <b>${parts.join(' / ')}</b>`;
    }).join('<br/>');
    dueBanner.classList.remove('hidden');
  } else {
    dueBanner.classList.add('hidden');
  }

  const selOrig = document.getElementById('selOrigenFondo');
  const prevOrig = selOrig.value;
  selOrig.innerHTML = '<option value="">Origen del pago: Detectar automático (o Efectivo)</option><option value="Efectivo">Efectivo en mano</option>';
  (d.productos || []).forEach(pr => {
    const label = `${pr.Banco} ${pr.Nombre_Producto}${pr.Ultimos_4 ? ' *' + pr.Ultimos_4 : ''}`;
    const opt = document.createElement('option');
    opt.value = label; opt.textContent = label;
    selOrig.appendChild(opt);
  });
  selOrig.value = prevOrig;

  const fltCuenta = document.getElementById('fltCuenta');
  const prevFlt = fltCuenta.value;
  fltCuenta.innerHTML = '<option value="">Todas las cuentas</option>';
  getCuentasList().forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.Nombre; opt.textContent = c.Nombre;
    fltCuenta.appendChild(opt);
  });
  fltCuenta.value = prevFlt;
  updateHistorySubFilter();

  renderCaptureAccounts();
  renderPendientes();
  renderMovimientos();
  renderFlujos();
  renderEstados();
  renderResumen();

  const ag = getCuentasList().find(c => c.ID_Cuenta === 'AGUDELO');
  if (ag) document.getElementById('cfgAgudeloProjs').value = ag.Subcentros_CSV || '';
  const per = getCuentasList().find(c => c.ID_Cuenta === 'PERSONAL');
  if (per) document.getElementById('cfgPersonalSubs').value = per.Subcentros_CSV || '';
  if (d.fechaInicio) document.getElementById('cfgStartDate').value = d.fechaInicio;
  if (d.geminiModel) document.getElementById('cfgGeminiModel').value = d.geminiModel;
}

function updateBadgesAndKPIs() {
  if (!state.data) return;
  const pCount = (state.data.pendientes || []).length;
  const bPend = document.getElementById('navBadgePend');
  bPend.textContent = pCount;
  bPend.classList.toggle('hidden', pCount === 0);

  // Badge de Estados solo cuenta los pendientes de desbloquear o los no pagados con pendientes
  const eCount = (state.data.estados || []).filter(e =>
    e.Estado_Proceso === 'Pendiente_Desbloqueo' ||
    (e.Estado_Proceso === 'Con_Pendientes' && e.Estado_Pago !== 'Pagado' && e.Estado_Pago !== 'Pagado_Manual')
  ).length;
  const bEst = document.getElementById('navBadgeEst');
  bEst.textContent = eCount;
  bEst.classList.toggle('hidden', eCount === 0);

  document.getElementById('kpiPending').textContent = pCount;
  document.getElementById('kpiCash').textContent = fmtMoney(state.data.saldoEfectivo, 'DOP');
}

// ============================================================================
// TAB 1: CAPTURA RÁPIDA
// ============================================================================
function renderCaptureAccounts() {
  const grid = document.getElementById('captureAccountsGrid');
  const cuentas = getCuentasList();
  grid.innerHTML = '';

  cuentas.forEach(c => {
    const btn = document.createElement('button');
    btn.className = 'acct-btn' + (state.selectedAccount === c.Nombre ? ' selected' : '');
    btn.textContent = c.Nombre;
    btn.onclick = () => {
      state.selectedAccount = c.Nombre;
      state.selectedSubcentro = '';
      renderCaptureAccounts();
      const subs = getSubcentrosForAccount(c);
      const drawer = document.getElementById('captureSubDrawer');
      if (subs.length) {
        drawer.classList.remove('hidden');
        drawer.classList.toggle('personal', c.ID_Cuenta === 'PERSONAL');
        document.getElementById('captureSubTitle').textContent =
          c.ID_Cuenta === 'AGUDELO' ? 'Proyecto de Agudelo:' : `Subcuenta de ${c.Nombre}:`;
        renderCaptureSubDrawer(subs);
      } else {
        drawer.classList.add('hidden');
      }
    };
    grid.appendChild(btn);
  });
}

function renderCaptureSubDrawer(subs) {
  const pGrid = document.getElementById('captureSubGrid');
  pGrid.innerHTML = '';
  subs.forEach(sub => {
    const btn = document.createElement('button');
    btn.className = 'acct-btn sm' + (state.selectedSubcentro === sub ? ' selected' : '');
    btn.textContent = sub;
    btn.onclick = () => { state.selectedSubcentro = sub; renderCaptureSubDrawer(subs); };
    pGrid.appendChild(btn);
  });
}

// ============================================================================
// TAB 2: PENDIENTES — CLASIFICACIÓN INSTANTÁNEA + VISOR DE CORREO EXACTO
// ============================================================================
function renderPendientes() {
  const list = document.getElementById('pendientesList');
  const items = (state.data && state.data.pendientes) || [];
  if (!items.length) {
    list.innerHTML = '<div class="card" style="text-align:center; color:var(--accent-text);">✅ Todo clasificado y al día. Cero consumos huérfanos.</div>';
    return;
  }

  const cuentas = getCuentasList();
  list.innerHTML = '';

  items.forEach(tx => {
    const isFee = tx.Estado_Conciliacion === 'Cargo_Oculto';
    const isIncome = tx.Tipo_Operacion === 'Ingreso_Reembolso';
    const card = document.createElement('div');
    card.className = 'tx-card' + (isFee ? ' fee' : (isIncome ? ' income' : ''));
    const badgeClass = isFee ? 'danger' : (isIncome ? 'ok' : (tx.Estado_Conciliacion === 'Diferencia_Monto' ? 'warn' : ''));
    const badgeLabel = isFee ? 'CARGO OCULTO' : (isIncome ? 'DESDE AGUDELO' : (tx.Tipo_Operacion === 'Transferencia' ? 'TRANSFERENCIA' : 'PENDIENTE'));
    const horaClean = (tx.Hora && String(tx.Hora).indexOf('1899') === -1) ? (' ' + tx.Hora) : '';

    card.innerHTML = `
      <div class="tx-head">
        <div>
          <div style="font-weight:700; font-size:0.95rem;">${escapeHtml(tx.Comercio_Limpio || tx.Comercio_Banco)}</div>
          <div class="tx-meta">
            ${escapeHtml(tx.Fecha_Consumo)}${escapeHtml(horaClean)} · ${escapeHtml(tx.Origen_Fondo)}
            ${tx.Notas ? '<br/><i>' + escapeHtml(tx.Notas) + '</i>' : ''}
          </div>
        </div>
        <div style="text-align:right;">
          <div class="tx-amt ${tx.Moneda === 'USD' ? 'usd' : (isIncome ? 'pos' : '')}">${isIncome ? '+' : ''}${fmtMoney(tx.Monto_Original, tx.Moneda)}</div>
          <div class="tx-actions">
            <span class="badge ${badgeClass}">${badgeLabel}</span>
            ${tx.ID_Gmail ? `<button class="mini-link" data-mail="${escapeHtml(tx.ID_Gmail)}">📧 Correo</button>` : ''}
          </div>
        </div>
      </div>
      <div class="chip-grid" data-mov="${tx.ID_Mov}"></div>
      <div class="sub-drawer hidden" id="sub-${tx.ID_Mov}"></div>
    `;

    const mailBtn = card.querySelector('[data-mail]');
    if (mailBtn) mailBtn.onclick = () => openEmailViewer(mailBtn.dataset.mail);

    const grid = card.querySelector('.chip-grid');
    if (isIncome) {
      const bReemb = document.createElement('button');
      bReemb.className = 'acct-btn sm';
      bReemb.style.borderColor = 'var(--accent)'; bReemb.style.color = 'var(--accent-text)';
      bReemb.textContent = '✅ Es Reembolso Agudelo';
      bReemb.onclick = () => classifyInstant(tx, 'Agudelo Construcciones', 'Reembolso Recibido', false, card);
      grid.appendChild(bReemb);

      const bSal = document.createElement('button');
      bSal.className = 'acct-btn sm';
      bSal.textContent = '💼 Pago / Ingreso Personal';
      bSal.onclick = () => classifyInstant(tx, 'Personal (Ángel)', 'Ingreso', false, card);
      grid.appendChild(bSal);

      const bIgn = document.createElement('button');
      bIgn.className = 'acct-btn sm';
      bIgn.textContent = '⇄ Mover a Entre Cuentas';
      bIgn.onclick = () => classifyInstant(tx, '', '', true, card);
      grid.appendChild(bIgn);
    } else {
      cuentas.forEach(c => {
        const b = document.createElement('button');
        b.className = 'acct-btn sm';
        b.textContent = c.Nombre.replace(' Construcciones', '').replace(' / Financiamiento', '').replace(' (Ángel)', '');
        b.onclick = () => {
          const subs = getSubcentrosForAccount(c);
          if (subs.length) {
            const sub = card.querySelector('#sub-' + tx.ID_Mov);
            sub.classList.remove('hidden');
            sub.classList.toggle('personal', c.ID_Cuenta === 'PERSONAL');
            sub.innerHTML = `<div class="topbar-sub" style="margin-bottom:6px; color:${c.ID_Cuenta === 'PERSONAL' ? 'var(--accent-text)' : 'var(--accent-2-text)'};">${c.ID_Cuenta === 'AGUDELO' ? 'Proyecto Agudelo:' : 'Subcuenta Personal:'}</div><div class="chip-grid"></div>`;
            const sg = sub.querySelector('.chip-grid');
            subs.forEach(pr => {
              const pb = document.createElement('button');
              pb.className = 'acct-btn sm';
              pb.textContent = pr;
              pb.onclick = () => classifyInstant(tx, c.Nombre, pr, false, card);
              sg.appendChild(pb);
            });
          } else {
            classifyInstant(tx, c.Nombre, '', false, card);
          }
        };
        grid.appendChild(b);
      });

      const bFlow = document.createElement('button');
      bFlow.className = 'acct-btn sm';
      bFlow.style.borderColor = 'var(--warn)'; bFlow.style.color = 'var(--warn-text)';
      bFlow.textContent = '⇄ Entre Cuentas / Pago TC';
      bFlow.onclick = () => classifyInstant(tx, '', '', true, card);
      grid.appendChild(bFlow);
    }

    list.appendChild(card);
  });
}

function classifyInstant(tx, cuenta, subcentro, moverAFlujos, cardEl) {
  if (cardEl) {
    cardEl.classList.add('dismissing');
    setTimeout(() => cardEl.remove(), 140);
  }

  state.data.pendientes = (state.data.pendientes || []).filter(m => m.ID_Mov !== tx.ID_Mov);

  if (moverAFlujos) {
    state.data.historial = (state.data.historial || []).filter(m => m.ID_Mov !== tx.ID_Mov);
    state.data.flujos = state.data.flujos || [];
    state.data.flujos.unshift({
      ID_Flujo: 'FLJ-' + String(tx.ID_Mov).replace(/^MOV-/, ''),
      Fecha: tx.Fecha_Consumo, Hora: tx.Hora,
      Tipo_Flujo: /pago tc|tarjeta/i.test(tx.Comercio_Banco) ? 'Pago_TC' : 'Transferencia_Interna',
      Banco_Origen: tx.Origen_Fondo, Producto_Origen: tx.Origen_Fondo,
      Banco_Destino: '', Producto_Destino: tx.Comercio_Limpio || tx.Comercio_Banco,
      Descripcion: tx.Comercio_Limpio || tx.Comercio_Banco,
      Monto: tx.Monto_Original, Moneda: tx.Moneda, ID_Gmail: tx.ID_Gmail, Notas: tx.Notas
    });
  } else {
    const histMatch = (state.data.historial || []).find(m => m.ID_Mov === tx.ID_Mov);
    const prop = tx.Propiedad_Fondo || 'Personal_Mixta';
    const esReemb = (cuenta && cuenta !== 'Personal (Ángel)' && prop === 'Personal_Mixta' &&
      tx.Tipo_Operacion !== 'Ingreso_Reembolso' && tx.Tipo_Operacion !== 'Pago_TC' && tx.Tipo_Operacion !== 'Credito_Devolucion') ? 'SI' : 'NO';
    if (histMatch) {
      histMatch.Cuenta_Destino = cuenta;
      histMatch.Subcentro = subcentro || '';
      histMatch.Es_Reembolsable = esReemb;
      histMatch.Estado_Reembolso = esReemb === 'SI' ? 'Pendiente' : 'N/A';
      histMatch.Estado_Conciliacion = 'Conciliado_Alerta';
    }
  }

  recomputeLocalReembolsos();
  updateBadgesAndKPIs();
  renderMovimientos();
  renderFlujos();
  renderResumen();
  if (!state.data.pendientes.length) setTimeout(renderPendientes, 160);

  state.saveQueue.push({
    txBackup: tx,
    payload: { movId: tx.ID_Mov, cuentaDestino: cuenta, subcentro: subcentro || '', moverAFlujos: Boolean(moverAFlujos) }
  });
  scheduleQueueFlush();
}

function scheduleQueueFlush() {
  setSyncStatus(`Guardando (${state.saveQueue.length})...`);
  clearTimeout(state.flushTimer);
  state.flushTimer = setTimeout(flushSaveQueue, 350);
}

async function flushSaveQueue() {
  if (state.flushingQueue || !state.saveQueue.length) return;
  state.flushingQueue = true;
  const batch = state.saveQueue.splice(0, 15);
  setSyncStatus(`Guardando (${batch.length})...`);
  try {
    await apiCall('classifyBatch', { items: batch.map(b => b.payload) });
    if (state.saveQueue.length) {
      state.flushingQueue = false;
      flushSaveQueue();
    } else {
      const t = new Date().toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });
      setSyncStatus('Guardado ✓ · ' + t);
      state.flushingQueue = false;
    }
  } catch (err) {
    batch.forEach(b => state.data.pendientes.unshift(b.txBackup));
    renderPendientes(); updateBadgesAndKPIs();
    setSyncStatus('Error al guardar');
    toast('No se pudo guardar: ' + err.message, 4500);
    state.flushingQueue = false;
  }
}

function recomputeLocalReembolsos() {
  const map = {};
  (state.data.historial || []).forEach(m => {
    if (m.Es_Reembolsable === 'SI' && m.Estado_Reembolso === 'Pendiente' && m.Cuenta_Destino) {
      const k = m.Cuenta_Destino;
      if (!map[k]) map[k] = { empresa: k, dop: 0, usd: 0, count: 0 };
      const amt = parseFloat(m.Monto_Original) || 0;
      if (String(m.Moneda).toUpperCase() === 'USD') map[k].usd += amt; else map[k].dop += amt;
      map[k].count++;
    }
  });
  state.data.reembolsos = Object.values(map);
}

// ============================================================================
// TAB 3: MOVIMIENTOS — FILTROS, ORDEN, GRÁFICOS Y CRÉDITOS/DEVOLUCIONES
// ============================================================================
function getPresetDateRange(preset) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const fmt = (dt) => `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;
  if (preset === 'today') return { desde: fmt(now), hasta: fmt(now) };
  if (preset === '7d') return { desde: fmt(new Date(y, m, d - 6)), hasta: fmt(now) };
  if (preset === 'month') return { desde: fmt(new Date(y, m, 1)), hasta: fmt(now) };
  if (preset === 'prevmonth') return { desde: fmt(new Date(y, m - 1, 1)), hasta: fmt(new Date(y, m, 0)) };
  if (preset === 'custom') return { desde: document.getElementById('fltDesde').value || '', hasta: document.getElementById('fltHasta').value || '' };
  return { desde: '', hasta: '' };
}

function updateHistorySubFilter() {
  const ctaName = document.getElementById('fltCuenta').value;
  const subSel = document.getElementById('fltSubcentro');
  const subs = getSubcentrosForAccount(findAccountByName(ctaName));
  if (subs.length) {
    const prev = subSel.value;
    subSel.innerHTML = `<option value="">Todas (${ctaName === 'Agudelo Construcciones' ? 'Proyectos' : 'Subcuentas'})</option>`;
    subs.forEach(s => { const opt = document.createElement('option'); opt.value = s; opt.textContent = s; subSel.appendChild(opt); });
    subSel.value = subs.includes(prev) ? prev : '';
    subSel.classList.remove('hidden');
  } else {
    subSel.value = ''; subSel.classList.add('hidden');
  }
}

function sortList(arr, sortKey, dateField, amtField, nameField) {
  const copy = arr.slice();
  copy.sort((a, b) => {
    const da = String(a[dateField] || '') + ' ' + String(a.Hora || '');
    const db = String(b[dateField] || '') + ' ' + String(b.Hora || '');
    const aa = parseFloat(a[amtField]) || 0;
    const ab = parseFloat(b[amtField]) || 0;
    const na = String(a[nameField] || a.Comercio_Banco || '').toLowerCase();
    const nb = String(b[nameField] || b.Comercio_Banco || '').toLowerCase();
    if (sortKey === 'fecha_asc') return da.localeCompare(db);
    if (sortKey === 'monto_desc') return ab - aa;
    if (sortKey === 'monto_asc') return aa - ab;
    if (sortKey === 'nombre_asc') return na.localeCompare(nb);
    return db.localeCompare(da);
  });
  return copy;
}

function renderMovimientos() {
  const listEl = document.getElementById('movimientosList');
  if (!state.data) return;
  const all = state.data.historial || [];
  const { desde, hasta } = getPresetDateRange(state.histPreset);
  const cta = document.getElementById('fltCuenta').value;
  const sub = document.getElementById('fltSubcentro').value;
  const q = (document.getElementById('fltBuscar').value || '').toLowerCase().trim();
  const orden = document.getElementById('fltOrden').value;

  const filtered = all.filter(m => {
    const fc = String(m.Fecha_Consumo || '');
    if (desde && fc < desde) return false;
    if (hasta && fc > hasta) return false;
    if (cta && m.Cuenta_Destino !== cta) return false;
    if (sub && m.Subcentro !== sub) return false;
    if (q) {
      const hay = `${m.Comercio_Limpio} ${m.Comercio_Banco} ${m.Notas} ${m.Origen_Fondo} ${m.Subcentro} ${m.Cuenta_Destino}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Los créditos/devoluciones tienen monto negativo, así que restan correctamente del gasto neto
  let sumDop = 0, sumUsd = 0;
  filtered.forEach(m => {
    if (m.Tipo_Operacion === 'Ingreso_Reembolso') return;
    const amt = parseFloat(m.Monto_Original) || 0;
    if (String(m.Moneda).toUpperCase() === 'USD') sumUsd += amt;
    else sumDop += amt;
  });

  document.getElementById('histCountLabel').textContent = `Neto DOP (${filtered.length} mov.)`;
  document.getElementById('histSumDop').textContent = fmtMoney(sumDop, 'DOP');
  document.getElementById('histSumUsd').textContent = fmtMoney(sumUsd, 'USD');

  renderDistributionChart(filtered, cta);

  const sorted = sortList(filtered, orden, 'Fecha_Consumo', 'Monto_Original', 'Comercio_Limpio');
  if (!sorted.length) {
    listEl.innerHTML = '<div class="card topbar-sub" style="text-align:center;">No hay movimientos con esos filtros.</div>';
    return;
  }

  listEl.innerHTML = '';
  sorted.slice(0, 150).forEach(tx => {
    const isCredit = tx.Tipo_Operacion === 'Credito_Devolucion' || (parseFloat(tx.Monto_Original) < 0);
    const card = document.createElement('div');
    card.className = 'tx-card' + (isCredit ? ' credit-row' : '');
    const horaClean = (tx.Hora && String(tx.Hora).indexOf('1899') === -1) ? (' ' + tx.Hora) : '';
    const cuentaTag = tx.Cuenta_Destino
      ? `<span class="badge info">${escapeHtml(tx.Cuenta_Destino.replace(' Construcciones',''))}</span>`
      : `<span class="badge warn">Sin asignar</span>`;
    const subTag = tx.Subcentro ? ` <span class="badge ok">${escapeHtml(tx.Subcentro)}</span>` : '';
    const creditTag = isCredit ? ` <span class="badge ok">CRÉDITO / DEVOLUCIÓN</span>` : '';
    const reembTag = tx.Es_Reembolsable === 'SI'
      ? ` <span class="badge ${tx.Estado_Reembolso === 'Reembolsado' ? 'ok' : 'warn'}">${tx.Estado_Reembolso === 'Reembolsado' ? 'Reembolsado' : 'Por reembolsar'}</span>` : '';

    card.innerHTML = `
      <div class="tx-head">
        <div>
          <div style="font-weight:700; font-size:0.93rem;">${escapeHtml(tx.Comercio_Limpio || tx.Comercio_Banco)}</div>
          <div class="tx-meta" style="margin-bottom:5px;">
            ${escapeHtml(tx.Fecha_Consumo)}${escapeHtml(horaClean)} · ${escapeHtml(tx.Origen_Fondo)}
            ${tx.Notas ? '<br/><i>' + escapeHtml(tx.Notas) + '</i>' : ''}
          </div>
          <div>${cuentaTag}${subTag}${creditTag}${reembTag}</div>
        </div>
        <div style="text-align:right;">
          <div class="tx-amt ${isCredit ? 'pos' : (tx.Moneda === 'USD' ? 'usd' : '')}">${fmtMoney(tx.Monto_Original, tx.Moneda)}</div>
          <div class="tx-actions">
            ${tx.ID_Gmail ? `<button class="mini-link" data-mail="${escapeHtml(tx.ID_Gmail)}" title="Ver correo original">📧</button>` : ''}
            ${tx.URL_Recibo_Drive ? `<a class="mini-link" href="${tx.URL_Recibo_Drive}" target="_blank" title="Ver recibo">🧾</a>` : ''}
            <button class="mini-link" data-edit="1" title="Editar">✏️</button>
          </div>
        </div>
      </div>
    `;
    const mBtn = card.querySelector('[data-mail]');
    if (mBtn) mBtn.onclick = () => openEmailViewer(mBtn.dataset.mail);
    card.querySelector('[data-edit="1"]').onclick = () => openEditModal(tx);
    listEl.appendChild(card);
  });
}

function renderDistributionChart(items, selectedCuenta) {
  const titleEl = document.getElementById('chartTitle');
  const bodyEl = document.getElementById('chartBody');
  const mon = state.chartCurrency;

  const groupBySub = Boolean(selectedCuenta && getSubcentrosForAccount(findAccountByName(selectedCuenta)).length);
  titleEl.textContent = groupBySub
    ? `Distribución por Subcuenta · ${selectedCuenta.replace(' Construcciones', '')}`
    : 'Distribución por Cuenta';

  const totals = {};
  let grandTotal = 0;
  items.forEach(m => {
    if (m.Tipo_Operacion === 'Ingreso_Reembolso') return;
    if (String(m.Moneda || 'DOP').toUpperCase() !== mon) return;
    const amt = parseFloat(m.Monto_Original) || 0;
    const key = groupBySub
      ? (m.Subcentro || 'Sin subcuenta')
      : (m.Cuenta_Destino ? m.Cuenta_Destino.replace(' Construcciones', '') : 'Sin asignar');
    totals[key] = (totals[key] || 0) + amt;
  });

  const entries = Object.entries(totals).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  grandTotal = entries.reduce((acc, [, v]) => acc + v, 0);

  if (!entries.length || grandTotal <= 0) {
    bodyEl.innerHTML = `<div class="topbar-sub" style="text-align:center; padding:10px 0;">Sin gastos netos en ${mon} para graficar en este período.</div>`;
    return;
  }

  const r = 46, cx = 63, cy = 63, circ = 2 * Math.PI * r;
  let offset = 0;
  const circles = entries.slice(0, 8).map(([, val], idx) => {
    const pct = val / grandTotal;
    const dash = Math.max(pct * circ, 1.5);
    const color = CHART_COLORS[idx % CHART_COLORS.length];
    const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="18" stroke-dasharray="${dash.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
    offset += pct * circ;
    return seg;
  }).join('');

  const barsHtml = entries.slice(0, 8).map(([name, val], idx) => {
    const pct = (val / grandTotal) * 100;
    const color = CHART_COLORS[idx % CHART_COLORS.length];
    return `
      <div class="bar-row" data-chart-key="${escapeHtml(name)}">
        <div class="bar-head">
          <span class="bar-name"><span class="bar-dot" style="background:${color};"></span>${escapeHtml(name)}</span>
          <span style="white-space:nowrap; font-weight:700;">${fmtMoney(val, mon)} <span style="color:var(--muted); font-weight:500;">(${pct.toFixed(0)}%)</span></span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%; background:${color};"></div></div>
      </div>
    `;
  }).join('');

  bodyEl.innerHTML = `
    <div class="chart-layout">
      <div class="donut-wrap">
        <svg width="126" height="126" viewBox="0 0 126 126">
          <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="18" />
          ${circles}
        </svg>
        <div class="donut-center">
          <small>Neto ${mon}</small>
          <strong>${mon === 'USD' ? '$' : 'RD$'}${grandTotal >= 1000 ? (grandTotal/1000).toFixed(1) + 'k' : grandTotal.toFixed(0)}</strong>
        </div>
      </div>
      <div class="bar-list">${barsHtml}</div>
    </div>
  `;

  bodyEl.querySelectorAll('.bar-row').forEach(row => {
    row.onclick = () => {
      const k = row.dataset.chartKey;
      if (groupBySub) {
        const subSel = document.getElementById('fltSubcentro');
        if ([...subSel.options].some(o => o.value === k)) { subSel.value = (subSel.value === k) ? '' : k; renderMovimientos(); }
      } else {
        const ctaSel = document.getElementById('fltCuenta');
        const found = getCuentasList().find(c => c.Nombre.replace(' Construcciones', '') === k);
        if (found) { ctaSel.value = found.Nombre; updateHistorySubFilter(); renderMovimientos(); }
      }
    };
  });
}

function renderFlujos() {
  const listEl = document.getElementById('flujosList');
  if (!state.data) return;
  const all = state.data.flujos || [];
  const tipo = document.getElementById('fltFlujoTipo').value;
  const orden = document.getElementById('fltFlujoOrden').value;
  const q = (document.getElementById('fltFlujoBuscar').value || '').toLowerCase().trim();

  const filtered = all.filter(f => {
    if (tipo && f.Tipo_Flujo !== tipo) return false;
    if (q) {
      const hay = `${f.Banco_Origen} ${f.Producto_Origen} ${f.Banco_Destino} ${f.Producto_Destino} ${f.Descripcion} ${f.Notas}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sorted = sortList(filtered, orden, 'Fecha', 'Monto', 'Descripcion');
  if (!sorted.length) {
    listEl.innerHTML = '<div class="card topbar-sub" style="text-align:center;">No hay pagos de tarjeta ni transferencias entre cuentas registradas aún.</div>';
    return;
  }

  listEl.innerHTML = '';
  sorted.slice(0, 150).forEach(f => {
    const card = document.createElement('div');
    card.className = 'tx-card';
    const horaClean = (f.Hora && String(f.Hora).indexOf('1899') === -1) ? (' ' + f.Hora) : '';
    const labelMap = { Pago_TC: 'PAGO TARJETA', Transferencia_Interna: 'ENTRE CUENTAS', Retiro_ATM: 'RETIRO ATM' };
    const badgeCls = f.Tipo_Flujo === 'Pago_TC' ? 'ok' : (f.Tipo_Flujo === 'Retiro_ATM' ? 'warn' : 'info');
    const ruta = (f.Banco_Origen || f.Producto_Origen) && (f.Banco_Destino || f.Producto_Destino)
      ? `${f.Producto_Origen || f.Banco_Origen} → ${f.Producto_Destino || f.Banco_Destino}`
      : (f.Descripcion || 'Movimiento entre cuentas');

    card.innerHTML = `
      <div class="tx-head">
        <div>
          <div style="font-weight:700; font-size:0.93rem;">${escapeHtml(ruta)}</div>
          <div class="tx-meta" style="margin-bottom:4px;">
            ${escapeHtml(f.Fecha)}${escapeHtml(horaClean)}
            ${f.Referencia ? ' · Ref: ' + escapeHtml(f.Referencia) : ''}
            ${f.Notas ? '<br/><i>' + escapeHtml(f.Notas) + '</i>' : ''}
          </div>
          <span class="badge ${badgeCls}">${labelMap[f.Tipo_Flujo] || f.Tipo_Flujo}</span>
        </div>
        <div style="text-align:right;">
          <div class="tx-amt ${f.Moneda === 'USD' ? 'usd' : ''}">${fmtMoney(f.Monto, f.Moneda)}</div>
          <div class="tx-actions">
            ${f.ID_Gmail ? `<button class="mini-link" data-mail="${escapeHtml(f.ID_Gmail)}">📧 Correo</button>` : ''}
          </div>
        </div>
      </div>
    `;
    const mBtn = card.querySelector('[data-mail]');
    if (mBtn) mBtn.onclick = () => openEmailViewer(mBtn.dataset.mail);
    listEl.appendChild(card);
  });
}

function openEditModal(tx) {
  state.editingTx = tx;
  document.getElementById('editModalTitle').textContent =
    `${tx.Comercio_Limpio || tx.Comercio_Banco} · ${fmtMoney(tx.Monto_Original, tx.Moneda)} (${tx.Fecha_Consumo})`;
  const selCta = document.getElementById('editCuenta');
  selCta.innerHTML = '';
  getCuentasList().forEach(c => { const opt = document.createElement('option'); opt.value = c.Nombre; opt.textContent = c.Nombre; selCta.appendChild(opt); });
  selCta.value = tx.Cuenta_Destino || getCuentasList()[0].Nombre;
  populateEditSubcentro(selCta.value, tx.Subcentro || '');
  document.getElementById('editNota').value = tx.Notas || '';
  document.getElementById('editModal').classList.remove('hidden');
}

function populateEditSubcentro(cuentaName, selectedVal) {
  const wrap = document.getElementById('editSubWrap');
  const sel = document.getElementById('editSubcentro');
  const subs = getSubcentrosForAccount(findAccountByName(cuentaName));
  if (subs.length) {
    sel.innerHTML = '<option value="">(Sin subcuenta)</option>';
    subs.forEach(s => { const opt = document.createElement('option'); opt.value = s; opt.textContent = s; sel.appendChild(opt); });
    sel.value = selectedVal || ''; wrap.classList.remove('hidden');
  } else { sel.innerHTML = ''; wrap.classList.add('hidden'); }
}

// ============================================================================
// TAB 4: ESTADOS DE CUENTA PDF (ESTADO DE PAGO REAL + CUADRE DÉBITO/CRÉDITO)
// ============================================================================
function renderEstados() {
  const wrap = document.getElementById('estadosList');
  const items = (state.data && state.data.estados) || [];
  if (!items.length) {
    wrap.innerHTML = '<div class="card topbar-sub">Aún no hay estados de cuenta PDF detectados. Usa "Prueba 15 días" en Pendientes.</div>';
    return;
  }

  wrap.innerHTML = '';
  items.forEach(st => {
    const card = document.createElement('div');
    card.className = 'card';
    const isPending = st.Estado_Proceso === 'Pendiente_Desbloqueo';
    const badgeCls = st.Estado_Proceso === 'Conciliado_100' ? 'ok' : (isPending ? 'warn' : 'danger');

    // Franja clara de Estado de Pago (detectado automáticamente desde 8_Flujos_y_Pagos_TC)
    const estPago = String(st.Estado_Pago || 'Pendiente');
    const totDop = parseFloat(st.Total_DOP) || 0;
    const totUsd = parseFloat(st.Total_USD) || 0;
    const pagDop = parseFloat(st.Pagado_DOP) || 0;
    const pagUsd = parseFloat(st.Pagado_USD) || 0;
    const restDop = Math.max(0, totDop - pagDop);
    const restUsd = Math.max(0, totUsd - pagUsd);

    let payHtml = '';
    const isPaid = estPago === 'Pagado' || estPago === 'Pagado_Manual' || estPago === 'Sin_Deuda';
    if (!isPending) {
      if (isPaid) {
        payHtml = `<div class="pay-strip paid">✅ <b>CORTE PAGADO · Sin deuda</b>${st.Fecha_Ultimo_Pago ? ' (Pagado ' + st.Fecha_Ultimo_Pago + ')' : ''}</div>`;
      } else if (estPago === 'Pago_Parcial') {
        payHtml = `<div class="pay-strip partial">⏳ <b>PAGO PARCIAL</b> · Pagado: ${fmtMoney(pagDop,'DOP')} / ${fmtMoney(pagUsd,'USD')}<br/><b>Resta por pagar:</b> ${fmtMoney(restDop,'DOP')} / ${fmtMoney(restUsd,'USD')}</div>`;
      } else {
        payHtml = `<div class="pay-strip unpaid">💳 <b>PENDIENTE DE PAGO</b> · Vence: ${st.Fecha_Limite_Pago || 'N/D'}</div>`;
      }
    }

    const hasSavedReport = Boolean(st.Resumen_JSON);
    card.innerHTML = `
      <div class="row-between">
        <div>
          <div style="font-weight:700;">${escapeHtml(st.Banco)} · ${escapeHtml(st.Producto)} (*${st.Ultimos_4})</div>
          <div class="topbar-sub">Corte: ${st.Fecha_Corte || st.Fecha_Correo} ${st.Fecha_Limite_Pago ? '· Vence: ' + st.Fecha_Limite_Pago : ''}</div>
        </div>
        <span class="badge ${badgeCls}">${st.Estado_Proceso}</span>
      </div>
      ${(totDop || totUsd) ? `<div style="margin-top:8px; font-weight:800; font-size:0.92rem;">Balance al corte: ${fmtMoney(totDop, 'DOP')} · ${fmtMoney(totUsd, 'USD')}</div>` : ''}
      ${payHtml}
      ${!isPending ? `<div class="topbar-sub" style="margin-top:6px;">✅ Conciliados: ${st.Conciliadas} · ⚠️ Faltantes: ${st.Faltantes} · 🚨 Ocultos: ${st.Cargos_Ocultos}</div>` : ''}
      <div class="chip-grid" style="margin-top:10px;">
        <button class="icon-btn" style="flex:1; border-color:var(--accent); color:var(--accent-text);" data-action="audit">
          ${isPending ? '🔓 Desbloquear y Auditar' : '↻ Re-auditar'}
        </button>
        ${hasSavedReport ? `<button class="icon-btn" data-action="viewReport">📊 Cuadre</button>` : ''}
        ${(!isPending && !isPaid) ? `<button class="icon-btn" data-action="markPaid" title="Marcar pagado manualmente">✅ Pagado</button>` : ''}
        <a class="icon-btn" style="text-decoration:none;" href="${st.URL_PDF_Drive}" target="_blank">PDF</a>
        ${st.ID_Gmail ? `<button class="icon-btn" data-mail="${escapeHtml(st.ID_Gmail)}">📧</button>` : ''}
      </div>
    `;

    card.querySelector('[data-action="audit"]').onclick = () => runLocalPdfAudit(st);
    const repBtn = card.querySelector('[data-action="viewReport"]');
    if (repBtn) {
      repBtn.onclick = () => {
        try {
          const parsedRes = JSON.parse(st.Resumen_JSON);
          renderAuditReport(st, {
            fechaCorte: st.Fecha_Corte, fechaLimitePago: st.Fecha_Limite_Pago,
            totalDOP: st.Total_DOP, totalUSD: st.Total_USD, resumen: parsedRes
          });
          document.getElementById('statementAuditReport').scrollIntoView({ behavior: 'smooth' });
        } catch (e) { toast('Re-audita este PDF para generar el cuadro detallado v1.3'); }
      };
    }
    const paidBtn = card.querySelector('[data-action="markPaid"]');
    if (paidBtn) {
      paidBtn.onclick = async () => {
        if (!confirm(`¿Marcar el corte ${st.Banco} *${st.Ultimos_4} como PAGADO sin deuda?`)) return;
        try {
          await apiCall('markStatementPaid', { idCorte: st.ID_Corte });
          toast('Corte marcado como pagado');
          await syncAll(true);
        } catch (err) { toast(err.message); }
      };
    }
    const mBtn = card.querySelector('[data-mail]');
    if (mBtn) mBtn.onclick = () => openEmailViewer(mBtn.dataset.mail);
    wrap.appendChild(card);
  });
}

async function runLocalPdfAudit(st) {
  toast('Descargando PDF desde tu Drive...', 4000);
  try {
    const fileData = await apiCall('getPdfBase64', { driveFileId: st.Drive_File_ID });
    const rawBytes = base64ToUint8Array(fileData.base64);

    const ced = (state.cfg.cedula || '').trim();
    const rnc = (state.cfg.rnc || '').trim();
    const bankKey = 'pdfpwd_' + st.Banco.toLowerCase().replace(/\s+/g, '');
    const savedBankPwd = state.cfg[bankKey] || '';

    const candidates = [''];
    if (savedBankPwd) candidates.push(savedBankPwd);
    if (ced) {
      const cleanCed = ced.replace(/\D/g, '');
      candidates.push(cleanCed);
      if (cleanCed.length === 11) candidates.push(`${cleanCed.slice(0,3)}-${cleanCed.slice(3,10)}-${cleanCed.slice(10)}`);
      candidates.push(ced);
    }
    if (rnc) {
      const cleanRnc = rnc.replace(/\D/g, '');
      candidates.push(cleanRnc, rnc);
    }

    const uniqueCandidates = [...new Set(candidates)];
    let pdfDoc = null, workingPwd = null;

    for (const pwd of uniqueCandidates) {
      try {
        pdfDoc = await pdfjsLib.getDocument({ data: rawBytes.slice(), password: pwd }).promise;
        workingPwd = pwd;
        break;
      } catch (err) {
        if (err && err.name === 'PasswordException') continue;
        throw err;
      }
    }

    if (!pdfDoc) {
      const manualPwd = await askPasswordModal(st.Banco + ' *' + st.Ultimos_4);
      if (manualPwd === null) return;
      pdfDoc = await pdfjsLib.getDocument({ data: rawBytes.slice(), password: manualPwd }).promise;
      workingPwd = manualPwd;
      saveLocalCfg({ [bankKey]: manualPwd });
    } else if (workingPwd && workingPwd !== savedBankPwd) {
      saveLocalCfg({ [bankKey]: workingPwd });
    }

    toast('PDF desbloqueado. Auditando débitos, créditos y cuadre matemático...', 7000);
    let fullText = '';
    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const tc = await page.getTextContent();
      fullText += '\n--- PAGINA ' + p + ' ---\n' + tc.items.map(it => it.str).join(' ');
    }

    const result = await apiCall('reconcileStatementText', {
      idCorte: st.ID_Corte, banco: st.Banco, ultimos4: st.Ultimos_4, pdfText: fullText
    });

    renderAuditReport(st, result);
    toast('Auditoría y cuadre matemático completados');
    await syncAll(true);
  } catch (err) {
    toast('Error auditando PDF: ' + err.message, 5500);
  }
}

function renderAuditReport(st, res) {
  const box = document.getElementById('statementAuditReport');
  const r = res.resumen || {};
  const cDop = r.cuadre && r.cuadre.DOP;
  const cUsd = r.cuadre && r.cuadre.USD;

  let cuadreTable = '';
  if (cDop && cUsd) {
    const okAll = cDop.cuadraExacto && cUsd.cuadraExacto;
    const statusStrip = okAll
      ? `<div class="pay-strip paid" style="margin-bottom:8px;">✅ <b>CUADRE MATEMÁTICO EXACTO:</b> Lo que cobra el banco coincide con tus débitos menos créditos/devoluciones.</div>`
      : `<div class="pay-strip unpaid" style="margin-bottom:8px;">⚠️ <b>DIFERENCIA DETECTADA:</b> DOP ${fmtMoney(cDop.diferencia,'DOP')} · USD ${fmtMoney(cUsd.diferencia,'USD')} — Revisar posibles cargos no identificados.</div>`;

    cuadreTable = `
      ${statusStrip}
      <table class="audit-table">
        <thead><tr><th>Concepto</th><th>DOP</th><th>USD</th></tr></thead>
        <tbody>
          <tr><td>Balance anterior</td><td>${fmtMoney(cDop.balanceAnterior,'DOP')}</td><td>${fmtMoney(cUsd.balanceAnterior,'USD')}</td></tr>
          <tr><td>(-) Pagos del ciclo</td><td>-${fmtMoney(cDop.pagosPeriodo,'DOP')}</td><td>-${fmtMoney(cUsd.pagosPeriodo,'USD')}</td></tr>
          <tr><td>(+) Consumos (Débitos)</td><td>${fmtMoney(cDop.debitos,'DOP')}</td><td>${fmtMoney(cUsd.debitos,'USD')}</td></tr>
          <tr><td>(+) Cargos bancarios</td><td>${fmtMoney(cDop.cargosOcultos,'DOP')}</td><td>${fmtMoney(cUsd.cargosOcultos,'USD')}</td></tr>
          <tr style="color:var(--accent-text);"><td>(-) Créditos / Devoluciones</td><td>-${fmtMoney(cDop.creditosDevoluciones,'DOP')}</td><td>-${fmtMoney(cUsd.creditosDevoluciones,'USD')}</td></tr>
          <tr class="total-row"><td>Balance Calculado</td><td>${fmtMoney(cDop.calculado,'DOP')}</td><td>${fmtMoney(cUsd.calculado,'USD')}</td></tr>
          <tr class="total-row"><td>Balance Cobrado Banco</td><td>${fmtMoney(cDop.cobradoBanco,'DOP')}</td><td>${fmtMoney(cUsd.cobradoBanco,'USD')}</td></tr>
        </tbody>
      </table>
    `;
  }

  const creditosHtml = (r.creditosDetalle || []).map(c =>
    `<li style="color:var(--accent-text);">${escapeHtml(c.comercio)}: <b>-${fmtMoney(c.monto, c.moneda)}</b> (${c.fecha || ''})</li>`
  ).join('') || '<li class="topbar-sub">Sin devoluciones ni cashback en este corte.</li>';

  const ocultosHtml = (r.ocultosDetalle || []).map(o =>
    `<li style="color:var(--danger-text);">${escapeHtml(o.comercio)}: <b>${fmtMoney(o.monto, o.moneda)}</b></li>`
  ).join('') || '<li style="color:var(--accent-text);">Ningún cargo oculto detectado.</li>';

  const reimbHtml = (r.reembolsosCorte || []).map(x =>
    `<li><b>${escapeHtml(x.empresa)}:</b> ${fmtMoney(x.dop, 'DOP')} · ${fmtMoney(x.usd, 'USD')} (${x.count} mov.)</li>`
  ).join('') || '<li class="topbar-sub">Sin reembolsos empresariales en este corte.</li>';

  box.innerHTML = `
    <div class="card-title">Auditoría y Cuadre · ${escapeHtml(st.Banco)} *${st.Ultimos_4}</div>
    <div style="font-size:0.84rem; line-height:1.45;">
      <b>Corte:</b> ${res.fechaCorte || '-'} · <b>Vence:</b> ${res.fechaLimitePago || '-'}<br/>
      ✅ Conciliados: <b>${r.conciliadas || 0}</b> · ⚠️ Faltantes a Pendientes: <b>${r.faltantes || 0}</b> · 💚 Créditos: <b>${r.creditosCount || 0}</b> · 🚨 Ocultos: <b>${r.cargosOcultos || 0}</b>
      ${cuadreTable}
      <div class="divider"></div>
      <b>💚 Créditos / Devoluciones / Cashback (restan balance):</b>
      <ul style="margin:6px 0; padding-left:18px;">${creditosHtml}</ul>
      <b>🚨 Cargos bancarios / ocultos:</b>
      <ul style="margin:6px 0; padding-left:18px;">${ocultosHtml}</ul>
      <b>🏢 Desglose por empresa (reembolsos):</b>
      <ul style="margin:6px 0; padding-left:18px;">${reimbHtml}</ul>
    </div>
  `;
  box.classList.remove('hidden');
}

function askPasswordModal(title) {
  return new Promise((resolve) => {
    const modal = document.getElementById('pwdModal');
    const inp = document.getElementById('pwdModalInput');
    document.getElementById('pwdModalDesc').textContent =
      `Probamos sin clave, con tu cédula y tu RNC en ${title}. Escribe la contraseña para guardarla solo en este teléfono:`;
    inp.value = ''; modal.classList.remove('hidden'); inp.focus();
    const cleanup = (val) => { modal.classList.add('hidden'); resolve(val); };
    document.getElementById('btnPwdCancel').onclick = () => cleanup(null);
    document.getElementById('btnPwdConfirm').onclick = () => cleanup(inp.value.trim());
  });
}

// ============================================================================
// TAB 5: RESUMEN, REEMBOLSOS, EFECTIVO Y CONSULTOR IA
// ============================================================================
function renderResumen() {
  if (!state.data) return;
  const d = state.data;
  const rList = document.getElementById('reembolsosList');
  if (!d.reembolsos || !d.reembolsos.length) {
    rList.innerHTML = '<div class="topbar-sub">No tienes reembolsos pendientes por cobrar.</div>';
  } else {
    rList.innerHTML = '';
    d.reembolsos.forEach(r => {
      const row = document.createElement('div');
      row.className = 'row-between';
      row.style.marginBottom = '10px';
      row.innerHTML = `
        <div>
          <div style="font-weight:700;">${escapeHtml(r.empresa)}</div>
          <div class="topbar-sub">${r.count} gastos · ${fmtMoney(r.dop, 'DOP')} ${r.usd ? ' + ' + fmtMoney(r.usd, 'USD') : ''}</div>
        </div>
        <button class="icon-btn" style="border-color:var(--accent); color:var(--accent-text);">Liquidar</button>
      `;
      row.querySelector('button').onclick = async () => {
        const ref = prompt(`Referencia de transferencia para liquidar reembolso de ${r.empresa}:`, '');
        if (ref === null) return;
        try {
          await apiCall('settleReimbursement', { empresa: r.empresa, referencia: ref });
          toast('Reembolso marcado como liquidado');
          await syncAll(true);
        } catch (err) { toast(err.message); }
      };
      rList.appendChild(row);
    });
  }
}

// ============================================================================
// CÁMARA + VOZ + UTILIDADES
// ============================================================================
function compressImage(file, maxW = 1280, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject; img.src = e.target.result;
    };
    reader.onerror = reject; reader.readAsDataURL(file);
  });
}

function toggleVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Tu navegador no soporta dictado por voz.'); return; }
  if (state.isRecording && state.recognition) { state.recognition.stop(); return; }
  const rec = new SR();
  rec.lang = 'es-DO'; rec.interimResults = false;
  state.recognition = rec; state.isRecording = true;
  document.getElementById('btnVoice').classList.add('recording');
  document.getElementById('voiceLabel').textContent = 'Escuchando...';
  rec.onresult = (e) => {
    const box = document.getElementById('txtNota');
    box.value = (box.value ? box.value + ' ' : '') + e.results[0][0].transcript;
    toast('Dictado capturado');
  };
  rec.onend = () => {
    state.isRecording = false;
    document.getElementById('btnVoice').classList.remove('recording');
    document.getElementById('voiceLabel').textContent = 'Dictar Gasto';
  };
  rec.onerror = () => rec.onend();
  rec.start();
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('tab-' + tabName).classList.add('active');
  document.getElementById('btnSettingsTop').classList.toggle('active-gear', tabName === 'ajustes');
}

// ============================================================================
// ARRANQUE Y EVENTOS
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

  // Tema
  applyTheme(state.cfg.theme || 'auto');
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if ((state.cfg.theme || 'auto') === 'auto') applyTheme('auto');
  });
  document.getElementById('btnThemeQuick').onclick = cycleThemeQuick;
  document.querySelectorAll('#themeSelectorGrid button').forEach(btn => {
    btn.onclick = () => applyTheme(btn.dataset.themeVal);
  });

  // Modal visor correo
  document.getElementById('btnEmailClose').onclick = () => document.getElementById('emailModal').classList.add('hidden');
  document.getElementById('btnEmailCopySearch').onclick = async () => {
    if (!state.currentEmailSearchQuery) return;
    try {
      await navigator.clipboard.writeText(state.currentEmailSearchQuery);
      toast('Copiado. Pégalo en el buscador de la app de Gmail para abrirlo directo.');
    } catch (e) { toast(state.currentEmailSearchQuery, 4500); }
  };

  // Navegación
  document.querySelectorAll('.nav-btn').forEach(btn => { btn.onclick = () => switchTab(btn.dataset.tab); });
  document.getElementById('btnSettingsTop').onclick = () => switchTab('ajustes');

  // Segmented Gastos vs Entre Cuentas / TC
  document.getElementById('segGastos').onclick = () => {
    state.movSubView = 'gastos';
    document.getElementById('segGastos').classList.add('active');
    document.getElementById('segFlujos').classList.remove('active');
    document.getElementById('viewGastos').classList.remove('hidden');
    document.getElementById('viewFlujos').classList.add('hidden');
  };
  document.getElementById('segFlujos').onclick = () => {
    state.movSubView = 'flujos';
    document.getElementById('segFlujos').classList.add('active');
    document.getElementById('segGastos').classList.remove('active');
    document.getElementById('viewFlujos').classList.remove('hidden');
    document.getElementById('viewGastos').classList.add('hidden');
    renderFlujos();
  };

  // Moneda del gráfico
  document.getElementById('chartMonDop').onclick = () => {
    state.chartCurrency = 'DOP';
    document.getElementById('chartMonDop').classList.add('selected');
    document.getElementById('chartMonUsd').classList.remove('selected');
    renderMovimientos();
  };
  document.getElementById('chartMonUsd').onclick = () => {
    state.chartCurrency = 'USD';
    document.getElementById('chartMonUsd').classList.add('selected');
    document.getElementById('chartMonDop').classList.remove('selected');
    renderMovimientos();
  };

  // Ajustes locales
  document.getElementById('cfgUrl').value = state.cfg.url || '';
  document.getElementById('cfgToken').value = state.cfg.token || '';
  document.getElementById('cfgCedula').value = state.cfg.cedula || '';
  document.getElementById('cfgRnc').value = state.cfg.rnc || '';

  // Cámara & Voz
  document.getElementById('btnCamera').onclick = () => document.getElementById('fileCamera').click();
  document.getElementById('fileCamera').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    state.capturedBase64 = await compressImage(file);
    document.getElementById('imgPreview').src = state.capturedBase64;
    document.getElementById('imgPreviewWrap').classList.remove('hidden');
  };
  document.getElementById('btnClearImg').onclick = () => {
    state.capturedBase64 = ''; document.getElementById('fileCamera').value = '';
    document.getElementById('imgPreviewWrap').classList.add('hidden');
  };
  document.getElementById('btnVoice').onclick = toggleVoice;

  // Enviar captura rápida
  document.getElementById('btnEnviarCaptura').onclick = async () => {
    if (!state.selectedAccount) { toast('Toca primero la cuenta destino'); return; }
    if (!state.capturedBase64 && !document.getElementById('txtNota').value.trim()) {
      toast('Toma una foto del recibo o dicta/escribe el gasto'); return;
    }
    const btn = document.getElementById('btnEnviarCaptura');
    btn.disabled = true; btn.textContent = 'Analizando con IA...';
    try {
      const res = await apiCall('uploadReceipt', {
        cuentaDestino: state.selectedAccount, subcentro: state.selectedSubcentro,
        origenFondo: document.getElementById('selOrigenFondo').value,
        notaTexto: document.getElementById('txtNota').value.trim(), imageBase64: state.capturedBase64
      });
      const r = res.resumen || {};
      const box = document.getElementById('aiResultCard');
      box.innerHTML = `
        <div class="card-title" style="color:var(--accent-text);">${res.status === 'conciliado_con_alerta' ? '🔗 Conciliado con alerta de tarjeta' : '✅ Gasto guardado'}</div>
        <div style="font-size:0.88rem; line-height:1.5;">
          <b>${escapeHtml(r.comercio || 'Movimiento')}</b> · ${fmtMoney(r.monto, r.moneda)}<br/>
          Cuenta: <b>${escapeHtml(state.selectedAccount)}</b> ${state.selectedSubcentro ? '(' + escapeHtml(state.selectedSubcentro) + ')' : ''}<br/>
          NCF: ${escapeHtml(r.ncf || 'Sin NCF')} (${escapeHtml(r.tipoNcf || 'Informal')})
          ${res.pregunta ? '<div class="alert-banner" style="margin:8px 0 0;">❓ ' + escapeHtml(res.pregunta) + '</div>' : ''}
        </div>
      `;
      box.classList.remove('hidden');
      state.capturedBase64 = ''; document.getElementById('txtNota').value = '';
      document.getElementById('imgPreviewWrap').classList.add('hidden');
      toast('Procesado correctamente');
      await syncAll(true);
    } catch (err) { toast(err.message, 4500); }
    finally { btn.disabled = false; btn.textContent = 'Guardar y Analizar con IA'; }
  };

  // Filtros Gastos & Flujos
  document.querySelectorAll('#datePresetGrid button').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('#datePresetGrid button').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      state.histPreset = btn.dataset.preset;
      document.getElementById('customDateWrap').classList.toggle('hidden', state.histPreset !== 'custom');
      renderMovimientos();
    };
  });
  ['fltDesde', 'fltHasta', 'fltSubcentro', 'fltOrden'].forEach(id => {
    document.getElementById(id).onchange = renderMovimientos;
  });
  document.getElementById('fltCuenta').onchange = () => { updateHistorySubFilter(); renderMovimientos(); };
  document.getElementById('fltBuscar').oninput = renderMovimientos;

  document.getElementById('fltFlujoTipo').onchange = renderFlujos;
  document.getElementById('fltFlujoOrden').onchange = renderFlujos;
  document.getElementById('fltFlujoBuscar').oninput = renderFlujos;

  // Modal editar / mover a flujos
  document.getElementById('editCuenta').onchange = (e) => populateEditSubcentro(e.target.value, '');
  document.getElementById('btnEditCancel').onclick = () => document.getElementById('editModal').classList.add('hidden');
  document.getElementById('btnEditMoveFlow').onclick = () => {
    const tx = state.editingTx; if (!tx) return;
    document.getElementById('editModal').classList.add('hidden');
    classifyInstant(tx, '', '', true, null);
    toast('Movido a Entre Cuentas / Pago TC');
  };
  document.getElementById('btnEditSave').onclick = () => {
    const tx = state.editingTx; if (!tx) return;
    const newCta = document.getElementById('editCuenta').value;
    const newSub = document.getElementById('editSubcentro').value || '';
    const newNota = document.getElementById('editNota').value.trim();
    document.getElementById('editModal').classList.add('hidden');

    tx.Cuenta_Destino = newCta; tx.Subcentro = newSub; tx.Notas = newNota;
    const prop = tx.Propiedad_Fondo || 'Personal_Mixta';
    tx.Es_Reembolsable = (newCta !== 'Personal (Ángel)' && prop === 'Personal_Mixta' && tx.Tipo_Operacion === 'Gasto') ? 'SI' : 'NO';
    tx.Estado_Reembolso = tx.Es_Reembolsable === 'SI' ? (tx.Estado_Reembolso === 'Reembolsado' ? 'Reembolsado' : 'Pendiente') : 'N/A';
    recomputeLocalReembolsos(); renderMovimientos(); renderResumen();

    state.saveQueue.push({ txBackup: tx, payload: { movId: tx.ID_Mov, cuentaDestino: newCta, subcentro: newSub, notas: newNota } });
    scheduleQueueFlush();
    toast('Transacción actualizada');
  };

  // Barridos Gmail
  document.getElementById('btnSyncTop').onclick = () => syncAll(false);
  document.getElementById('btnScan48').onclick = async () => {
    toast('Escaneando Gmail (últimas 48h)...', 5000);
    try {
      const res = await apiCall('runScanNow', { days: 3, includeBeforeStart: false });
      state.data = res.init; renderAll();
      toast(`Listo: ${res.scan.alertasNuevas} gastos, ${res.scan.flujosSeparados} flujos/TC`);
    } catch (err) { toast(err.message, 4500); }
  };
  document.getElementById('btnScan15').onclick = async () => {
    toast('Ejecutando prueba retroactiva (15 días)...', 7000);
    try {
      const res = await apiCall('runScanNow', { days: 15, includeBeforeStart: true });
      state.data = res.init; renderAll();
      toast(`Prueba lista: ${res.scan.alertasNuevas} gastos, ${res.scan.flujosSeparados} pagos/flujos`);
    } catch (err) { toast(err.message, 5000); }
  };

  // Efectivo manual & Consultor IA
  document.getElementById('btnAddCash').onclick = async () => {
    const amt = parseFloat(document.getElementById('cashAmt').value);
    const note = document.getElementById('cashNote').value.trim();
    if (isNaN(amt)) { toast('Escribe un monto válido'); return; }
    try {
      await apiCall('cashAdjustment', { monto: amt, concepto: note || 'Ajuste de caja' });
      document.getElementById('cashAmt').value = ''; document.getElementById('cashNote').value = '';
      toast('Caja actualizada'); await syncAll(true);
    } catch (err) { toast(err.message); }
  };

  document.getElementById('btnAskAI').onclick = async () => {
    const q = document.getElementById('chatInput').value.trim(); if (!q) return;
    const out = document.getElementById('chatOutput');
    out.textContent = 'Analizando tu hoja de cálculo...';
    try {
      const res = await apiCall('askAssistant', { question: q });
      out.textContent = res.answer;
    } catch (err) { out.textContent = 'Error: ' + err.message; }
  };

  // Ajustes conexión y llaves locales
  document.getElementById('btnSaveConn').onclick = async () => {
    saveLocalCfg({ url: document.getElementById('cfgUrl').value.trim(), token: document.getElementById('cfgToken').value.trim() });
    const startDate = document.getElementById('cfgStartDate').value;
    const geminiModel = document.getElementById('cfgGeminiModel').value.trim();
    await syncAll(false);
    if (state.data) {
      try { await apiCall('saveConfig', { fechaInicio: startDate, geminiModel: geminiModel }); } catch (e) {}
    }
  };
  document.getElementById('btnSaveLocalKeys').onclick = () => {
    saveLocalCfg({ cedula: document.getElementById('cfgCedula').value.trim(), rnc: document.getElementById('cfgRnc').value.trim() });
    toast('Cédula y RNC guardados solo en este dispositivo');
  };

  // Ajustes dinámicos
  document.getElementById('btnSavePersonalSubs').onclick = async () => {
    try {
      state.data = await apiCall('saveConfig', { personalSubcuentas: document.getElementById('cfgPersonalSubs').value.trim() });
      renderAll(); toast('Subcuentas personales actualizadas');
    } catch (err) { toast(err.message); }
  };
  document.getElementById('btnSaveAgudeloProjs').onclick = async () => {
    try {
      state.data = await apiCall('saveConfig', { agudeloProyectos: document.getElementById('cfgAgudeloProjs').value.trim() });
      renderAll(); toast('Proyectos de Agudelo actualizados');
    } catch (err) { toast(err.message); }
  };
  document.getElementById('btnAddAcct').onclick = async () => {
    const nombre = document.getElementById('newAcctName').value.trim();
    const subcentros = document.getElementById('newAcctSubs').value.trim();
    if (!nombre) return;
    try {
      state.data = await apiCall('saveConfig', { nuevaCuenta: { nombre, subcentros } });
      document.getElementById('newAcctName').value = ''; document.getElementById('newAcctSubs').value = '';
      renderAll(); toast('Cuenta agregada');
    } catch (err) { toast(err.message); }
  };
  document.getElementById('btnAddProd').onclick = async () => {
    const banco = document.getElementById('newProdBanco').value.trim(); if (!banco) return;
    try {
      state.data = await apiCall('saveConfig', {
        nuevoProducto: {
          banco, nombre: document.getElementById('newProdNombre').value.trim(),
          ultimos4: document.getElementById('newProdU4').value.trim(),
          tipo: document.getElementById('newProdTipo').value,
          propiedad: document.getElementById('newProdProp').value
        }
      });
      document.getElementById('newProdBanco').value = '';
      document.getElementById('newProdNombre').value = '';
      document.getElementById('newProdU4').value = '';
      renderAll(); toast('Producto agregado');
    } catch (err) { toast(err.message); }
  };

  renderCaptureAccounts();
  syncAll(true);
});
