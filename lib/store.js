'use strict';

/**
 * Persistencia JSON simples e atomica para o estado do painel.
 * Node e single-thread; escrevemos de forma sincrona com rename atomico
 * para nunca deixar um arquivo pela metade se o container reiniciar.
 */
const fs = require('fs');
const path = require('path');

const DIR = process.env.DADOS || path.join(__dirname, '..', 'data');
fs.mkdirSync(DIR, { recursive: true });
fs.mkdirSync(path.join(DIR, 'cache-sat'), { recursive: true });

const DEFAULTS = {
  'acesso-token.json': () => ({
    token: process.env.ACESSO_TOKEN || require('crypto').randomBytes(24).toString('hex'),
    ativo: process.env.ACESSO_ATIVO !== '0',
  }),
  'casos-compartilhados.json': () => [],
  'casos-removidos.json': () => [],
  'push-assinaturas.json': () => [],
  'push-mensagem.json': () => ({ mensagem: 'Veículo atualizado no GeoBusca' }),
  'push-estado.json': () => ({}),
  'localizacao-celular.json': () => ({}),
};

function arquivo(nome) {
  return path.join(DIR, nome);
}

function ler(nome, fallback) {
  const p = arquivo(nome);
  try {
    if (!fs.existsSync(p)) {
      let valor;
      if (fallback !== undefined) valor = fallback;
      else if (DEFAULTS[nome]) valor = DEFAULTS[nome]();
      else valor = null;
      if (valor !== null) salvar(nome, valor);
      return valor;
    }
    const texto = fs.readFileSync(p, 'utf8');
    if (!texto.trim()) throw new Error('vazio');
    return JSON.parse(texto.replace(/^\uFEFF/, ''));
  } catch (e) {
    console.error(`[store] falha ao ler ${nome}: ${e.message}`);
    if (fallback !== undefined) return fallback;
    if (DEFAULTS[nome]) {
      const valor = DEFAULTS[nome]();
      salvar(nome, valor);
      return valor;
    }
    return null;
  }
}

/** Config de acesso: reconstrói campos ausentes a partir das variáveis de ambiente. */
function acesso() {
  const cfg = ler('acesso-token.json') || {};
  const padrao = DEFAULTS['acesso-token.json']();
  const novo = {
    token: cfg.token || padrao.token,
    ativo: cfg.ativo === undefined ? padrao.ativo : !!cfg.ativo,
  };
  if (novo.token !== cfg.token || novo.ativo !== cfg.ativo) salvar('acesso-token.json', novo);
  return novo;
}

function salvar(nome, valor) {
  const p = arquivo(nome);
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(valor, null, 2), 'utf8');
    fs.renameSync(tmp, p);
    return true;
  } catch (e) {
    console.error(`[store] falha ao salvar ${nome}: ${e.message}`);
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    return false;
  }
}

module.exports = { DIR, arquivo, ler, salvar, acesso };
