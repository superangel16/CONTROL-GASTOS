if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const LS_KEY = 'control_gastos_cfg_v1';
const state = {
  cfg: loadLocalCfg(),
  data: null,
  selectedAccount: '',
  selectedProject: '',
  capturedBase64: '',
  pendingProjectPick: {},
  recognition: null,
  isRecording: false
};

function loadLocalCfg() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || '{}');
  } catch (e) {
    return {};
  }
}
function saveLocalCfg(patch) {
  state.cfg = Object.assign({}, state.cfg, patch);
  localStorage.setItem(LS_KEY, JSON.stringify(state.cfg));
}

function toast(msg, ms = 3200) {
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

// ============================================================================
// COMUNICACIÓN CON GOOGLE APPS SCRIPT (CORS-FREE text/plain)
// ============================================================================
async function apiCall(action, payload = {}) {
  if (!state.cfg.url || !state.cfg.token) {
    throw new Error('Configura tu URL y Token en la pestaña Ajustes.');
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
  document.getElementById('syncStatus').textContent = 'Sincronizando...';
  try {
    state.data = await apiCall('getInitData');
    renderAll();
    const t = new Date().toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });
    document.getElementById('syncStatus').textContent = 'En línea · Actualizado ' + t;
    if (!silent) toast('Datos actualizados');
  } catch (err) {
    document.getElementById('syncStatus').textContent = 'Error de conexión';
    toast(err.message, 4500);
  }
}

// ============================================================================
// RENDERIZADO GENERAL DE LA INTERFAZ
// ============================================================================
function renderAll() {
  if (!state.data) return;
  const d = state.data;

  // Badges en navegación
  const pCount = (d.pendientes || []).length;
  const bPend = document.getElementById('navBadgePend');
  bPend.textContent = pCount;
  bPend.classList.toggle('hidden', pCount === 0);

  const eCount = (d.estados || []).filter(e => e.Estado_Proceso === 'Pendiente_Desbloqueo' || e.Estado_Proceso === 'Con_Pendientes').length;
  const bEst = document.getElementById('navBadgeEst');
  bEst.textContent = eCount;
  bEst.classList.toggle('hidden', eCount === 0);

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

  renderCaptureAccounts();
  renderPendientes();
  renderEstados();
  renderResumen();

  // Cargar proyectos de Agudelo en Ajustes
  const ag = (d.cuentas || []).find(c => c.ID_Cuenta === 'AGUDELO');
  if (ag) document.getElementById('cfgAgudeloProjs').value = ag.Subcentros_CSV || '';
  if (d.fechaInicio) document.getElementById('cfgStartDate').value = d.fechaInicio;
}

function getAgudeloProjects() {
  const ag = (state.data && state.data.cuentas || []).find(c => c.ID_Cuenta === 'AGUDELO');
  return ag && ag.Subcentros_CSV ? ag.Subcentros_CSV.split(',').map(s => s.trim()).filter(Boolean) : ['General'];
}

function renderCaptureAccounts() {
  const grid = document.getElementById('captureAccountsGrid');
  const cuentas = (state.data && state.data.cuentas) || [
    { ID_Cuenta: 'AGUDELO', Nombre: 'Agudelo Construcciones', Usa_Subcentro: 'SI' },
    { ID_Cuenta: 'YORKIS', Nombre: 'Mudanza Yorkis', Usa_Subcentro: 'NO' },
    { ID_Cuenta: 'BREA', Nombre: 'Transporte Brea', Usa_Subcentro: 'NO' },
    { ID_Cuenta: 'PRESTAMOS', Nombre: 'Préstamos / Financiamiento', Usa_Subcentro: 'NO' },
    { ID_Cuenta: 'PERSONAL', Nombre: 'Personal (Ángel)', Usa_Subcentro: 'NO' }
  ];

  grid.innerHTML = '';
  cuentas.forEach(c => {
    const btn = document.createElement('button');
    btn.className = 'acct-btn' + (state.selectedAccount === c.Nombre ? ' selected' : '');
    btn.textContent = c.Nombre;
    btn.onclick = () => {
      state.selectedAccount = c.Nombre;
      state.selectedProject = '';
      renderCaptureAccounts();
      const drawer = document.getElementById('agudeloProjectDrawer');
      if (c.Usa_Subcentro === 'SI' || c.ID_Cuenta === 'AGUDELO') {
        drawer.classList.remove('hidden');
        renderAgudeloDrawer();
      } else {
        drawer.classList.add('hidden');
      }
    };
    grid.appendChild(btn);
  });
}

function renderAgudeloDrawer() {
  const pGrid = document.getElementById('agudeloProjectsGrid');
  pGrid.innerHTML = '';
  getAgudeloProjects().forEach(proj => {
    const btn = document.createElement('button');
    btn.className = 'acct-btn sm' + (state.selectedProject === proj ? ' selected' : '');
    btn.textContent = proj;
    btn.onclick = () => {
      state.selectedProject = proj;
      renderAgudeloDrawer();
    };
    pGrid.appendChild(btn);
  });
}

function renderPendientes() {
  const list = document.getElementById('pendientesList');
  const items = (state.data && state.data.pendientes) || [];
  if (!items.length) {
    list.innerHTML = '<div class="card" style="text-align:center; color:#6ee7b7;">✅ Todo clasificado y al día. Cero consumos huérfanos.</div>';
    return;
  }

  const cuentas = state.data.cuentas || [];
  const projs = getAgudeloProjects();
  list.innerHTML = '';

  items.forEach(tx => {
    const isFee = tx.Estado_Conciliacion === 'Cargo_Oculto';
    const card = document.createElement('div');
    card.className = 'tx-card' + (isFee ? ' fee' : '');
    const badgeClass = isFee ? 'danger' : (tx.Estado_Conciliacion === 'Diferencia_Monto' ? 'warn' : '');
    const badgeLabel = isFee ? 'CARGO OCULTO BANCO' : (tx.Tipo_Operacion === 'Transferencia' ? 'TRANSFERENCIA' : tx.Estado_Conciliacion);

    card.innerHTML = `
      <div class="tx-head">
        <div>
          <div style="font-weight:700; font-size:0.96rem;">${escapeHtml(tx.Comercio_Limpio || tx.Comercio_Banco)}</div>
          <div class="tx-meta">
            ${tx.Fecha_Consumo} ${tx.Hora || ''} · ${escapeHtml(tx.Origen_Fondo)}
            ${tx.Notas ? '<br/><i>' + escapeHtml(tx.Notas) + '</i>' : ''}
          </div>
        </div>
        <div style="text-align:right;">
          <div class="tx-amt ${tx.Moneda === 'USD' ? 'usd' : ''}">${fmtMoney(tx.Monto_Original, tx.Moneda)}</div>
          <span class="badge ${badgeClass}">${badgeLabel}</span>
        </div>
      </div>
      <div class="chip-grid" data-mov="${tx.ID_Mov}"></div>
      <div class="sub-drawer hidden" id="sub-${tx.ID_Mov}"></div>
    `;

    const grid = card.querySelector('.chip-grid');
    cuentas.forEach(c => {
      const b = document.createElement('button');
      b.className = 'acct-btn sm';
      b.textContent = c.Nombre.replace(' Construcciones', '').replace(' / Financiamiento', '');
      b.onclick = () => {
        if (c.Usa_Subcentro === 'SI' || c.ID_Cuenta === 'AGUDELO') {
          const sub = card.querySelector('#sub-' + tx.ID_Mov);
          sub.classList.remove('hidden');
          sub.innerHTML = '<div class="topbar-sub" style="margin-bottom:6px; color:#38bdf8;">Elige proyecto Agudelo:</div><div class="chip-grid"></div>';
          const sg = sub.querySelector('.chip-grid');
          projs.forEach(pr => {
            const pb = document.createElement('button');
            pb.className = 'acct-btn sm';
            pb.textContent = pr;
            pb.onclick = () => classifyNow(tx.ID_Mov, c.Nombre, pr, false, card);
            sg.appendChild(pb);
          });
        } else {
          classifyNow(tx.ID_Mov, c.Nombre, '', false, card);
        }
      };
      grid.appendChild(b);
    });

    if (tx.Tipo_Operacion === 'Transferencia') {
      const bInt = document.createElement('button');
      bInt.className = 'acct-btn sm';
      bInt.style.borderColor = '#64748b';
      bInt.textContent = '⇄ Propia / Ignorar';
      bInt.onclick = () => classifyNow(tx.ID_Mov, '', '', true, card);
      grid.appendChild(bInt);
    }

    list.appendChild(card);
  });
}

async function classifyNow(movId, cuenta, subcentro, marcarInterno, cardEl) {
  cardEl.style.opacity = '0.45';
  try {
    const res = await apiCall('classifyPending', { movId, cuentaDestino: cuenta, subcentro, marcarInterno });
    toast(marcarInterno ? 'Marcada como transferencia interna' : `Asignado a ${cuenta}${res.esReembolsable === 'SI' ? ' (Reembolso abierto)' : ''}`);
    await syncAll(true);
  } catch (err) {
    cardEl.style.opacity = '1';
    toast(err.message, 4000);
  }
}

// ============================================================================
// ESTADOS DE CUENTA PDF: DESBLOQUEO LOCAL EN CASCADA CON PDF.JS
// ============================================================================
function renderEstados() {
  const wrap = document.getElementById('estadosList');
  const items = (state.data && state.data.estados) || [];
  if (!items.length) {
    wrap.innerHTML = '<div class="card topbar-sub">Aún no hay estados de cuenta PDF detectados. Usa "Prueba 15 días" en Pendientes para traer tus cortes de diciembre.</div>';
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

    // Lista en cascada automática (sin preguntar primero): sin clave -> cédula -> RNC -> clave guardada del banco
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
    let pdfDoc = null;
    let workingPwd = null;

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

    // Solo si NINGUNA clave automática funcionó, preguntar al usuario
    if (!pdfDoc) {
      const manualPwd = await askPasswordModal(st.Banco + ' *' + st.Ultimos_4);
      if (manualPwd === null) return;
      pdfDoc = await pdfjsLib.getDocument({ data: rawBytes.slice(), password: manualPwd }).promise;
      workingPwd = manualPwd;
      saveLocalCfg({ [bankKey]: manualPwd });
    } else if (workingPwd && workingPwd !== savedBankPwd) {
      saveLocalCfg({ [bankKey]: workingPwd });
    }

    toast('PDF desbloqueado en tu teléfono. Extrayendo texto y conciliando con IA...', 6000);
    let fullText = '';
    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const tc = await page.getTextContent();
      fullText += '\n--- PAGINA ' + p + ' ---\n' + tc.items.map(it => it.str).join(' ');
    }

    const result = await apiCall('reconcileStatementText', {
      idCorte: st.ID_Corte,
      banco: st.Banco,
      ultimos4: st.Ultimos_4,
      pdfText: fullText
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
  let reimbHtml = (r.reembolsosCorte || []).map(x =>
    `<li><b>${escapeHtml(x.empresa)}:</b> ${fmtMoney(x.dop, 'DOP')} · ${fmtMoney(x.usd, 'USD')} (${x.count} mov.)</li>`
  ).join('') || '<li>Sin reembolsos empresariales en este corte.</li>';

  let ocultosHtml = (r.ocultosDetalle || []).map(o =>
    `<li style="color:#fca5a5;">${escapeHtml(o.comercio)}: ${fmtMoney(o.monto, o.moneda)}</li>`
  ).join('') || '<li style="color:#6ee7b7;">Ningún cargo oculto detectado.</li>';

  box.innerHTML = `
    <div class="card-title">Resultado Auditoría · ${escapeHtml(st.Banco)} *${st.Ultimos_4}</div>
    <div style="font-size:0.88rem; line-height:1.5;">
      <b>Corte:</b> ${res.fechaCorte || '-'} · <b>Vence:</b> ${res.fechaLimitePago || '-'}<br/>
      <b>Total:</b> ${fmtMoney(res.totalDOP, 'DOP')} / ${fmtMoney(res.totalUSD, 'USD')}<br/>
      ✅ Conciliados: <b>${r.conciliadas}</b> · ⚠️ Faltantes enviados a Pendientes: <b>${r.faltantes}</b> · 🚨 Cargos ocultos: <b>${r.cargosOcultos}</b>
      <div class="divider"></div>
      <b>Desglose de pago / reembolso por empresa:</b>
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
      `Probamos sin clave, con tu cédula y tu RNC en ${title}. Escribe la contraseña de este banco para guardarla solo en este teléfono:`;
    inp.value = '';
    modal.classList.remove('hidden');
    inp.focus();

    const cleanup = (val) => {
      modal.classList.add('hidden');
      resolve(val);
    };
    document.getElementById('btnPwdCancel').onclick = () => cleanup(null);
    document.getElementById('btnPwdConfirm').onclick = () => cleanup(inp.value.trim());
  });
}

// ============================================================================
// RESUMEN, REEMBOLSOS, EFECTIVO Y CHAT IA
// ============================================================================
function renderResumen() {
  const d = state.data;
  document.getElementById('kpiCash').textContent = fmtMoney(d.saldoEfectivo, 'DOP');
  document.getElementById('kpiPending').textContent = (d.pendientes || []).length;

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
// CÁMARA (COMPRESIÓN CLIENTE) + VOZ (es-DO)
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
  if (!SR) { toast('Tu navegador no soporta dictado por voz. Escribe en el cuadro.'); return; }
  if (state.isRecording && state.recognition) {
    state.recognition.stop();
    return;
  }
  const rec = new SR();
  rec.lang = 'es-DO';
  rec.interimResults = false;
  state.recognition = rec;
  state.isRecording = true;
  document.getElementById('btnVoice').classList.add('recording');
  document.getElementById('voiceLabel').textContent = 'Escuchando...';

  rec.onresult = (e) => {
    const txt = e.results[0][0].transcript;
    const box = document.getElementById('txtNota');
    box.value = (box.value ? box.value + ' ' : '') + txt;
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

// ============================================================================
// EVENTOS Y ARRANQUE
// ============================================================================
function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}
function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

document.addEventListener('DOMContentLoaded', () => {
  // Registrar Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Navegación inferior
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    };
  });

  // Cargar ajustes locales
  document.getElementById('cfgUrl').value = state.cfg.url || '';
  document.getElementById('cfgToken').value = state.cfg.token || '';
  document.getElementById('cfgCedula').value = state.cfg.cedula || '';
  document.getElementById('cfgRnc').value = state.cfg.rnc || '';

  // Cámara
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

  // Voz
  document.getElementById('btnVoice').onclick = toggleVoice;

  // Enviar captura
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
        subcentro: state.selectedProject,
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
          Cuenta: <b>${escapeHtml(state.selectedAccount)}</b> ${state.selectedProject ? '(' + escapeHtml(state.selectedProject) + ')' : ''}<br/>
          NCF: ${escapeHtml(r.ncf || 'Sin NCF')} (${escapeHtml(r.tipoNcf || 'Informal')})
          ${res.pregunta ? '<div class="alert-banner" style="margin:8px 0 0;">❓ ' + escapeHtml(res.pregunta) + '</div>' : ''}
        </div>
      `;
      box.classList.remove('hidden');
      // Limpiar formulario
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

  // Botones de barrido Gmail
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
      toast(`Prueba lista: ${res.scan.alertasNuevas} alertas, ${res.scan.transferencias} transf., ${res.scan.estadosPdf} PDFs`);
    } catch (err) { toast(err.message, 5000); }
  };

  // Efectivo manual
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

  // Chat Consultor IA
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

  // Configuración dinámica (Agudelo proyectos, cuentas, productos)
  document.getElementById('btnSaveAgudeloProjs').onclick = async () => {
    try {
      state.data = await apiCall('saveConfig', { agudeloProyectos: document.getElementById('cfgAgudeloProjs').value.trim() });
      renderAll(); toast('Proyectos de Agudelo actualizados');
    } catch (err) { toast(err.message); }
  };
  document.getElementById('btnAddAcct').onclick = async () => {
    const nombre = document.getElementById('newAcctName').value.trim();
    if (!nombre) return;
    try {
      state.data = await apiCall('saveConfig', { nuevaCuenta: { nombre } });
      document.getElementById('newAcctName').value = '';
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
