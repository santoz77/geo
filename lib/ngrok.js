'use strict';

/**
 * Gerencia o agente ngrok dentro do container.
 * O dominio e fixo da conta do usuario; quando este agente conecta,
 * o agente do PC e desconectado automaticamente (plano free: 1 agente).
 */
const { spawn } = require('child_process');
const http = require('http');

const AUTHTOKEN = process.env.NGROK_AUTHTOKEN || '';
const DOMINIO = process.env.NGROK_DOMAIN || 'staff-expend-delivery.ngrok-free.dev';
const PORTA = Number(process.env.PORT || 8765);

let filho = null;
let ultimoErro = '';
let iniciadoEm = 0;
let reinicios = 0;
let reinicioTimer = null;
let parando = false;

function status() {
  return {
    dominio: DOMINIO,
    online: !!(filho && !filho.killed && filho.exitCode === null),
    ultimoErro,
    iniciadoEm,
    reinicios,
  };
}

function consultarApiLocal() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: 4040, path: '/api/tunnels', timeout: 1500 },
      (res) => {
        let corpo = '';
        res.on('data', (c) => { corpo += c; });
        res.on('end', () => {
          try {
            const j = JSON.parse(corpo);
            const t = (j.tunnels || []).find((x) => x.public_url && x.public_url.includes(DOMINIO));
            resolve({ ok: !!t, url: t ? t.public_url : '', total: (j.tunnels || []).length });
          } catch (_) { resolve({ ok: false, url: '', total: 0 }); }
        });
      }
    );
    req.on('error', () => resolve({ ok: false, url: '', total: 0 }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, url: '', total: 0 }); });
  });
}

function iniciar() {
  if (!AUTHTOKEN) {
    ultimoErro = 'NGROK_AUTHTOKEN nao configurado';
    console.error('[ngrok] ' + ultimoErro);
    return;
  }
  parando = false;
  if (filho && filho.exitCode === null) return;

  const args = [
    'http', String(PORTA),
    '--domain', DOMINIO,
    '--authtoken', AUTHTOKEN,
    '--log', 'stdout',
    '--log-format', 'json',
  ];
  filho = spawn('ngrok', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  iniciadoEm = Date.now();
  reinicios += 1;
  ultimoErro = '';

  filho.stdout.on('data', (buf) => {
    for (const linha of String(buf).split(/\r?\n/)) {
      if (!linha.trim()) continue;
      try {
        const j = JSON.parse(linha);
        if (j.lvl === 'err' || j.level === 'error') ultimoErro = String(j.msg || j.message || '').slice(0, 300);
        if (/started tunnel|url=/i.test(j.msg || '')) console.log('[ngrok] ' + (j.msg || '').slice(0, 200));
      } catch (_) {
        console.log('[ngrok] ' + linha.slice(0, 200));
      }
    }
  });
  filho.stderr.on('data', (buf) => {
    ultimoErro = String(buf).slice(0, 300);
    console.error('[ngrok] ' + ultimoErro);
  });
  filho.on('exit', (code, signal) => {
    filho = null;
    if (parando) return;
    ultimoErro = ultimoErro || `processo encerrado (code=${code}, signal=${signal})`;
    console.error('[ngrok] ' + ultimoErro + '; reiniciando em 5s');
    clearTimeout(reinicioTimer);
    reinicioTimer = setTimeout(iniciar, 5000);
  });
}

function parar() {
  parando = true;
  clearTimeout(reinicioTimer);
  if (filho && filho.exitCode === null) {
    try { filho.kill('SIGTERM'); } catch (_) {}
  }
}

module.exports = { iniciar, parar, status, consultarApiLocal };
