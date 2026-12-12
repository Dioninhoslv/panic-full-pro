'use strict';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');

const LOGO = `<svg width="30" height="30" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="7" y="2" width="18" height="28" rx="4" stroke="#2ee6a8" stroke-width="2.4"/><path d="M11 17h4l2-5 3 8 2-3h2" stroke="#2ee6a8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function layout({ title, body, user, settings, admin }) {
  const price = money(settings ? settings.price : 19.9);
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — Panic Full Pro</title>
<meta name="description" content="Descubra a peça com defeito pelo Panic Full do iPhone: diagnóstico, foto real da peça e onde ela fica.">
<link rel="stylesheet" href="/styles.css"></head><body>
<header class="top"><a class="brand" href="/">${LOGO}<span>Panic Full <strong>Pro</strong></span></a>
<nav>
<a href="/#como-funciona">Como funciona</a><a href="/#plano">Plano</a>
${user ? `<a href="/conta">Minha conta</a><a class="btn small" href="/leitor">Analisar</a>`
  : `<a href="/entrar">Entrar</a><a class="btn small" href="/assinar">Assinar ${price}/mês</a>`}
${admin ? `<a href="/admin">Admin</a>` : ''}
</nav></header>
<main>${body}</main>
<footer><p>Panic Full Pro — diagnóstico pela linha do panic, com foto real da peça.</p>
<p class="muted">Nenhum Panic Full sozinho dá 100% de certeza: o sistema aponta a peça mais provável e o teste para confirmar.</p>
<p><a href="/admin">Área do administrador</a></p></footer>
<script src="/app.js" defer></script></body></html>`;
}

function diagramSVG(parts) {
  const zones = parts.filter((p) => p.zone);
  const marks = zones.map((p, i) => `
    <circle cx="${p.zone.x}" cy="${p.zone.y * 1.9}" r="9" fill="rgba(255,70,70,.25)" stroke="#ff4646" stroke-width="1.6"/>
    <circle cx="${p.zone.x}" cy="${p.zone.y * 1.9}" r="3.2" fill="#ff4646"/>
    <text x="${p.zone.x}" y="${p.zone.y * 1.9 - 12}" text-anchor="middle" fill="#fff" font-size="6.5" font-weight="700">${i + 1}. ${esc(p.zone.label)}</text>`).join('');
  return `<svg viewBox="0 0 100 190" class="diagram" role="img" aria-label="Diagrama interno do iPhone com a peça destacada">
  <rect x="8" y="4" width="84" height="182" rx="14" fill="#101a2e" stroke="#33507e" stroke-width="1.6"/>
  <rect x="14" y="12" width="34" height="34" rx="7" fill="#16263f" stroke="#33507e"/>
  <circle cx="24" cy="22" r="5" fill="#0a1220" stroke="#4a6ea3"/><circle cx="38" cy="22" r="5" fill="#0a1220" stroke="#4a6ea3"/><circle cx="24" cy="36" r="5" fill="#0a1220" stroke="#4a6ea3"/>
  <rect x="54" y="14" width="30" height="86" rx="5" fill="#13233c" stroke="#33507e"/>
  <rect x="18" y="56" width="30" height="104" rx="5" fill="#0f1e35" stroke="#2a4a75"/>
  <circle cx="55" cy="92" r="17" fill="none" stroke="#33507e" stroke-width="3"/>
  <rect x="30" y="170" width="40" height="8" rx="3" fill="#16263f" stroke="#33507e"/>
  ${marks}</svg>`;
}

function resultHTML(r) {
  const photos = r.parts.filter((p) => p.photo).map((p, i) => `
    <figure class="photo"><img src="${p.photo}" alt="Foto real: ${esc(p.name)}" loading="lazy">
    <figcaption>${r.parts.length > 1 ? `<strong>${i + 1}.</strong> ` : ''}${esc(p.name)} — ${esc(p.photoCaption || '')}</figcaption></figure>`).join('');
  return `<section class="card result">
  <p class="muted">${esc(r.modelName || 'Modelo não detectado')}${r.osVersion ? ' · ' + esc(r.osVersion) : ''} · ${esc(r.family)}</p>
  <h2>${esc(r.headline)}</h2>
  <p><span class="badge conf-${esc(r.confidenceWord.toLowerCase())}">Confiança ${esc(r.confidenceWord)}${r.confidence ? ' · ' + r.confidence + '%' : ''}</span></p>
  <p><strong>Teste primeiro:</strong> ${esc(r.firstTest)}</p>
  ${r.needsModel ? '<p class="alert">Informe o modelo exato do aparelho e analise de novo. O mesmo código SMC significa peças diferentes em modelos diferentes.</p>' : ''}
  <div class="result-grid"><div>${photos || '<p class="muted">Sem foto de peça para este diagnóstico.</p>'}</div>
  <div>${diagramSVG(r.parts)}<p class="muted small">Diagrama esquemático: a posição pode variar por modelo.</p></div></div>
  ${r.parts.map((p) => `<h3>${esc(p.name)}</h3><p class="muted">Onde fica: ${esc(p.where)}</p><p>${esc(p.why || '')}</p>
    <ol>${(p.tests || []).map((t) => `<li>${esc(t)}</li>`).join('')}</ol>`).join('')}
  <details><summary>Evidências no log</summary>
    <p class="mono">${esc(r.panicExcerpt)}</p>
    <ul>${r.evidence.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></details>
  ${r.alternatives.length ? `<details><summary>Outras possibilidades</summary><ul>${r.alternatives.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></details>` : ''}
  ${r.ignored.length ? `<details><summary>Por que não é outra peça? (sinais ignorados)</summary><ul>${r.ignored.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></details>` : ''}
  </section>`;
}

module.exports = { esc, money, layout, diagramSVG, resultHTML, LOGO };
