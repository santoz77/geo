'use strict';

/**
 * GeoBusca Online — servidor Node.js para Railway.
 * Contrato HTTP idêntico ao servidor.ps1 v31; sem depender do PC.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const { ler, salvar, acesso, DIR } = require('./lib/store');
const auth = require('./lib/auth');
const sat = require('./lib/sat');
const sync = require('./lib/sync');
const limpeza = require('./lib/limpeza');
const push = require('./lib/push');
const ngrok = require('./lib/ngrok');

const app = express();
const PORTA = Number(process.env.PORT || 8765);
const INICIO = Date.now();
const PUBLICO = path.join(__dirname, 'public');

const estatisticas = {
  requisicoes: 0, ativas: 0, fila: 0,
  sincronizacoes: 0, ultimaSincronizacao: 0,
  tunel: 'nao-verificado', tunelEm: 0,
};

function logAcesso(texto) {
  const linha = `[${new Date().toLocaleString('pt-BR', { hour12: false })}] ${String(texto).replace(/(token=)[^&\s]+/gi, '$1***')}`;
  console.log(linha);
}

app.disable('x-powered-by');
app.set('trust proxy', true);

app.use((req, res, next) => {
  estatisticas.requisicoes++;
  estatisticas.ativas++;
  res.on('finish', () => {
    estatisticas.ativas = Math.max(0, estatisticas.ativas - 1);
    logAcesso(`${req.method} ${req.originalUrl} -> ${res.statusCode}`);
  });
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') return erro(res, 400, 'JSON invalido.');
  if (err && err.type === 'entity.too.large') return erro(res, 413, 'Requisicao grande demais.');
  return next(err);
});
app.use(auth);

function erro(res, status, msg) { res.status(status).json({ erro: msg }); }
function cacheTexto(res, texto, idadeSeg) {
  let obj;
  try { obj = JSON.parse(texto); } catch (_) { return res.type('json').send(texto); }
  if (obj && !Array.isArray(obj)) {
    obj._cache = true;
    obj._cacheIdadeSeg = idadeSeg || 0;
  }
  res.json(obj);
}

// ---- Saúde ----
let checandoTunel = false;
async function estadoTunel() {
  if (Date.now() - estatisticas.tunelEm < 30000) return estatisticas.tunel;
  if (checandoTunel) return estatisticas.tunel;
  checandoTunel = true;
  try {
    const s = ngrok.status();
    const detalhe = await ngrok.consultarApiLocal();
    estatisticas.tunel = (s.online || detalhe.ok) ? 'online' : 'indisponivel';
  } catch (_) {
    estatisticas.tunel = 'indisponivel';
  } finally {
    estatisticas.tunelEm = Date.now();
    checandoTunel = false;
  }
  return estatisticas.tunel;
}

app.get('/api/saude', async (req, res) => {
  const s = sat.stats;
  res.json({
    servidor: 'online',
    uptimeSegundos: Math.floor((Date.now() - INICIO) / 1000),
    requisicoes: estatisticas.requisicoes,
    requisicoesAtivas: estatisticas.ativas,
    filaRequisicoes: estatisticas.fila,
    sat: {
      consultas: s.consultas, erros: s.erros, retries: s.retries,
      latenciaMs: s.latenciaMs, ultimaConsulta: s.ultimaConsulta,
      ultimoErro: String(s.ultimoErro || ''),
    },
    sincronizacao: { total: estatisticas.sincronizacoes, ultima: estatisticas.ultimaSincronizacao },
    tunel: await estadoTunel(),
    cachePosicaoSeg: 60,
    cacheArquivos: sat.arquivosCache(),
    limpezaAutomaticaHoras: 12,
    versao: 'online-v2',
  });
});

app.get('/api/acesso', (req, res) => {
  const cfg = acesso();
  res.json({ ativo: !!(cfg && cfg.ativo) });
});

// ---- Casos / sincronização ----
app.get('/api/casos', (req, res) => {
  limpeza.executar();
  estatisticas.sincronizacoes++;
  estatisticas.ultimaSincronizacao = Date.now();
  const casos = (ler('casos-compartilhados.json', []) || []).map(sync.garantirCampos);
  res.json({ casos, removidos: sync.listaRemovidos(sync.lerRemovidos()) });
});
app.post('/api/casos', (req, res) => {
  const d = req.body || {};
  const casos = Array.isArray(d.casos) ? d.casos.slice(0, 50) : [];
  const removidos = Array.isArray(d.removidos) ? d.removidos.map(String) : [];
  const readd = Array.isArray(d.readd) ? d.readd.map(String) : [];
  const unidos = sync.mesclar(casos, removidos, readd);
  if (!unidos) return erro(res, 503, 'Sincronização em andamento.');
  limpeza.executar();
  estatisticas.sincronizacoes++;
  estatisticas.ultimaSincronizacao = Date.now();
  const atuais = (ler('casos-compartilhados.json', []) || []).map(sync.garantirCampos);
  res.json({ ok: true, casos: atuais, removidos: sync.listaRemovidos(sync.lerRemovidos()) });
});

// ---- SAT ----
app.all('/api/posicao', async (req, res) => {
  const hash = String(req.query.hash || '');
  const code = String(req.query.code || '');
  if (!/^[a-fA-F0-9]{32}$/.test(hash) || !/^[A-Za-z0-9]{4}$/.test(code))
    return erro(res, 400, 'Hash ou código de acesso inválido.');
  try {
    const r = await sat.posicao(hash, code, req.query.forcar === '1');
    if (r.emCache) return cacheTexto(res, r.texto, r.idadeSeg);
    res.type('json').send(r.texto);
  } catch (e) {
    if (e.status === 404) return erro(res, 502, 'Link ou código de acesso da SAT expirou (404).');
    erro(res, 502, String(e && e.message || e));
  }
});

app.all('/api/historico', async (req, res) => {
  const imei = String(req.query.imei || '').trim();
  if (!/^[0-9]{5,20}$/.test(imei)) return erro(res, 400, 'IMEI inválido.');
  try {
    const r = await sat.historico(imei, req.query.forcar === '1');
    if (r.emCache) return cacheTexto(res, r.texto, r.idadeSeg);
    res.type('json').send(r.texto);
  } catch (e) {
    erro(res, 502, String(e && e.message || e));
  }
});

// ---- Link público ----
app.all('/api/link', (req, res) => {
  const arquivo = path.join(__dirname, 'link-celular.txt');
  let url = '';
  let fixo = false;
  try {
    const txt = fs.readFileSync(arquivo, 'utf8');
    const m = txt.match(/^\s*Link:\s*(https?:[^\s'"]+)/im) || txt.match(/https?:[^\s'"]+/);
    if (m) url = m[1].replace(/[\/.]+$/, '');
    fixo = /LINK FIXO/i.test(txt);
  } catch (_) {}
  const cfg = acesso();
  if (url && cfg.ativo && cfg.token) {
    if (!/[/?]$/.test(url)) url += '/';
    url += (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(String(cfg.token));
  }
  res.json({ link: url, fixo });
});

// ---- Localização do celular ----
app.post('/api/celular', (req, res) => {
  const d = req.body || {};
  if (d.lat === null || d.lat === undefined || d.lng === null || d.lng === undefined)
    return erro(res, 400, 'Coordenadas invalidas.');
  const lat = Number(d.lat), lng = Number(d.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    return erro(res, 400, 'Coordenadas invalidas.');
  salvar('localizacao-celular.json', {
    lat, lng, precisao: Number(d.precisao) || 0,
    hora: String(d.hora || ''), recebidoEm: new Date().toISOString(),
  });
  res.json({ ok: true });
});
app.get('/api/celular', (req, res) => {
  const atual = ler('localizacao-celular.json', null);
  res.json(atual || { ok: false });
});

// ---- Push ----
app.get('/api/push/chave', (req, res) => res.json({ publicKey: push.chavePublica() }));
app.get('/api/push/mensagem', (req, res) => {
  res.json(push.mensagemPara(req.query.endpoint ? String(req.query.endpoint) : ''));
});
app.post('/api/push/registrar', (req, res) => {
  const d = req.body || {};
  if (!push.registrar(d.cliente, d.subscription, d.veiculos))
    return erro(res, 400, 'Inscrição de notificação inválida.');
  res.json({ ok: true, veiculos: (d.veiculos || []).length });
});
app.post('/api/push/cancelar', (req, res) => {
  push.cancelar(String((req.body || {}).cliente || ''));
  res.json({ ok: true });
});
app.post('/api/push/testar', async (req, res) => {
  const d = req.body || {};
  const cliente = String(d.cliente || '');
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(cliente)) return erro(res, 400, 'Dispositivo inválido.');
  const ass = (ler('push-assinaturas.json', []) || []).filter((a) =>
    a.cliente === cliente && a.subscription && a.subscription.endpoint &&
    (!d.endpoint || a.subscription.endpoint === d.endpoint));
  if (!ass.length) return erro(res, 404,
    'Nenhuma inscrição de notificação ativa neste dispositivo. Ative os alertas com o app fechado primeiro.');
  const mensagem = {
    titulo: 'GeoBusca — teste',
    corpo: 'Notificação de teste recebida. Os alertas estão funcionando com o aplicativo fechado.',
    url: '/', hora: new Date().toISOString(),
  };
  push.salvarMensagem(mensagem, ass.map((a) => a.subscription.endpoint));
  let enviados = 0;
  for (const a of ass) {
    const r = await push.enviar(a.subscription.endpoint);
    if (r === true) enviados++;
    else if (r && (r.status === 404 || r.status === 410)) push.cancelar(cliente);
  }
  res.json({ ok: true, inscricoes: ass.length, enviados });
});

// ---- Estáticos (allowlist: nunca expor segredos do servidor) ----
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
const PERMITIDOS = new Set([
  'index.html', 'estilo.css', 'sw.js', 'manifest.webmanifest',
  'icon-180.png', 'icon-192.png', 'icon-512.png',
  'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js',
]);
app.get('*', (req, res) => {
  let rel = decodeURIComponent(req.path).replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  if (!PERMITIDOS.has(rel)) return erro(res, 404, 'Arquivo não encontrado');
  const arquivo = path.join(PUBLICO, rel);
  if (!arquivo.startsWith(PUBLICO + path.sep)) return erro(res, 403, 'Acesso negado');
  const ext = path.extname(arquivo).toLowerCase();
  res.type(MIME[ext] || 'application/octet-stream');
  if (rel === 'sw.js') res.setHeader('Service-Worker-Allowed', '/');
  if (['/sw.js', '/manifest.webmanifest', '/index.html'].includes('/' + rel)) res.setHeader('Cache-Control', 'no-cache');
  else res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(arquivo);
});

// Rota API desconhecida: JSON 404 (evita cair no estatico/HTML).
app.all('/api/*', (req, res) => erro(res, 404, 'Endpoint nao encontrado.'));

app.use((err, req, res, next) => {
  logAcesso('ERRO ' + (err && err.message));
  if (!res.headersSent) erro(res, 502, String(err && err.message || err));
});

const servidor = app.listen(PORTA, '0.0.0.0', () => {
  console.log(`GeoBusca Online ouvindo em 0.0.0.0:${PORTA} (dados em ${DIR})`);
  limpeza.executar();
  setInterval(() => limpeza.executar(), 5 * 60 * 1000).unref();
  ngrok.iniciar();
  push.iniciarMonitor();
});

function encerrar(sinal) {
  console.log(`[server] encerrando (${sinal})`);
  try { ngrok.parar(); } catch (_) {}
  servidor.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000).unref();
}
process.on('SIGTERM', () => encerrar('SIGTERM'));
process.on('SIGINT', () => encerrar('SIGINT'));
process.on('unhandledRejection', (e) => console.error('[server] unhandledRejection', e && (e.stack || e.message || e)));
process.on('uncaughtException', (e) => {
  console.error('[server] uncaughtException', e && (e.stack || e.message || e));
});
