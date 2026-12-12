'use strict';
(function () {
  var file = document.getElementById('panic-file');
  var text = document.getElementById('panic-text');
  var btn = document.getElementById('panic-analyze');
  if (!btn) return;
  if (file) {
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 5 * 1024 * 1024) {
        document.getElementById('panic-error').textContent = 'Arquivo maior que 5 MB.';
        return;
      }
      f.text().then(function (t) { text.value = t; });
    });
  }
  btn.addEventListener('click', function () {
    var err = document.getElementById('panic-error');
    var out = document.getElementById('panic-result');
    err.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Analisando...';
    fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: text.value,
        model: document.getElementById('panic-model').value || undefined,
      }),
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (r) {
        if (!r.ok) { err.textContent = r.d.error || 'Erro ao analisar.'; return; }
        out.innerHTML = r.d.html;
        out.scrollIntoView({ behavior: 'smooth' });
      })
      .catch(function () { err.textContent = 'Erro de rede. Tente novamente.'; })
      .finally(function () { btn.disabled = false; btn.textContent = 'Analisar'; });
  });
})();
