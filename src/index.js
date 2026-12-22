const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { gzip } = require("node:zlib");
const { promisify } = require("node:util");

const gzipAsync = promisify(gzip);

const PORT = Number(process.env.PORT) || 80;
const HOST = process.env.HOST || "0.0.0.0";
const CACHE_DURATION_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const REFRESH_INTERVAL_MS = CACHE_DURATION_MS;

const sourceUrls = readFileSync("./data/proxies.txt", "utf-8")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));

let cachedGzip = null;
let cachedPlain = null;
let lastFetchTime = 0;
let lastProxyCount = 0;
let lastRawCount = 0;
let lastUpdateDurationMs = 0;
let isFetching = false;

const fetchSource = async (url) => {
  const startedAt = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) {
      console.warn(`[Proxy] ${url} -> HTTP ${res.status} (${Date.now() - startedAt}ms)`);
      return [];
    }
    const body = await res.text();
    const proxies = [];
    for (const line of body.split(/\r?\n/)) {
      const proxy = line.trim();
      if (proxy && !proxy.startsWith("#")) proxies.push(proxy);
    }
    console.log(`[Proxy] ${url} -> ${proxies.length} proxies (${Date.now() - startedAt}ms)`);
    return proxies;
  } catch (error) {
    const reason =
      error.name === "TimeoutError" ? `timeout (${FETCH_TIMEOUT_MS}ms)` : error.message;
    console.error(`[Proxy] ${url} -> ${reason}`);
    return [];
  }
};

const getAllProxies = async () => {
  const results = await Promise.all(sourceUrls.map(fetchSource));
  const unique = new Set();
  let raw = 0;
  for (const list of results) {
    raw += list.length;
    for (const proxy of list) unique.add(proxy);
  }
  return { proxies: Array.from(unique), raw };
};

const updateCache = async () => {
  if (isFetching) return;
  isFetching = true;
  const startedAt = Date.now();

  try {
    const { proxies, raw } = await getAllProxies();
    if (proxies.length === 0) {
      console.error(
        `[Proxy] no proxies fetched from ${sourceUrls.length} sources, keeping previous cache`
      );
      return;
    }

    const plain = Buffer.from(proxies.join("\n"));
    const compressed = await gzipAsync(plain, { level: 6 });

    cachedPlain = plain;
    cachedGzip = compressed;
    lastProxyCount = proxies.length;
    lastRawCount = raw;
    lastFetchTime = Date.now();
    lastUpdateDurationMs = lastFetchTime - startedAt;

    const ratio = ((compressed.length / plain.length) * 100).toFixed(1);
    console.log(
      `[Proxy] cache updated: ${proxies.length} unique (${raw} raw) from ${sourceUrls.length} sources in ${lastUpdateDurationMs}ms | ${(plain.length / 1048576).toFixed(2)} MB -> ${(compressed.length / 1024).toFixed(0)} KB gzip (${ratio}%)`
    );
  } catch (error) {
    console.error(`[Proxy] unexpected error updating cache: ${error.message}`);
  } finally {
    isFetching = false;
  }
};

const server = createServer(async (req, res) => {
  const { url, method } = req;

  if (url === "/health") {
    const payload = JSON.stringify({
      status: "ok",
      proxiesCached: !!cachedGzip,
      proxies: lastProxyCount,
      sources: sourceUrls.length,
      lastUpdate: lastFetchTime ? new Date(lastFetchTime).toISOString() : null,
      cacheAgeSeconds: lastFetchTime
        ? Math.floor((Date.now() - lastFetchTime) / 1000)
        : null,
      lastUpdateDurationMs,
      uptimeSeconds: Math.floor(process.uptime()),
      memoryMB: Math.round(process.memoryUsage().rss / 1048576),
    });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(payload);
    return;
  }

  if (url !== "/" || (method !== "GET" && method !== "HEAD")) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  // First request before the initial load finishes: wait for it once.
  if (!cachedGzip) {
    await updateCache();
  }

  if (!cachedGzip) {
    res.writeHead(503, {
      "Content-Type": "text/plain; charset=utf-8",
      "Retry-After": "5",
    });
    res.end("Service Unavailable: proxies are being updated.");
    return;
  }

  // Stale-while-revalidate: serve the current cache and refresh in background.
  if (Date.now() - lastFetchTime >= CACHE_DURATION_MS) {
    updateCache();
  }

  const acceptsGzip = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
  const body = acceptsGzip ? cachedGzip : cachedPlain;
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": `public, max-age=${Math.floor(CACHE_DURATION_MS / 1000)}`,
    Vary: "Accept-Encoding",
    "Content-Length": body.length,
  };
  if (acceptsGzip) headers["Content-Encoding"] = "gzip";

  res.writeHead(200, headers);
  res.end(method === "HEAD" ? undefined : body);
});

server.on("clientError", (error, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

server.listen(PORT, HOST, () => {
  console.log(`[Proxy] server listening on http://${HOST}:${PORT} (${sourceUrls.length} sources)`);
  updateCache();
});

const refreshTimer = setInterval(() => {
  updateCache();
}, REFRESH_INTERVAL_MS);
refreshTimer.unref();
