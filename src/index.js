// choomr shadow — bot shadow/paper ala choomr.
// PAPER DIPAKSA di kode: tidak ada jalur live, tidak membaca
// private key, tidak mengirim transaksi. Flip .env apa pun tidak
// menghidupkan eksekusi sungguhan karena kodenya memang tidak ada.
//
// Play (dari analisis wallet choomr, 7.946 trade expectancy
// +2,61%/trade — hasil wallet dia, BUKAN janji replikasi ini):
// token lama MC $6K-$35K (p10-p90 entry choomr asli), ledakan aktivitas 60 detik (>=10 trade,
// buyer unik >=4, buy share >=0,6, net buy >=1 SOL, momentum
// <=+15%), konfirmasi 1 buy lanjutan <=3 detik, exit mekanis
// 61 detik (30/90 pembanding shadow), biaya model 3%.
// Sizing dua tingkat: 0,1 SOL, dobel 0,2 hanya MC <$15K +
// momentum belum ekstrem (conviction terukur; inti seleksi per
// token dia tidak tertiru).
//
// Stream: logsSubscribe pump.fun + PumpSwap, commitment confirmed
// (anti duplikat processed), decode event dari log tanpa
// getTransaction per trade. Endpoint utama RPC publik gratis;
// Helius (bila key ada di .env) hanya failover — stream PumpSwap
// membakar ±65rb kredit Helius/jam, jangan jadikan utama.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePumpEvents, parseCreateEvent } from './burst-event.js';
import { parsePumpSwapEvents, parseCreatePoolEvent, PoolMintCache, WSOL_MINT } from './pumpswap.js';
import { streamEndpointsFromEnv, parseDotEnv } from './rpc-endpoints.js';
import { BurstDetector } from './detector.js';
import { PaperEngine } from './paper.js';
import { startMiniAppServer } from './miniapp.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
Object.assign(process.env, parseDotEnv(
  fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : ''));
const DEMO = process.argv.includes('--demo');
const SMOKE = process.argv.includes('--smoke');
const dataDir = path.join(ROOT, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const PUMP_FUN = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const PUMP_SWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';

let lastAppendErrorAt = 0;
const append = (file, obj) => {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const full = path.join(dataDir, file);
    try { if (fs.statSync(full).size > 50 * 1024 * 1024) fs.renameSync(full, `${full}.1`); } catch {}
    fs.appendFileSync(full, JSON.stringify(obj) + '\n');
  } catch (e) {
    if (Date.now() - lastAppendErrorAt > 60000) {
      lastAppendErrorAt = Date.now();
      console.log(`[choomr] append log gagal (${file}): ${e.message}`);
    }
  }
};

// State persisten atomik (tulis tmp + rename): saldo paper, posisi,
// agregat exit, harga SOL terakhir yang diketahui.
const stateFile = path.join(dataDir, 'state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return null; }
}
const saved = DEMO || SMOKE ? null : loadState();
let solUsd = saved?.solUsd ?? null;
let solUsdAt = saved?.solUsdAt ?? null;
function saveState() {
  if (DEMO || SMOKE) return;
  try {
    const tmp = `${stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ paper: paper.serialize(), solUsd, solUsdAt }));
    fs.renameSync(tmp, stateFile);
  } catch (e) { console.log(`[choomr] simpan state gagal: ${e.message}`); }
}

const detector = new BurstDetector({
  windowSec: cfg.window_sec, minTrades: cfg.min_trades,
  minUniqueBuyers: cfg.min_unique_buyers, minBuyShare: cfg.min_buy_share,
  minNetBuySol: cfg.min_net_buy_sol, maxMomentumPct: cfg.max_momentum_pct,
  confirmationSec: cfg.confirmation_sec, cooldownSec: cfg.cooldown_sec,
  minMcUsd: cfg.min_mc_usd, maxMcUsd: cfg.max_mc_usd,
});
const paper = new PaperEngine({
  exitMainSec: cfg.exit_main_sec, exitsShadowSec: cfg.exits_shadow_sec,
  roundTripCostPct: cfg.round_trip_cost_pct, sizeBaseSol: cfg.size_base_sol,
  sizeDoubleSol: cfg.size_double_sol, sizeDoubleMaxMcUsd: cfg.size_double_max_mc_usd,
  sizeDoubleMaxMomentumPct: cfg.size_double_max_momentum_pct,
  startBalanceSol: cfg.paper_start_balance_sol,
  maxOpenPositions: cfg.max_open_positions,
  dailyLossLimitSol: cfg.daily_loss_limit_sol,
  dailyProfitTargetSol: cfg.daily_profit_target_sol,
}, saved?.paper ?? null);

const poolCache = new PoolMintCache(4000);
// Token/pool yang Create-nya teramati sesi ini = fresh launch /
// baru migrasi, bukan token lama ala choomr: dikecualikan 6 jam.
const freshSeen = new Map(); // key -> at
const FRESH_MS = cfg.fresh_exclude_sec * 1000;
const isFresh = (key, now) => {
  const at = freshSeen.get(key);
  return at != null && now - at < FRESH_MS;
};
const stats = { notifications: 0, wsBytes: 0, trades: 0, decodedPump: 0,
  decodedPumpSwap: 0, duplicates: 0, rejectedFresh: 0, outOfBand: 0,
  endpoint: null, startedAt: Date.now(), lastTradeAt: null };
const recentSignals = [];

async function pollSolPrice() {
  const urls = [
    'https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112',
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
  ];
  for (const url of urls) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json();
      const price = j?.So11111111111111111111111111111111111111112?.usdPrice ?? j?.solana?.usd;
      if (price > 0) {
        if (solUsd == null || Math.abs(price / solUsd - 1) > 0.02)
          console.log(`[choomr] harga SOL $${price.toFixed(2)} (band MC $${cfg.min_mc_usd}-$${cfg.max_mc_usd})`);
        solUsd = price; solUsdAt = Date.now();
        return;
      }
    } catch {}
  }
  console.log(`[choomr] harga SOL gagal diambil, pakai terakhir diketahui: ${solUsd ? '$' + solUsd.toFixed(2) : 'belum ada (sinyal ditahan)'}`);
}

const seenTrades = new Map();
function isDuplicate(trade) {
  if (!trade.signature) return false;
  const key = `${trade.signature}|${trade.eventIndex ?? ''}|${trade.key}|${trade.side}|${trade.owner}|${trade.sol}|${trade.tokens}`;
  if (seenTrades.has(key)) return true;
  seenTrades.set(key, Date.now());
  while (seenTrades.size > 20000) seenTrades.delete(seenTrades.keys().next().value);
  return false;
}

// Harga SOL basi tidak boleh menggerakkan band MC diam-diam:
// polling 5 menit, jadi umur >15 menit = gagal 3x berturut-turut,
// MC dianggap tidak diketahui dan sinyal ditahan detector.
const SOL_PRICE_MAX_AGE_MS = 15 * 60 * 1000;
const solPriceFresh = (now = Date.now()) =>
  solUsd != null && solUsdAt != null && now - solUsdAt <= SOL_PRICE_MAX_AGE_MS;

function processTrade(trade, now = Date.now()) {
  if (isDuplicate(trade)) { stats.duplicates++; return; }
  trade.mcUsd = (trade.mcSol != null && solPriceFresh(now)) ? trade.mcSol * solUsd : null;
  stats.trades++; stats.lastTradeAt = now;
  for (const ex of paper.onTrade(trade, now)) {
    append('choomr.jsonl', { event: 'exit', ...ex });
    if (ex.sec === cfg.exit_main_sec)
      console.log(`[choomr] exit ${ex.sec}s ${(ex.mint || ex.key).slice(0, 8)} net ${ex.netPct}% pnl ${ex.pnlSol} SOL${ex.stale ? ' (stale)' : ''}`);
  }
  for (const ex of paper.drainShadowClosed()) append('choomr.jsonl', ex);
  if (isFresh(trade.key, now)) { stats.rejectedFresh++; return; }
  // Semua trade masuk detector. Prefilter lama membuang trade jauh
  // di luar band sebelum detector, jadi jendela 60dtk tidak lengkap:
  // burst yang naik dari MC $2,9K ke $10K trade awalnya hilang,
  // trades60/buyer unik/net buy/momentum terhitung kurang dari
  // isi sebenarnya. Band tetap dicek detector di trigger+konfirmasi.
  if (trade.mcUsd == null || trade.mcUsd < cfg.min_mc_usd || trade.mcUsd > cfg.max_mc_usd)
    stats.outOfBand++;
  const sig = detector.add(trade, now);
  for (const rej of detector.drainRejectedMomentum()) {
    append('choomr.jsonl', { event: 'ditolak_momentum_cap', ...rej });
    paper.recordShadow(rej, 'ditolak_momentum_cap', now);
    console.log(`[choomr] ditolak momentum cap ${rej.venue} ${(rej.mint || rej.key).slice(0, 8)} MC $${Math.round(rej.mcUsd)} momentum ${rej.momentumPct}% > cap ${cfg.max_momentum_pct}% (shadow saja)`);
    saveState();
  }
  if (!sig) return;
  paper.recordShadow(sig, 'lolos_momentum_cap', now);
  const rec = { event: 'signal', ...sig };
  append('choomr.jsonl', rec);
  recentSignals.unshift(rec); recentSignals.length = Math.min(recentSignals.length, 20);
  const res = paper.openSignal(sig, now);
  if (res.opened) {
    append('choomr.jsonl', { event: 'order_open', id: res.opened.id, key: sig.key,
      mint: sig.mint, pool: sig.pool, venue: sig.venue, sizeSol: res.opened.sizeSol,
      entryPriceSol: sig.entryPriceSol, mcUsd: Math.round(sig.mcUsd),
      momentumPct: sig.momentumPct, at: now });
    console.log(`[choomr] sinyal ${sig.venue} ${(sig.mint || sig.key).slice(0, 8)} MC $${Math.round(sig.mcUsd)} burst ${sig.trades60} trade/${sig.uniqueBuyers} buyer/net ${sig.netBuySol} SOL -> paper ${res.opened.sizeSol} SOL`);
  } else {
    append('choomr.jsonl', { event: 'signal_rejected_risk', key: sig.key, reason: res.rejected, at: now });
    console.log(`[choomr] sinyal ditolak risk: ${res.rejected}`);
  }
  saveState();
}

// Reset data paper dari Mini App: state nol, log jsonl dikosongkan,
// proses dan stream tetap jalan (detector/universe tidak dibuang).
function resetData(now = Date.now()) {
  paper.reset(now);
  recentSignals.length = 0;
  stats.notifications = 0; stats.wsBytes = 0; stats.trades = 0;
  stats.decodedPump = 0; stats.decodedPumpSwap = 0;
  stats.duplicates = 0; stats.rejectedFresh = 0; stats.outOfBand = 0;
  stats.startedAt = now; stats.lastTradeAt = null;
  for (const f of ['choomr.jsonl', 'choomr.jsonl.1',
                   'choomr-report.jsonl', 'choomr-report.jsonl.1']) {
    try { fs.writeFileSync(path.join(dataDir, f), ''); } catch {}
  }
  append('choomr.jsonl', { event: 'reset_data', at: now });
  saveState();
  console.log('[choomr] data paper direset dari Mini App, mulai dari 0');
  return { ok: true, lastResetAt: paper.lastResetAt };
}

function stateJson() {
  const trunc = k => k ? `${String(k).slice(0, 4)}…${String(k).slice(-4)}` : '–';
  const now = Date.now();
  return {
    play: 'choomr-shadow', paper: true, mode: 'paper',
    startedAt: stats.startedAt, updatedAt: now,
    endpoint: stats.endpoint, notifications: stats.notifications,
    trades: stats.trades, solUsd, solUsdAt,
    solUsdAgeSec: solUsdAt ? Math.round((now - solUsdAt) / 1000) : null,
    solPriceStale: !solPriceFresh(now),
    rejectedFresh: stats.rejectedFresh, detector: detector.stats,
    momentumCapPct: cfg.max_momentum_pct,
    paper: paper.stats(),
    // mcUsd di sini MC SEKARANG (trade terakhir), bukan MC entry.
    // Versi lama menampilkan MC entry berlabel MC polos di dashboard.
    openPositions: paper.open.filter(p => !p.exits[cfg.exit_main_sec]).map(p => ({
      label: trunc(p.mint || p.key), venue: p.venue,
      mcUsd: p.lastMcUsd != null ? Math.round(p.lastMcUsd)
        : (p.mcUsd && p.entryPriceSol && p.lastPriceSol
          ? Math.round(p.mcUsd * p.lastPriceSol / p.entryPriceSol) : null),
      mcEntryUsd: p.mcUsd != null ? Math.round(p.mcUsd) : null,
      sizeSol: p.sizeSol, ageSec: Math.round((now - p.openedAt) / 1000),
      // Untuk detik berjalan di Mini App (umur + hitung mundur exit).
      openedAt: p.openedAt, exitTargetSec: cfg.exit_main_sec,
    })),
    // Termasuk posisi yang exit61-nya sudah tutup tapi masih
    // menunggu shadow 90dtk di array open — versi lama hanya
    // membaca closed, jadi daftar tertutup telat/hilang.
    closedTrades: [...paper.closed, ...paper.open]
      .filter(p => p.exits[cfg.exit_main_sec])
      .sort((a, b) => b.exits[cfg.exit_main_sec].at - a.exits[cfg.exit_main_sec].at)
      .slice(0, 10)
      .map(p => ({ label: trunc(p.mint || p.key), venue: p.venue,
        netPct: p.exits[cfg.exit_main_sec].netPct,
        pnlSol: p.exits[cfg.exit_main_sec].pnlSol,
        stale: p.exits[cfg.exit_main_sec].stale })),
    recentSignals: recentSignals.map(s => ({ venue: s.venue,
      label: trunc(s.mint || s.key), mcUsd: Math.round(s.mcUsd),
      trades60: s.trades60, uniqueBuyers: s.uniqueBuyers, at: s.at })),
    // Sub menu Orders: detail open/close. Posisi lama (sebelum
    // pencatatan buyShare/MC exit) tampil dengan field null/ turunan.
    orders: (() => {
      const main = cfg.exit_main_sec;
      const detail = p => {
        const ex = p.exits[main] || null;
        const shadow = {};
        for (const sec of cfg.exits_shadow_sec)
          if (sec !== main && p.exits[sec])
            shadow[sec] = { netPct: p.exits[sec].netPct, stale: p.exits[sec].stale };
        return {
          id: p.id, label: trunc(p.mint || p.key), mint: p.mint || null,
          venue: p.venue, sizeSol: p.sizeSol, openedAt: p.openedAt,
          ageSec: Math.round((now - p.openedAt) / 1000),
          mcEntryUsd: p.mcUsd != null ? Math.round(p.mcUsd) : null,
          mcNowUsd: p.lastMcUsd != null ? Math.round(p.lastMcUsd)
            : (p.mcUsd && p.entryPriceSol && p.lastPriceSol
              ? Math.round(p.mcUsd * p.lastPriceSol / p.entryPriceSol) : null),
          trigger: { trades60: p.trades60 ?? null,
            uniqueBuyers: p.uniqueBuyers ?? null,
            buyShare: p.buyShare ?? null,
            netBuySol: p.netBuySol ?? null,
            momentumPct: p.momentumPct ?? null,
            momentumSpanSec: p.momentumSpanSec ?? null },
          exitTargetSec: main,
          exit: ex ? { netPct: ex.netPct, grossPct: ex.grossPct,
            pnlSol: ex.pnlSol, holdSec: ex.holdSec, stale: ex.stale,
            mcExitUsd: ex.mcExitUsd ?? (p.mcUsd && p.entryPriceSol && ex.priceSol
              ? Math.round(p.mcUsd * ex.priceSol / p.entryPriceSol) : null),
            at: ex.at } : null,
          shadowExits: shadow,
        };
      };
      const all = [...paper.closed, ...paper.open];
      return {
        open: paper.open.filter(p => !p.exits[main]).map(detail),
        closed: all.filter(p => p.exits[main])
          .sort((a, b) => b.exits[main].at - a.exits[main].at)
          .slice(0, 100).map(detail),
      };
    })(),
  };
}

function report() {
  const out = { at: new Date().toISOString(), endpoint: stats.endpoint,
    notifications: stats.notifications, trades: stats.trades,
    decodedPump: stats.decodedPump, decodedPumpSwap: stats.decodedPumpSwap,
    duplicates: stats.duplicates, rejectedFresh: stats.rejectedFresh,
    outOfBand: stats.outOfBand, solUsd, detector: detector.stats,
    paper: paper.stats() };
  append('choomr-report.jsonl', out);
  console.log(`[choomr] report saldo paper ${out.paper.balanceSol} SOL, PnL hari ini ${out.paper.dailyPnlSol}, trade ${out.paper.tradesToday}, sinyal ${out.paper.signals}, exit${cfg.exit_main_sec}s ${JSON.stringify(out.paper.exits[`exit${cfg.exit_main_sec}s`])}`);
  return out;
}

// Endpoint: publik utama (gratis), Helius hanya failover.
const envEndpoints = streamEndpointsFromEnv(process.env);
const endpoints = [...envEndpoints.filter(e => e.name === 'solana-public'),
  ...envEndpoints.filter(e => e.name !== 'solana-public')];
let endpointIdx = 0, ws = null, reconnectMs = 1000, stopping = false;
function connect() {
  const ep = endpoints[endpointIdx % endpoints.length];
  stats.endpoint = ep.name;
  console.log(`[choomr] connect ${ep.label} logsSubscribe pump.fun+PumpSwap (commitment confirmed)`);
  const thisWs = new WebSocket(ep.ws);
  ws = thisWs;
  let id = 1, connNotifications = 0, lastNotificationAt = Date.now();
  thisWs.onopen = () => {
    reconnectMs = 1000;
    for (const prog of [PUMP_FUN, PUMP_SWAP])
      thisWs.send(JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'logsSubscribe',
        params: [{ mentions: [prog] }, { commitment: 'confirmed' }] }));
  };
  thisWs.onmessage = ev => {
    try {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      const value = msg?.params?.result?.value;
      if (!value || value.err) return;
      stats.notifications++; connNotifications++; ep.everNotified = true;
      lastNotificationAt = Date.now();
      stats.wsBytes += typeof ev.data === 'string' ? ev.data.length : (ev.data?.byteLength || 0);
      const logs = value.logs || [], now = Date.now();
      const created = parseCreateEvent(logs, value.signature);
      if (created && !freshSeen.has(created.mint)) freshSeen.set(created.mint, now);
      const createdPool = parseCreatePoolEvent(logs);
      if (createdPool) {
        poolCache.set(createdPool.pool, createdPool);
        if (!freshSeen.has(createdPool.pool)) freshSeen.set(createdPool.pool, now);
      }
      for (const e of parsePumpEvents(logs, value.signature)) {
        stats.decodedPump++;
        processTrade({ key: e.mint, mint: e.mint, pool: null, venue: 'bonding',
          owner: e.owner, side: e.side, sol: e.sol, tokens: e.tokens,
          priceSol: e.priceSol, mcSol: e.priceSol * 1e9,
          signature: e.signature, eventIndex: e.eventIndex }, now);
      }
      for (const e of parsePumpSwapEvents(logs, value.signature)) {
        stats.decodedPumpSwap++;
        const info = poolCache.get(e.pool);
        if (info && info.quoteMint !== WSOL_MINT) continue;
        const supply = e.baseSupplyRaw ? Number(e.baseSupplyRaw) / 1e6 : 1e9;
        processTrade({ key: e.pool, mint: info?.baseMint || null, pool: e.pool,
          venue: 'pumpswap', owner: e.owner, side: e.side, sol: e.sol,
          tokens: e.tokens, priceSol: e.priceSol,
          mcSol: e.priceSol ? e.priceSol * supply : null,
          signature: e.signature, eventIndex: e.eventIndex }, now);
      }
    } catch (err) {
      stats.messageErrors = (stats.messageErrors || 0) + 1;
      if (stats.messageErrors <= 5) console.log(`[choomr] pesan stream gagal: ${err.message}`);
    }
  };
  const watchdog = setInterval(() => {
    if (stopping || ws !== thisWs) { clearInterval(watchdog); return; }
    const silentMs = Date.now() - lastNotificationAt;
    if (thisWs.readyState === 1
        && ((connNotifications === 0 && silentMs > 20000) || silentMs > 60000)) {
      console.log(`[choomr] ${ep.name} diam ${Math.round(silentMs / 1000)}dtk, reconnect`);
      clearInterval(watchdog);
      try { thisWs.close(); } catch {}
    }
  }, 10000);
  watchdog.unref?.();
  thisWs.onerror = () => { try { thisWs.close(); } catch {} };
  thisWs.onclose = () => {
    if (stopping || ws !== thisWs) return;
    console.log(`[choomr] ws putus (${ep.name}), reconnect ${reconnectMs}ms`);
    if (!ep.everNotified && connNotifications === 0) endpointIdx++;
    setTimeout(connect, reconnectMs);
    reconnectMs = Math.min(reconnectMs * 2, 30000);
  };
}

if (DEMO) {
  solUsd = 100; solUsdAt = Date.now(); // MC 100 SOL = $10K, di dalam band
  const key = 'DemoMint1111111111111111111111111111111111';
  const t0 = Date.now();
  // Burst: 12 buy unik/60dtk net 6 SOL momentum 0%, lalu 1 buy konfirmasi.
  for (let i = 0; i < 12; i++)
    processTrade({ key, mint: key, venue: 'pumpswap', owner: `buyer${i}`,
      side: 'buy', sol: 0.5, tokens: 5e6, priceSol: 1e-7, mcSol: 100,
      signature: `demo${i}` }, t0 + i * 100);
  processTrade({ key, mint: key, venue: 'pumpswap', owner: 'buyerZ',
    side: 'buy', sol: 0.5, tokens: 5e6, priceSol: 1e-7, mcSol: 100,
    signature: 'demoZ' }, t0 + 2000);
  if (paper.signals !== 1 || paper.open.length !== 1) {
    console.error('DEMO FAIL sinyal', paper.signals, detector.stats); process.exit(1);
  }
  if (paper.open[0].sizeSol !== cfg.size_double_sol) {
    console.error('DEMO FAIL sizing dobel', paper.open[0].sizeSol); process.exit(1);
  }
  // Exit 61dtk harga +10% -> net +7% sesudah biaya 3%.
  processTrade({ key, mint: key, venue: 'pumpswap', owner: 'buyerY',
    side: 'buy', sol: 0.55, tokens: 5e6, priceSol: 1.1e-7, mcSol: 110,
    signature: 'demoY' }, t0 + 1000 + 61000);
  const ex = paper.open[0]?.exits[61] || paper.closed[0]?.exits[61];
  if (!ex || Math.abs(ex.netPct - 7) > 0.01) {
    console.error('DEMO FAIL exit61', ex); process.exit(1);
  }
  console.log('[choomr] DEMO PASS burst terkonfirmasi, sizing dobel 0,2 SOL, exit61 net +7% (gross +10% - biaya 3%), PAPER dipaksa');
  process.exit(0);
}

console.log(`[choomr] mulai: PAPER dipaksa (tanpa jalur live), token lama MC $${cfg.min_mc_usd}-$${cfg.max_mc_usd}, burst ${cfg.window_sec}dtk >=${cfg.min_trades} trade/buyer unik >=${cfg.min_unique_buyers}/buy share >=${cfg.min_buy_share}/net buy >=${cfg.min_net_buy_sol} SOL/momentum <=${cfg.max_momentum_pct}%, konfirmasi 1 buy <=${cfg.confirmation_sec}dtk, fresh/migrasi sesi ini dikecualikan ${cfg.fresh_exclude_sec / 3600} jam, exit ${cfg.exit_main_sec}dtk utama (${cfg.exits_shadow_sec.join('/')} shadow), biaya ${cfg.round_trip_cost_pct}%, size ${cfg.size_base_sol}/${cfg.size_double_sol} SOL, maks ${cfg.max_open_positions} posisi/tanpa batas trade harian/rugi ${cfg.daily_loss_limit_sol} SOL/target +${cfg.daily_profit_target_sol} SOL, endpoint ${endpoints[0].label}`);
pollSolPrice();
setInterval(pollSolPrice, cfg.sol_price_poll_sec * 1000);
setInterval(() => { // sweep exit + cleanup + simpan state
  try {
    for (const ex of paper.sweep()) append('choomr.jsonl', { event: 'exit', ...ex });
    for (const ex of paper.drainShadowClosed()) append('choomr.jsonl', ex);
    detector.cleanup();
    const now = Date.now();
    for (const [k, at] of freshSeen) if (now - at > FRESH_MS) freshSeen.delete(k);
    saveState();
  } catch (e) { console.log(`[choomr] sweep gagal: ${e.message}`); }
}, 5000);
setInterval(() => { try { report(); } catch (e) { console.log(`[choomr] report gagal: ${e.message}`); } },
  cfg.report_sec * 1000);
if (!SMOKE) startMiniAppServer({ port: cfg.miniapp_port, stateJson, resetData });
for (const sigName of ['SIGTERM', 'SIGINT']) {
  process.on(sigName, () => {
    stopping = true; saveState();
    try { ws?.close(); } catch {}
    process.exit(0);
  });
}
connect();
if (SMOKE) {
  const sec = Number(process.env.SMOKE_SEC || 20);
  setTimeout(() => {
    stopping = true; try { ws?.close(); } catch {}
    report();
    console.log(`[choomr] SMOKE ${sec}dtk notifikasi=${stats.notifications} trade=${stats.trades} pump=${stats.decodedPump} pumpswap=${stats.decodedPumpSwap} sinyal=${paper.signals} solUsd=${solUsd}`);
    process.exit(stats.notifications > 0 ? 0 : 2);
  }, sec * 1000);
}
