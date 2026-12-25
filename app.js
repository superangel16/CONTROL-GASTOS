if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const LS_KEY = 'control_gastos_cfg_v1';
const state = {
  cfg: loadLocalCfg(),
  data: null,
  selectedAccount: '',
  selectedSubcentro: '',
  capturedBase64: '',
  recognition: null,
  isRecording: false,
  // Cola en segundo plano para clasificación instantánea (0 espera)
  saveQueue: [],
  flushingQueue: false,
  flushTimer: null,
  // Estado de filtros en pestaña Movimientos
  histPreset: 'month',
  editingTx: null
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
  const prefix = mon === 'USD' ? 'US$ ' : 'RD$ ';
  return prefix + val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function setSyncStatus(txt) {
  document.getElementById('syncStatus').textContent = txt;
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
// HELPERS DE CUENTAS Y SUBCUENTAS DINÁMICAS (AGUDELO + PERSONAL + OTRAS)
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

  // Banner alertas vencimiento <= 3 días
  const dueBanner = document.getElementById('dueBanner');
  if (d.alertasVencimiento && d.alertasVencimiento.length) {
    dueBanner.innerHTML = d.alertasVencimiento.map(a =>
      `⚠️ <b>Pago próximo (${a.diasRestantes}d):</b> ${a.banco} *${a.ultimos4} vence ${a.fechaLimite} · ${fmtMoney(a.totalDop, 'DOP')} / ${fmtMoney(a.totalUsd, 'USD')}`
    ).join('<br/>');
    dueBanner.classList.remove('hidden');
  } else {
    dueBanner.classList.add('hidden');
  }

  // Selector de origen de fondo dinámico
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

  // Selector de cuenta en Movimientos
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
  renderEstados();
  renderResumen();

  // Cargar ajustes dinámicos
  const ag = getCuentasList().find(c => c.ID_Cuenta === 'AGUDELO');
  if (ag) document.getElementById('cfgAgudeloProjs').value = ag.Subcentros_CSV || '';
  const per = getCuentasList().find(c => c.ID_Cuenta === 'PERSONAL');
  if (per) document.getElementById('cfgPersonalSubs').value = per.Subcentros_CSV || '';
  if (d.fechaInicio) document.getElementById('cfgStartDate').value = d.fechaInicio;
}

function updateBadgesAndKPIs() {
  if (!state.data) return;
  const pCount = (state.data.pendientes || []).length;
  const bPend = document.getElementById('navBadgePend');
  bPend.textContent = pCount;
  bPend.classList.toggle('hidden', pCount === 0);

  const eCount = (state.data.estados || []).filter(e =>
    e.Estado_Proceso === 'Pendiente_Desbloqueo' || e.Estado_Proceso === 'Con_Pendientes'
  ).length;
  const bEst = document.getElementById('navBadgeEst');
  bEst.textContent = eCount;
  bEst.classList.toggle('hidden', eCount === 0);

  document.getElementById('kpiPending').textContent = pCount;
  document.getElementById('kpiCash').textContent = fmtMoney(state.data.saldoEfectivo, 'DOP');
}

// ============================================================================
// TAB 1: CAPTURA RÁPIDA (CON SUBCUENTAS AGUDELO + PERSONAL)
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
    btn.onclick = () => {
      state.selectedSubcentro = sub;
      renderCaptureSubDrawer(subs);
    };
    pGrid.appendChild(btn);
  });
}

// ============================================================================
// TAB 2: PENDIENTES — CLASIFICACIÓN ULTRARRÁPIDA (OPTIMISTIC UI + COLA)
// ============================================================================
function renderPendientes() {
  const list = document.getElementById('pendientesList');
  const items = (state.data && state.data.pendientes) || [];
  if (!items.length) {
    list.innerHTML = '<div class="card" style="text-align:center; color:#6ee7b7;">✅ Todo clasificado y al día. Cero consumos huérfanos.</div>';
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
          <span class="badge ${badgeClass}">${badgeLabel}</span>
        </div>
      </div>
      <div class="chip-grid" data-mov="${tx.ID_Mov}"></div>
      <div class="sub-drawer hidden" id="sub-${tx.ID_Mov}"></div>
    `;

    const grid = card.querySelector('.chip-grid');

    if (isIncome) {
      // Botones rápidos especiales para transferencias que vienen de Agudelo a Ángel
      const bReemb = document.createElement('button');
      bReemb.className = 'acct-btn sm';
      bReemb.style.borderColor = '#10b981'; bReemb.style.color = '#6ee7b7';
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
      bIgn.textContent = '⇄ Ignorar';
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
            sub.innerHTML = `<div class="topbar-sub" style="margin-bottom:6px; color:${c.ID_Cuenta === 'PERSONAL' ? '#6ee7b7' : '#38bdf8'};">${c.ID_Cuenta === 'AGUDELO' ? 'Proyecto Agudelo:' : 'Subcuenta Personal:'}</div><div class="chip-grid"></div>`;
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

      if (tx.Tipo_Operacion === 'Transferencia') {
        const bInt = document.createElement('button');
        bInt.className = 'acct-btn sm';
        bInt.style.borderColor = '#64748b';
        bInt.textContent = '⇄ Propia / Ignorar';
        bInt.onclick = () => classifyInstant(tx, '', '', true, card);
        grid.appendChild(bInt);
      }
    }

    list.appendChild(card);
  });
}

function classifyInstant(tx, cuenta, subcentro, marcarInterno, cardEl) {
  // 1. Feedback instantáneo (0 ms de espera)
  if (cardEl) {
    cardEl.classList.add('dismissing');
    setTimeout(() => cardEl.remove(), 140);
  }

  // 2. Actualizar memoria local inmediatamente
  state.data.pendientes = (state.data.pendientes || []).filter(m => m.ID_Mov !== tx.ID_Mov);
  const histMatch = (state.data.historial || []).find(m => m.ID_Mov === tx.ID_Mov);
  const prop = tx.Propiedad_Fondo || 'Personal_Mixta';
  const esReemb = (!marcarInterno && cuenta && cuenta !== 'Personal (Ángel)' && prop === 'Personal_Mixta' &&
    tx.Tipo_Operacion !== 'Ingreso_Reembolso' && tx.Tipo_Operacion !== 'Pago_TC') ? 'SI' : 'NO';

  if (histMatch) {
    if (marcarInterno) {
      histMatch.Tipo_Operacion = 'Transferencia_Interna';
      histMatch.Cuenta_Destino = 'Personal (Ángel)';
      histMatch.Subcentro = '';
      histMatch.Es_Reembolsable = 'NO';
      histMatch.Estado_Reembolso = 'N/A';
      histMatch.Estado_Conciliacion = 'Conciliado_Alerta';
    } else {
      histMatch.Cuenta_Destino = cuenta;
      histMatch.Subcentro = subcentro || '';
      histMatch.Es_Reembolsable = esReemb;
      histMatch.Estado_Reembolso = esReemb === 'SI' ? 'Pendiente' : 'N/A';
      histMatch.Estado_Conciliacion = 'Conciliado_Alerta';
    }
  }

  // Recalcular reembolsos locales en memoria
  recomputeLocalReembolsos();
  updateBadgesAndKPIs();
  renderMovimientos();
  renderResumen();
  if (!state.data.pendientes.length) {
    setTimeout(renderPendientes, 160);
  }

  // 3. Encolar guardado silencioso en lote (sin bloquear al usuario)
  state.saveQueue.push({
    txBackup: tx,
    payload: { movId: tx.ID_Mov, cuentaDestino: cuenta, subcentro: subcentro || '', marcarInterno: Boolean(marcarInterno) }
  });
  scheduleQueueFlush();
}

function scheduleQueueFlush() {
  setSyncStatus(`Guardando (${state.saveQueue.length})...`);
  clearTimeout(state.flushTimer);
  // Agrupa clics rápidos (350ms) en un solo viaje al servidor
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
    // Rollback seguro si falla red
    batch.forEach(b => state.data.pendientes.unshift(b.txBackup));
    renderPendientes();
    updateBadgesAndKPIs();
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
      if (String(m.Moneda).toUpperCase() === 'USD') map[k].usd += amt;
      else map[k].dop += amt;
      map[k].count++;
    }
  });
  state.data.reembolsos = Object.values(map);
}

// ============================================================================
// TAB 3: MOVIMIENTOS / HISTORIAL FILTRABLE POR FECHA, CUENTA Y SUBCUENTA
// ============================================================================
function getPresetDateRange(preset) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const fmt = (dt) => `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;

  if (preset === 'today') return { desde: fmt(now), hasta: fmt(now) };
  if (preset === '7d') return { desde: fmt(new Date(y, m, d - 6)), hasta: fmt(now) };
  if (preset === 'month') return { desde: fmt(new Date(y, m, 1)), hasta: fmt(now) };
  if (preset === 'prevmonth') return { desde: fmt(new Date(y, m - 1, 1)), hasta: fmt(new Date(y, m, 0)) };
  if (preset === 'custom') {
    return {
      desde: document.getElementById('fltDesde').value || '',
      hasta: document.getElementById('fltHasta').value || ''
    };
  }
  return { desde: '', hasta: '' };
}

function updateHistorySubFilter() {
  const ctaName = document.getElementById('fltCuenta').value;
  const subSel = document.getElementById('fltSubcentro');
  const acct = findAccountByName(ctaName);
  const subs = getSubcentrosForAccount(acct);
  if (subs.length) {
    const prev = subSel.value;
    subSel.innerHTML = `<option value="">Todas (${ctaName === 'Agudelo Construcciones' ? 'Proyectos' : 'Subcuentas'})</option>`;
    subs.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s; opt.textContent = s;
      subSel.appendChild(opt);
    });
    subSel.value = subs.includes(prev) ? prev : '';
    subSel.classList.remove('hidden');
  } else {
    subSel.value = '';
    subSel.classList.add('hidden');
  }
}

function renderMovimientos() {
  const listEl = document.getElementById('movimientosList');
  if (!state.data) return;
  const all = state.data.historial || [];
  const { desde, hasta } = getPresetDateRange(state.histPreset);
  const cta = document.getElementById('fltCuenta').value;
  const sub = document.getElementById('fltSubcentro').value;
  const q = (document.getElementById('fltBuscar').value || '').toLowerCase().trim();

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

  let sumDop = 0, sumUsd = 0;
  filtered.forEach(m => {
    if (m.Tipo_Operacion === 'Pago_TC' || m.Tipo_Operacion === 'Transferencia_Interna' || m.Tipo_Operacion === 'Ingreso_Reembolso') return;
    const amt = parseFloat(m.Monto_Original) || 0;
    if (String(m.Moneda).toUpperCase() === 'USD') sumUsd += amt;
    else sumDop += amt;
  });

  document.getElementById('histCountLabel').textContent = `Gastos DOP (${filtered.length} mov.)`;
  document.getElementById('histSumDop').textContent = fmtMoney(sumDop, 'DOP');
  document.getElementById('histSumUsd').textContent = fmtMoney(sumUsd, 'USD');

  if (!filtered.length) {
    listEl.innerHTML = '<div class="card topbar-sub" style="text-align:center;">No hay transacciones con esos filtros.</div>';
    return;
  }

  listEl.innerHTML = '';
  filtered.slice(0, 150).forEach(tx => {
    const card = document.createElement('div');
    card.className = 'tx-card';
    const horaClean = (tx.Hora && String(tx.Hora).indexOf('1899') === -1) ? (' ' + tx.Hora) : '';
    const cuentaTag = tx.Cuenta_Destino
      ? `<span class="badge info">${escapeHtml(tx.Cuenta_Destino.replace(' Construcciones',''))}</span>`
      : `<span class="badge warn">Sin asignar</span>`;
    const subTag = tx.Subcentro ? ` <span class="badge ok">${escapeHtml(tx.Subcentro)}</span>` : '';
    const reembTag = tx.Es_Reembolsable === 'SI'
      ? ` <span class="badge ${tx.Estado_Reembolso === 'Reembolsado' ? 'ok' : 'warn'}">${tx.Estado_Reembolso === 'Reembolsado' ? 'Reembolsado' : 'Por reembolsar'}</span>` : '';

    card.innerHTML = `
      <div class="tx-head">
        <div>
          <div style="font-weight:700; font-size:0.93rem;">${escapeHtml(tx.Comercio_Limpio || tx.Comercio_Banco)}</div>
          <div class="tx-meta" style="margin-bottom:4px;">
            ${escapeHtml(tx.Fecha_Consumo)}${escapeHtml(horaClean)} · ${escapeHtml(tx.Origen_Fondo)}
            ${tx.Notas ? '<br/><i>' + escapeHtml(tx.Notas) + '</i>' : ''}
          </div>
          <div>${cuentaTag}${subTag}${reembTag}</div>
        </div>
        <div style="text-align:right;">
          <div class="tx-amt ${tx.Moneda === 'USD' ? 'usd' : ''}">${fmtMoney(tx.Monto_Original, tx.Moneda)}</div>
          <div style="margin-top:6px; display:flex; gap:4px; justify-content:flex-end;">
            ${tx.URL_Recibo_Drive ? `<a class="icon-btn" style="padding:4px 8px; font-size:0.72rem; text-decoration:none;" href="${tx.URL_Recibo_Drive}" target="_blank">🧾</a>` : ''}
            <button class="icon-btn" style="padding:4px 8px; font-size:0.72rem;" data-edit="1">✏️</button>
          </div>
        </div>
      </div>
    `;
    card.querySelector('[data-edit="1"]').onclick = () => openEditModal(tx);
    listEl.appendChild(card);
  });
}

function openEditModal(tx) {
  state.editingTx = tx;
  document.getElementById('editModalTitle').textContent =
    `${tx.Comercio_Limpio || tx.Comercio_Banco} · ${fmtMoney(tx.Monto_Original, tx.Moneda)} (${tx.Fecha_Consumo})`;

  const selCta = document.getElementById('editCuenta');
  selCta.innerHTML = '';
  getCuentasList().forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.Nombre; opt.textContent = c.Nombre;
    selCta.appendChild(opt);
  });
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
    subs.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s; opt.textContent = s;
      sel.appendChild(opt);
    });
    sel.value = selectedVal || '';
    wrap.classList.remove('hidden');
  } else {
    sel.innerHTML = '';
    wrap.classList.add('hidden');
  }
}

// ============================================================================
// TAB 4: ESTADOS DE CUENTA PDF (DESBLOQUEO LOCAL EN CASCADA)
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
    card.innerHTML = `
      <div class="row-between">
        <div>
          <div style="font-weight:700;">${escapeHtml(st.Banco)} · ${escapeHtml(st.Producto)} (*${st.Ultimos_4})</div>
          <div class="topbar-sub">Recibido: ${st.Fecha_Correo} ${st.Fecha_Limite_Pago ? '· Vence: ' + st.Fecha_Limite_Pago : ''}</div>
        </div>
        <span class="badge ${badgeCls}">${st.Estado_Proceso}</span>
      </div>
      ${st.Total_DOP || st.Total_USD ? `<div style="margin-top:8px; font-weight:700; font-size:0.9rem;">${fmtMoney(st.Total_DOP, 'DOP')} · ${fmtMoney(st.Total_USD, 'USD')}</div>` : ''}
      ${!isPending ? `<div class="topbar-sub" style="margin-top:4px;">✅ Conciliadas: ${st.Conciliadas} · ⚠️ Faltantes: ${st.Faltantes} · 🚨 Cargos ocultos: ${st.Cargos_Ocultos}</div>` : ''}
      <div class="capture-grid" style="margin-top:10px; margin-bottom:0;">
        <button class="icon-btn" style="border-color:#10b981; color:#6ee7b7;" data-action="audit">
          ${isPending ? '🔓 Desbloquear y Auditar' : '↻ Re-auditar PDF'}
        </button>
        <a class="icon-btn" style="text-align:center; text-decoration:none;" href="${st.URL_PDF_Drive}" target="_blank">Ver PDF Drive</a>
      </div>
    `;
    card.querySelector('[data-action="audit"]').onclick = () => runLocalPdfAudit(st);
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

    toast('PDF desbloqueado. Conciliando con IA...', 6000);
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
    toast('Conciliación del estado completada');
    await syncAll(true);
  } catch (err) {
    toast('Error auditando PDF: ' + err.message, 5000);
  }
}

function renderAuditReport(st, res) {
  const box = document.getElementById('statementAuditReport');
  const r = res.resumen;
  const reimbHtml = (r.reembolsosCorte || []).map(x =>
    `<li><b>${escapeHtml(x.empresa)}:</b> ${fmtMoney(x.dop, 'DOP')} · ${fmtMoney(x.usd, 'USD')} (${x.count} mov.)</li>`
  ).join('') || '<li>Sin reembolsos empresariales en este corte.</li>';

  const ocultosHtml = (r.ocultosDetalle || []).map(o =>
    `<li style="color:#fca5a5;">${escapeHtml(o.comercio)}: ${fmtMoney(o.monto, o.moneda)}</li>`
  ).join('') || '<li style="color:#6ee7b7;">Ningún cargo oculto detectado.</li>';

  box.innerHTML = `
    <div class="card-title">Resultado Auditoría · ${escapeHtml(st.Banco)} *${st.Ultimos_4}</div>
    <div style="font-size:0.88rem; line-height:1.5;">
      <b>Corte:</b> ${res.fechaCorte || '-'} · <b>Vence:</b> ${res.fechaLimitePago || '-'}<br/>
      <b>Total:</b> ${fmtMoney(res.totalDOP, 'DOP')} / ${fmtMoney(res.totalUSD, 'USD')}<br/>
      ✅ Conciliados: <b>${r.conciliadas}</b> · ⚠️ Faltantes a Pendientes: <b>${r.faltantes}</b> · 🚨 Cargos ocultos: <b>${r.cargosOcultos}</b>
      <div class="divider"></div>
      <b>Desglose por empresa:</b>
      <ul style="margin:6px 0; padding-left:18px;">${reimbHtml}</ul>
      <b>Cargos bancarios / ocultos:</b>
      <ul style="margin:6px 0; padding-left:18px;">${ocultosHtml}</ul>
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
    inp.value = '';
    modal.classList.remove('hidden');
    inp.focus();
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
        <button class="icon-btn" style="border-color:#10b981; color:#6ee7b7;">Liquidar</button>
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
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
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
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });
  document.getElementById('btnSettingsTop').onclick = () => switchTab('ajustes');

  // Cargar ajustes locales
  document.getElementById('cfgUrl').value = state.cfg.url || '';
  document.getElementById('cfgToken').value = state.cfg.token || '';
  document.getElementById('cfgCedula').value = state.cfg.cedula || '';
  document.getElementById('cfgRnc').value = state.cfg.rnc || '';

  // Cámara & Voz
  document.getElementById('btnCamera').onclick = () => document.getElementById('fileCamera').click();
  document.getElementById('fileCamera').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    state.capturedBase64 = await compressImage(file);
    document.getElementById('imgPreview').src = state.capturedBase64;
    document.getElementById('imgPreviewWrap').classList.remove('hidden');
  };
  document.getElementById('btnClearImg').onclick = () => {
    state.capturedBase64 = '';
    document.getElementById('fileCamera').value = '';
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
        cuentaDestino: state.selectedAccount,
        subcentro: state.selectedSubcentro,
        origenFondo: document.getElementById('selOrigenFondo').value,
        notaTexto: document.getElementById('txtNota').value.trim(),
        imageBase64: state.capturedBase64
      });
      const r = res.resumen || {};
      const box = document.getElementById('aiResultCard');
      box.innerHTML = `
        <div class="card-title" style="color:#6ee7b7;">${res.status === 'conciliado_con_alerta' ? '🔗 Conciliado con alerta de tarjeta' : '✅ Gasto guardado'}</div>
        <div style="font-size:0.88rem; line-height:1.5;">
          <b>${escapeHtml(r.comercio || 'Movimiento')}</b> · ${fmtMoney(r.monto, r.moneda)}<br/>
          Cuenta: <b>${escapeHtml(state.selectedAccount)}</b> ${state.selectedSubcentro ? '(' + escapeHtml(state.selectedSubcentro) + ')' : ''}<br/>
          NCF: ${escapeHtml(r.ncf || 'Sin NCF')} (${escapeHtml(r.tipoNcf || 'Informal')})
          ${res.pregunta ? '<div class="alert-banner" style="margin:8px 0 0;">❓ ' + escapeHtml(res.pregunta) + '</div>' : ''}
        </div>
      `;
      box.classList.remove('hidden');
      state.capturedBase64 = '';
      document.getElementById('txtNota').value = '';
      document.getElementById('imgPreviewWrap').classList.add('hidden');
      toast('Procesado correctamente');
      await syncAll(true);
    } catch (err) {
      toast(err.message, 4500);
    } finally {
      btn.disabled = false; btn.textContent = 'Guardar y Analizar con IA';
    }
  };

  // Filtros en Movimientos
  document.querySelectorAll('#datePresetGrid button').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('#datePresetGrid button').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      state.histPreset = btn.dataset.preset;
      document.getElementById('customDateWrap').classList.toggle('hidden', state.histPreset !== 'custom');
      renderMovimientos();
    };
  });
  document.getElementById('fltDesde').onchange = renderMovimientos;
  document.getElementById('fltHasta').onchange = renderMovimientos;
  document.getElementById('fltCuenta').onchange = () => { updateHistorySubFilter(); renderMovimientos(); };
  document.getElementById('fltSubcentro').onchange = renderMovimientos;
  document.getElementById('fltBuscar').oninput = renderMovimientos;

  // Modal de edición rápida desde Movimientos
  document.getElementById('editCuenta').onchange = (e) => populateEditSubcentro(e.target.value, '');
  document.getElementById('btnEditCancel').onclick = () => document.getElementById('editModal').classList.add('hidden');
  document.getElementById('btnEditSave').onclick = () => {
    const tx = state.editingTx;
    if (!tx) return;
    const newCta = document.getElementById('editCuenta').value;
    const newSub = document.getElementById('editSubcentro').value || '';
    const newNota = document.getElementById('editNota').value.trim();
    document.getElementById('editModal').classList.add('hidden');

    // Optimistic update instantáneo también al editar
    tx.Cuenta_Destino = newCta;
    tx.Subcentro = newSub;
    tx.Notas = newNota;
    const prop = tx.Propiedad_Fondo || 'Personal_Mixta';
    tx.Es_Reembolsable = (newCta !== 'Personal (Ángel)' && prop === 'Personal_Mixta' && tx.Tipo_Operacion === 'Gasto') ? 'SI' : 'NO';
    tx.Estado_Reembolso = tx.Es_Reembolsable === 'SI' ? (tx.Estado_Reembolso === 'Reembolsado' ? 'Reembolsado' : 'Pendiente') : 'N/A';
    recomputeLocalReembolsos();
    renderMovimientos();
    renderResumen();

    state.saveQueue.push({
      txBackup: tx,
      payload: { movId: tx.ID_Mov, cuentaDestino: newCta, subcentro: newSub, notas: newNota }
    });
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
      toast(`Listo: ${res.scan.alertasNuevas} alertas, ${res.scan.estadosPdf} PDFs`);
    } catch (err) { toast(err.message, 4500); }
  };
  document.getElementById('btnScan15').onclick = async () => {
    toast('Ejecutando prueba retroactiva (15 días)...', 7000);
    try {
      const res = await apiCall('runScanNow', { days: 15, includeBeforeStart: true });
      state.data = res.init; renderAll();
      toast(`Prueba lista: ${res.scan.alertasNuevas} alertas, ${res.scan.transferencias} transf., ${res.scan.paypalEnriquecidos} PayPal`);
    } catch (err) { toast(err.message, 5000); }
  };

  // Efectivo manual & Consultor IA
  document.getElementById('btnAddCash').onclick = async () => {
    const amt = parseFloat(document.getElementById('cashAmt').value);
    const note = document.getElementById('cashNote').value.trim();
    if (isNaN(amt)) { toast('Escribe un monto válido'); return; }
    try {
      await apiCall('cashAdjustment', { monto: amt, concepto: note || 'Ajuste de caja' });
      document.getElementById('cashAmt').value = '';
      document.getElementById('cashNote').value = '';
      toast('Caja actualizada');
      await syncAll(true);
    } catch (err) { toast(err.message); }
  };

  document.getElementById('btnAskAI').onclick = async () => {
    const q = document.getElementById('chatInput').value.trim();
    if (!q) return;
    const out = document.getElementById('chatOutput');
    out.textContent = 'Analizando tu hoja de cálculo...';
    try {
      const res = await apiCall('askAssistant', { question: q });
      out.textContent = res.answer;
    } catch (err) { out.textContent = 'Error: ' + err.message; }
  };

  // Ajustes conexión y llaves locales
  document.getElementById('btnSaveConn').onclick = async () => {
    saveLocalCfg({
      url: document.getElementById('cfgUrl').value.trim(),
      token: document.getElementById('cfgToken').value.trim()
    });
    const startDate = document.getElementById('cfgStartDate').value;
    await syncAll(false);
    if (startDate && state.data) {
      try { await apiCall('saveConfig', { fechaInicio: startDate }); } catch (e) {}
    }
  };
  document.getElementById('btnSaveLocalKeys').onclick = () => {
    saveLocalCfg({
      cedula: document.getElementById('cfgCedula').value.trim(),
      rnc: document.getElementById('cfgRnc').value.trim()
    });
    toast('Cédula y RNC guardados solo en este dispositivo');
  };

  // Ajustes dinámicos: Subcuentas Personales, Proyectos Agudelo, Cuentas y Productos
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
      document.getElementById('newAcctName').value = '';
      document.getElementById('newAcctSubs').value = '';
      renderAll(); toast('Cuenta agregada');
    } catch (err) { toast(err.message); }
  };
  document.getElementById('btnAddProd').onclick = async () => {
    const banco = document.getElementById('newProdBanco').value.trim();
    if (!banco) return;
    try {
      state.data = await apiCall('saveConfig', {
        nuevoProducto: {
          banco,
          nombre: document.getElementById('newProdNombre').value.trim(),
          ultimos4: document.getElementById('newProdU4').value.trim(),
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
