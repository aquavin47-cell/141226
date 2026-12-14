// Endpoint RPC dari env — SATU sumber untuk stream logsSubscribe
// (index.js), eksekusi (live.js Executor), dan claim rent manual.
// Bug 2026-12-13: stream hanya membaca HELIUS_API_KEY, jadi
// SOLANA_RPC_URL Helius yang diisi user di .env tidak dipakai stream
// dan log tetap "endpoint publik" walau eksekusi sudah memakainya.
//
// Urutan prioritas (yang pertama = utama, sisanya failover):
//   1. SOLANA_RPC_URL          (URL Helius lengkap dari dashboard)
//   2. SOLANA_RPC_URLS         (daftar koma/spasi, nama lama .env user)
//   3. HELIUS_API_KEY          (dibangun jadi URL mainnet Helius)
//   4. RPC publik Solana + PublicNode (failover terakhir)
// SOLANA_WS_URL / SOLANA_WSS_URL opsional: override WS untuk endpoint
// pertama bila provider memisahkan host WS dari HTTP.
// URL boleh https:// atau wss://; pasangan HTTP/WS diturunkan dari
// skema (https<->wss, http<->ws) dengan host/path/query yang sama —
// bentuk URL Helius dashboard memang begitu untuk kedua skema.

export const PUBLIC_RPC_HTTP = 'https://api.mainnet-beta.solana.com';
export const PUBLIC_RPC_WS = 'wss://api.mainnet-beta.solana.com';
export const PUBLICNODE_HTTP = 'https://solana-rpc.publicnode.com';
export const PUBLICNODE_WS = 'wss://solana-rpc.publicnode.com';

const clean = v => String(v ?? '').trim().replace(/^["']|["']$/g, '').trim();

// Normalisasi satu URL RPC: terima https/http/wss/ws, kembalikan
// { http, ws } atau null bila tidak valid/kosong. Query (api-key)
// dipertahankan persis untuk pemakaian nyata — redaksi hanya untuk log.
export function normalizeRpcUrl(raw) {
  const s = clean(raw);
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!['https:', 'http:', 'wss:', 'ws:'].includes(u.protocol) || !u.hostname) return null;
  // Pertahankan string asli untuk skema yang sudah benar (URL user
  // tidak diubah-ubah, mis. tanpa trailing slash tambahan).
  const http = new URL(u); http.protocol = (u.protocol === 'wss:' || u.protocol === 'https:') ? 'https:' : 'http:';
  const ws = new URL(u); ws.protocol = (u.protocol === 'wss:' || u.protocol === 'https:') ? 'wss:' : 'ws:';
  return { http: ['https:', 'http:'].includes(u.protocol) ? s : http.toString(),
    ws: ['wss:', 'ws:'].includes(u.protocol) ? s : ws.toString(), host: u.hostname };
}

// Nama pendek endpoint untuk log/state (tanpa query/key).
export function endpointName(rawOrHost) {
  const host = String(rawOrHost || '').toLowerCase();
  if (host.includes('helius')) return 'helius';
  if (host.includes('api.mainnet-beta.solana.com')) return 'solana-public';
  if (host.includes('publicnode')) return 'publicnode';
  return host || 'rpc';
}

// URL aman untuk log: skema+host+path, userinfo dibuang, nilai query
// yang mirip kredensial (api-key/key/token/...) diganti ***.
// Path panjang yang mirip key (provider menaruh key di path) juga
// dipotong: segmen >24 karakter alfanumerik/-/_ dianggap rahasia.
export function redactRpcUrl(raw) {
  const s = clean(raw);
  if (!s) return '(kosong)';
  let u;
  try { u = new URL(s); } catch { return '(url tidak valid)'; }
  u.username = ''; u.password = '';
  for (const k of [...u.searchParams.keys()])
    if (/key|token|secret|auth|password/i.test(k)) u.searchParams.set(k, '***');
  u.pathname = u.pathname.split('/')
    .map(seg => (seg.length > 24 && /^[A-Za-z0-9_-]+$/.test(seg)) ? '***' : seg)
    .join('/');
  return u.toString();
}

// Daftar URL HTTP eksekusi dari env (prioritas di atas), dedupe,
// selalu diakhiri RPC publik sebagai failover terakhir.
export function rpcUrlsFromEnv(env = process.env, explicit = null) {
  const list = String(env.SOLANA_RPC_URLS || '').split(/[,;\s]+/).filter(Boolean);
  const key = clean(env.HELIUS_API_KEY);
  const candidates = [explicit, env.SOLANA_RPC_URL, ...list,
    key ? `https://mainnet.helius-rpc.com/?api-key=${key}` : null,
    PUBLIC_RPC_HTTP];
  const out = [], seen = new Set();
  for (const c of candidates) {
    const n = normalizeRpcUrl(c);
    if (!n) continue;
    const canon = new URL(n.http).toString(); // dedupe varian trailing slash
    if (!seen.has(canon)) { seen.add(canon); out.push(n.http); }
  }
  return out;
}

// Endpoint stream logsSubscribe: pasangan { name, ws, http, label }
// dari env yang sama dengan eksekusi, lalu publik + PublicNode.
// label = "helius (https://mainnet.helius-rpc.com/?api-key=***)"
// aman dilog. SOLANA_WS_URL mengoverride WS endpoint pertama saja.
export function streamEndpointsFromEnv(env = process.env) {
  const publicHttp = normalizeRpcUrl(PUBLIC_RPC_HTTP).http;
  const httpUrls = rpcUrlsFromEnv(env).filter(u => u !== publicHttp);
  const endpoints = httpUrls.map(http => {
    const n = normalizeRpcUrl(http);
    return { name: endpointName(n.host), ws: n.ws, http: n.http, label: `${endpointName(n.host)} (${redactRpcUrl(n.http)})` };
  });
  const wsOverride = normalizeRpcUrl(env.SOLANA_WS_URL || env.SOLANA_WSS_URL);
  if (wsOverride && endpoints.length) {
    endpoints[0] = { ...endpoints[0], ws: wsOverride.ws,
      label: `${endpoints[0].name} (http ${redactRpcUrl(endpoints[0].http)}, ws ${redactRpcUrl(wsOverride.ws)})` };
  }
  endpoints.push(
    { name: 'solana-public', ws: PUBLIC_RPC_WS, http: PUBLIC_RPC_HTTP, label: `solana-public (${PUBLIC_RPC_HTTP})` },
    { name: 'publicnode', ws: PUBLICNODE_WS, http: PUBLICNODE_HTTP, label: `publicnode (${PUBLICNODE_HTTP})` },
  );
  // Dedupe per WS (mis. SOLANA_RPC_URL = publik) — urutan dipertahankan.
  const seen = new Set();
  return endpoints.filter(e => !seen.has(e.ws) && seen.add(e.ws));
}

// Parser .env bersama: terima "export KEY=", spasi di sekitar "=",
// tanda kutip, CRLF, dan nama berisi angka. Nilai TIDAK dilog di sini.
export function parseDotEnv(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = clean(m[2]);
  }
  return out;
}
