'use strict';

/** Sincronização PC <-> celular com tombstones e revisão atribuída pelo servidor. */
const { ler, salvar } = require('./store');
const { pontoMs } = require('./sat');

const ARQ_CASOS = 'casos-compartilhados.json';
const ARQ_REMOVIDOS = 'casos-removidos.json';
const FUTURO_TOL_MS = 2 * 60 * 1000;
let ocupado = false;

function msPosicao(p) {
  if (!p) return 0;
  return Number(p.linkMs) || pontoMs({ eventDate: p.eventDate || p.receivingDate || p.armazenadoEm }) || Number(p.ts) || 0;
}
function chavePosicao(p) {
  // O mesmo evento vindo do link e do historico oficial pode ter "+00:00" ou nao
  // no eventDate; deduplica pelo instante real + coordenadas.
  return `${msPosicao(p)}|${Number(p && p.lat).toFixed(5)}|${Number(p && p.lng).toFixed(5)}`;
}
function lerRemovidos() {
  const mapa = new Map();
  for (const r of (ler(ARQ_REMOVIDOS, []) || [])) {
    if (r && r.id) mapa.set(String(r.id), Number(r.hora) || 0);
  }
  return mapa;
}
function listaRemovidos(mapa) {
  return Array.from(mapa, ([id, hora]) => ({ id: String(id), hora: Number(hora) || 0 }));
}
function garantirCampos(c) {
  if (!c) return c;
  let mod = Number(c.modificadoEm) || 0;
  if (!mod || mod <= 0) {
    let base = Number(c.ultimaConsulta) || 0;
    const nova = Number(c.ultimaConsultaComNovidade) || 0;
    if (nova > base) base = nova;
    if (!base || base <= 0) base = Date.now();
    c.modificadoEm = base;
  }
  if (c.historicoLimpoEm === null || c.historicoLimpoEm === undefined) c.historicoLimpoEm = 0;
  if ((Number(c.revisao) || 0) <= 0) c.revisao = 0;
  return c;
}

// Datas mais de 2 min no futuro (relogio adiantado ou dado de teste) nao podem
// entrar no servidor: elas ficam no topo do historico e travam as posicoes reais.
function dataEventoMs(p) {
  if (!p) return 0;
  return pontoMs({ eventDate: p.eventDate || p.linkAtualizadoEm || p.receivingDate || p.armazenadoEm });
}
function pontoValido(p, agora) {
  if (!p) return false;
  const limite = agora + FUTURO_TOL_MS;
  if (Number(p.ts) > limite || Number(p.linkMs) > limite || dataEventoMs(p) > limite) return false;
  // Descarta pontos injetados em testes (sem IMEI/fix do rastreador ou na rota fictícia).
  if (!p.imei && p.gpsFix !== 'sim') return false;
  const lat = Number(p.lat), lng = Number(p.lng);
  if (/Rua Dez/i.test(String(p.endereco || '')) &&
      Math.abs(lat + 5.1249) < 0.002 && Math.abs(lng + 42.8285) < 0.002) return false;
  return true;
}
function limparCaso(c, agora) {
  if (!c) return c;
  const limite = agora + FUTURO_TOL_MS;
  const vistos = new Set();
  c.historico = (c.historico || []).filter((p) => {
    if (!pontoValido(p, agora)) return false;
    const k = chavePosicao(p);
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  }).sort((a, b) => msPosicao(a) - msPosicao(b));
  ['ultimaConsulta', 'ultimaConsultaComNovidade', 'ultimaAtualizacaoLinkMs', 'modificadoEm', 'ultimaAtividadeEm']
    .forEach((k) => { if (Number(c[k]) > limite) c[k] = agora; });
  return c;
}

function mesclar(recebidos, removidos, readicionados) {
  if (ocupado) return null;
  ocupado = true;
  try {
    const agora = Date.now();
    const atuais = ler(ARQ_CASOS, []) || [];
    const mapa = new Map();
    for (const c of atuais) if (c && c.id) { garantirCampos(c); limparCaso(c, agora); mapa.set(String(c.id), c); }

    const excluidos = lerRemovidos();
    for (const id of (removidos || [])) {
      if (!id) continue;
      const chave = String(id);
      excluidos.set(chave, agora);
      mapa.delete(chave);
    }
    for (const id of (readicionados || [])) {
      if (id) excluidos.delete(String(id));
    }

    for (const r of (recebidos || [])) {
      if (!r || !r.id) continue;
      const id = String(r.id);
      garantirCampos(r);
      limparCaso(r, agora);
      if (excluidos.has(id)) continue; // tombstone vence cópia antiga
      let novo = r;
      let novoMod = Number(r.modificadoEm) || Number(r.ultimaConsulta) || Date.now();

      if (mapa.has(id)) {
        const antigo = mapa.get(id);
        const antigoMod = Number(antigo.modificadoEm) || Number(antigo.ultimaConsulta) || 0;
        const novoRev = Number(r.revisao) || 0;
        const antigoRev = Number(antigo.revisao) || 0;
        const limpoEm = Math.max(Number(antigo.historicoLimpoEm) || 0, Number(r.historicoLimpoEm) || 0);
        const novoVence = (novoRev > 0 && antigoRev > 0 && novoRev !== antigoRev)
          ? novoRev > antigoRev
          : novoMod >= antigoMod;
        novo = novoVence ? r : antigo;
        novo.revisao = Math.max(novoRev, antigoRev) + 1;
        novo.modificadoEm = Math.max(novoMod, antigoMod);
        novo.historicoLimpoEm = limpoEm;

        const vistos = new Set();
        const hist = [];
        for (const p of (antigo.historico || [])) {
          if (limpoEm > 0 && pontoMs(p) < limpoEm) continue;
          const k = chavePosicao(p);
          if (!vistos.has(k)) { vistos.add(k); hist.push(p); }
        }
        for (const p of (r.historico || [])) {
          if (limpoEm > 0 && pontoMs(p) < limpoEm) continue;
          const k = chavePosicao(p);
          if (!vistos.has(k)) { vistos.add(k); hist.push(p); }
        }
        // Ordenacao pelo instante real do evento (nunca pelo ts da consulta),
        // para que o ultimo ponto do historico seja sempre a posicao mais nova.
        hist.sort((a, b) => msPosicao(a) - msPosicao(b));
        novo.historico = hist.length > 400 ? hist.slice(-400) : hist;
        if ((Number(antigo.ultimaConsulta) || 0) > (Number(novo.ultimaConsulta) || 0))
          novo.ultimaConsulta = antigo.ultimaConsulta;
        if ((Number(antigo.ultimaAtualizacaoLinkMs) || 0) > (Number(novo.ultimaAtualizacaoLinkMs) || 0))
          novo.ultimaAtualizacaoLinkMs = antigo.ultimaAtualizacaoLinkMs;
      } else {
        novo.revisao = Math.max(1, (Number(r.revisao) || 0) + 1);
        novo.modificadoEm = novoMod;
        novo.historicoLimpoEm = Number(r.historicoLimpoEm) || 0;
      }
      mapa.set(id, novo);
    }

    let resultado = Array.from(mapa.values());
    if (resultado.length > 50) resultado = resultado.slice(0, 50);
    const listaRem = listaRemovidos(excluidos);
    salvar(ARQ_REMOVIDOS, listaRem);
    salvar(ARQ_CASOS, resultado);
    return { casos: resultado, removidos: listaRem };
  } finally {
    ocupado = false;
  }
}

module.exports = { mesclar, garantirCampos, lerRemovidos, listaRemovidos };
