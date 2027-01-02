// Uygulama dosyalarını önbelleğe alır: internet yokken de açılır.
// Önce ağ (her zaman en yeni sürüm), ağ yoksa ya da yavaşsa önbellek.

const CACHE = 'kelime-v72';
const ASSETS = [
  './', 'index.html', 'app.css', 'ds.css',
  'vendor/fonts/inter-latin-wght-normal.woff2', 'vendor/fonts/inter-latin-ext-wght-normal.woff2',
  'vendor/fonts/fraunces-latin-wght-normal.woff2', 'vendor/fonts/fraunces-latin-ext-wght-normal.woff2', 'manifest.webmanifest',
  'js/app.js', 'js/icons.js', 'js/store.js', 'js/sync.js', 'js/srs.js', 'js/config.js', 'js/fsp.js', 'js/fsp-xray.js', 'js/kurs.js', 'js/fsp-train.js', 'js/fsp-learn.js', 'js/speaking.js', 'speaking.css', 'js/german.js', 'german.css', 'js/admin.js', 'admin.css', 'js/listening.js', 'js/mock.js', 'js/mock-core.js', 'mock.css', 'fsp-train.css', 'fsp-learn.css', 'fsp-exam.css',
  'vendor/supabase.js', 'vendor/capacitor.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.png',
  'content/task1-collocations.json', 'content/reading-sample.json', 'content/writing-criteria.json', 'content/essay-structures.json',
  'content/fsp-cases.json', 'content/fsp-guide.json', 'content/fsp-bayern.json', 'content/fsp-skript.json', 'content/fsp-brief.json', 'content/fsp-teil3.json', 'content/fsp-training.json', 'content/fsp-xray.json',
  'content/xray/weisheitszaehne-mesioangulaer.jpg', 'content/xray/vollbezahnt-unauffaellig.jpg', 'content/xray/karies-profunda-46.jpg', 'content/xray/parodontitis-generalisiert.jpg', 'content/xray/fraktur-11-21-offener-apex.jpg', 'content/xray/fraktur-11.jpg', 'content/xray/periimplantitis-36.jpg', 'content/xray/mronj-46-47.jpg', 'content/xray/dens-invaginatus-22.jpg', 'content/xray/apikale-parodontitis-36.jpg', 'content/xray/apikale-parodontitis-25.jpg', 'content/xray/parodontitis-zahnluecken.jpg',
  'content/german/a1.json', 'content/german/a2.json', 'content/german/b1.json', 'content/german/b2.json', 'content/german/c1.json', 'content/german/c2.json',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' → tarayıcının HTTP önbelleğini atla; yeni sürüme eski dosya girmesin
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(ASSETS.map((a) => new Request(a, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      // cache: 'no-cache' → her seferinde sunucuya "değişti mi?" diye sor (değişmediyse kısa 304 cevabı).
      // GitHub Pages dosyaları 10 dk önbellekte tutturuyor; bu olmadan güncellemeler gecikiyordu.
      const res = await Promise.race([
        // (sayfa açılış istekleri ayarla kopyalanamaz; adresle yeniden istenir)
        fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
      ]);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      return hit || (await cache.match('index.html')) || Response.error();
    }
  })());
});
