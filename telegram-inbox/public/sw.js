// 只做安装壳，不做缓存：ailis 数据实时性优先，静态资源靠 ?v= 版本号刷新
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
