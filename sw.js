/* sw.js — kill-switch.
 *
 * DooDoo IT Blog no longer uses a service worker (PWA removed). Browsers that
 * installed the old worker keep checking this URL; because this file differs,
 * they install it, and on activate it deletes every Cache Storage entry the old
 * worker made, unregisters itself, and reloads open tabs so they come straight
 * from the network. It has no fetch handler, so it never intercepts requests.
 *
 * Keep this file published (CI checks for it). Removing it would make the update
 * check 404, and browsers would keep the old worker and its stale caches.
 */
self.addEventListener('install', function () {
    self.skipWaiting();
});

self.addEventListener('activate', function (event) {
    event.waitUntil((async function () {
        var keys = await caches.keys();
        await Promise.all(keys.map(function (key) { return caches.delete(key); }));
        await self.registration.unregister();
        var windows = await self.clients.matchAll({ type: 'window' });
        windows.forEach(function (client) { client.navigate(client.url); });
    })());
});
