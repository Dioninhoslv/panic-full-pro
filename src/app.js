'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const panic = require('./panic');
const asaas = require('./asaas');
const { esc, money, layout, resultHTML } = require('./views');

const PUBLIC = path.join(__dirname, '..', 'public');
const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, d) => new Date(new Date(iso).getTime() + d * 864e5).toISOString();

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hash] = stored.split('$');
  const test = crypto.scryptSync(String(pw), salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
const maskCpf = (cpf) => {
  const d = String(cpf || '').replace(/\D/g, '');
  return d.length >= 5 ? `***.${d.slice(3, 6)}.***-${d.slice(-2)}` : '***';
};

async function getSettings() {
  let s = await db.get('settings', 'main');
  if (!s) {
    s = {
      id: 'main', price: 19.9, graceDays: 3, asaasEnv: 'sandbox',
      asaasApiKey: '', webhookToken: process.env.ASAAS_WEBHOOK_TOKEN || '',
      adminPasswordHash: process.env.ADMIN_PASSWORD ? hashPassword(process.env.ADMIN_PASSWORD) : '',
    };
    await db.put('settings', 'main', s);
  }
  if (!s.adminPasswordHash && process.env.ADMIN_PASSWORD) {
    s.adminPasswordHash = hashPassword(process.env.ADMIN_PASSWORD);
    await db.put('settings', 'main', s);
  }
  return s;
}
const saveSettings = (s) => db.put('settings', 'main', s);

async function logEvent(type, message, meta) {
  const e = { id: uid(), type, message, meta: meta || {}, at: now() };
  await db.put('events', e.id, e);
  return e;
}

// ---------- acesso ----------
function hasAccess(sub, settings) {
  if (!sub) return false;
  if (sub.status === 'bloqueada' || sub.status === 'cancelada') return false;
  if (sub.activeUntil && new Date(sub.activeUntil) > new Date()) return true;
  if (sub.status === 'ativa') return true;
  if (sub.status === 'vencida' && sub.overdueSince) {
    return new Date(addDays(sub.overdueSince, settings.graceDays)) > new Date();
  }
  return false;
}
const STATUS_LABEL = {
  aguardando_configuracao: 'Aguardando configuração de pagamento',
  pendente: 'Pendente de pagamento', ativa: 'Ativa', vencida: 'Vencida',
  cancelada: 'Cancelada', bloqueada: 'Bloqueada',
};

// ---------- Asaas: aplicar status de pagamento ----------
async function applyPayment(sub, payment, settings, source) {
  const st = payment.status;
  sub.invoiceUrl = payment.invoiceUrl || sub.invoiceUrl;
  sub.nextDueDate = payment.dueDate || sub.nextDueDate;
  if (st === 'CONFIRMED' || st === 'RECEIVED' || st === 'RECEIVED_IN_CASH') {
    sub.status = 'ativa';
    sub.overdueSince = null;
    sub.activeUntil = addDays(payment.dueDate || today(), 31);
    await logEvent('pagamento_confirmado', `Pagamento confirmado (${source})`, { subscriberId: sub.id, paymentId: payment.id });
  } else if (st === 'OVERDUE') {
    if (sub.status !== 'bloqueada' && sub.status !== 'cancelada') sub.status = 'vencida';
    sub.overdueSince = payment.dueDate || today();
    await logEvent('pagamento_vencido', `Cobrança vencida (${source})`, { subscriberId: sub.id, paymentId: payment.id });
  } else if (['REFUNDED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'].includes(st)) {
    sub.status = 'bloqueada';
    sub.activeUntil = null;
    await logEvent('pagamento_estornado', `Estorno/chargeback (${source})`, { subscriberId: sub.id, paymentId: payment.id });
  } else if (st === 'PENDING' && sub.status !== 'ativa') {
    sub.status = 'pendente';
  }
  sub.updatedAt = now();
  await db.put('subscribers', sub.id, sub);
  return sub;
}

async function syncSubscriber(sub, settings) {
  if (!settings.asaasApiKey || !sub.asaasSubscriptionId) return sub;
  const data = await asaas.listSubscriptionPayments(settings, sub.asaasSubscriptionId);
  const payments = (data && data.data) || [];
  payments.sort((a, b) => String(b.dueDate).localeCompare(String(a.dueDate)));
  // Aplica do mais antigo ao mais recente para o estado final ser o atual.
  for (const p of [...payments].reverse()) await applyPayment(sub, p, settings, 'sincronização');
  return sub;
}

async function createAsaasSubscription(sub, settings) {
  if (!sub.asaasCustomerId) {
    const customer = await asaas.createCustomer(settings, sub);
    sub.asaasCustomerId = customer.id;
  }
  if (!sub.asaasSubscriptionId) {
    const subscription = await asaas.createSubscription(settings, {
      customerId: sub.asaasCustomerId, value: settings.price, nextDueDate: today(),
    });
    sub.asaasSubscriptionId = subscription.id;
  }
  sub.status = 'pendente';
  await db.put('subscribers', sub.id, sub);
  await syncSubscriber(sub, settings);
  await logEvent('assinatura_criada', 'Assinatura criada no Asaas', { subscriberId: sub.id });
  return sub;
}

// ---------- HTTP helpers ----------
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function readBody(req, limit = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Arquivo muito grande')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function parseRequest(req) {
  const raw = await readBody(req);
  const type = req.headers['content-type'] || '';
  if (type.includes('application/json')) { try { return JSON.parse(raw || '{}'); } catch (_) { return {}; } }
  const params = new URLSearchParams(raw);
  return Object.fromEntries(params.entries());
}
function send(res, status, body, type = 'text/html; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(body);
}
const redirect = (res, to, headers = {}) => send(res, 303, '', 'text/plain', { Location: to, ...headers });
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');

async function createSession(res, kind, subjectId) {
  const id = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(16).toString('hex');
  await db.put('sessions', id, { id, kind, subjectId, csrf, expiresAt: addDays(now(), 30), createdAt: now() });
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `pfp_session=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`);
  return { id, kind, subjectId, csrf };
}
async function getSession(req) {
  const id = parseCookies(req).pfp_session;
  if (!id) return null;
  const s = await db.get('sessions', id);
  if (!s || new Date(s.expiresAt) < new Date()) return null;
  return s;
}
const csrfField = (session) => `<input type="hidden" name="_csrf" value="${esc(session ? session.csrf : '')}">`;
function checkCsrf(req, session, body) {
  if (!session) return false;
  return body && body._csrf === session.csrf;
}

// ---------- Paginas ----------
function homePage(settings, user, admin) {
  const price = money(settings.price);
  const example = panic.analyze(JSON.stringify({ product: 'iPhone15,3', panicString: 'panic(cpu 0 caller 0x0): SMC PANIC - ASSERT: SMC BSC failure, TAOC ---- S.sensor array 0 - 5 is 0, 524288, 0, 0, 0' }));
  const body = `
  <section class="hero"><div>
    <p class="eyebrow">Para técnicos de iPhone</p>
    <h1>Descubra a peça com defeito pelo Panic Full do iPhone</h1>
    <p class="lead">Envie o relatório e receba a peça mais provável, a foto real dela e onde ela fica no aparelho — sem trocar peça no escuro.</p>
    <p class="cta"><a class="btn big" href="/assinar">Assinar por ${price}/mês</a>
    <a class="btn ghost big" href="#como-funciona">Ver como funciona</a></p>
    <p class="muted">Pix, boleto ou cartão pela fatura do Asaas. Cancele quando quiser.</p>
  </div><div>${resultHTML(example)}</div></section>

  <section id="como-funciona" class="section"><h2>Como funciona</h2>
  <div class="grid3">
    <div class="card step"><span>1</span><h3>Envie o Panic Full</h3><p>Arquivo .ips/.txt ou texto colado, direto do aparelho.</p></div>
    <div class="card step"><span>2</span><h3>Análise automática</h3><p>A leitura usa a linha do panic e o modelo exato — sem se confundir com palavras soltas do arquivo.</p></div>
    <div class="card step"><span>3</span><h3>Veja a peça</h3><p>Foto real da peça, diagrama de onde ela fica e o primeiro teste de bancada.</p></div>
  </div></section>

  <section class="section"><h2>Por que técnicos usam</h2><div class="grid3">
    <div class="card"><h3>Precisão pela linha do panic</h3><p>Sensor nomeado e código SMC decodificado pelo modelo exato, inclusive códigos combinados.</p></div>
    <div class="card"><h3>Foto real da peça</h3><p>Você reconhece o flex na bancada antes de abrir o aparelho.</p></div>
    <div class="card"><h3>Histórico por aparelho</h3><p>Análises salvas para acompanhar recorrência e montar a ordem de serviço.</p></div>
  </div></section>

  <section class="section"><h2>Caso real</h2><div class="card">
    <p>Um iPhone 14 Pro Max reiniciando com código SMC <strong>524288</strong> foi apontado como NAND por um sistema e como flex do botão Power por outro. A leitura correta, pela linha do panic, era <strong>flex frontal / sensor de proximidade</strong> — o ANS2 que confundiu um dos sistemas estava só na lista de processos do arquivo.</p>
  </div></section>

  <section id="plano" class="section"><h2>Plano</h2><div class="card price-card">
    <p class="price">${price}<small>/mês</small></p>
    <ul><li>Análises ilimitadas de Panic Full</li><li>Foto real da peça + diagrama de localização</li>
    <li>Códigos SMC por modelo e sensores nomeados</li><li>Histórico de análises</li><li>Pagamento via Asaas (Pix, boleto ou cartão)</li></ul>
    <a class="btn big" href="/assinar">Assinar agora</a>
  </div></section>

  <section class="section"><h2>Perguntas frequentes</h2>
    <details><summary>O sistema garante 100% do defeito?</summary><p>Não — nenhum Panic Full sozinho garante. Ele aponta a peça mais provável, a confiança e o teste para confirmar antes de trocar.</p></details>
    <details><summary>Quais modelos ele lê?</summary><p>Sensores nomeados (mic1, mic2, Prs0, TG0B/TG0V) e códigos SMC dos modelos com tabela confirmada, como iPhone 13 a 16 Pro. Modelo sem tabela: ele pede o modelo em vez de chutar.</p></details>
    <details><summary>Como pago?</summary><p>Assinatura mensal pelo Asaas: você escolhe Pix, boleto ou cartão na fatura. O acesso libera quando o pagamento confirma.</p></details>
    <details><summary>Posso cancelar?</summary><p>Sim, na sua conta, quando quiser. O acesso continua até o fim do ciclo pago.</p></details>
  </section>`;
  return layout({ title: 'Descubra a peça com defeito pelo Panic Full', body, user, settings, admin });
}

function formPage({ title, heading, action, fields, submit, settings, error, extra = '' }) {
  const body = `<section class="section narrow"><h1>${esc(heading)}</h1>
  ${error ? `<p class="alert">${esc(error)}</p>` : ''}
  <form method="post" action="${action}" class="card form">
  ${fields.map((f) => `<label>${esc(f.label)}<input name="${f.name}" type="${f.type || 'text'}" ${f.required ? 'required' : ''} ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : ''} value="${esc(f.value || '')}">${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`).join('')}
  <button class="btn big" type="submit">${esc(submit)}</button>${extra}</form></section>`;
  return layout({ title, body, settings });
}

// ---------- App ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const settings = await getSettings();
  const session = await getSession(req);
  const user = session && session.kind === 'subscriber' ? await db.get('subscribers', session.subjectId) : null;
  const isAdmin = !!(session && session.kind === 'admin');

  // Estatico
  if (req.method === 'GET' && (pathname === '/styles.css' || pathname === '/app.js' || pathname.startsWith('/img/'))) {
    const file = path.join(PUBLIC, pathname);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file)) return send(res, 404, 'Não encontrado');
    const types = { '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png' };
    return send(res, 200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream',
      { 'Cache-Control': 'public, max-age=86400' });
  }
  if (pathname === '/health') return json(res, 200, { ok: true, db: db.mode });

  if (req.method === 'GET' && pathname === '/') return send(res, 200, homePage(settings, user, isAdmin));

  if (pathname === '/assinar') {
    if (req.method === 'GET') {
      return send(res, 200, formPage({
        title: 'Assinar', heading: `Assinar por ${money(settings.price)}/mês`, action: '/assinar', settings,
        submit: 'Criar conta e assinar',
        fields: [
          { name: 'name', label: 'Nome completo', required: true, autocomplete: 'name' },
          { name: 'email', label: 'E-mail', type: 'email', required: true, autocomplete: 'email' },
          { name: 'cpf', label: 'CPF ou CNPJ', required: true, hint: 'Usado só para gerar a cobrança no Asaas.' },
          { name: 'phone', label: 'Celular / WhatsApp', type: 'tel', autocomplete: 'tel' },
          { name: 'password', label: 'Senha', type: 'password', required: true, autocomplete: 'new-password' },
        ],
        extra: '<p class="muted">Já tem conta? <a href="/entrar">Entrar</a></p>',
      }));
    }
    const b = await parseRequest(req);
    const email = String(b.email || '').trim().toLowerCase();
    const cpf = String(b.cpf || '').replace(/\D/g, '');
    if (!b.name || !email.includes('@') || ![11, 14].includes(cpf.length) || String(b.password || '').length < 6) {
      return send(res, 400, formPage({ title: 'Assinar', heading: 'Assinar', action: '/assinar', settings, submit: 'Criar conta e assinar', error: 'Confira nome, e-mail, CPF/CNPJ e senha (mínimo 6 caracteres).', fields: [] }));
    }
    const existing = (await db.all('subscribers')).find((s) => s.email === email);
    if (existing) return redirect(res, '/entrar?erro=email-ja-cadastrado');
    const sub = {
      id: uid(), name: String(b.name).trim(), email, cpf,
      phone: String(b.phone || '').replace(/\D/g, ''),
      passwordHash: hashPassword(b.password),
      status: settings.asaasApiKey ? 'pendente' : 'aguardando_configuracao',
      asaasCustomerId: null, asaasSubscriptionId: null, invoiceUrl: null,
      nextDueDate: null, activeUntil: null, overdueSince: null,
      createdAt: now(), updatedAt: now(),
    };
    await db.put('subscribers', sub.id, sub);
    await logEvent('cadastro', 'Novo cadastro de assinante', { subscriberId: sub.id });
    if (settings.asaasApiKey) {
      try { await createAsaasSubscription(sub, settings); }
      catch (e) { await logEvent('erro_asaas', `Erro ao criar assinatura: ${e.message}`, { subscriberId: sub.id }); }
    }
    await createSession(res, 'subscriber', sub.id);
    return redirect(res, '/conta');
  }

  if (pathname === '/entrar') {
    if (req.method === 'GET') {
      return send(res, 200, formPage({
        title: 'Entrar', heading: 'Entrar', action: '/entrar', settings, submit: 'Entrar',
        error: url.searchParams.get('erro') ? 'E-mail já cadastrado ou dados inválidos. Tente entrar.' : null,
        fields: [
          { name: 'email', label: 'E-mail', type: 'email', required: true, autocomplete: 'email' },
          { name: 'password', label: 'Senha', type: 'password', required: true, autocomplete: 'current-password' },
        ],
        extra: '<p class="muted">Ainda não assina? <a href="/assinar">Assinar</a></p>',
      }));
    }
    const b = await parseRequest(req);
    const sub = (await db.all('subscribers')).find((s) => s.email === String(b.email || '').trim().toLowerCase());
    if (!sub || !verifyPassword(b.password || '', sub.passwordHash)) {
      return send(res, 401, formPage({ title: 'Entrar', heading: 'Entrar', action: '/entrar', settings, submit: 'Entrar', error: 'E-mail ou senha incorretos.', fields: [] }));
    }
    await createSession(res, 'subscriber', sub.id);
    return redirect(res, '/conta');
  }

  if (pathname === '/sair' && req.method === 'POST') {
    if (session) await db.del('sessions', session.id);
    return redirect(res, '/', { 'Set-Cookie': 'pfp_session=; Path=/; HttpOnly; Max-Age=0' });
  }

  if (pathname === '/conta') {
    if (!user) return redirect(res, '/entrar');
    if (req.method === 'GET') {
      if (settings.asaasApiKey && user.asaasSubscriptionId) {
        try { await syncSubscriber(user, settings); } catch (_) { /* mantem estado local */ }
      }
      const access = hasAccess(user, settings);
      const body = `<section class="section narrow"><h1>Minha conta</h1>
      <div class="card"><p><strong>${esc(user.name)}</strong> · ${esc(user.email)}</p>
      <p>Status: <span class="badge">${esc(STATUS_LABEL[user.status] || user.status)}</span></p>
      ${user.nextDueDate ? `<p class="muted">Próxima cobrança: ${esc(user.nextDueDate)} · ${money(settings.price)}/mês</p>` : ''}
      ${access ? '<p><a class="btn big" href="/leitor">Analisar Panic Full</a></p>'
        : user.status === 'aguardando_configuracao'
          ? '<p class="alert">Pagamento ainda não configurado pelo administrador. Seu cadastro está salvo; assim que a cobrança for liberada, o link aparece aqui.</p>'
          : `<p class="alert">Para usar o leitor, conclua o pagamento da assinatura.</p>
             ${user.invoiceUrl ? `<p><a class="btn big" href="${esc(user.invoiceUrl)}" target="_blank" rel="noopener">Pagar agora</a></p>` : ''}
             <form method="post" action="/conta/verificar">${csrfField(session)}<button class="btn ghost" type="submit">Já paguei — verificar</button></form>`}
      <details><summary>Gerenciar assinatura</summary>
        <form method="post" action="/conta/cancelar" onsubmit="return confirm('Cancelar a assinatura?')">${csrfField(session)}
        <button class="btn danger" type="submit">Cancelar assinatura</button></form>
        <form method="post" action="/sair"><button class="btn ghost" type="submit">Sair</button></form>
      </details></div></section>`;
      return send(res, 200, layout({ title: 'Minha conta', body, user, settings, admin: isAdmin }));
    }
  }
  if (pathname === '/conta/verificar' && req.method === 'POST') {
    if (!user) return redirect(res, '/entrar');
    const b = await parseRequest(req);
    if (!checkCsrf(req, session, b)) return send(res, 403, 'Sessão inválida');
    if (!user.asaasSubscriptionId && settings.asaasApiKey) {
      try { await createAsaasSubscription(user, settings); } catch (e) { await logEvent('erro_asaas', e.message, { subscriberId: user.id }); }
    } else {
      try { await syncSubscriber(user, settings); } catch (e) { await logEvent('erro_asaas', e.message, { subscriberId: user.id }); }
    }
    return redirect(res, '/conta');
  }
  if (pathname === '/conta/cancelar' && req.method === 'POST') {
    if (!user) return redirect(res, '/entrar');
    const b = await parseRequest(req);
    if (!checkCsrf(req, session, b)) return send(res, 403, 'Sessão inválida');
    if (settings.asaasApiKey && user.asaasSubscriptionId) {
      try { await asaas.cancelSubscription(settings, user.asaasSubscriptionId); } catch (_) { /* cancela local mesmo assim */ }
    }
    user.status = 'cancelada'; user.updatedAt = now();
    await db.put('subscribers', user.id, user);
    await logEvent('cancelamento', 'Assinante cancelou', { subscriberId: user.id });
    return redirect(res, '/conta');
  }

  if (pathname === '/leitor' && req.method === 'GET') {
    if (!user && !isAdmin) return redirect(res, '/entrar');
    if (user && !hasAccess(user, settings)) return redirect(res, '/conta');
    const history = user
      ? (await db.all('analyses')).filter((a) => a.subscriberId === user.id)
        .sort((a, b) => b.at.localeCompare(a.at)).slice(0, 20)
      : [];
    const body = `<section class="section"><h1>Analisar Panic Full</h1>
    <div class="card form">
      <label>Arquivo .ips ou .txt<input type="file" id="panic-file" accept=".ips,.txt,text/plain"></label>
      <label>Ou cole o texto do relatório<textarea id="panic-text" rows="7" placeholder="Cole aqui o conteúdo do panic-full..."></textarea></label>
      <label>Modelo do aparelho (se o arquivo não trouxer)
        <select id="panic-model"><option value="">Detectar do arquivo</option>
        ${Object.entries(panic.MODELS).map(([code, name]) => `<option value="${code}">${esc(name)}</option>`).join('')}
        </select></label>
      <button class="btn big" id="panic-analyze" type="button">Analisar</button>
      <p class="muted" id="panic-error"></p>
    </div>
    <div id="panic-result"></div>
    ${history.length ? `<h2>Histórico</h2><div class="card"><ul>${history.map((a) => `<li>${esc(a.at.slice(0, 10))} — ${esc(a.modelName || '')} — ${esc(a.headline)}</li>`).join('')}</ul></div>` : ''}
    </section>`;
    return send(res, 200, layout({ title: 'Analisar Panic Full', body, user, settings, admin: isAdmin }));
  }

  if (pathname === '/api/analyze' && req.method === 'POST') {
    if (!user && !isAdmin) return json(res, 401, { error: 'Entre para analisar.' });
    if (user && !hasAccess(user, settings)) return json(res, 403, { error: 'Assinatura não ativa.' });
    const b = await parseRequest(req);
    let text = String(b.text || '');
    if (!text.trim()) return json(res, 400, { error: 'Envie o arquivo ou cole o texto do Panic Full.' });
    if (b.model && !/iPhone\d+,\d+/.test(text)) {
      text = JSON.stringify({ product: b.model, panicString: text });
    } else if (b.model) {
      // Modelo informado manualmente tem prioridade sobre o detectado.
      text = text.replace(/"product"\s*:\s*"[^"]+"/, `"product":"${b.model}"`);
    }
    const result = panic.analyze(text);
    if (user) {
      const rec = { id: uid(), subscriberId: user.id, at: now(), modelName: result.modelName, headline: result.headline, confidenceWord: result.confidenceWord };
      await db.put('analyses', rec.id, rec);
    }
    return json(res, 200, { result, html: resultHTML(result) });
  }

  // ---------- Webhook Asaas ----------
  if (pathname === '/webhooks/asaas' && req.method === 'POST') {
    const expected = settings.webhookToken || process.env.ASAAS_WEBHOOK_TOKEN || '';
    const got = req.headers['asaas-access-token'] || '';
    if (!expected || got !== expected) return json(res, 401, { error: 'token inválido' });
    const b = await parseRequest(req);
    const event = b.event || '';
    const payment = b.payment || {};
    const subscription = b.subscription || {};
    const dedupeKey = `${event}:${payment.id || subscription.id || ''}:${payment.status || subscription.status || ''}`;
    if (await db.get('webhooks', dedupeKey)) return json(res, 200, { ok: true, duplicate: true });
    await db.put('webhooks', dedupeKey, { id: dedupeKey, event, at: now() });

    const subs = await db.all('subscribers');
    const sub = subs.find((s) =>
      (payment.subscription && s.asaasSubscriptionId === payment.subscription) ||
      (subscription.id && s.asaasSubscriptionId === subscription.id) ||
      (payment.customer && s.asaasCustomerId === payment.customer));
    if (sub && payment.id) {
      const map = {
        PAYMENT_CONFIRMED: 'CONFIRMED', PAYMENT_RECEIVED: 'RECEIVED',
        PAYMENT_OVERDUE: 'OVERDUE', PAYMENT_REFUNDED: 'REFUNDED',
        PAYMENT_CHARGEBACK_REQUESTED: 'CHARGEBACK_REQUESTED',
      };
      if (map[event]) await applyPayment(sub, { ...payment, status: map[event] }, settings, 'webhook');
    } else if (sub && /SUBSCRIPTION_(DELETED|INACTIVATED)/.test(event)) {
      sub.status = 'cancelada'; sub.updatedAt = now();
      await db.put('subscribers', sub.id, sub);
    }
    await logEvent('webhook', `Webhook ${event}`, { subscriberId: sub ? sub.id : null });
    return json(res, 200, { ok: true });
  }

  // ---------- Admin ----------
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    if (pathname === '/admin/entrar') {
      if (req.method === 'GET') {
        return send(res, 200, formPage({
          title: 'Admin', heading: 'Área do administrador', action: '/admin/entrar', settings, submit: 'Entrar',
          error: settings.adminPasswordHash ? null : 'Senha do admin ainda não definida: configure ADMIN_PASSWORD no servidor e reinicie.',
          fields: [{ name: 'password', label: 'Senha do administrador', type: 'password', required: true }],
        }));
      }
      const b = await parseRequest(req);
      if (!settings.adminPasswordHash || !verifyPassword(b.password || '', settings.adminPasswordHash)) {
        return send(res, 401, formPage({ title: 'Admin', heading: 'Área do administrador', action: '/admin/entrar', settings, submit: 'Entrar', error: 'Senha incorreta.', fields: [] }));
      }
      await createSession(res, 'admin', 'admin');
      return redirect(res, '/admin');
    }
    if (!isAdmin) return redirect(res, '/admin/entrar');

    if (req.method === 'POST') {
      const b = await parseRequest(req);
      if (!checkCsrf(req, session, b)) return send(res, 403, 'Sessão inválida');
      if (pathname === '/admin/config') {
        settings.price = Math.max(1, parseFloat(String(b.price).replace(',', '.')) || settings.price);
        settings.graceDays = Math.max(0, parseInt(b.graceDays, 10) || 0);
        settings.asaasEnv = b.asaasEnv === 'producao' ? 'producao' : 'sandbox';
        if (b.asaasApiKey && !b.asaasApiKey.includes('••••')) settings.asaasApiKey = String(b.asaasApiKey).trim();
        if (b.webhookToken) settings.webhookToken = String(b.webhookToken).trim();
        if (b.newAdminPassword) settings.adminPasswordHash = hashPassword(b.newAdminPassword);
        await saveSettings(settings);
        await logEvent('config', 'Configurações atualizadas pelo admin', {});
        return redirect(res, '/admin?ok=config');
      }
      if (pathname === '/admin/testar-asaas') {
        let msg;
        try {
          if (!settings.asaasApiKey) throw new Error('Chave API não configurada.');
          const me = await asaas.testConnection(settings);
          msg = `Conexão OK com o Asaas (${settings.asaasEnv})${me && me.name ? ': ' + me.name : ''}.`;
          await logEvent('teste_asaas', 'Teste de conexão OK', { env: settings.asaasEnv });
        } catch (e) {
          msg = `Falha na conexão (${settings.asaasEnv}): ${e.message}. Confira se a chave é do mesmo ambiente (Sandbox tem conta e chave próprias, separadas da produção).`;
          await logEvent('teste_asaas', 'Teste de conexão falhou', { env: settings.asaasEnv });
        }
        return redirect(res, '/admin?msg=' + encodeURIComponent(msg));
      }
      const m = pathname.match(/^\/admin\/assinante\/([^/]+)\/(ativar|bloquear|cancelar|sincronizar)$/);
      if (m) {
        const sub = await db.get('subscribers', m[1]);
        if (sub) {
          if (m[2] === 'ativar') { sub.status = 'ativa'; sub.activeUntil = addDays(now(), 31); sub.overdueSince = null; }
          if (m[2] === 'bloquear') { sub.status = 'bloqueada'; sub.activeUntil = null; }
          if (m[2] === 'cancelar') {
            if (settings.asaasApiKey && sub.asaasSubscriptionId) {
              try { await asaas.cancelSubscription(settings, sub.asaasSubscriptionId); } catch (_) { /* local */ }
            }
            sub.status = 'cancelada';
          }
          if (m[2] === 'sincronizar') {
            try {
              if (!sub.asaasSubscriptionId && settings.asaasApiKey) await createAsaasSubscription(sub, settings);
              else await syncSubscriber(sub, settings);
            } catch (e) { await logEvent('erro_asaas', e.message, { subscriberId: sub.id }); }
          }
          sub.updatedAt = now();
          await db.put('subscribers', sub.id, sub);
          await logEvent('admin', `Admin: ${m[2]} assinante`, { subscriberId: sub.id });
        }
        return redirect(res, '/admin#assinantes');
      }
      return send(res, 404, 'Não encontrado');
    }

    const subs = (await db.all('subscribers')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const events = (await db.all('events')).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
    const count = (st) => subs.filter((s) => s.status === st).length;
    const mrr = count('ativa') * settings.price;
    const keyMask = settings.asaasApiKey ? '••••' + settings.asaasApiKey.slice(-4) : '';
    const msg = url.searchParams.get('msg');
    const body = `<section class="section"><h1>Painel administrador</h1>
    ${msg ? `<p class="alert">${esc(msg)}</p>` : ''}
    ${url.searchParams.get('ok') ? '<p class="alert ok">Configurações salvas.</p>' : ''}
    <div class="grid4">
      <div class="card stat"><strong>${count('ativa')}</strong><span>Ativos</span></div>
      <div class="card stat"><strong>${count('pendente') + count('aguardando_configuracao')}</strong><span>Pendentes</span></div>
      <div class="card stat"><strong>${count('vencida')}</strong><span>Vencidos</span></div>
      <div class="card stat"><strong>${money(mrr)}</strong><span>Receita mensal</span></div>
    </div>

    <h2 id="assinantes">Assinantes</h2>
    ${subs.length ? subs.map((s) => `<div class="card sub-row">
      <div><strong>${esc(s.name)}</strong> · ${esc(s.email)}<br>
      <span class="muted">CPF ${esc(maskCpf(s.cpf))} · desde ${esc(s.createdAt.slice(0, 10))}${s.asaasSubscriptionId ? ' · Asaas ' + esc(s.asaasSubscriptionId) : ''}</span><br>
      <span class="badge">${esc(STATUS_LABEL[s.status] || s.status)}</span>
      ${s.invoiceUrl ? `<a href="${esc(s.invoiceUrl)}" target="_blank" rel="noopener">fatura</a>` : ''}</div>
      <div class="actions">
        ${['ativar', 'bloquear', 'sincronizar', 'cancelar'].map((a) => `
        <form method="post" action="/admin/assinante/${s.id}/${a}" ${a === 'cancelar' ? 'onsubmit="return confirm(\'Cancelar esta assinatura?\')"' : ''}>
        ${csrfField(session)}<button class="btn small ${a === 'cancelar' ? 'danger' : 'ghost'}" type="submit">${a[0].toUpperCase() + a.slice(1)}</button></form>`).join('')}
      </div></div>`).join('') : '<p class="muted">Nenhum assinante ainda.</p>'}

    <h2>Configurações</h2>
    <form method="post" action="/admin/config" class="card form">${csrfField(session)}
      <h3>Plano</h3>
      <label>Preço mensal (R$)<input name="price" value="${settings.price.toFixed(2).replace('.', ',')}"></label>
      <label>Dias de tolerância após vencimento<input name="graceDays" type="number" min="0" value="${settings.graceDays}"></label>
      <h3>Asaas</h3>
      <label>Ambiente<select name="asaasEnv">
        <option value="sandbox" ${settings.asaasEnv === 'sandbox' ? 'selected' : ''}>Sandbox (teste)</option>
        <option value="producao" ${settings.asaasEnv === 'producao' ? 'selected' : ''}>Produção (cobrar de verdade)</option>
      </select><small>Sandbox é uma conta separada, com chave própria. Chave de produção no Sandbox (ou o contrário) faz a conexão falhar.</small></label>
      <label>Chave API do Asaas<input name="asaasApiKey" type="password" placeholder="${esc(keyMask || 'Cole a chave aqui')}" autocomplete="off">
      <small>${settings.asaasApiKey ? 'Chave salva: ' + esc(keyMask) + '. Deixe vazio para manter.' : 'Pegue em Asaas → Configurações → Integrações → Chave de API. Cole só aqui, nunca no chat.'}</small></label>
      <label>Token do webhook<input name="webhookToken" value="${esc(settings.webhookToken || '')}">
      <small>Configure no Asaas um webhook para <span class="mono">https://SEU-DOMINIO/webhooks/asaas</span> com este token no cabeçalho asaas-access-token, eventos de pagamento e assinatura.</small></label>
      <h3>Administrador</h3>
      <label>Nova senha do admin (opcional)<input name="newAdminPassword" type="password" autocomplete="new-password"></label>
      <button class="btn big" type="submit">Salvar configurações</button>
    </form>
    <form method="post" action="/admin/testar-asaas">${csrfField(session)}
      <button class="btn ghost" type="submit">Testar conexão com o Asaas</button></form>

    <h2>Eventos</h2><div class="card"><ul>
    ${events.map((e) => `<li><span class="muted">${esc(e.at.slice(0, 16).replace('T', ' '))}</span> — ${esc(e.message)}</li>`).join('') || '<li class="muted">Sem eventos.</li>'}
    </ul></div></section>`;
    return send(res, 200, layout({ title: 'Admin', body, user, settings, admin: true }));
  }

  return send(res, 404, layout({ title: 'Não encontrado', body: '<section class="section"><h1>Página não encontrada</h1><p><a href="/">Voltar ao início</a></p></section>', user, settings, admin: isAdmin }));
}

function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('Erro:', e.message);
      if (!res.headersSent) send(res, 500, 'Erro interno. Tente novamente.');
    });
  });
}

module.exports = { createServer, hasAccess, applyPayment, getSettings };
