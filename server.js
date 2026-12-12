'use strict';
const db = require('./src/db');
const { createServer } = require('./src/app');

(async () => {
  const mode = await db.init();
  const port = process.env.PORT || 3000;
  createServer().listen(port, () => {
    console.log(`Panic Full Pro rodando na porta ${port} (banco: ${mode})`);
  });
})().catch((e) => { console.error('Falha ao subir:', e.message); process.exit(1); });
