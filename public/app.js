// Cosmetiq — front-end (PWA). Tudo em pt-BR.
// Os dados ficam no servidor; o token fica só neste aparelho.
const $ = (s) => document.querySelector(s);
const BRL = (v) =>
  Number(v || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
const hojeISO = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const formaNome = {
  pix: "Pix",
  dinheiro: "Dinheiro",
  cartao: "Cartão",
  crediario: "Crediário",
};
let token = localStorage.getItem("gr_token") || "";
let user = null;
let deferredPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
});

// Base da API: na raiz é '', no AlwaysData é '/gestao-revenda'.
// Detecta pelo endereço da página, então funciona nos dois lugares.
const API_BASE = window.location.pathname.startsWith("/gestao-revenda")
  ? "/gestao-revenda"
  : "";
async function api(path, opts = {}) {
  const res = await fetch(API_BASE + path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token && !path.startsWith("/api/auth/")) {
    localStorage.removeItem("gr_token");
    location.reload();
  }
  if (!res.ok) throw new Error(data.error || "Algo deu errado. Tente de novo.");
  return data;
}
function msg(html, tipo = "erro") {
  const el = $("#authMsg");
  if (el) el.innerHTML = html ? `<div class="${tipo}">${html}</div>` : "";
}
function abrirModal(html) {
  $("#modalCaixa").innerHTML = `<div class="sheet-grip" aria-hidden="true"></div>${html}`;
  $("#modal").classList.add("aberto");
  document.body.classList.add("modal-open");
}
function fecharModal() {
  $("#modal").classList.remove("aberto");
  document.body.classList.remove("modal-open");
}
$("#modal").addEventListener("click", (e) => {
  if (e.target.id === "modal") fecharModal();
  const chip = e.target.closest("[data-chip-for]");
  if (chip) {
    const input = $("#" + chip.dataset.chipFor);
    if (!input) return;
    input.value = chip.dataset.value;
    chip.parentElement.querySelectorAll("[data-chip-for]").forEach((option) => {
      option.setAttribute("aria-checked", String(option === chip));
    });
  }
  const step = e.target.closest("[data-step]");
  if (step) {
    const input = $("#" + step.dataset.target);
    if (!input) return;
    const min = Number(input.min || 1);
    const max = Number(input.max || 24);
    input.value = String(Math.max(min, Math.min(max, Number(input.value || min) + Number(step.dataset.step))));
  }
});

// ---------- Auth ----------
let modo = "login";
function setModo(m) {
  modo = m;
  $("#campoNome").hidden = m !== "register";
  $("#btnAuth").textContent = m === "register" ? "Criar minha conta" : "Entrar";
  $("#abaEntrar").className = m === "login" ? "" : "sec";
  $("#abaCriar").className = m === "register" ? "" : "sec";
}
$("#abaEntrar").onclick = () => setModo("login");
$("#abaCriar").onclick = () => setModo("register");
$("#formAuth").addEventListener("submit", async (e) => {
  e.preventDefault();
  msg("");
  const usuario = $("#usuario").value.trim().toLowerCase();
  const senha = $("#senha").value;
  try {
    const url = modo === "register" ? "/api/auth/register" : "/api/auth/login";
    const body =
      modo === "register"
        ? { name: $("#nome").value.trim(), username: usuario, password: senha }
        : { username: usuario, password: senha };
    const data = await api(url, { method: "POST", body: JSON.stringify(body) });
    token = data.token;
    user = data.user;
    localStorage.setItem("gr_token", token);
    entrar();
  } catch (err) {
    msg(err.message);
  }
});
$("#btnSair").onclick = async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch (_) {}
  token = "";
  user = null;
  localStorage.removeItem("gr_token");
  $("#app").hidden = true;
  $("#menu").hidden = true;
  $("#topo").hidden = true;
  $("#auth").hidden = false;
};
async function entrar() {
  try {
    const me = await api("/api/auth/me");
    user = me.user;
  } catch (_) {
    return;
  }
  $("#auth").hidden = true;
  $("#app").hidden = false;
  $("#menu").hidden = false;
  $("#topo").hidden = false;
  $("#saudacao").textContent = `Olá, ${user.name}!`;
  mostrar("inicio");
}
if (token) entrar();

// ---------- Navegação ----------
function mostrar(tela) {
  document
    .querySelectorAll(".tela")
    .forEach((t) => t.classList.toggle("ativa", t.id === "tela-" + tela));
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.classList.toggle("ativo", b.dataset.tela === tela));
  if (tela === "inicio") carregarDashboard();
  if (tela === "clientes") carregarClientes();
  if (tela === "vendas") carregarVendas();
  if (tela === "cobrancas") carregarCobrancas();
  if (tela === "relatorios") carregarRelatorios();
}
$("#btnVendaRapida").onclick = () => $("#btnNovaVenda").click();
document.querySelectorAll("nav button").forEach((b) => {
  if (b.dataset.tela) b.onclick = () => mostrar(b.dataset.tela);
});

// ---------- Dashboard ----------
async function carregarDashboard() {
  try {
    $("#devendo").innerHTML = skeletonRows(2);
    const d = await api("/api/dashboard");
    setMoney($("#dashAberto"), d.saldo_aberto);
    setMoney($("#dashRecebido"), d.total_recebido);
    setMoney($("#dashVendas"), d.total_vendas);
    $("#dashAtrasoCount").textContent = String(d.atrasadas || 0);
    $("#dashAtraso").hidden = !d.atrasadas;
    $("#dashAtraso").textContent =
      `${d.atrasadas} venda(s) com parcela atrasada. Veja em Cobranças.`;
    $("#dashClientes").textContent =
      `${d.total_clientes} cliente(s) cadastrado(s)`;
    const max = Math.max(1, ...d.grafico_6_meses.map((m) => m.vendas));
    $("#grafico").innerHTML = d.grafico_6_meses
      .map((m) => {
        const h = Math.round((m.vendas / max) * 90);
        const current = m.mes === hojeISO().slice(0, 7);
        return `<div class="col" data-current="${current}" aria-label="${m.mes}: ${BRL(m.vendas)} em vendas"><i style="height:${Math.max(4, h)}px"></i><span>${m.mes.slice(5)}/${m.mes.slice(2, 4)}</span></div>`;
      })
      .join("");
    $("#graficoLegenda").textContent = "Vendas por mês (últimos 6 meses).";
    $("#devendo").innerHTML = d.devendo.length
      ? d.devendo
          .map(
            (v, index) => `
      <div class="record-row" style="--row-index:${index}">${avatarMarkup(v.cliente_nome)}<div class="record-content"><span class="record-name">${esc(v.cliente_nome)}</span><span class="record-sub">${esc(v.descricao_produtos)} · ${dm(v.data_compra)}</span><span class="record-meta"><i class="status-dot ${v.status}"></i>${v.status === "Parcial" ? "Pagamento parcial" : "Em aberto"}</span></div><span class="record-value">${moneyMarkup(v.saldo_restante)}</span></div>`,
          )
          .join("")
      : emptyState("Tudo em dia por aqui", "Quando houver saldo em aberto, ele aparece nesta lista.", "due");
  } catch (e) {
    $("#devendo").innerHTML = `<p class="erro">${esc(e.message)}</p>`;
  }
}
function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}
function moneyMarkup(value) {
  const parts = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
  }).formatToParts(Number(value) || 0);
  const currency = parts.find((part) => part.type === "currency").value;
  const integer = parts
    .filter((part) => ["integer", "group"].includes(part.type))
    .map((part) => part.value)
    .join("");
  const cents = parts.find((part) => part.type === "fraction").value;
  return `<span class="money-prefix">${currency}</span><span class="money-main">${integer}</span><span class="money-cents">,${cents}</span>`;
}
function setMoney(element, value) {
  const target = Number(value) || 0;
  const start = Number(element.dataset.amount) || 0;
  const render = (amount) => {
    element.innerHTML = moneyMarkup(amount);
  };
  element.dataset.amount = String(target);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || start === target) {
    render(target);
    return;
  }
  const began = performance.now();
  const tick = (time) => {
    const progress = Math.min(1, (time - began) / 420);
    const eased = 1 - (1 - progress) ** 3;
    render(start + (target - start) * eased);
    if (progress < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
function avatarMarkup(name) {
  const value = String(name || "").trim();
  const initials = value
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("") || "•";
  const seed = [...value].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const tones = [
    ["#f6dce9", "#762750"],
    ["#e8e2f5", "#4d3e75"],
    ["#f5e7cc", "#70511e"],
    ["#deeee5", "#255b42"],
    ["#f8e1df", "#8c3c39"],
  ];
  const [bg, ink] = tones[seed % tones.length];
  return `<span class="avatar" style="--avatar-bg:${bg};--avatar-ink:${ink}" aria-hidden="true">${esc(initials)}</span>`;
}
function emptyState(title, detail, kind = "clients") {
  const drawing = kind === "sales"
    ? '<path d="M25 14h26l-2 31H27zM32 14V9a6 6 0 0 1 12 0v5"/><path d="M34 28h8M38 24v8"/>'
    : kind === "due"
      ? '<path d="M38 14a14 14 0 1 0 7 11"/><path d="M38 7v9h-9"/><path d="m31 29 5 5 10-11"/>'
      : '<path d="M25 16h26l-2 29H27zM32 16v-4a6 6 0 0 1 12 0v4"/><path d="M33 29h10M38 24v10"/>';
  return `<div class="empty-state"><svg viewBox="0 0 76 62" aria-hidden="true">${drawing}<path d="M12 52h52"/><circle cx="18" cy="17" r="3"/><path d="m57 8 2 4 4 2-4 2-2 4-2-4-4-2 4-2z"/></svg><b>${esc(title)}</b><span>${esc(detail)}</span></div>`;
}
function skeletonRows(count = 3) {
  return Array.from({ length: count }, () => `<div class="skeleton-row"><i class="skeleton skeleton-avatar"></i><div class="skeleton-copy"><i class="skeleton"></i><i class="skeleton" style="width:72%"></i></div></div>`).join("");
}
function paymentChips(inputId, selected) {
  const options = [["pix", "Pix"], ["dinheiro", "Dinheiro"], ["cartao", "Cartão"], ["crediario", "Crediário"]];
  return `<input type="hidden" id="${inputId}" value="${selected}"><div class="chip-group" role="radiogroup" aria-label="Forma de pagamento">${options.map(([value, label]) => `<button type="button" class="chip-option" role="radio" aria-checked="${value === selected}" data-chip-for="${inputId}" data-value="${value}">${label}</button>`).join("")}</div>`;
}
function parcelStepper(inputId, count) {
  return `<div class="stepper"><button type="button" data-step="-1" data-target="${inputId}" aria-label="Diminuir parcelas">−</button><input id="${inputId}" type="number" min="1" max="24" value="${count}" aria-label="Quantidade de parcelas"><button type="button" data-step="1" data-target="${inputId}" aria-label="Aumentar parcelas">+</button></div>`;
}

// ---------- Clientes ----------
async function carregarClientes() {
  $("#listaClientes").innerHTML = skeletonRows(3);
  const busca = $("#buscaCliente").value.trim();
  const lista = await api(
    "/api/clientes" + (busca ? "?search=" + encodeURIComponent(busca) : ""),
  );
  $("#listaClientes").innerHTML = lista.length
    ? lista
        .map(
          (c, index) => `
    <div class="record-row" style="--row-index:${index}">${avatarMarkup(c.nome)}<div class="record-content"><span class="record-name">${esc(c.nome)}</span><span class="record-sub">${esc(c.celular || "Sem celular")}</span><span class="record-meta"><i class="status-dot ${c.ativo ? "ativa" : "inativa"}"></i>${c.ativo ? "Ativa" : "Inativa"} · ${c.total_vendas} venda(s)</span></div><div class="record-value">${moneyMarkup(c.saldo_aberto)}</div><div class="acoes"><button type="button" class="sec" onclick="verCliente(${c.id})">Ver vendas</button><button type="button" class="sec" onclick="formCliente(${c.id})">Editar</button></div></div>`,
        )
        .join("")
    : emptyState("Sua carteira começa aqui", "Cadastre sua primeira cliente para acompanhar vendas e pagamentos.");
}
$("#buscaCliente").addEventListener("input", () => carregarClientes());
$("#btnNovaCliente").onclick = () => formCliente(null);
window.formCliente = async function (id) {
  let c = { nome: "", celular: "", observacoes: "", ativo: true };
  if (id) c = await api("/api/clientes/" + id);
  abrirModal(`<h2>${id ? "Editar cliente" : "Nova cliente"}</h2>
    <label>Nome</label><input id="fNome" value="${esc(c.nome)}" placeholder="Nome da cliente">
    <label>Celular (com DDD)</label><input id="fCel" value="${esc(c.celular)}" placeholder="Ex.: 55999999999" inputmode="tel">
    <label>Observações</label><input id="fObs" value="${esc(c.observacoes)}" placeholder="Ex.: prefere pagar no dia 10">
    ${id ? `<label>Situação</label><select id="fAtivo"><option value="1" ${c.ativo ? "selected" : ""}>Ativa</option><option value="0" ${c.ativo ? "" : "selected"}>Inativa (não aparece em novas vendas)</option></select>` : ""}
    <div class="acoes"><button type="button" onclick="salvarCliente(${id || 0})">Salvar</button>
    <button type="button" class="sec" onclick="fecharModal()">Cancelar</button></div>`);
};
window.salvarCliente = async function (id) {
  const body = {
    nome: $("#fNome").value,
    celular: $("#fCel").value,
    observacoes: $("#fObs").value,
    ativo: $("#fAtivo") ? $("#fAtivo").value === "1" : true,
  };
  try {
    if (id)
      await api("/api/clientes/" + id, {
        method: "PUT",
        body: JSON.stringify(body),
      });
    else
      await api("/api/clientes", {
        method: "POST",
        body: JSON.stringify(body),
      });
    fecharModal();
    aviso("Cliente salva");
    carregarClientes();
  } catch (e) {
    aviso(e.message, "erro");
  }
};
window.verCliente = async function (id) {
  const c = await api("/api/clientes/" + id);
  abrirModal(`<h2>${esc(c.nome)}</h2><p class="muted">${esc(c.celular)}${c.observacoes ? " — " + esc(c.observacoes) : ""}</p>
    ${c.compras.length ? `<div class="record-list">${c.compras.map((v, index) => `<div class="record-row" style="--row-index:${index}">${avatarMarkup(v.descricao_produtos)}<div class="record-content"><span class="record-name">${esc(v.descricao_produtos)}</span><span class="record-meta"><i class="status-dot ${v.status}"></i>${v.status} · ${dm(v.data_compra)}</span></div><span class="record-value">${moneyMarkup(v.saldo_restante)}</span></div>`).join("")}</div>` : emptyState("Ainda sem vendas", "As vendas desta cliente vão aparecer aqui.", "sales")}
    <div class="acoes"><button type="button" class="sec" onclick="fecharModal()">Fechar</button></div>`);
};

// ---------- Vendas ----------
async function carregarVendas() {
  $("#listaVendas").innerHTML = skeletonRows(3);
  const lista = await api("/api/compras");
  $("#listaVendas").innerHTML = lista.length
    ? lista
        .map(
          (v, index) => `
    <div class="record-row" style="--row-index:${index}">${avatarMarkup(v.cliente_nome)}<div class="record-content"><span class="record-name">${esc(v.cliente_nome)}</span><span class="record-sub">${esc(v.descricao_produtos)}</span><span class="record-meta"><i class="status-dot ${v.status}"></i>${v.status} · ${formaNome[v.forma_pagamento] || v.forma_pagamento}${v.qtd_parcelas > 1 ? ` · ${v.qtd_parcelas}x` : ""} · ${dm(v.data_compra)}</span></div><div class="record-value">${moneyMarkup(v.valor_total)}<span class="record-sub">Falta ${BRL(v.saldo_restante)}</span></div><div class="acoes"><button type="button" class="sec" onclick="verVenda(${v.id})">Detalhes e pagamento</button></div></div>`,
        )
        .join("")
    : emptyState("Uma boa venda começa com um toque", "Registre produtos, valor e forma de pagamento.", "sales");
}
$("#btnNovaVenda").onclick = async () => {
  const clientes = (await api("/api/clientes")).filter((c) => c.ativo);
  if (!clientes.length) {
    aviso("Cadastre uma cliente ativa primeiro.", "erro");
    mostrar("clientes");
    return;
  }
  abrirModal(`<h2>Nova venda</h2>
    <label>Cliente</label><select id="vCliente">${clientes.map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join("")}</select>
    <label>Produtos</label><input id="vDesc" placeholder="Ex.: Batom + creme facial">
    <label>Valor total (R$)</label><input id="vValor" class="amount-input" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0,00">
    <label>Forma de pagamento</label>${paymentChips("vForma", "pix")}
    <label>Parcelas</label>${parcelStepper("vParc", 1)}
    <label>Data da venda</label><input id="vData" type="date" value="${hojeISO()}">
    <label>Observações</label><input id="vObs" placeholder="Opcional">
    <div class="acoes"><button type="button" class="form-submit" onclick="salvarVenda()">Salvar venda</button>
    <button type="button" class="sec" onclick="fecharModal()">Cancelar</button></div>`);
};
window.salvarVenda = async function () {
  const body = {
    cliente_id: Number($("#vCliente").value),
    descricao_produtos: $("#vDesc").value,
    valor_total: Number($("#vValor").value),
    forma_pagamento: $("#vForma").value,
    qtd_parcelas: Number($("#vParc").value),
    data_compra: $("#vData").value,
    observacoes: $("#vObs").value,
  };
  try {
    await api("/api/compras", { method: "POST", body: JSON.stringify(body) });
    fecharModal();
    aviso("Venda salva");
    recarregar();
  } catch (e) {
    aviso(e.message, "erro");
  }
};
window.verVenda = async function (id) {
  const v = await api("/api/compras/" + id);
  const parc = [];
  for (let i = 0; i < v.qtd_parcelas; i++) {
    const d = new Date(v.data_compra + "T12:00:00");
    d.setMonth(d.getMonth() + i);
    const venc = d.toLocaleDateString("en-CA", {
      timeZone: "America/Sao_Paulo",
    });
    const pagoAte = v.total_pago >= (i + 1) * v.valor_parcela - 0.009;
    const parcial = !pagoAte && v.total_pago > i * v.valor_parcela;
    parc.push(
      `<div class="item"><div class="linha"><span>Parcela ${i + 1}/${v.qtd_parcelas} — vence ${venc}</span><b>${pagoAte ? "Paga" : parcial ? "Parcial" : BRL(v.valor_parcela)}</b></div></div>`,
    );
  }
  abrirModal(`<div class="sheet-record-heading">${avatarMarkup(v.cliente_nome)}<div><h2>${esc(v.cliente_nome)}</h2><p class="muted">${esc(v.descricao_produtos)}</p></div><span class="selo ${v.status}">${v.status}</span></div>
    <div class="sheet-total"><span>Saldo restante</span><strong>${moneyMarkup(v.saldo_restante)}</strong><small>Total ${BRL(v.valor_total)} · recebido ${BRL(v.total_pago)}</small></div>
    ${parc.join("")}
    <h2>Pagamentos</h2>
    ${v.pagamentos.length ? v.pagamentos.map((p) => `<div class="item"><div class="linha"><span>${BRL(p.valor_pago)} — ${formaNome[p.metodo_pagamento] || p.metodo_pagamento} • ${p.data_pagamento}</span><button type="button" class="perigo" style="min-height:36px;padding:6px 10px" onclick="excluirPagamento(${p.id},${v.id})">Excluir</button></div></div>`).join("") : '<p class="muted">Nenhum pagamento registrado.</p>'}
    <div class="acoes"><button type="button" class="sec" onclick="editarVenda(${v.id})">Editar venda</button><button type="button" class="perigo" onclick="excluirVenda(${v.id})">Excluir venda</button></div>
    <h2>Registrar pagamento</h2>
    <label>Valor recebido (R$)</label><input id="pValor" class="amount-input" type="number" min="0.01" step="0.01" inputmode="decimal" value="${v.saldo_restante || ""}" placeholder="0,00">
    <label>Método</label>${paymentChips("pMetodo", "pix")}
    <label>Data</label><input id="pData" type="date" value="${hojeISO()}">
    <div class="acoes"><button type="button" class="form-submit" onclick="salvarPagamento(${v.id})">Registrar pagamento</button>
    <button type="button" class="sec" onclick="fecharModal()">Fechar</button></div>`);
};
window.salvarPagamento = async function (id) {
  const body = {
    valor_pago: Number($("#pValor").value),
    metodo_pagamento: $("#pMetodo").value,
    data_pagamento: $("#pData").value,
  };
  try {
    await api("/api/compras/" + id + "/pagamentos", {
      method: "POST",
      body: JSON.stringify(body),
    });
    aviso("Pagamento registrado");
    verVenda(id);
    recarregar();
  } catch (e) {
    aviso(e.message, "erro");
  }
};
window.excluirPagamento = async function (pagId, vendaId) {
  if (!confirm("Excluir este pagamento?")) return;
  await api("/api/pagamentos/" + pagId, { method: "DELETE" });
  aviso("Pagamento excluído");
  recarregar();
  verVenda(vendaId);
};

// ---------- Cobranças ----------
async function carregarCobrancas() {
  $("#listaCobrancas").innerHTML = skeletonRows(3);
  const lista = (await api("/api/cobrancas")).sort((a, b) =>
    a.proximo_vencimento.localeCompare(b.proximo_vencimento),
  );
  $("#listaCobrancas").innerHTML = lista.length
    ? lista
        .map((v) => {
          const fone = (v.cliente_celular || "").replace(/\D/g, "");
          const texto = encodeURIComponent(
            `Olá, ${v.cliente_nome}! Passando para lembrar da sua compra (${v.descricao_produtos}) — falta ${BRL(v.saldo_restante)}${v.proximo_vencimento ? " (vencimento " + dm(v.proximo_vencimento) + ")" : ""}. Obrigada!`,
          );
          const wa = fone
            ? `https://wa.me/${fone.startsWith("55") ? fone : "55" + fone}?text=${texto}`
            : null;
          return `<div class="record-row">${avatarMarkup(v.cliente_nome)}<div class="record-content"><span class="record-name">${esc(v.cliente_nome)}</span><span class="record-sub">${esc(v.descricao_produtos)}</span><span class="record-meta"><i class="status-dot ${v.situacao}"></i>${vencTxt(v)}</span></div><span class="record-value">${moneyMarkup(v.saldo_restante)}</span><div class="acoes"><button type="button" class="sec" onclick="verVenda(${v.id})">Registrar pagamento</button>
    ${wa ? `<a href="${wa}" target="_blank" rel="noopener" class="wa">Cobrar no WhatsApp</a>` : '<span class="muted">Sem celular cadastrado</span>'}</div></div>`;
        })
        .join("")
    : emptyState("Nenhuma cobrança pendente", "Que bom: sua carteira está em dia.", "due");
}

// ---------- Relatórios ----------
$("#periodo").addEventListener("change", carregarRelatorios);
async function carregarRelatorios() {
  const periodo = $("#periodo").value;
  const r = await api("/api/relatorios?periodo=" + periodo);
  setMoney($("#relVendas"), r.total_vendas);
  setMoney($("#relRecebido"), r.total_recebido);
  $("#relResumo").textContent =
    `${r.quantidade} venda(s) • Saldo em aberto no período: ${BRL(r.saldo_aberto)}`;
  $("#relInadimplentes").innerHTML = r.inadimplentes.length
    ? r.inadimplentes
        .map(
          (v) =>
            `<div class="record-row">${avatarMarkup(v.cliente_nome)}<div class="record-content"><span class="record-name">${esc(v.cliente_nome)}</span><span class="record-sub">${esc(v.descricao_produtos)} · ${dm(v.data_compra)}</span></div><span class="record-value">${moneyMarkup(v.saldo_restante)}</span></div>`,
        )
        .join("")
    : emptyState("Sem inadimplentes", "Não há vendas pendentes neste período.", "due");
  $("#relLista").innerHTML = r.vendas
    .map(
      (v) =>
        `<div class="record-row">${avatarMarkup(v.cliente_nome)}<div class="record-content"><span class="record-name">${esc(v.cliente_nome)}</span><span class="record-sub">${esc(v.descricao_produtos)} · ${dm(v.data_compra)}</span><span class="record-meta"><i class="status-dot ${v.status}"></i>${v.status}</span></div><span class="record-value">${moneyMarkup(v.valor_total)}</span></div>`,
    )
    .join("");
  if (!r.vendas.length) {
    $("#relLista").innerHTML = emptyState("Sem vendas no período", "Altere o intervalo para consultar outros resultados.", "sales");
  }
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
  $("#btnInstalarAgora").onclick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
    } else aviso("No Chrome, use os três pontinhos ⋮ → “Instalar app”.");
  };
}
$("#btnInstalar").onclick = mostrarInstalar;
$("#btnInstalarInfo").onclick = mostrarInstalar;

// ---------- Avisos, edição de venda, conta ----------
function aviso(texto, tipo = "ok") {
  let t = $("#toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    t.setAttribute("role", "status");
    document.body.appendChild(t);
  }
  t.textContent = texto;
  t.className = "mostra " + tipo;
  clearTimeout(aviso.t);
  aviso.t = setTimeout(() => {
    t.className = "";
  }, 3500);
}
function recarregar() {
  const b = document.querySelector("nav button.ativo");
  if (b) mostrar(b.dataset.tela);
}
function dm(s) {
  return s.slice(8, 10) + "/" + s.slice(5, 7);
}
function vencTxt(v) {
  const r = { atrasada: "Atrasada", hoje: "Vence hoje", a_vencer: "A vencer" };
  return v.proximo_vencimento
    ? `${r[v.situacao]} • ${dm(v.proximo_vencimento)}`
    : "";
}
window.addEventListener("offline", () =>
  aviso("Sem internet. Nada será salvo até voltar.", "erro"),
);
window.editarVenda = async function (id) {
  const v = await api("/api/compras/" + id);
  abrirModal(`<h2>Editar venda</h2><p class="muted">${esc(v.cliente_nome)}</p>
    <label>Produtos</label><input id="eDesc" value="${esc(v.descricao_produtos)}">
    <label>Valor total (R$)</label><input id="eValor" class="amount-input" type="number" min="0.01" step="0.01" inputmode="decimal" value="${v.valor_total}">
    <label>Forma de pagamento</label>${paymentChips("eForma", v.forma_pagamento)}
    <label>Parcelas</label>${parcelStepper("eParc", v.qtd_parcelas)}
    <label>Data da venda</label><input id="eData" type="date" value="${v.data_compra}">
    <label>Observações</label><input id="eObs" value="${esc(v.observacoes)}">
    <div class="acoes"><button type="button" onclick="salvarEdicao(${id})">Salvar alterações</button><button type="button" class="sec" onclick="verVenda(${id})">Voltar</button></div>`);
};
window.salvarEdicao = async function (id) {
  const body = {
    descricao_produtos: $("#eDesc").value,
    valor_total: Number($("#eValor").value),
    forma_pagamento: $("#eForma").value,
    qtd_parcelas: Number($("#eParc").value),
    data_compra: $("#eData").value,
    observacoes: $("#eObs").value,
  };
  try {
    await api("/api/compras/" + id, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    aviso("Venda atualizada");
    recarregar();
    verVenda(id);
  } catch (e) {
    aviso(e.message, "erro");
  }
};
window.excluirVenda = async function (id) {
  if (
    !confirm("Excluir esta venda e os pagamentos dela? Não dá para desfazer.")
  )
    return;
  try {
    await api("/api/compras/" + id, { method: "DELETE" });
    fecharModal();
    aviso("Venda excluída");
    recarregar();
  } catch (e) {
    aviso(e.message, "erro");
  }
};
$("#btnSenha").onclick = () =>
  abrirModal(`<h2>Trocar senha</h2>
  <label>Senha atual</label><input id="sAtual" type="password" autocomplete="current-password">
  <label>Nova senha (6 ou mais caracteres)</label><input id="sNova" type="password" autocomplete="new-password">
  <div class="acoes"><button type="button" onclick="salvarSenha()">Salvar nova senha</button><button type="button" class="sec" onclick="fecharModal()">Cancelar</button></div>`);
window.salvarSenha = async function () {
  try {
    await api("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({
        atual: $("#sAtual").value,
        nova: $("#sNova").value,
      }),
    });
    fecharModal();
    aviso("Senha alterada");
  } catch (e) {
    aviso(e.message, "erro");
  }
};
$("#btnExportar").onclick = async () => {
  try {
    const res = await fetch(API_BASE + "/api/exportar", {
      headers: { Authorization: "Bearer " + token },
    });
    if (!res.ok) throw new Error("Não foi possível exportar.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = "cosmetiq-vendas.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    aviso("Planilha baixada");
  } catch (e) {
    aviso(e.message, "erro");
  }
};
