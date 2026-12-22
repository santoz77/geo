/* Service worker do painel GeoBusca: guarda só o "casco" do aplicativo.
   Nunca guarda respostas de /api, mapas externos nem rotas (dados mudam toda hora). */
var CACHE = 'geobusca-shell-online-v31';
var SHELL = [
  '/',
  '/index.html',
  '/estilo.css',
  '/manifest.webmanifest',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/leaflet.js',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-180.png'
];

// O token é passado na URL do registro: /sw.js?token=... . Assim o install
// consegue buscar o casco sem levar 403 e o PWA continua funcionando.
var TOKEN = '';
try { TOKEN = new URL(self.location.href).searchParams.get('token') || ''; } catch (e) { }

function comToken(caminho) {
  if (!TOKEN) return caminho;
  return caminho + (caminho.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(TOKEN);
}

function semQuery(caminho) {
  var u = new URL(caminho, self.location.origin);
  u.search = '';
  u.hash = '';
  return u.toString();
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(SHELL.map(function (caminho) {
        return fetch(comToken(caminho), { cache: 'no-store' }).then(function (resp) {
          if (!resp || !resp.ok) throw new Error('Falha ao cachear ' + caminho);
          // Guarda sem o token na chave: os pedidos normais do app não têm query.
          return cache.put(semQuery(caminho), resp.clone());
        });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// Notificações em segundo plano: o servidor guarda a mensagem e o push chega sem payload.
self.addEventListener('push', function (event) {
  event.waitUntil(
    self.registration.pushManager.getSubscription().then(function (sub) {
      var url = comToken('/api/push/mensagem');
      if (sub && sub.endpoint) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'endpoint=' + encodeURIComponent(sub.endpoint);
      return fetch(url, { cache: 'no-store' });
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (d) {
        var titulo = (d && d.titulo) || 'GeoBusca';
        var corpo = (d && d.corpo) || 'Houve uma atualização em um veículo monitorado.';
        var url = (d && d.url) || '/';
        var forte = !!(d && d.forte);
        return self.registration.showNotification(titulo, {
          body: corpo,
          icon: '/icon-192.png',
          badge: '/icon-192.png',
          tag: forte ? 'geobusca-ignicao' : 'geobusca-atualizacao',
          renotify: forte,
          requireInteraction: forte,
          vibrate: forte ? [400, 150, 400, 150, 700] : undefined,
          data: { url: url }
        });
      })
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/';
  if (url.charAt(0) === '/') url = comToken(url);
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
      for (var i = 0; i < lista.length; i++) {
        if (lista[i].url.indexOf(self.location.origin) === 0) {
          lista[i].navigate(url);
          return lista[i].focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0 || url.pathname === '/sw.js') return;

  // Navegação: sempre tenta a rede; só usa a cópia salva se estiver sem internet.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(function () {
      return caches.match(semQuery('/index.html'));
    }));
    return;
  }

  // Arquivos do aplicativo: cache primeiro, com atualização silenciosa em segundo plano.
  var chave = semQuery(req.url);
  event.respondWith(
    caches.match(chave).then(function (cached) {
      var atualizando = fetch(req).then(function (resp) {
        if (resp && resp.ok && resp.type === 'basic') {
          var copia = resp.clone();
          caches.open(CACHE).then(function (cache) { cache.put(chave, copia); });
        }
        return resp;
      }).catch(function () { return cached; });
      return cached || atualizando;
    })
  );
});
