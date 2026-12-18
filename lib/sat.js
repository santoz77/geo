'use strict';

/** Proxy da SAT: consulta direta, cache curto e fallback em disco. */
const fs = require('fs');
const path = require('path');
const { DIR } = require('./store');

const API = 'https://api-georec.satservicos.com.br';
const HEADERS = {
  'x-api-key': process.env.SAT_API_KEY || '9jpQD0WVTd2ZbQHGRsHSkaAEZPNReiwp43fTMjAv',
  'App-Authorization': process.env.SAT_APP_AUTHORIZATION || '0f5c11d935d78d0ec7b6e85c8d79108d16f3fa39',
  'Content-Type': 'application/json',
};
const CACHE_DIR = path.join(DIR, 'cache-sat');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const cachePos = new Map();   // chave -> { texto, hora }
const cacheHist = new Map();
const MAX_CACHE_MEM = 200;

const stats = {
  consultas: 0, erros: 0, retries: 0, latenciaMs: 0,
  ultimaConsulta: 0, ultimoErro: '',
};

function arquivoCache(tipo, chave) {
  return path.join(CACHE_DIR, `${tipo}-${chave.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
}

function salvarDisco(tipo, chave, texto) {
  try { fs.writeFileSync(arquivoCache(tipo, chave), texto, 'utf8'); } catch (e) {
    console.error('[sat] cache disco:', e.message);
  }
}
function lerDisco(tipo, chave) {
  try {
    const p = arquivoCache(tipo, chave);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  } catch (_) {}
  return null;
}

function obterCache(mapa, tipo, chave, segundos) {
  const item = mapa.get(chave);
  if (item && Date.now() - item.hora < segundos * 1000) return item.texto;
  return null;
}
function definirCache(mapa, tipo, chave, texto) {
  mapa.set(chave, { texto, hora: Date.now() });
  if (mapa.size > MAX_CACHE_MEM) {
    const maisAntigo = mapa.keys().next().value;
    if (maisAntigo !== undefined) mapa.delete(maisAntigo);
  }
  salvarDisco(tipo, chave, texto);
}
function cacheAntigo(mapa, tipo, chave) {
  const item = mapa.get(chave);
  if (item) return { texto: item.texto, idadeSeg: Math.floor((Date.now() - item.hora) / 1000) };
  const p = arquivoCache(tipo, chave);
  try {
    if (fs.existsSync(p)) {
      const texto = fs.readFileSync(p, 'utf8');
      const idade = Math.floor((Date.now() - fs.statSync(p).mtimeMs) / 1000);
      return { texto, idadeSeg: Math.max(0, idade) };
    }
  } catch (_) {}
  return null;
}

async function invoke(uri, method = 'GET', body = '', timeout = 12000) {
  const inicio = Date.now();
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(uri, {
        method, headers: HEADERS, body: body || undefined, signal: controller.signal,
      });
      stats.latenciaMs = Date.now() - inicio;
      stats.ultimaConsulta = Date.now();
      stats.consultas++;
      const texto = await res.text();
      if (!res.ok) {
        const err = new Error(`SAT HTTP ${res.status}`);
        err.status = res.status;
        err.body = texto.slice(0, 400);
        stats.erros++;
        stats.ultimoErro = err.message;
        throw err; // 4xx/5xx: repetir nao ajuda
      }
      return texto;
    } catch (e) {
      if (e.status) throw e;
      stats.erros++;
      stats.ultimoErro = e.message;
      if (tentativa < 2) {
        stats.retries++;
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function posicao(hash, code, forcar = false) {
  const chave = `${hash.toLowerCase()}|${code.toUpperCase()}`;
  if (!forcar) {
    const hit = obterCache(cachePos, 'posicoes', chave, 60);
    if (hit) return { texto: hit, emCache: false };
  }
  const corpo = JSON.stringify({ accessCode: code.toUpperCase(), addressLog: '' });
  try {
    const texto = await invoke(`${API}/web-apps/actuations/${hash}`, 'PUT', corpo, 12000);
    definirCache(cachePos, 'posicoes', chave, texto);
    return { texto, emCache: false };
  } catch (e) {
    if (e.status === 404) throw e; // link/codigo expirado: nao usar cache
    const antigo = cacheAntigo(cachePos, 'posicoes', chave);
    if (antigo) return { texto: antigo.texto, emCache: true, idadeSeg: antigo.idadeSeg };
    throw e;
  }
}

async function historico(imei, forcar = false) {
  if (!forcar) {
    const hit = obterCache(cacheHist, 'historico', imei, 60);
    if (hit) return { texto: hit, emCache: false };
  }
  const corpo = JSON.stringify({
    page: 1, pageSize: 1000, field: 'createdDate', sort: 1,
    filters: { serialNumbers: [String(imei)] },
  });
  try {
    const texto = await invoke(`${API}/web-apps/actuations/eventlastposition`, 'POST', corpo, 15000);
    definirCache(cacheHist, 'historico', imei, texto);
    return { texto, emCache: false };
  } catch (e) {
    const antigo = cacheAntigo(cacheHist, 'historico', imei);
    if (antigo) return { texto: antigo.texto, emCache: true, idadeSeg: antigo.idadeSeg };
    throw e;
  }
}

function pontoMs(p) {
  if (!p) return 0;
  if (p.ts) return Number(p.ts) || 0;
  const s = String(p.eventDate || '');
  if (!s) return 0;
  try {
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return Date.parse(s + 'Z') || 0; // SAT sem offset = UTC
    return Date.parse(s) || 0;
  } catch (_) { return 0; }
}

function extrairPosicao(j) {
  let p = null;
  if (j && j.gps) p = j;
  else if (j && j.lastPosition) p = j.lastPosition;
  else if (j && j.occurrence && j.occurrence.trackableObject && j.occurrence.trackableObject.lastPosition)
    p = j.occurrence.trackableObject.lastPosition;
  else if (j && j.trackableObject && j.trackableObject.lastPosition) p = j.trackableObject.lastPosition;
  if (!p || !p.gps) return null;
  const lat = Number(p.gps.latitude), lng = Number(p.gps.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  const et = Number(p.eventType) || 0;
  const motivo = String((p.tracker && p.tracker.reason) || '').toUpperCase();
  let ig = '';
  if (et === 1 || motivo.includes('IGNITION_ON')) ig = 'on';
  else if (et === 2 || motivo.includes('IGNITION_OFF')) ig = 'off';
  else if (p.flags !== null && p.flags !== undefined) ig = (Number(p.flags) % 2 === 1) ? 'on' : 'off';
  const a = p.address || {};
  const partes = [a.street,
    (a.numberRange && a.numberRange !== '0-0' ? a.numberRange : ''),
    a.district, a.city, a.state].filter(Boolean);
  const endereco = partes.join(' - ') || String(p.geoLocation || '');
  return { lat, lng, ignicao: ig, endereco, eventDate: String(p.eventDate || '') };
}

async function posicaoSimples(hash, code) {
  const texto = await invoke(`${API}/web-apps/actuations/${hash}`, 'PUT',
    JSON.stringify({ accessCode: code.toUpperCase(), addressLog: '' }), 12000);
  return extrairPosicao(JSON.parse(texto));
}

async function historicoSimples(imei) {
  if (!/^\d{10,15}$/.test(String(imei))) return null;
  const corpo = JSON.stringify({
    page: 1, pageSize: 10, field: 'createdDate', sort: 1,
    filters: { serialNumbers: [String(imei)] },
  });
  const texto = await invoke(`${API}/web-apps/actuations/eventlastposition`, 'POST', corpo, 12000);
  const j = JSON.parse(texto);
  let maisNovo = null, maior = 0;
  for (const item of (j.data || [])) {
    const ms = pontoMs(item.eventDate ? item : { eventDate: item.receivingDate });
    if (ms > maior) { maior = ms; maisNovo = item; }
  }
  return maisNovo ? extrairPosicao(maisNovo) : null;
}

module.exports = {
  stats, posicao, historico, pontoMs, extrairPosicao,
  posicaoSimples, historicoSimples,
  arquivosCache: () => fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.json')).length,
};
