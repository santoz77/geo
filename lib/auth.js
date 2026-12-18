'use strict';

const { acesso } = require('./store');

function marcador(v) {
  if (!v) return 'sem';
  return require('crypto').createHash('sha256').update(String(v)).digest('hex').slice(0, 8);
}

const INVALidoHTML = '<!doctype html><html lang="pt-br"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Link inválido - GeoBusca</title></head>' +
  '<body style="font:16px system-ui,sans-serif;background:#05080f;color:#e8f0fb;display:grid;place-items:center;min-height:100vh;margin:0">' +
  '<div style="max-width:420px;padding:24px;background:#0c1524;border:1px solid #1d3557;border-radius:14px">' +
  '<h1 style="color:#60a5fa;font-size:20px">Link inválido ou expirado</h1>' +
  '<p>Peça o link atualizado de quem administra o monitoramento.</p></div></body></html>';

module.exports = function auth(req, res, next) {
  const cfg = acesso();
  if (!cfg.ativo || !cfg.token) return next(); // token desligado: semana senha

  const naUrl = req.query.token;
  let noCookie = null;
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)geobusca_token=([^;]+)/);
  if (m) { try { noCookie = decodeURIComponent(m[1]); } catch (_) { noCookie = m[1]; } }
  const fornecido = naUrl || noCookie;
  if (String(fornecido || '') === String(cfg.token)) {
    if (req.query.token) {
      res.setHeader('Set-Cookie', `geobusca_token=${cfg.token}; Path=/; Max-Age=2592000; SameSite=Lax`);
    }
    return next();
  }

  const ua = String(req.headers['user-agent'] || '');
  const dispositivo = /iPhone|iPad|Android/i.test(ua) ? 'celular' : 'desktop';
  console.error(`[auth] 403 ${req.path} ${dispositivo} url=${marcador(naUrl)} cookie=${marcador(noCookie)} esperado=${marcador(cfg.token)} ativo=${cfg.ativo}`);
  const ehPagina = req.path === '/' || /\.(html?|js|css|png|svg|ico|webmanifest)$/.test(req.path);
  res.status(403);
  if (ehPagina) {
    res.type('html').send(INVALidoHTML);
  } else {
    res.json({ erro: 'Link inválido ou expirado.' });
  }
};
