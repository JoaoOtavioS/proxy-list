# Proxy List

- Zero dependências; `src/index.js` é o entry (manifest MAIN) e sobe o servidor HTTP na porta de `process.env.PORT` (fallback 80) e `process.env.HOST` (fallback 0.0.0.0).
- Fontes de proxy ficam em `data/proxies.txt` (uma URL por linha; linhas com `#` são ignoradas).
- Cache: gzip gerado de forma assíncrona (`zlib.gzip` via promisify), guardado junto com o buffer texto puro. Respostas usam stale-while-revalidate: cache vencido (30 min) é servido na hora e atualizado em background; um timer de 30 min mantém o cache quente sem depender de requisição.
- `Accept-Encoding` é respeitado (gzip só quando o cliente aceita; `Vary: Accept-Encoding`). `/health` devolve contagem, idade do cache, duração da última atualização, uptime e RSS.
- Duas fontes retornavam HTTP 404 de forma consistente (caliphdev/Proxy-List e officialputuid/KangProxy) e foram removidas de data/proxies.txt; restam 10 fontes.
