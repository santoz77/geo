'use strict';

/**
 * Limpeza automática de dados antigos (12 horas).
 * Após 12h sem uma posição/atualização real, apaga histórico + caso inteiro
 * e grava tombstone para que a sincronização PC <-> celular não ressuscite o caso.
 * Também remove arquivos de cache da SAT com mais de 12h para não acumular no volume.
 */
const fs = require('fs');
const path = require('path');
const { DIR, ler, salvar } = require('./store');
const { pontoMs } = require('./sat');

const DOZE_HORAS_MS = 12 * 60 * 60 * 1000;
const TOMBSTONE_DIAS = 60;
const CACHE_DIR = path.join(DIR, 'cache-sat');

/** Última atividade REAL do veículo (não conta consultas periódicas sem novidade). */
function ultimaAtividade(c) {
  if (!c) return 0;
  let ms = 0;
  const campos = [
    'ultimaConsultaComNovidade', 'ultimaAtualizacaoLinkMs',
    'criadoEm', 'ultimaAtividadeEm',
  ];
  for (const k of campos) {
    const v = Number(c[k]) || 0;
    if (v > ms) ms = v;
  }
  for (const p of (Array.isArray(c.historico) ? c.historico : [])) {
    const v = Number(p && p.ts) || pontoMs(p) || 0;
    if (v > ms) ms = v;
  }
  return ms;
}

function executar(agora = Date.now()) {
  const limite = agora - DOZE_HORAS_MS;
  const casos = ler('casos-compartilhados.json', []) || [];
  const mantidos = [];
  const removidosAgora = [];

  for (const c of casos) {
    if (!c || !c.id) continue;
    const atividade = ultimaAtividade(c);
    // Sem data conhecida: não apaga (evita perder caso recém-importado em processamento).
    if (!atividade || atividade >= limite) mantidos.push(c);
    else removidosAgora.push(String(c.id));
  }

  const mapa = new Map();
  for (const r of (ler('casos-removidos.json', []) || [])) {
    if (r && r.id) mapa.set(String(r.id), Number(r.hora) || 0);
  }
  for (const id of removidosAgora) mapa.set(id, agora);

  // Mantém tombstones por 60 dias: tempo suficiente para any celular/PC sincronizar,
  // sem deixar a lista crescer para sempre.
  const corteTombstone = agora - TOMBSTONE_DIAS * 86400000;
  const tombstones = [];
  for (const [id, hora] of mapa) {
    if (hora >= corteTombstone) tombstones.push({ id, hora });
  }

  if (removidosAgora.length) {
    salvar('casos-compartilhados.json', mantidos);
    salvar('casos-removidos.json', tombstones);
    console.log(`[limpeza] 12h: removidos ${removidosAgora.length} caso(s): ${removidosAgora.join(', ')}`);
  }

  let cacheRemovidos = 0;
  try {
    for (const nome of fs.readdirSync(CACHE_DIR)) {
      if (!nome.endsWith('.json')) continue;
      const p = path.join(CACHE_DIR, nome);
      try {
        if (fs.statSync(p).mtimeMs < limite) {
          fs.unlinkSync(p);
          cacheRemovidos++;
        }
      } catch (_) {}
    }
    if (cacheRemovidos) console.log(`[limpeza] 12h: ${cacheRemovidos} arquivo(s) de cache SAT removidos`);
  } catch (e) {
    console.error('[limpeza] falha ao varrer cache-sat:', e.message);
  }

  return { casosRemovidos: removidosAgora, cacheRemovidos };
}

module.exports = { executar, ultimaAtividade, DOZE_HORAS_MS };
