# Panic Full Pro — site publicável

Versão standalone (fora do Muse) do Panic Full Pro: página de vendas, assinatura
mensal via **Asaas** com webhook público, leitor de Panic Full só para assinante
ativo e painel administrador separado em `/admin`.

- Plano padrão: **R$ 19,90/mês** (editável no admin, sem reconstruir nada)
- Stack: Node.js (sem framework; única dependência é `pg`), Postgres em produção,
  SQLite local como fallback para testar sem infra
- Diagnóstico só pela `panicString` + modelo exato, com foto real da peça,
  diagrama de onde ela fica, confiança em palavra simples e sinais ignorados

## Rodar localmente (teste)

```bash
npm install
ADMIN_PASSWORD=minha-senha ASAAS_WEBHOOK_TOKEN=meu-token npm start
# abra http://localhost:3000  (admin em /admin)
npm test   # regressões do diagnóstico + fluxo cadastro/admin/webhook
```

Sem `DATABASE_URL`, usa SQLite em `./data/app.db`. Sem chave do Asaas, o cadastro
fica "aguardando configuração" e nenhuma cobrança é inventada.

## Publicar no Render (recomendado para vender)

1. Crie a conta no [Render](https://render.com) e suba esta pasta para um
   repositório Git (GitHub/GitLab) **sem** o arquivo `.env`.
2. No Render: **New → Blueprint**, aponte para o repositório. O `render.yaml`
   cria o site + Postgres e gera o `ASAAS_WEBHOOK_TOKEN`.
3. Quando pedir, defina `ADMIN_PASSWORD` (senha inicial do `/admin`).
4. Deploy concluído, abra a URL `*.onrender.com`, entre em `/admin`,
   troque a senha do admin e configure o Asaas (abaixo).
5. **Domínio próprio:** Render → seu serviço → Settings → Custom Domains →
   adicione o domínio (ex.: `panicfullpro.com.br`, ainda não comprado; um
   `.com.br` custa cerca de R$ 40/ano no Registro.br) e crie os registros DNS
   que o Render mostrar. O HTTPS é automático.

> Plano free do Render serve para testar: o site dorme após ~15 min sem visita
> (demora ~1 min para acordar) e o Postgres free expira em 30 dias. Para
> vender, use plano pago no site e no banco (o `render.yaml` já vem com
> `starter` + `basic-256mb`; confira os preços atuais no Render).

## Publicar no Railway (alternativa, por uso)

1. Conta no [Railway](https://railway.app) → **New Project → Deploy from GitHub**
   (ou `railway up` com esta pasta; o `Dockerfile` é detectado).
2. Adicione um banco **Postgres** ao projeto e referencie a variável
   `DATABASE_URL` dele no serviço do site.
3. Variáveis do serviço: `ADMIN_PASSWORD`, `ASAAS_WEBHOOK_TOKEN` (valor longo
   e aleatório), `NODE_ENV=production`. A `PORT` o Railway define sozinho.
4. Settings → Networking → **Generate Domain** para testar; depois
   **Custom Domain** para o seu domínio, criando o CNAME indicado.

## VPS com Docker

```bash
docker build -t panic-full-pro .
docker run -d --restart unless-stopped -p 3000:3000 \
  -e ADMIN_PASSWORD='...' -e ASAAS_WEBHOOK_TOKEN='...' \
  -e DATABASE_URL='postgres://...' panic-full-pro
```

Coloque um proxy HTTPS na frente (Caddy/Nginx) apontando para a porta 3000.

## Configurar o Asaas (depois do site no ar)

1. **Chave API:** no Asaas, Configurações → Integrações → Chave de API.
   Cole a chave **só no painel `/admin` do site publicado**
   (Configurações → Asaas), nunca em chat/e-mail. Ela fica mascarada
   (só os últimos 4) e guardada só no servidor.
2. **Ambiente:** Sandbox é uma conta separada, com chave própria. Para testar,
   chave do Sandbox + ambiente **Sandbox** no admin. Para cobrar, chave de
   produção + ambiente **Produção**. Misturar os dois faz o "Testar conexão"
   falhar.
3. **Teste de conexão:** botão no `/admin`. Depois cadastre um assinante de
   teste e confira a cobrança gerada (Pix/boleto/cartão na fatura do Asaas —
   o site não coleta cartão).
4. **Webhook:** no Asaas, Configurações → Integrações → Webhooks → novo:
   - URL: `https://SEU-DOMINIO/webhooks/asaas`
   - Token de autenticação: o mesmo valor de `ASAAS_WEBHOOK_TOKEN`
     (ele também aparece/editável no `/admin`)
   - Eventos: pagamentos (confirmado, recebido, vencido, estornado,
     chargeback) e assinaturas (excluída/inativada)
   Com o webhook, pagamento confirmado libera o leitor na hora e vencido
   bloqueia após os dias de tolerância configurados no admin. Sem webhook,
   o site também sincroniza por consulta ao Asaas ("Já paguei" e botão
   Sincronizar no admin).
5. **Taxas:** nos R$ 19,90, Pix/boleto do Asaas custam cerca de R$ 1,59 a
   R$ 2,15 por cobrança recebida (líquido de R$ 17,75 a R$ 18,31) e cartão
   cerca de R$ 18,81 líquidos, com recebimento mais demorado — valores de
   referência; confirme a taxa exata da sua conta no painel do Asaas.

## Variáveis de ambiente

Veja `.env.example`. Resumo: `PORT`, `NODE_ENV=production`, `ADMIN_PASSWORD`
(senha inicial do admin), `ASAAS_WEBHOOK_TOKEN`, `DATABASE_URL` (Postgres;
sem ela, SQLite local em `DATA_DIR`).

## Segurança

- Senhas com hash scrypt; sessões em cookie `httpOnly` + `SameSite=Lax`
  (+ `Secure` em produção); formulários do admin/conta com token CSRF.
- Chave API do Asaas só no servidor, mascarada na tela, fora de logs.
- CPF mascarado nas listas do admin. Webhook validado por token e idempotente.

## Fontes das tabelas de códigos

- iFixit, "iPhone SMC Panic Assertion Failed":
  https://www.ifixit.com/Wiki/iPhone_SMC_Panic_Assertion_Failed
- NoPowerFix, tabela por modelo: https://nopowerfix.com/iphone/panic-log-analyzer/
- Asaas (assinaturas, `billingType UNDEFINED` = cliente escolhe na fatura):
  https://docs.asaas.com/docs/criando-uma-assinatura

Onde as fontes divergem (ex.: 0x10000 no 14 Pro), o código entra com
confiança baixa e aviso. Modelo sem tabela confirmada: o sistema pede o
modelo em vez de chutar.

Fotos reais das peças em `public/img/` (produto, fundo claro), com legenda de
modelo/fonte na tela; quando a foto é de outro modelo, a legenda avisa que é
ilustrativa. Antes de vender em escala, vale substituir por fotos próprias
das peças da sua bancada.

## O que falta para vender (decisão do Jonathas)

1. Conta de hospedagem (Render/Railway/VPS) — nada foi criado nem publicado.
2. Domínio próprio (ex.: panicfullpro.com.br — verificar disponibilidade).
3. Chave API do Asaas de produção, colada só no `/admin` do site publicado.
4. Teste completo em Sandbox e depois 1 assinatura real de R$ 19,90.
