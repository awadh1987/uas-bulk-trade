const CACHE_NAME = "uas-pwa-cache-v9";
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/offline.html",
  "/favicon-32x32.png",
  "/favicon-16x16.png",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/uas-logo.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/icons/icon.svg",
];

// 1x1 transparent PNG fallback so favicon requests never fail with 5xx
const TRANSPARENT_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

function inlineTransparentPngFallback() {
  const binary = atob(TRANSPARENT_PNG_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "no-store",
    },
  });
}

function isFaviconAssetPath(pathname) {
  return /^\/(?:favicon(?:-\d+x\d+)?\.(?:png|ico)|apple-touch-icon(?:-\d+x\d+)?\.png|icons\/.+)$/i.test(
    pathname
  );
}

function offlineJsonFallback(status = 503) {
  return new Response(
    JSON.stringify({
      ok: false,
      offline: true,
      error: "الخادم غير متاح حالياً / Network unavailable",
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );
}

function offlineHtmlFallback() {
  return new Response(
    '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>UAS</title></head><body style="font-family:sans-serif;padding:2rem;text-align:center"><h2>تعذر الاتصال بالخادم حالياً</h2><p>يرجى التحقق من اتصال الإنترنت ثم إعادة المحاولة.</p></body></html>',
    {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    }
  );
}

function offlineAssetFallback() {
  return new Response("", {
    status: 504,
    statusText: "Gateway Timeout",
  });
}

async function safeCachePut(request, response) {
  if (!(response instanceof Response) || !response.ok) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch {
    // Ignore quota or transient cache errors
  }
}

async function safeCacheMatch(requestOrUrl) {
  try {
    const matched = await caches.match(requestOrUrl);
    return matched instanceof Response ? matched : null;
  } catch {
    return null;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return undefined;
          })
        )
      )
      .catch(() => undefined)
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!request || request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (url.origin !== self.location.origin) return;

  // Network-first for API bootstrap so fresh DB state is always preferred when online
  if (url.pathname.startsWith("/api/bootstrap")) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response instanceof Response) {
            if (response.ok) {
              void safeCachePut(request, response);
            }
            return response;
          }
        } catch {
          // Fallback to cached response or deterministic offline JSON Response
        }
        return (await safeCacheMatch(request)) || offlineJsonFallback(503);
      })()
    );
    return;
  }

  // Never intercept other /api routes or direct binary /downloads/ routes
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/downloads/")) return;

  // Navigation requests: network-first, fallback to cached page -> "/" -> "/offline.html" -> offline HTML Response
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response instanceof Response) {
            if (response.ok) {
              void safeCachePut(request, response);
            }
            return response;
          }
        } catch {
          // Fallback chain below
        }
        return (
          (await safeCacheMatch(request)) ||
          (await safeCacheMatch("/")) ||
          (await safeCacheMatch("/offline.html")) ||
          offlineHtmlFallback()
        );
      })()
    );
    return;
  }

  // Network-first for _next/static bundles so deployed UI fixes load immediately
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response instanceof Response) {
            if (response.ok) {
              void safeCachePut(request, response);
            }
            return response;
          }
        } catch {
          // Fallback below
        }
        return (await safeCacheMatch(request)) || offlineAssetFallback();
      })()
    );
    return;
  }

  // Other static assets (icons, manifest): stale-while-revalidate, never surfacing 5xx on favicons/icons
  event.respondWith(
    (async () => {
      const cached = await safeCacheMatch(request);
      const isFavicon = isFaviconAssetPath(url.pathname);
      const networkPromise = (async () => {
        try {
          const response = await fetch(request);
          if (response instanceof Response) {
            if (response.ok) {
              void safeCachePut(request, response);
              return response;
            }
            if (response.status === 304 || response.status < 500) {
              return response;
            }
          }
        } catch {
          // Ignore network failure and resolve from cache/fallback
        }
        if (cached) return cached;
        if (isFavicon) {
          return (
            (await safeCacheMatch("/favicon-32x32.png")) ||
            (await safeCacheMatch("/icons/icon-192.png")) ||
            (await safeCacheMatch("/uas-logo.png")) ||
            inlineTransparentPngFallback()
          );
        }
        return offlineAssetFallback();
      })();

      if (cached instanceof Response) {
        void networkPromise;
        return cached;
      }
      return networkPromise;
    })()
  );
});
