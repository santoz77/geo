'use strict';

/** Web Push/VAPID: chaves, inscrições, mensagem buscada pelo endpoint e monitor em segundo plano. */
const webpush = require('web-push');
const { ler, salvar } = require('./store');
const sat = require('./sat');

const ARQ_VAPID = 'push-vapid.json';
const ARQ_ASSINATURAS = 'push-assinaturas.json';
const ARQ_ESTADO = 'push-estado.json';
const ARQ_MENSAGEM = 'push-mensagem.json';

let chaves = null;
function obterChaves() {
  if (chaves && chaves.publicKey && chaves.privateKey) return chaves;
  const atual = ler(ARQ_VAPID, null);
  if (atual && atual.publicKey && atual.privateKey) {
    chaves = atual;
  } else {
    chaves = webpush.generateVAPIDKeys();
    salvar(ARQ_VAPID, chaves);
  }
  webpush.setVapidDetails('mailto:geobusca@local', chaves.publicKey, chaves.privateKey);
  return chaves;
}

function chavePublica() { return obterChaves().publicKey; }

function enviar(endpoint) {
  return webpush.sendNotification({ endpoint }, null, {
    TTL: 120, urgency: 'high',
  }).then(() => true).catch((e) => {
    const st = e && (e.statusCode || (e.response && e.response.statusCode));
    console.error('[push] falha', st || (e && e.message));
    return { erro: true, status: st || 0 };
  });
}

function salvarMensagem(mensagem, endpoints) {
  const atual = ler(ARQ_MENSAGEM, {}) || {};
  const porEndpoint = Object.assign({}, atual.porEndpoint || {});
  for (const ep of endpoints) porEndpoint[ep] = mensagem;
  salvar(ARQ_MENSAGEM, { padrao: mensagem, porEndpoint });
}

function mensagemPara(endpoint) {
  const atual = ler(ARQ_MENSAGEM, {}) || {};
  if (endpoint && atual.porEndpoint && atual.porEndpoint[endpoint]) return atual.porEndpoint[endpoint];
  if (atual.padrao) return atual.padrao;
  return { titulo: 'GeoBusca', corpo: 'Atualização de veículo monitorado.', url: '/', hora: '' };
}

function registrar(cliente, subscription, veiculos) {
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(String(cliente || '')) ||
      !subscription || !subscription.endpoint || !String(subscription.endpoint).startsWith('https://')) return false;
  const lista = (ler(ARQ_ASSINATURAS, []) || [])
    .filter((a) => !a.subscription || a.subscription.endpoint !== subscription.endpoint);
  const validos = (veiculos || []).filter((v) => v && v.hash && v.code &&
    /^[a-fA-F0-9]{32}$/.test(String(v.hash)) && /^[A-Za-z0-9]{4}$/.test(String(v.code)))
    .map((v) => ({ hash: v.hash, code: v.code, placa: String(v.placa || ''), imei: String(v.imei || '') }));
  lista.push({
    cliente: String(cliente),
    veiculos: validos,
    subscription: { endpoint: String(subscription.endpoint), keys: subscription.keys },
    hora: new Date().toISOString(),
  });
  return salvar(ARQ_ASSINATURAS, lista);
}

function cancelar(cliente) {
  const lista = (ler(ARQ_ASSINATURAS, []) || []).filter((a) => a.cliente !== cliente);
  return salvar(ARQ_ASSINATURAS, lista);
}

function notificar(chave, pos, placa, mudouIgnicao, assinaturas, linkExpirado) {
  const titulo = linkExpirado ? 'Link SAT expirado'
    : mudouIgnicao ? (pos.ignicao === 'on' ? 'Veículo LIGADO' : 'Veículo DESLIGADO')
    : 'Veículo atualizou posição';
  let corpo = 'Placa ' + (placa || '—') + '. ';
  if (linkExpirado) corpo += 'Usando o último evento oficial da SAT. ';
  if (pos.endereco) corpo += pos.endereco + ' — ';
  corpo += new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const forte = !linkExpirado && mudouIgnicao && pos.ignicao === 'on';
  const mensagem = { titulo, corpo, url: '/', hora: new Date().toISOString(), forte };
  const alvos = [];
  for (const a of (assinaturas || [])) {
    const interessa = (a.veiculos || []).some((v) =>
      `${String(v.hash).toLowerCase()}|${String(v.code).toUpperCase()}` === chave);
    if (interessa && a.subscription && a.subscription.endpoint) alvos.push(a.subscription.endpoint);
  }
  salvarMensagem(mensagem, alvos);
  return Promise.all(alvos.map((ep) => enviar(ep)));
}

const ultimaVerificacao = new Map();
let ocupado = false;

async function verificar() {
  if (ocupado) return;
  ocupado = true;
  try {
    const ass = ler(ARQ_ASSINATURAS, []) || [];
    if (!ass.length) return;
    const veiculos = new Map();
    for (const a of ass) for (const v of (a.veiculos || [])) {
      if (!v || !v.hash || !v.code) continue;
      if (!/^[a-fA-F0-9]{32}$/.test(String(v.hash)) || !/^[A-Za-z0-9]{4}$/.test(String(v.code))) continue;
      const ch = `${String(v.hash).toLowerCase()}|${String(v.code).toUpperCase()}`;
      if (!veiculos.has(ch)) veiculos.set(ch, v);
    }
    if (!veiculos.size) return;

    const estado = new Map();
    for (const e of (ler(ARQ_ESTADO, []) || [])) if (e && e.chave) estado.set(String(e.chave), e);

    for (const [ch, v] of veiculos) {
      const antigoCheck = ultimaVerificacao.get(ch) || 0;
      if (Date.now() - antigoCheck < 55000) continue;
      ultimaVerificacao.set(ch, Date.now());
      try {
        let p;
        let expirado = false;
        try {
          p = await sat.posicaoSimples(v.hash, v.code);
        } catch (e) {
          const st = e && e.status;
          if (st === 404 && v.imei) {
            expirado = true;
            p = await sat.historicoSimples(v.imei);
          } else throw e;
        }
        if (!p) continue;
        const ant = estado.get(ch);
        if (!ant) {
          estado.set(ch, { chave: ch, lat: p.lat, lng: p.lng, ignicao: p.ignicao,
            eventDate: p.eventDate, hora: new Date().toISOString(), avisoExpirado: expirado });
          continue;
        }
        const mudouIgn = !!(p.ignicao && ant.ignicao && p.ignicao !== ant.ignicao);
        const mudouPos = (Math.abs(p.lat - Number(ant.lat)) + Math.abs(p.lng - Number(ant.lng))) > 0.00005;
        const mudouEvento = !!(p.eventDate && ant.eventDate && p.eventDate !== ant.eventDate);
        if (expirado) {
          const deveAvisar = !ant.avisoExpirado || ant.eventDate !== p.eventDate;
          if (deveAvisar) await notificar(ch, p, v.placa, false, ass, true);
        } else if (mudouIgn || (mudouPos && mudouEvento) || mudouPos) {
          await notificar(ch, p, v.placa, mudouIgn, ass, false);
        }
        estado.set(ch, { chave: ch, lat: p.lat, lng: p.lng, ignicao: p.ignicao,
          eventDate: p.eventDate, avisoExpirado: expirado, hora: new Date().toISOString() });
      } catch (e) {
        console.error('[push] monitor', ch, e && e.message);
      }
    }
    salvar(ARQ_ESTADO, Array.from(estado.values()));
  } finally {
    ocupado = false;
  }
}

function iniciarMonitor() {
  setInterval(() => { verificar().catch((e) => console.error('[push] loop', e.message)); }, 10000);
}

module.exports = {
  chavePublica, enviar, registrar, cancelar, notificar, mensagemPara,
  salvarMensagem, verificar, iniciarMonitor,
};
