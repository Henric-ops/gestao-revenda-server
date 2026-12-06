// Gestão de Revenda — front-end (PWA). Tudo em pt-BR.
// Os dados ficam no servidor; o token fica só neste aparelho.
const $ = (s) => document.querySelector(s);
const BRL = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const hojeISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const formaNome = { pix: 'Pix', dinheiro: 'Dinheiro', cartao: 'Cartão', crediario: 'Crediário' };
let token = localStorage.getItem('gr_token') || '';
let user = null;
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; });

// Base da API: na raiz é '', no AlwaysData é '/gestao-revenda'.
// Detecta pelo endereço da página, então funciona nos dois lugares.
const API_BASE = window.location.pathname.startsWith('/gestao-revenda') ? '/gestao-revenda' : '';
async function api(path, opts = {}) {
  const res = await fetch(API_BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo deu errado. Tente de novo.');
  return data;
}
function msg(html, tipo = 'erro') { const el = $('#authMsg'); if (el) el.innerHTML = html ? `<div class="${tipo}">${html}</div>` : ''; }
function abrirModal(html) { $('#modalCaixa').innerHTML = html; $('#modal').classList.add('aberto'); }
function fecharModal() { $('#modal').classList.remove('aberto'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') fecharModal(); });

// ---------- Auth ----------
let modo = 'login';
function setModo(m) {
  modo = m;
  $('#campoNome').hidden = m !== 'register';
  $('#btnAuth').textContent = m === 'register' ? 'Criar minha conta' : 'Entrar';
  $('#abaEntrar').className = m === 'login' ? '' : 'sec';
  $('#abaCriar').className = m === 'register' ? '' : 'sec';
}
$('#abaEntrar').onclick = () => setModo('login');
$('#abaCriar').onclick = () => setModo('register');
$('#formAuth').addEventListener('submit', async (e) => {
  e.preventDefault(); msg('');
  const usuario = $('#usuario').value.trim().toLowerCase();
  const senha = $('#senha').value;
  try {
    const url = modo === 'register' ? '/api/auth/register' : '/api/auth/login';
    const body = modo === 'register' ? { name: $('#nome').value.trim(), username: usuario, password: senha } : { username: usuario, password: senha };
    const data = await api(url, { method: 'POST', body: JSON.stringify(body) });
    token = data.token; user = data.user;
    localStorage.setItem('gr_token', token);
    entrar();
  } catch (err) { msg(err.message); }
});
$('#btnSair').onclick = async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  token = ''; user = null; localStorage.removeItem('gr_token');
  $('#app').hidden = true; $('#menu').hidden = true; $('#topo').hidden = true; $('#auth').hidden = false;
};
async function entrar() {
  try { const me = await api('/api/auth/me'); user = me.user; } catch (_) { return; }
  $('#auth').hidden = true; $('#app').hidden = false; $('#menu').hidden = false; $('#topo').hidden = false;
  $('#saudacao').textContent = `Olá, ${user.name}! (${user.username})`;
  mostrar('inicio');
}
if (token) entrar();

// ---------- Navegação ----------
function mostrar(tela) {
  document.querySelectorAll('.tela').forEach((t) => t.classList.toggle('ativa', t.id === 'tela-' + tela));
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('ativo', b.dataset.tela === tela));
  if (tela === 'inicio') carregarDashboard();
  if (tela === 'clientes') carregarClientes();
  if (tela === 'vendas') carregarVendas();
  if (tela === 'cobrancas') carregarCobrancas();
  if (tela === 'relatorios') carregarRelatorios();
}
document.querySelectorAll('nav button').forEach((b) => { b.onclick = () => mostrar(b.dataset.tela); });

// ---------- Dashboard ----------
async function carregarDashboard() {
  try {
    const d = await api('/api/dashboard');
    $('#dashAberto').textContent = BRL(d.saldo_aberto);
    $('#dashRecebido').textContent = BRL(d.total_recebido);
    $('#dashVendas').textContent = BRL(d.total_vendas);
    $('#dashClientes').textContent = `${d.total_clientes} cliente(s) cadastrado(s)`;
    const max = Math.max(1, ...d.grafico_6_meses.map((m) => m.vendas));
    $('#grafico').innerHTML = d.grafico_6_meses.map((m) => {
      const h = Math.round((m.vendas / max) * 90);
      return `<div class="col"><i style="height:${Math.max(4, h)}px"></i><span>${m.mes.slice(5)}/${m.mes.slice(2, 4)}</span></div>`;
    }).join('');
    $('#graficoLegenda').textContent = 'Vendas por mês (últimos 6 meses).';
    $('#devendo').innerHTML = d.devendo.length ? d.devendo.map((v) => `
      <div class="item"><div class="linha"><b>${esc(v.cliente_nome)}</b><span>${BRL(v.saldo_restante)}</span></div>
      <div class="muted">${esc(v.descricao_produtos)} — ${v.data_compra}</div></div>`).join('')
      : '<p class="muted">Ninguém devendo. 🎉</p>';
  } catch (e) { $('#devendo').innerHTML = `<p class="erro">${esc(e.message)}</p>`; }
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- Clientes ----------
async function carregarClientes() {
  const busca = $('#buscaCliente').value.trim();
  const lista = await api('/api/clientes' + (busca ? '?search=' + encodeURIComponent(busca) : ''));
  $('#listaClientes').innerHTML = lista.length ? lista.map((c) => `
    <div class="card"><div class="linha"><b>${esc(c.nome)}</b><span class="selo ${c.ativo ? 'Pago' : 'Pendente'}">${c.ativo ? 'Ativa' : 'Inativa'}</span></div>
    <div class="muted">${esc(c.celular || 'Sem celular')}${c.observacoes ? ' — ' + esc(c.observacoes) : ''}</div>
    <div class="muted">Saldo em aberto: <b>${BRL(c.saldo_aberto)}</b> • ${c.total_vendas} venda(s)</div>
    <div class="acoes"><button type="button" onclick="verCliente(${c.id})">Ver vendas</button>
    <button type="button" class="sec" onclick="formCliente(${c.id})">Editar</button></div></div>`).join('')
    : '<p class="muted">Nenhuma cliente ainda. Toque em “Nova cliente”.</p>';
}
$('#buscaCliente').addEventListener('input', () => carregarClientes());
$('#btnNovaCliente').onclick = () => formCliente(null);
window.formCliente = async function (id) {
  let c = { nome: '', celular: '', observacoes: '', ativo: true };
  if (id) c = await api('/api/clientes/' + id);
  abrirModal(`<h2>${id ? 'Editar cliente' : 'Nova cliente'}</h2>
    <label>Nome</label><input id="fNome" value="${esc(c.nome)}" placeholder="Nome da cliente">
    <label>Celular (com DDD)</label><input id="fCel" value="${esc(c.celular)}" placeholder="Ex.: 55999999999" inputmode="tel">
    <label>Observações</label><input id="fObs" value="${esc(c.observacoes)}" placeholder="Ex.: prefere pagar no dia 10">
    <div class="acoes"><button type="button" onclick="salvarCliente(${id || 0})">Salvar</button>
    <button type="button" class="sec" onclick="fecharModal()">Cancelar</button></div>`);
};
window.salvarCliente = async function (id) {
  const body = { nome: $('#fNome').value, celular: $('#fCel').value, observacoes: $('#fObs').value };
  try {
    if (id) await api('/api/clientes/' + id, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/api/clientes', { method: 'POST', body: JSON.stringify(body) });
    fecharModal(); carregarClientes();
  } catch (e) { alert(e.message); }
};
window.verCliente = async function (id) {
  const c = await api('/api/clientes/' + id);
  abrirModal(`<h2>${esc(c.nome)}</h2><p class="muted">${esc(c.celular)}${c.observacoes ? ' — ' + esc(c.observacoes) : ''}</p>
    ${c.compras.length ? c.compras.map((v) => `<div class="item"><div class="linha"><b>${esc(v.descricao_produtos)}</b><span class="selo ${v.status}">${v.status}</span></div><div class="muted">${BRL(v.valor_total)} • falta ${BRL(v.saldo_restante)} • ${v.data_compra}</div></div>`).join('') : '<p class="muted">Sem vendas ainda.</p>'}
    <div class="acoes"><button type="button" class="sec" onclick="fecharModal()">Fechar</button></div>`);
};

// ---------- Vendas ----------
async function carregarVendas() {
  const lista = await api('/api/compras');
  $('#listaVendas').innerHTML = lista.length ? lista.map((v) => `
    <div class="card"><div class="linha"><b>${esc(v.cliente_nome)}</b><span class="selo ${v.status}">${v.status}</span></div>
    <div>${esc(v.descricao_produtos)}</div>
    <div class="muted">${BRL(v.valor_total)} • ${formaNome[v.forma_pagamento] || v.forma_pagamento}${v.qtd_parcelas > 1 ? ` • ${v.qtd_parcelas}x de ${BRL(v.valor_parcela)}` : ''} • ${v.data_compra}</div>
    <div class="muted">Pago: ${BRL(v.total_pago)} • Falta: <b>${BRL(v.saldo_restante)}</b></div>
    <div class="acoes"><button type="button" onclick="verVenda(${v.id})">Detalhes / pagamento</button></div></div>`).join('')
    : '<p class="muted">Nenhuma venda ainda. Toque em “Nova venda”.</p>';
}
$('#btnNovaVenda').onclick = async () => {
  const clientes = await api('/api/clientes');
  if (!clientes.length) { alert('Cadastre uma cliente primeiro.'); mostrar('clientes'); return; }
  abrirModal(`<h2>Nova venda</h2>
    <label>Cliente</label><select id="vCliente">${clientes.map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join('')}</select>
    <label>Produtos</label><input id="vDesc" placeholder="Ex.: Batom + creme facial">
    <label>Valor total (R$)</label><input id="vValor" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0,00">
    <label>Forma de pagamento</label><select id="vForma"><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option><option value="cartao">Cartão</option><option value="crediario">Crediário</option></select>
    <label>Parcelas</label><input id="vParc" type="number" min="1" max="24" value="1">
    <label>Data da venda</label><input id="vData" type="date" value="${hojeISO()}">
    <label>Observações</label><input id="vObs" placeholder="Opcional">
    <div class="acoes"><button type="button" onclick="salvarVenda()">Salvar venda</button>
    <button type="button" class="sec" onclick="fecharModal()">Cancelar</button></div>`);
};
window.salvarVenda = async function () {
  const body = { cliente_id: Number($('#vCliente').value), descricao_produtos: $('#vDesc').value, valor_total: Number($('#vValor').value), forma_pagamento: $('#vForma').value, qtd_parcelas: Number($('#vParc').value), data_compra: $('#vData').value, observacoes: $('#vObs').value };
  try { await api('/api/compras', { method: 'POST', body: JSON.stringify(body) }); fecharModal(); carregarVendas(); }
  catch (e) { alert(e.message); }
};
window.verVenda = async function (id) {
  const v = await api('/api/compras/' + id);
  const parc = [];
  for (let i = 0; i < v.qtd_parcelas; i++) {
    const d = new Date(v.data_compra + 'T12:00:00'); d.setMonth(d.getMonth() + i);
    const venc = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const pagoAte = v.total_pago >= (i + 1) * v.valor_parcela - 0.009;
    const parcial = !pagoAte && v.total_pago > i * v.valor_parcela;
    parc.push(`<div class="item"><div class="linha"><span>Parcela ${i + 1}/${v.qtd_parcelas} — vence ${venc}</span><b>${pagoAte ? '✅ Paga' : parcial ? 'Parcial' : BRL(v.valor_parcela)}</b></div></div>`);
  }
  abrirModal(`<h2>${esc(v.cliente_nome)}</h2>
    <p>${esc(v.descricao_produtos)}</p>
    <p>Total: <b>${BRL(v.valor_total)}</b> • Pago: ${BRL(v.total_pago)} • <b>Falta pagar ${BRL(v.saldo_restante)}</b> <span class="selo ${v.status}">${v.status}</span></p>
    ${parc.join('')}
    <h2>Pagamentos</h2>
    ${v.pagamentos.length ? v.pagamentos.map((p) => `<div class="item"><div class="linha"><span>${BRL(p.valor_pago)} — ${formaNome[p.metodo_pagamento] || p.metodo_pagamento} • ${p.data_pagamento}</span><button type="button" class="perigo" style="min-height:36px;padding:6px 10px" onclick="excluirPagamento(${p.id},${v.id})">Excluir</button></div></div>`).join('') : '<p class="muted">Nenhum pagamento registrado.</p>'}
    <h2>Registrar pagamento</h2>
    <label>Valor (R$)</label><input id="pValor" type="number" min="0.01" step="0.01" inputmode="decimal" value="${v.saldo_restante || ''}" placeholder="0,00">
    <label>Método</label><select id="pMetodo"><option value="pix">Pix</option><option value="dinheiro">Dinheiro</option><option value="cartao">Cartão</option><option value="crediario">Crediário</option></select>
    <label>Data</label><input id="pData" type="date" value="${hojeISO()}">
    <div class="acoes"><button type="button" onclick="salvarPagamento(${v.id})">Registrar pagamento</button>
    <button type="button" class="sec" onclick="fecharModal()">Fechar</button></div>`);
};
window.salvarPagamento = async function (id) {
  const body = { valor_pago: Number($('#pValor').value), metodo_pagamento: $('#pMetodo').value, data_pagamento: $('#pData').value };
  try { await api('/api/compras/' + id + '/pagamentos', { method: 'POST', body: JSON.stringify(body) }); verVenda(id); carregarVendas(); }
  catch (e) { alert(e.message); }
};
window.excluirPagamento = async function (pagId, vendaId) {
  if (!confirm('Excluir este pagamento?')) return;
  await api('/api/pagamentos/' + pagId, { method: 'DELETE' });
  verVenda(vendaId);
};

// ---------- Cobranças ----------
async function carregarCobrancas() {
  const lista = await api('/api/cobrancas');
  $('#listaCobrancas').innerHTML = lista.length ? lista.map((v) => {
    const fone = (v.cliente_celular || '').replace(/\D/g, '');
    const texto = encodeURIComponent(`Olá, ${v.cliente_nome}! Passando para lembrar da sua compra (${v.descricao_produtos}) — falta ${BRL(v.saldo_restante)}. Obrigada!`);
    const wa = fone ? `https://wa.me/${fone.startsWith('55') ? fone : '55' + fone}?text=${texto}` : null;
    return `<div class="card"><div class="linha"><b>${esc(v.cliente_nome)}</b><b>${BRL(v.saldo_restante)}</b></div>
    <div class="muted">${esc(v.descricao_produtos)} • ${v.data_compra} • ${formaNome[v.forma_pagamento] || ''}</div>
    <div class="acoes"><button type="button" onclick="verVenda(${v.id})">Registrar pagamento</button>
    ${wa ? `<a href="${wa}" target="_blank" rel="noopener" style="flex:1;text-align:center;background:#25d366;color:#fff;font-weight:700;padding:11px 10px;border-radius:14px;text-decoration:none;min-height:48px;display:flex;align-items:center;justify-content:center">Cobrar no WhatsApp</a>` : '<span class="muted">Sem celular cadastrado</span>'}</div></div>`;
  }).join('') : '<p class="muted">Nada em aberto. 🎉</p>';
}

// ---------- Relatórios ----------
$('#periodo').addEventListener('change', carregarRelatorios);
async function carregarRelatorios() {
  const periodo = $('#periodo').value;
  const r = await api('/api/relatorios?periodo=' + periodo);
  $('#relVendas').textContent = BRL(r.total_vendas);
  $('#relRecebido').textContent = BRL(r.total_recebido);
  $('#relResumo').textContent = `${r.quantidade} venda(s) • Saldo em aberto no período: ${BRL(r.saldo_aberto)}`;
  $('#relInadimplentes').innerHTML = r.inadimplentes.length ? r.inadimplentes.map((v) => `<div class="item"><div class="linha"><b>${esc(v.cliente_nome)}</b><span>${BRL(v.saldo_restante)}</span></div><div class="muted">${esc(v.descricao_produtos)} • ${v.data_compra}</div></div>`).join('') : '<p class="muted">Nenhuma inadimplente no período.</p>';
  $('#relLista').innerHTML = r.vendas.map((v) => `<div class="card"><div class="linha"><b>${esc(v.cliente_nome)}</b><span class="selo ${v.status}">${v.status}</span></div><div class="muted">${esc(v.descricao_produtos)} • ${BRL(v.valor_total)} • ${v.data_compra}</div></div>`).join('');
}

// ---------- Instalar ----------
function mostrarInstalar() {
  abrirModal(`<h2>Instalar no celular (Android)</h2>
    <div class="passo"><b>1.</b> Abra o app no Chrome do celular.</div>
    <div class="passo"><b>2.</b> Toque nos três pontinhos ⋮ no canto superior direito.</div>
    <div class="passo"><b>3.</b> Toque em <b>“Instalar app”</b> ou <b>“Adicionar à tela inicial”</b>.</div>
    <div class="passo"><b>4.</b> Confirme em <b>Instalar</b>.</div>
    <div class="passo"><b>5.</b> O ícone rosa vai aparecer na tela inicial, como um app normal.</div>
    <p class="muted">Sem Play Store. Depois de instalado, entre com seu usuário e senha — seus dados ficam salvos no servidor.</p>
    <div class="acoes"><button type="button" id="btnInstalarAgora">Instalar agora</button>
    <button type="button" class="sec" onclick="fecharModal()">Fechar</button></div>`);
  $('#btnInstalarAgora').onclick = async () => {
    if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; }
    else alert('No Chrome, use os três pontinhos ⋮ → “Instalar app”.');
  };
}
$('#btnInstalar').onclick = mostrarInstalar;
$('#btnInstalarInfo').onclick = mostrarInstalar;
