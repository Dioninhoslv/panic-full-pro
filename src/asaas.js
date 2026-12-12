'use strict';
/** Cliente da API do Asaas (v3). A chave vem das configuracoes do admin
 * (servidor apenas, nunca vai para o navegador nem para logs). */
const BASES = {
  producao: 'https://api.asaas.com/v3',
  sandbox: 'https://api-sandbox.asaas.com/v3',
};

async function call(settings, method, path, body) {
  const base = BASES[settings.asaasEnv] || BASES.sandbox;
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      access_token: settings.asaasApiKey,
      'User-Agent': 'PanicFullPro/1.0',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { /* resposta nao-JSON */ }
  if (!res.ok) {
    const msg = (data && data.errors && data.errors[0] && data.errors[0].description)
      || `Asaas respondeu HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

module.exports = {
  BASES,
  testConnection: (s) => call(s, 'GET', '/myAccount'),
  createCustomer: (s, c) => call(s, 'POST', '/customers', {
    name: c.name, email: c.email, cpfCnpj: c.cpf, mobilePhone: c.phone || undefined,
  }),
  // billingType UNDEFINED = "perguntar ao cliente": ele escolhe Pix/boleto/cartao
  // na fatura do Asaas (confirmado na documentacao oficial). Nao coletamos cartao.
  createSubscription: (s, sub) => call(s, 'POST', '/subscriptions', {
    customer: sub.customerId,
    billingType: 'UNDEFINED',
    value: sub.value,
    nextDueDate: sub.nextDueDate,
    cycle: 'MONTHLY',
    description: sub.description || 'Panic Full Pro - assinatura mensal',
  }),
  listSubscriptionPayments: (s, id) => call(s, 'GET', `/subscriptions/${encodeURIComponent(id)}/payments`),
  cancelSubscription: (s, id) => call(s, 'DELETE', `/subscriptions/${encodeURIComponent(id)}`),
};
