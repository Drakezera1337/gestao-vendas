// Dados no aparelho (localStorage) + regra de mescla igual à do PC (sincronizacao.py).
// Formato: { produtos: {uid: registro}, despesas: {...}, parcelas: {...}, exclusoes: {tabela: {uid: ms}} }
// Todo registro tem `u` = momento da última alteração (ms). Na mescla vence o `u` mais novo;
// uma exclusão vence se for mais nova que a última edição.
const TABELAS = ['produtos', 'despesas', 'parcelas', 'gastos_contas', 'gastos_lanc', 'trafego', 'garantias'];

function estadoVazio() {
  return { v: 1, ...Object.fromEntries(TABELAS.map((t) => [t, {}])), exclusoes: Object.fromEntries(TABELAS.map((t) => [t, {}])) };
}

function canonico(rec) {
  const ord = {};
  for (const k of Object.keys(rec).sort()) ord[k] = rec[k];
  return JSON.stringify(ord);
}

function maisNovo(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.u !== b.u) return a.u > b.u ? a : b;
  return canonico(a) >= canonico(b) ? a : b; // empate: escolha determinística (igual ao PC)
}

function mesclar(a, b) {
  const m = estadoVazio();
  for (const t of TABELAS) {
    const ra = a[t] || {}, rb = b[t] || {};
    const ea = a.exclusoes?.[t] || {}, eb = b.exclusoes?.[t] || {};
    const uids = new Set([...Object.keys(ra), ...Object.keys(rb), ...Object.keys(ea), ...Object.keys(eb)]);
    for (const uid of uids) {
      const rec = maisNovo(ra[uid], rb[uid]);
      const excl = Math.max(ea[uid] || 0, eb[uid] || 0);
      if (excl && (!rec || excl >= rec.u)) m.exclusoes[t][uid] = excl;
      else if (rec) m[t][uid] = rec;
    }
  }
  return m;
}

function iguais(a, b) {
  for (const t of TABELAS) {
    // a nuvem pode vir de um PC com versão anterior, sem as tabelas novas
    const ra = a[t] || {}, rb = b[t] || {}, ea = a.exclusoes?.[t] || {}, eb = b.exclusoes?.[t] || {};
    const ka = Object.keys(ra), xa = Object.keys(ea);
    if (ka.length !== Object.keys(rb).length || ka.some((k) => rb[k]?.u !== ra[k].u)) return false;
    if (xa.length !== Object.keys(eb).length || xa.some((k) => eb[k] !== ea[k])) return false;
  }
  return true;
}

const Dados = (() => {
  const KEY = 'gestao:dados';
  let db = ler();
  const ouvintes = new Set();
  let lote = 0, sujo = false;

  function ler() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d && d.produtos) return mesclar(estadoVazio(), d);
    } catch { /* dado corrompido: começa vazio e a sincronização repõe */ }
    return estadoVazio();
  }
  function persistir(origem) {
    if (lote) { sujo = origem; return; }
    localStorage.setItem(KEY, JSON.stringify(db));
    for (const fn of ouvintes) fn(origem);
  }
  // Várias gravações seguidas (ex.: cadastro em lote) → salva e avisa uma vez só
  function emLote(fn) {
    lote++;
    try { return fn(); } finally {
      lote--;
      if (!lote && sujo) { const o = sujo; sujo = false; persistir(o); }
    }
  }

  const novoUid = () => crypto.randomUUID().replace(/-/g, '');

  function gravar(tab, uid, campos) {
    uid ||= novoUid();
    const ant = db[tab][uid];
    const u = Math.max(Date.now(), (ant?.u || 0) + 1, (db.exclusoes[tab][uid] || 0) + 1);
    db[tab][uid] = { ...(ant || {}), ...campos, u };
    delete db.exclusoes[tab][uid];
    persistir('local');
    return uid;
  }
  function excluir(tab, uid) {
    const ant = db[tab][uid];
    if (!ant) return;
    delete db[tab][uid];
    db.exclusoes[tab][uid] = Math.max(Date.now(), ant.u + 1);
    persistir('local');
  }
  // Junta o que veio da nuvem com o que está no aparelho (inclusive edições feitas durante o download)
  function receber(remoto) {
    const novo = mesclar(db, remoto);
    if (!iguais(novo, db)) { db = novo; persistir('remoto'); }
    return db;
  }
  function apagarTudo() { db = estadoVazio(); localStorage.removeItem(KEY); for (const fn of ouvintes) fn('remoto'); }

  const lista = (tab) => Object.entries(db[tab]).map(([uid, r]) => ({ ...r, uid }));
  return {
    gravar, excluir, receber, emLote, apagarTudo, novoUid,
    estado: () => db,
    vazio: () => !TABELAS.some((t) => Object.keys(db[t]).length),
    ouvir: (fn) => ouvintes.add(fn),
    produtos: () => lista('produtos'),
    despesas: () => lista('despesas'),
    parcelas: () => lista('parcelas'),
    produto: (uid) => (db.produtos[uid] ? { ...db.produtos[uid], uid } : null),
    despesa: (uid) => (db.despesas[uid] ? { ...db.despesas[uid], uid } : null),
    parcelasDe: (puid) => lista('parcelas').filter((p) => p.produto_uid === puid).sort((a, b) => a.numero - b.numero),
    gastosContas: () => lista('gastos_contas'),
    contaGasto: (uid) => (db.gastos_contas[uid] ? { ...db.gastos_contas[uid], uid } : null),
    lancGasto: (uid) => db.gastos_lanc[uid] || null,
    garantias: () => lista('garantias'),
    garantia: (uid) => (db.garantias[uid] ? { ...db.garantias[uid], uid } : null),
    trafego: () => lista('trafego'),
    investimento: (uid) => (db.trafego[uid] ? { ...db.trafego[uid], uid } : null),
  };
})();

// ─── Regras do negócio (as mesmas telas/consultas do programa do PC) ──────────
const PLATAFORMAS = ['PS3', 'PS4', 'PS5', 'Xbox One S', 'Xbox One X', 'Xbox Series S', 'Xbox Series X', 'Nintendo Switch'];
const ARMAZ = ['8 GB', '16 GB', '32 GB', '64 GB', '128 GB', '256 GB', '512 GB', '1 TB'];
const BATS = Array.from({ length: 51 }, (_, i) => `${100 - i}%`);
// de onde veio a compra / a venda (igual ao PC) — base do relatório de Tráfego pago
const ORIGENS = ['', 'OlxPay', 'OLX', 'Facebook', 'Tráfego pago', 'Marketplace (grátis)', 'Instagram / WhatsApp', 'Indicação', 'Cliente antigo', 'Troca', 'Outro'];
const ORIGEM_ANUNCIO = 'Tráfego pago';
const CANAIS_TRAFEGO = ['Facebook / Instagram (Meta)', 'OLX (destaque)', 'Google', 'Outro'];
const STATUS_ITEM = ['', 'Aguardando venda', 'Reservado', 'Chegando', 'Aguardando envio', 'Aguardando peças', 'Vendido'];
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const num = (v) => Number(v) || 0;
const fmtBRL = (v) => num(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ');
function fmtData(iso) {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}
function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const mesISO = () => hojeISO().slice(0, 7);
function agoraSQL() { // mesmo formato do CURRENT_TIMESTAMP do SQLite (UTC)
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// Valor em formato brasileiro → número (mesmas regras do _to_float do PC)
function lerValor(s) {
  s = String(s ?? '').trim();
  if (!s) return 0;
  if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.')) || 0;
  const p = s.split('.');
  if (p.length === 2 && p[1].length === 3 && /^\d+$/.test(p[0]) && /^\d+$/.test(p[1])) return Number(s.replace('.', '')) || 0;
  return Number(s) || 0;
}
// número → texto para editar no campo ("3450,9")
const valorCampo = (v) => (num(v) ? String(num(v)).replace('.', ',') : '');

function subCats(p) {
  try { return JSON.parse(p.sub_cats || '[]') || []; } catch { return []; }
}
const NOMES_CAT = { console: 'Console', acessorio: 'Acessório', jogo: 'Jogo', servico: 'Serviço' };
const subTxt = (p) => subCats(p).map((c) => NOMES_CAT[c]).filter(Boolean).join(', ') || '—';

// Nome mostrado nas listas (mesma regra do _nome_produto do PC)
function nomeExibicao(p) {
  if (p.categoria === 'celulares') return p.nome || '—';
  const cats = subCats(p);
  if (cats.includes('servico')) return p.nome || '—'; // o nome salvo já junta tudo (inclui o serviço)
  const temConsole = cats.includes('console') && p.console_nome;
  const temJogo = cats.includes('jogo') && p.jogos_desc;
  const temAcess = cats.includes('acessorio');
  if (temAcess && !temConsole && !temJogo) return p.nome || '—';
  const partes = [];
  if (temConsole) partes.push(p.console_nome);
  if (temAcess) {
    const ac = [];
    if (num(p.ctrl_orig)) ac.push(`${p.ctrl_orig}x Ctrl.Orig`);
    if (num(p.ctrl_para)) ac.push(`${p.ctrl_para}x Ctrl.Para`);
    if (num(p.tem_cabos)) ac.push('Cabos');
    if (ac.length) partes.push(ac.join(', '));
  }
  if (temJogo) partes.push(p.jogos_desc);
  return partes.join(' | ') || p.nome || '—';
}

// Igual ao PC: compra + conserto + combustível da busca + custo adicional; na venda, também o combustível da entrega
// Telefone no padrão "22 99700-0344", sem o +55 (igual ao PC: _fmt_tel). O que não for número BR com DDD fica como veio.
function fmtTel(tel) {
  tel = (tel || '').trim();
  if (/[^\d\s()+.\-\u2010-\u2015\u202a-\u202e\u2066-\u2069]/.test(tel)) return tel;
  let d = tel.replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  else if (/^[\u202a\u2066 ]*\+/.test(tel)) return tel;
  return d.length === 10 || d.length === 11 ? `${d.slice(0, 2)} ${d.slice(2, -4)}-${d.slice(-4)}` : tel;
}
const custosExtras = (p) => num(p.custo_busca) + num(p.custo_extra) + (p.data_venda ? num(p.custo_entrega) : 0);
const custo = (p) => num(p.preco_compra) + num(p.custo_reparo) + custosExtras(p);
const vendido = (p) => num(p.preco_venda) > 0 && !!p.data_venda;
// "Com defeito" (reparo=1): só vai para Em conserto depois de ter data de envio e volta para o
// estoque quando tem data de entrega. Com defeito e sem envio continua no estoque. (Igual ao PC.)
const naListaConserto = (p) => num(p.reparo) === 1 && !p.data_venda && !!p.data_envio_rep && !p.data_entrega_rep;
const naListaEstoque = (p) => !p.data_venda && !naListaConserto(p);
// a etiqueta "Com defeito" só some com "Consertado" marcado (há defeitos que não têm conserto)
const comDefeito = (p) => num(p.reparo) === 1 && !num(p.consertado) && !naListaConserto(p);

function statusProduto(p) {
  if (num(p.preco_venda) && p.data_venda) return ['Vendido', 'vendido'];
  if (p.status_item) return [p.status_item, p.status_item === 'Chegando' ? 'chegando' : 'estoque'];
  if (comDefeito(p)) return ['Com defeito', 'defeito'];
  return ['Estoque', 'estoque'];
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Lucro "de caixa": conta o lucro à medida que o dinheiro entra, recuperando o custo primeiro.
// Ex.: custo R$ 600, venda R$ 1.500 (R$ 400 na hora + fiado): enquanto não entrarem R$ 600 o lucro
// recebido é zero; depois disso cada real que entra é lucro. Venda à vista: lucro todo no dia.
// Devolve { eventos: [{data, categoria, lucro}], aReceber } (aReceber = lucro que falta entrar do fiado).
function lucroRecebido() {
  const parc = new Map();
  for (const x of Dados.parcelas()) {
    if (!parc.has(x.produto_uid)) parc.set(x.produto_uid, []);
    parc.get(x.produto_uid).push(x);
  }
  const eventos = [];
  let aReceber = 0;
  for (const p of Dados.produtos()) {
    if (!vendido(p)) continue;
    const c = custo(p), pv = num(p.preco_venda), fiado = num(p.pag_fiado) === 1;
    const ps = fiado ? (parc.get(p.uid) || []) : [];
    const fiadoTotal = ps.length ? ps.reduce((t, x) => t + num(x.valor), 0) : (fiado ? num(p.val_fiado) : 0);
    const entradas = [[p.data_venda, Math.max(pv - fiadoTotal, 0)],
      ...ps.filter((x) => num(x.pago)).map((x) => [x.data_pagamento || x.vencimento || p.data_venda, num(x.valor)])]
      .sort((a, b) => a[0].localeCompare(b[0]));
    const quitado = !fiado || (ps.length > 0 && ps.every((x) => num(x.pago)));
    let recebido = 0, reconhecido = 0;
    entradas.forEach(([d, v], i) => {
      recebido += v;
      const novo = recebido >= c || (i === entradas.length - 1 && quitado) ? recebido - c : 0;
      if (Math.abs(novo - reconhecido) > 0.004) { eventos.push({ data: d, categoria: p.categoria, lucro: novo - reconhecido }); reconhecido = novo; }
    });
    if (!quitado) aReceber += (pv - c) - reconhecido;
  }
  return { eventos, aReceber };
}

// Em qual parcela do fiado o lucro começa — o custo volta primeiro, parcelas na ordem do número.
// (Mesma regra do PC: ponto_lucro.) n = 0: já na entrada; n = null: venda no prejuízo.
function pontoLucro(p) {
  const c = custo(p), pv = num(p.preco_venda);
  const ps = Dados.parcelasDe(p.uid);
  const fiadoTotal = ps.length ? ps.reduce((t, x) => t + num(x.valor), 0) : num(p.val_fiado);
  const entrada = Math.max(pv - fiadoTotal, 0);
  let n = null, vencimento = '', lucroNa = 0;
  if (entrada >= c - 0.004) { n = 0; lucroNa = entrada - c; } else {
    let acum = entrada;
    for (const x of ps) {
      acum += num(x.valor);
      if (acum >= c - 0.004) { n = x.numero; vencimento = x.vencimento || ''; lucroNa = acum - c; break; }
    }
  }
  const recebido = entrada + ps.filter((x) => num(x.pago)).reduce((t, x) => t + num(x.valor), 0);
  return { n, vencimento, lucroNa, lucrando: recebido >= c - 0.004, faltaCusto: Math.max(c - recebido, 0), recebido,
    pagas: ps.filter((x) => num(x.pago)).length, totalParcelas: ps.length };
}
// vendas no fiado com parcela em aberto
const vendasFiadoAbertas = () => Dados.produtos().filter((p) => vendido(p) && num(p.pag_fiado) === 1
  && !(Dados.parcelasDe(p.uid).length && Dados.parcelasDe(p.uid).every((x) => num(x.pago))));

// { numero: [lucro que entra nesta parcela, lucro acumulado até ela] } — só das parcelas que trazem lucro.
// (Mesma regra do PC: lucro_por_parcela.)
function lucroPorParcela(p) {
  const c = custo(p), pv = num(p.preco_venda), ps = Dados.parcelasDe(p.uid);
  const fiadoTotal = ps.length ? ps.reduce((t, x) => t + num(x.valor), 0) : num(p.val_fiado);
  let acum = Math.max(pv - fiadoTotal, 0), antes = Math.max(acum - c, 0);
  const saida = {};
  for (const x of ps) {
    acum += num(x.valor);
    const ate = Math.max(acum - c, 0);
    if (ate - antes > 0.004) saida[x.numero] = [ate - antes, ate];
    antes = ate;
  }
  return saida;
}

// ─── Gastos pessoais (menu Gastos) — mesmas regras do PC ─────────────────────
const CATEGORIAS_GASTO = ['Moradia', 'Cartões', 'Impostos (MEI)', 'Pessoal', 'Negócio', 'Obra / Casa', 'Outros'];
function mesDesloc(mes, d) {
  let [y, m] = mes.split('-').map(Number); m += d;
  while (m < 1) { y--; m += 12; } while (m > 12) { y++; m -= 12; }
  return `${y}-${String(m).padStart(2, '0')}`;
}
const nomeMes = (mes) => `${MESES[Number(mes.slice(5, 7)) - 1]}/${mes.slice(0, 4)}`;
// um lançamento por conta e mês, com o mesmo uid no PC e no celular
const uidLancGasto = (contaUid, mes) => `${contaUid}_${mes}`;
// lucro das vendas no mês (a renda de um mês de gastos é o lucro do mês ANTERIOR, como na planilha)
const lucroGamezera = (mes) => Dados.produtos().filter((p) => vendido(p) && p.data_venda.startsWith(mes))
  .reduce((t, p) => t + num(p.preco_venda) - custo(p), 0);
function gastosDoMes(mes) {
  const ant = mesDesloc(mes, -1);
  return Dados.gastosContas()
    .sort((a, b) => (num(a.ordem) - num(b.ordem)) || (a.nome || '').localeCompare(b.nome || '', 'pt-BR'))
    .map((c) => {
      const l = Dados.lancGasto(uidLancGasto(c.uid, mes)) || {}, la = Dados.lancGasto(uidLancGasto(c.uid, ant)) || {};
      return { ...c, valor: num(l.valor), pago: num(l.pago), data_pagamento: l.data_pagamento || '', anterior: num(la.valor) };
    })
    .filter((c) => (c.ativa === undefined || num(c.ativa) === 1) || c.valor);
}
function salvarLancGasto(contaUid, mes, { valor, pago }) {
  const uid = uidLancGasto(contaUid, mes), atual = Dados.lancGasto(uid) || {};
  const p = pago === undefined ? num(atual.pago) : (pago ? 1 : 0);
  Dados.gravar('gastos_lanc', uid, {
    conta_uid: contaUid, mes, valor: valor === undefined ? num(atual.valor) : valor, pago: p,
    data_pagamento: p ? (num(atual.pago) ? atual.data_pagamento || '' : hojeISO()) : '',
  });
}

// ─── Garantias (queixas de quem já comprou) — mesmas regras do PC (garantia_casos.py) ─────
const PRAZO_GARANTIA = 90; // dias corridos a partir da data da venda
const GAR_ST = { aberto: ['Aberta', 'chegando'], analise: ['Em análise', 'chegando'], resolvido: ['Resolvida', 'vendido'], negado: ['Não coberta', 'estoque'], excluido: ['Excluída', 'estoque'] };
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const fone8 = (s) => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-8) : ''; };
const diasEntre = (de, ate) => Math.round((new Date(`${ate}T12:00`) - new Date(`${de}T12:00`)) / 864e5);
function somaDias(iso, n) {
  const d = new Date(`${iso}T12:00`); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// Vale a data em que o cliente RECLAMOU: reclamou dentro do prazo, continua coberto até resolver.
function prazoGarantia(dataVenda, dataQueixa = '', prazo = PRAZO_GARANTIA) {
  if (!dataVenda) return { ate: '', resta: null, dia: null, coberto: null, prazo };
  const venda = dataVenda.slice(0, 10), ate = somaDias(venda, prazo), queixa = dataQueixa || hojeISO();
  return { ate, resta: diasEntre(hojeISO(), ate), dia: diasEntre(venda, queixa), coberto: queixa <= ate, prazo };
}
function nomeVenda(p) {
  const c = subCats(p);
  return (!c.includes('servico') && c.includes('console') && p.console_nome) || p.nome || p.console_nome || '—';
}
// junta à queixa a venda ligada; se o item foi revendido a outra pessoa, vale o que ficou guardado na queixa
function montarGarantia(c) {
  let p = c.produto_uid ? Dados.produto(c.produto_uid) : null;
  if (p && (!p.data_venda || (c.venda_comprador != null && semAcento(p.nome_comprador) !== semAcento(c.venda_comprador)))) p = null;
  const vendaData = p ? p.data_venda : c.venda_data || '';
  return { ...c, status: GAR_ST[c.status] ? c.status : 'aberto', venda: p, vendaData, vendaNome: (p && nomeVenda(p)) || c.venda_nome || '',
    ...prazoGarantia(vendaData, c.data_queixa, num(c.prazo) || PRAZO_GARANTIA) };
}
const garantiasAbertas = () => Dados.garantias().map(montarGarantia).filter((c) => ['aberto', 'analise'].includes(c.status));
// o que fica gravado na queixa quando ela é ligada a uma venda ('' = nenhuma)
function ligacaoVenda(uid) {
  const p = uid ? Dados.produto(uid) : null;
  return p ? { produto_uid: uid, vinculo: 'manual', venda_data: p.data_venda, venda_nome: nomeVenda(p), venda_comprador: (p.nome_comprador || '').trim(), prazo: PRAZO_GARANTIA }
    : { produto_uid: null, vinculo: 'nenhum', venda_data: null, venda_nome: null, venda_comprador: null };
}
