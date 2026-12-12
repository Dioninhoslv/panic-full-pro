'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pfp-test-'));
process.env.ADMIN_PASSWORD = 'admin-teste-123';
process.env.ASAAS_WEBHOOK_TOKEN = 'token-webhook-teste';
delete process.env.DATABASE_URL;

const panic = require('../src/panic');
const db = require('../src/db');
const { createServer } = require('../src/app');

const ips = (product, panicString, extra = '') =>
  JSON.stringify({ bug_type: '210', timestamp: '2026-12-11 13:33:03 -0800', os_version: 'iPhone OS 26.6.1' }) +
  '\n' + JSON.stringify({ product, panicString, processByPid: extra });

test('regressao: 14 Pro Max 524288 com ANS2 fora da panicString = flex frontal', () => {
  const r = panic.analyze(ips('iPhone15,3',
    'panic(cpu 0 caller 0x0): SMC PANIC - ASSERT: target/d74/target.cpp:321: 0, SMC BSC failure, TAOC ---- spreadsheet ver(*10) 150 S.sensor array 0 - 5 is 0, 524288, 0, 0, 0',
    'RTBuddy(ANS2) RTBuddyCrashlogEndpoint(ANS2) NANDTaskScheduler'));
  assert.deepEqual(r.parts.map((p) => p.id), ['frontal']);
  assert.equal(r.confidenceWord, 'Alta');
  assert.ok(r.ignored.some((i) => i.includes('ANS2')));
});

test('iPhone 11 mic2 + Prs0 = flex Power + flex de carga', () => {
  const r = panic.analyze(ips('iPhone12,1',
    'panic(cpu 0): userspace watchdog timeout: no successful checkins from thermalmonitord (2 induced crashes) Missing sensor(s): mic2 Prs0'));
  assert.deepEqual(r.parts.map((p) => p.id).sort(), ['carga', 'power']);
});

test('mic2 com ruido ANS2/nvme fora da panicString = Power, nao NAND', () => {
  const r = panic.analyze(ips('iPhone12,1',
    'panic(cpu 0): userspace watchdog timeout thermalmonitord Missing sensor(s): mic2',
    'ANS2 nvme apcie NANDTaskScheduler'));
  assert.deepEqual(r.parts.map((p) => p.id), ['power']);
});

test('ANS2 dentro da panicString = NAND', () => {
  const r = panic.analyze(ips('iPhone15,3', 'panic(cpu 0): ANS2 nvme timeout, apcie failure'));
  assert.deepEqual(r.parts.map((p) => p.id), ['nand']);
});

test('combinado 0x140000 no 14 Pro = Power + carga', () => {
  const r = panic.analyze(ips('iPhone15,2',
    'panic(cpu 0): SMC PANIC - ASSERT SMC BSC failure S.sensor array 0 - 5 is 0, 1310720, 0, 0, 0'));
  assert.deepEqual(r.parts.map((p) => p.id).sort(), ['carga', 'power']);
});

test('codigo SMC sem modelo conhecido pede o modelo, nao chuta', () => {
  const r = panic.analyze(ips('iPhone99,9',
    'panic(cpu 0): SMC PANIC - ASSERT SMC BSC failure S.sensor array 0 - 5 is 0, 524288, 0, 0, 0'));
  assert.equal(r.needsModel, true);
  assert.equal(r.parts.length, 0);
});

// ---------- integracao HTTP ----------
let server; let base;
before(async () => {
  await db.init();
  server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.close(); });

async function req(method, p, { body, cookie, headers } = {}) {
  const res = await fetch(base + p, {
    method, redirect: 'manual',
    headers: {
      ...(body && typeof body === 'object' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}),
    },
    body: body && typeof body === 'object' ? new URLSearchParams(body).toString() : body,
  });
  const text = await res.text();
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, text, location: res.headers.get('location'),
    cookie: setCookie ? setCookie.split(';')[0] : cookie };
}
const csrfOf = (html) => (html.match(/name="_csrf" value="([^"]+)"/) || [])[1];

test('fluxo: cadastro sem chave barrado, admin ativa libera, bloqueio barra, webhook ativa/vence', async () => {
  // Pagina inicial
  let r = await req('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Panic Full/);
  assert.match(r.text, /R\$ 19,90/);

  // Cadastro sem chave Asaas -> aguardando configuracao, leitor barrado
  r = await req('POST', '/assinar', { body: {
    name: 'Tecnico Teste', email: 'teste@exemplo.com', cpf: '12345678901',
    phone: '11999998888', password: 'senha123' } });
  assert.equal(r.status, 303);
  const userCookie = r.cookie;
  r = await req('GET', '/conta', { cookie: userCookie });
  assert.match(r.text, /Aguardando configuração/);
  r = await req('GET', '/leitor', { cookie: userCookie });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/conta');

  // Admin entra e ativa manualmente
  r = await req('POST', '/admin/entrar', { body: { password: 'admin-teste-123' } });
  assert.equal(r.status, 303);
  const adminCookie = r.cookie;
  r = await req('GET', '/admin', { cookie: adminCookie });
  assert.equal(r.status, 200);
  assert.match(r.text, /Painel administrador/);
  const subId = (r.text.match(/\/admin\/assinante\/([^/]+)\/ativar/) || [])[1];
  assert.ok(subId, 'id do assinante no admin');
  const csrf = csrfOf(r.text);
  r = await req('POST', `/admin/assinante/${subId}/ativar`, { cookie: adminCookie, body: { _csrf: csrf } });
  assert.equal(r.status, 303);

  // Leitor libera e analisa
  r = await req('GET', '/leitor', { cookie: userCookie });
  assert.equal(r.status, 200);
  r = await req('POST', '/api/analyze', { cookie: userCookie,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: ips('iPhone12,1', 'panic(cpu 0): watchdog thermalmonitord Missing sensor(s): mic2 Prs0') }) });
  assert.equal(r.status, 200);
  const analysis = JSON.parse(r.text);
  assert.deepEqual(analysis.result.parts.map((p) => p.id).sort(), ['carga', 'power']);
  assert.match(analysis.html, /flex-power\.jpg/);

  // Admin bloqueia -> analise barrada
  r = await req('GET', '/admin', { cookie: adminCookie });
  r = await req('POST', `/admin/assinante/${subId}/bloquear`, { cookie: adminCookie, body: { _csrf: csrfOf(r.text) } });
  assert.equal(r.status, 303);
  r = await req('POST', '/api/analyze', { cookie: userCookie,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'panic' }) });
  assert.equal(r.status, 403);

  // Webhook: token errado rejeita; PAYMENT_CONFIRMED ativa; duplicado e idempotente
  const sub = await db.get('subscribers', subId);
  sub.status = 'pendente'; sub.activeUntil = null;
  sub.asaasCustomerId = 'cus_teste'; sub.asaasSubscriptionId = 'sub_teste';
  await db.put('subscribers', subId, sub);

  const webhook = (event, payment, token) => req('POST', '/webhooks/asaas', {
    headers: { 'Content-Type': 'application/json', 'asaas-access-token': token },
    body: JSON.stringify({ event, payment }) });
  const payment = { id: 'pay_1', customer: 'cus_teste', subscription: 'sub_teste',
    status: 'CONFIRMED', dueDate: '2026-12-12', invoiceUrl: 'https://exemplo/fatura' };
  r = await webhook('PAYMENT_CONFIRMED', payment, 'token-errado');
  assert.equal(r.status, 401);
  r = await webhook('PAYMENT_CONFIRMED', payment, 'token-webhook-teste');
  assert.equal(r.status, 200);
  assert.equal((await db.get('subscribers', subId)).status, 'ativa');
  r = await webhook('PAYMENT_CONFIRMED', payment, 'token-webhook-teste');
  assert.match(r.text, /duplicate/);

  // PAYMENT_OVERDUE antigo (alem da tolerancia) bloqueia o acesso
  const sub2 = await db.get('subscribers', subId);
  sub2.activeUntil = '2026-12-01T00:00:00.000Z';
  await db.put('subscribers', subId, sub2);
  r = await webhook('PAYMENT_OVERDUE',
    { id: 'pay_2', customer: 'cus_teste', subscription: 'sub_teste', status: 'OVERDUE', dueDate: '2026-12-01' },
    'token-webhook-teste');
  assert.equal(r.status, 200);
  assert.equal((await db.get('subscribers', subId)).status, 'vencida');
  r = await req('GET', '/leitor', { cookie: userCookie });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/conta');
});
