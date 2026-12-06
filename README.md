# Cosmetiq — gestão de revenda

App mobile de gestão de revenda de cosméticos, com **login separado por revendedora**: a tia e a mãe criam cada uma a sua conta e cada uma vê **só os próprios dados** — clientes, vendas, pagamentos, cobranças e relatórios. Os dados ficam salvos no banco do servidor e **não somem** ao fechar, recarregar ou trocar de celular.

É a versão com servidor do sistema de PC em Laravel (`Sistema-de-revenda`), com as mesmas regras: cliente, compra com parcelas e forma de pagamento (Pix, dinheiro, cartão, crediário), pagamento que baixa o saldo e status **Pendente / Parcial / Pago** (saldo = valor total − pagamentos).

## O que tem no app

- **Início:** saldo em aberto em destaque, total recebido, total em vendas, gráfico dos últimos 6 meses e quem está devendo.
- **Clientes:** cadastrar, buscar, editar e ver as vendas de cada cliente.
- **Vendas:** lançar venda com produtos, valor, forma de pagamento, parcelas e data; ver parcelas e o que falta pagar.
- **Cobranças:** vendas em aberto, da mais antiga para a mais nova, com botão **Cobrar no WhatsApp**.
- **Relatórios:** por período (hoje, últimos 7 dias, este mês, tudo), com totais e lista de inadimplentes.
- **Login:** criar conta com nome, usuário e senha de pelo menos 8 caracteres (senha guardada com hash). A sessão fica lembrada no aparelho e há botão **Sair**.
- **Instalável (PWA):** manifesto + service worker + ícone Cosmetiq em SVG. No Android, instala na tela inicial sem Play Store.

## Como os dados ficam separados

Cada registro (cliente, venda, pagamento) tem um `user_id`. **Toda** consulta ao banco é filtrada por esse `user_id`, e abrir um registro de outra conta devolve **403** sem mostrar o conteúdo. A separação é garantida no servidor, não só na tela do celular.

> Começa com o banco **vazio**. Não há clientes nem vendas de exemplo — cada revendedora cadastra os próprios dados depois de criar a conta.

## Rodar no seu computador (teste)

Pré-requisito: Node.js 20 ou mais novo (Node 22+ se for usar SQLite local,
que usa o `node:sqlite`; com Postgres funciona no Node 20).

```bash
cd gestao-revenda-server
npm install
npm start
```

Abra http://localhost:3000 — o banco local é um arquivo em `data/app.db` (SQLite, criado sozinho na primeira execução).

## Publicar no AlwaysData (recomendado — grátis)

O plano gratuito do AlwaysData é €0, com 1 GB de SSD, 256 MB de RAM e
1/4 de CPU, para uso pessoal, e aceita sites Node.js e bancos PostgreSQL.
É a mesma conta onde já está o seu TCC em Laravel.

> Atenção: no plano gratuito o AlwaysData não roda “services” (programas de
> fundo). O app aqui é um **site** Node.js, não um service, então ele sobe
> como site no painel. Se o painel pedir plano pago para algum recurso,
> é esse o motivo — o site em si é o caminho certo no gratuito.

### 1. Subir o código para o GitHub

```bash
cd gestao-revenda-server
git init
git add .
git commit -m "Gestão de Revenda — versão com servidor"
git remote add origin https://github.com/Henric-ops/gestao-revenda-server.git
git push -u origin main
```

> Não suba o arquivo `.env` nem `data/app.db`. O `.gitignore` já bloqueia os dois.
> Você também pode subir os arquivos por SFTP/SSH direto para a pasta do site,
> sem passar pelo GitHub — o passo a passo do painel é o mesmo a partir do item 3.

### 2. Criar o banco PostgreSQL

1. No painel do AlwaysData, vá em **Databases → PostgreSQL → Add a database**.
2. Anote: host, porta, nome do banco, usuário e senha. O host costuma ser
   algo como `postgresql-seu-usuario.alwaysdata.net`.
3. Esse banco é onde ficam clientes, vendas e pagamentos — não se perde
   quando o site é reiniciado.

### 3. Criar o site Node.js

1. No painel, vá em **Web → Sites → Add a site**.
2. **Name:** `gestao-revenda` (ou outro nome que você quiser).
3. **Endereços:** `lumikids.alwaysdata.net/gestao-revenda` — no plano
   gratuito não dá para criar um subdomínio novo como
   `gestao-revenda.lumikids.alwaysdata.net`; o endereço tem que ser o da
   sua conta mais o caminho `/gestao-revenda`. O app já foi adaptado para
   funcionar nesse caminho (e também na raiz, no localhost e no Railway).
4. **Type:** Node.js — escolha a versão **22** se estiver disponível,
   senão a **20** (com Postgres funciona nas duas).
5. **Working directory:** a pasta onde você subiu o código,
   por exemplo `/www/gestao-revenda`.
6. **Command:** `node server.js`
7. **Environment variables** do site — preencha com os dados do banco do item 2:
   ```
   PGHOST=postgresql-seu-usuario.alwaysdata.net
   PGPORT=5432
   PGDATABASE=seu-usuario_revenda
   PGUSER=seu-usuario_revenda
   PGPASSWORD=sua-senha-do-banco
   PGSSL=false
   ```
   Ou, se preferir, preencha só `DATABASE_URL` com a URL completa do Postgres.
   Não é preciso preencher os dois jeitos — se `DATABASE_URL` estiver
   preenchida, ela vale; senão o app monta a conexão com as variáveis acima.
8. Envie o código para a pasta do site (Git, SFTP ou SSH) e, dentro dela,
   rode `npm install` uma vez (por SSH ou no terminal do painel).

### 4. Conferir se está no ar

Abra `https://lumikids.alwaysdata.net/gestao-revenda/api/health` — tem que responder `{"ok":true,...}`.
Esse é o link que a tia e a mãe vão abrir no celular: `https://lumikids.alwaysdata.net/gestao-revenda`

> SQLite no AlwaysData não é recomendado para o dia a dia: o arquivo
> `data/app.db` vive dentro do site e pode se perder. Use o Postgres do item 2.

## Publicar no Railway (alternativa — pago)

Se um dia preferir o Railway, o projeto já vem com `Dockerfile` e
`railway.json`. O passo a passo é: subir para o GitHub → New Project →
Deploy from GitHub repo → Generate Domain em Settings → Networking →
adicionar um Postgres com **+ New → Database → Add PostgreSQL**
(a variável `DATABASE_URL` é criada sozinha) → conferir em `/api/health`.

## Como a tia e a mãe usam

### Criar a conta (uma vez, para cada uma)

1. Abra o link no celular.
2. Toque em **Criar conta**.
3. Preencha **nome, usuário e senha**. Anote o usuário e a senha num lugar seguro — não há recuperação de senha por e-mail nesta versão.
4. Toque em **Criar minha conta**. Pronto: a conta já entra direto na própria dashboard, vazia.

> A primeira conta criada **não** herda dados de ninguém: cada conta começa vazia e só vê o que ela mesma cadastrar. Ninguém vê os dados da outra.

### Entrar depois

Abra o app instalado (ou o link) → digite **usuário e senha** → **Entrar**. A sessão fica lembrada no aparelho. Para trocar de conta no mesmo celular, toque em **Sair** no topo.

## Instalar no celular (Android)

1. Abra o link no **Chrome** do celular e entre com seu usuário e senha.
2. Toque nos **três pontinhos ⋮** no canto superior direito.
3. Toque em **“Instalar app”** (ou **“Adicionar à tela inicial”**).
4. Confirme em **Instalar**.
5. O ícone rosa aparece na tela inicial, como um app normal. Toque nele para abrir direto, sem precisar digitar o link de novo.

O app também tem um botão **“Instalar no celular”** na aba Início, com esse mesmo passo a passo.

## Arquivos

```
gestao-revenda-server/
├── server.js            # API + auth + regras de saldo/status
├── db.js                # SQLite local / Postgres via DATABASE_URL
├── package.json
├── Dockerfile           # Imagem usada pelo Railway
├── railway.json         # Deploy + checagem de saúde (/api/health)
├── .env.example         # Variáveis de ambiente (copie para .env local)
├── README.md
├── data/                # Arquivo do SQLite local (não vai para o Git)
└── public/              # App do celular (PWA)
    ├── index.html
    ├── app.js
    ├── styles.css
    ├── cosmetiq.svg
    ├── fonts/            # DM Sans + DM Serif Display (WOFF2, hospedadas localmente)
    ├── manifest.webmanifest
    ├── sw.js
    ├── icon-192.png / icon-512.png / app-icon.png
```

### Fontes e atualização do PWA

DM Sans e DM Serif Display ficam em `public/fonts/` e são servidas localmente;
o app não depende de CDN para tipografia e pode carregá-las offline. Os arquivos
e as licenças SIL Open Font License estão nessa pasta.

Ao alterar arquivos estáticos pré-cacheados (HTML, CSS, JS ou fontes), incremente
o identificador `CACHE` em `public/sw.js` (por exemplo, `cosmetiq-v5` para
`cosmetiq-v6`). O service worker instala o novo cache e remove o anterior na
ativação. Mantenha os caminhos das fontes em `CORE` para que continuem disponíveis
sem conexão.

## API (resumo)

Todas as rotas, exceto login/cadastro e `/api/health`, exigem `Authorization: Bearer <token>`.

| Rota | O que faz |
| --- | --- |
| `POST /api/auth/register` | Criar conta (nome, usuário, senha) |
| `POST /api/auth/login` | Entrar e receber o token |
| `POST /api/auth/logout` | Encerrar a sessão |
| `GET /api/auth/me` | Quem está logado |
| `GET /api/dashboard` | Saldo em aberto, recebidos, gráfico de 6 meses, devendo |
| `GET/POST /api/clientes` | Listar / cadastrar (busca por `?search=`) |
| `GET/PUT/DELETE /api/clientes/:id` | Ver, editar, excluir (só os próprios) |
| `GET/POST /api/compras` | Listar / lançar venda |
| `GET /api/compras/:id` | Venda com parcelas e pagamentos |
| `POST /api/compras/:id/pagamentos` | Registrar pagamento (atualiza o status) |
| `DELETE /api/pagamentos/:id` | Excluir pagamento |
| `GET /api/cobrancas` | Vendas em aberto, mais antiga primeiro |
| `GET /api/relatorios?periodo=hoje\|semana\|mes\|tudo` | Totais e inadimplentes |

## Limitações conhecidas

- Não há recuperação de senha por e-mail: se esquecer a senha, é preciso apagar a conta direto no banco ou criar outra.
- Não há sincronização com o sistema de PC em Laravel: são bancos separados, por decisão do projeto (app novo, só no celular).
- O SQLite local perde os dados se o volume do servidor for apagado — use Postgres no AlwaysData (ou no Railway) para uso no dia a dia.
- No plano gratuito do AlwaysData, o site fica no endereço `seu-usuario.alwaysdata.net` e não é possível rodar “services” (programas de fundo) — o app é um site Node.js, então esse limite não se aplica a ele.
