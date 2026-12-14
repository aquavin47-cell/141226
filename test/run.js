import assert from 'node:assert';
import { BurstDetector } from '../src/detector.js';
import { PaperEngine, wibDay } from '../src/paper.js';
import { parsePumpEvents } from '../src/burst-event.js';
import { parsePumpSwapEvents } from '../src/pumpswap.js';
import { renderMiniApp, startMiniAppServer } from '../src/miniapp.js';

let n = 0;
const ok = (cond, msg) => { assert(cond, msg); n++; };
const trade = (over = {}) => ({ key: 'K1', mint: 'K1', venue: 'pumpswap',
  owner: 'b0', side: 'buy', sol: 0.5, tokens: 5e6, priceSol: 1e-7,
  mcSol: 100, mcUsd: 10000, ...over });

// --- Detector: burst + konfirmasi ---
{
  const d = new BurstDetector();
  const t0 = 1_000_000;
  let sig = null;
  // Trigger di trade ke-10, buy berikutnya dalam burst = konfirmasi.
  for (let i = 0; i < 12; i++)
    sig = d.add(trade({ owner: `b${i}` }), t0 + i * 100) || sig;
  ok(sig !== null, 'sinyal sesudah buy konfirmasi dalam burst');
  ok(sig && sig.trades60 >= 10 && sig.uniqueBuyers >= 4, 'sinyal sesudah konfirmasi');
  ok(sig.mcUsd === 10000 && sig.netBuySol >= 1, 'metrik sinyal');
  // Cooldown 600dtk: burst kedua langsung tidak jadi sinyal.
  for (let i = 0; i < 12; i++) d.add(trade({ owner: `c${i}` }), t0 + 3000 + i * 100);
  ok(d.add(trade({ owner: 'cz' }), t0 + 5000) === null, 'cooldown menahan sinyal kedua');
}
// --- Detector: spike momentum ditolak ---
{
  const d = new BurstDetector();
  const t0 = 2_000_000;
  for (let i = 0; i < 12; i++)
    d.add(trade({ owner: `b${i}`, priceSol: 1e-7 * (1 + i * 0.05) }), t0 + i * 100);
  ok(d.add(trade({ owner: 'bz', priceSol: 1.6e-7 }), t0 + 2000) === null, 'spike tidak jadi sinyal');
  ok(d.stats.rejectedMomentum >= 1, 'momentum >15% ditolak saat konfirmasi');
}
// --- Detector: cap +15% gate utama + shadow tertolak tercatat ---
{
  const d = new BurstDetector();
  const t0 = 2_500_000;
  // Momentum naik ke +20% dalam burst: di atas cap 15, di bawah cap lama 35.
  for (let i = 0; i < 10; i++)
    d.add(trade({ owner: `b${i}`, priceSol: 1e-7 * (1 + i * 0.2 / 9) }), t0 + i * 100);
  // Grup ditolak wajib buy konfirmasi sama seperti lolos.
  ok(d.drainRejectedMomentum().length === 0, 'tanpa konfirmasi belum tercatat shadow ditolak');
  d.add(trade({ owner: 'bz', priceSol: 1.2e-7 }), t0 + 1500);
  ok(d.stats.accepted === 0, 'momentum +20% tidak jadi entry (cap +15%)');
  const rej = d.drainRejectedMomentum();
  ok(rej.length === 1 && rej[0].label === 'ditolak_momentum_cap'
    && rej[0].momentumPct > 15 && rej[0].trades60 >= 10
    && rej[0].uniqueBuyers >= 4 && rej[0].buyShare >= 0.6,
    'sinyal tertolak cap tercatat dgn fitur burst');
  ok(d.drainRejectedMomentum().length === 0, 'antrean shadow tertolak terkuras');
}
// --- Paper: shadow grup lolos vs ditolak cap ---
{
  const p = new PaperEngine();
  const t0 = Date.now();
  const base = { key: 'KS', mint: 'KS', venue: 'pumpswap', entryPriceSol: 1e-7,
    mcUsd: 10000, trades60: 12, uniqueBuyers: 6, buyShare: 0.75, netBuySol: 3 };
  p.recordShadow({ ...base, momentumPct: 5 }, 'lolos_momentum_cap', t0);
  p.recordShadow({ ...base, key: 'KT', mint: 'KT', momentumPct: 25 },
    'ditolak_momentum_cap', t0);
  p.onTrade(trade({ key: 'KS', mint: 'KS', priceSol: 1.1e-7 }), t0 + 61000);
  p.onTrade(trade({ key: 'KT', mint: 'KT', priceSol: 0.9e-7 }), t0 + 61000);
  const mc = p.stats().momentumCap;
  ok(mc.lolos_momentum_cap.n === 1
    && Math.abs(mc.lolos_momentum_cap.expectancyNetPct - 7) < 0.01,
    'shadow lolos cap exit61 net +7%');
  ok(mc.ditolak_momentum_cap.n === 1
    && Math.abs(mc.ditolak_momentum_cap.expectancyNetPct + 13) < 0.01,
    'shadow ditolak cap exit61 net -13%');
  const closed = p.drainShadowClosed();
  ok(closed.length === 2 && closed.every(e => e.event === 'shadow_exit'),
    'shadow exit terlog dua grup');
  const p2 = new PaperEngine({}, p.serialize());
  ok(p2.stats().momentumCap.ditolak_momentum_cap.signals === 1,
    'agregat shadow cap restore dari state');
}
// --- Detector: MC di luar band + buyer unik kurang ---
{
  const d = new BurstDetector();
  const t0 = 3_000_000;
  for (let i = 0; i < 12; i++)
    d.add(trade({ owner: `b${i}`, mcUsd: 50000 }), t0 + i * 100);
  ok(d.stats.rejectedMc >= 1, 'MC >$35K ditolak');
  const d3 = new BurstDetector();
  for (let i = 0; i < 12; i++)
    d3.add(trade({ owner: `b${i}`, mcUsd: 3000 }), t0 + i * 100);
  ok(d3.stats.rejectedMc >= 1, 'MC <$6K ditolak');
  const d2 = new BurstDetector();
  for (let i = 0; i < 12; i++)
    d2.add(trade({ owner: 'sama' }), t0 + i * 100);
  ok(d2.add(trade({ owner: 'sama' }), t0 + 2000) === null, 'buyer unik <4 tidak sinyal');
}
// --- Detector: konfirmasi kedaluwarsa ---
{
  const d = new BurstDetector();
  const t0 = 4_000_000;
  for (let i = 0; i < 10; i++) d.add(trade({ owner: `b${i}` }), t0 + i * 100);
  ok(d.add(trade({ owner: 'bz' }), t0 + 10000) === null, 'konfirmasi >3dtk kedaluwarsa');
  ok(d.stats.rejectedNoConfirmation >= 1, 'kedaluwarsa terhitung');
}
// --- Paper: sizing, exit, risk ---
{
  const p = new PaperEngine();
  const sig = { key: 'K1', mint: 'K1', venue: 'pumpswap', entryPriceSol: 1e-7,
    mcUsd: 10000, momentumPct: 5, trades60: 12, uniqueBuyers: 6, buyShare: 0.75, netBuySol: 3 };
  const t0 = Date.now();
  const r = p.openSignal(sig, t0);
  ok(r.opened && r.opened.sizeSol === 0.2, 'sizing dobel MC kecil momentum rendah');
  ok(p.openSignal(sig, t0).rejected === 'posisi_sama_terbuka', 'posisi sama ditolak');
  const closed = p.onTrade(trade({ priceSol: 1.1e-7, mcUsd: undefined }), t0 + 61000);
  const ex61 = closed.find(e => e.sec === 61);
  ok(ex61 && Math.abs(ex61.netPct - 7) < 0.01, 'exit61 net +7%');
  ok(Math.abs(p.dailyPnlSol - 0.014) < 1e-9, 'PnL harian dari exit61');
  ok(p.stats().exits.exit30s.n === 1 && p.stats().exits.exit90s.n === 0, 'shadow 30 jalan, 90 belum');
  ok(r.opened.buyShare === 0.75, 'buyShare trigger tersimpan untuk Orders');
  ok(ex61.mcExitUsd === 11000, 'MC exit turunan rasio harga tersimpan');
  const pMc = new PaperEngine();
  const rMc = pMc.openSignal({ ...sig, key: 'K9', mint: 'K9' }, t0);
  pMc.onTrade(trade({ key: 'K9', mint: 'K9', priceSol: 1.2e-7, mcUsd: 12345 }), t0 + 5000);
  ok(rMc.opened.lastMcUsd === 12345, 'MC sekarang dari trade terakhir tersimpan');
  // Size base bila MC besar / momentum ekstrem.
  ok(p.sizeFor({ mcUsd: 18000, momentumPct: 5 }) === 0.1, 'size base MC >=$15K');
  ok(p.sizeFor({ mcUsd: 10000, momentumPct: 20 }) === 0.1, 'size base momentum ekstrem');
}
// --- Paper: stale sweep + batas harian ---
{
  const p = new PaperEngine();
  const t0 = Date.now();
  p.openSignal({ key: 'K2', mint: 'K2', venue: 'bonding', entryPriceSol: 1e-7,
    mcUsd: 5000, momentumPct: 0, trades60: 10, uniqueBuyers: 4, netBuySol: 1 }, t0);
  const closed = p.sweep(t0 + 200000);
  ok(closed.length === 3 && closed.every(e => e.stale), 'sweep stale semua exit');
  ok(p.open.length === 0 && p.closed.length === 1, 'posisi pindah closed');
  const p2 = new PaperEngine();
  p2.dailyPnlSol = -0.2;
  ok(p2.openSignal({ key: 'K3', entryPriceSol: 1e-7, mcUsd: 5000, momentumPct: 0 },
    Date.now()).rejected === 'batas_rugi_harian', 'batas rugi harian menahan entry');
  const p3 = new PaperEngine();
  p3.dailyPnlSol = 1;
  ok(p3.openSignal({ key: 'K3', entryPriceSol: 1e-7, mcUsd: 5000, momentumPct: 0 },
    Date.now()).rejected === 'target_profit_harian', 'target profit menahan entry');
  ok(/^\d{4}-\d{2}-\d{2}$/.test(wibDay()), 'format hari WIB');
  // Serialize/restore.
  const p4 = new PaperEngine({}, p.serialize());
  ok(p4.balanceSol === p.balanceSol && p4.closed.length === 1, 'state restore');
}
// --- Decoder pump.fun sintetis ---
{
  const b = Buffer.alloc(89);
  Buffer.from('bddb7fd34ee661ee', 'hex').copy(b, 0);
  b.writeBigUInt64LE(500000000n, 40);   // 0,5 SOL
  b.writeBigUInt64LE(5000000000000n, 48); // 5 jt token
  b[56] = 1;
  const evs = parsePumpEvents([`Program data: ${b.toString('base64')}`], 'sig1');
  ok(evs.length === 1 && evs[0].side === 'buy' && evs[0].sol === 0.5, 'decode pump buy');
}
// --- Decoder PumpSwap sintetis ---
{
  const b = Buffer.alloc(500);
  Buffer.from([103, 244, 82, 31, 44, 245, 119, 119]).copy(b, 0);
  b.writeBigUInt64LE(5000000000000n, 16);  // base amount raw
  b.writeBigUInt64LE(500000000n, 112);     // user quote 0,5 SOL
  const evs = parsePumpSwapEvents([`Program data: ${b.toString('base64')}`], 'sig2');
  ok(evs.length === 1 && evs[0].side === 'buy' && evs[0].sol === 0.5, 'decode pumpswap buy');
}
// --- Paper: reset data mulai dari 0 ---
{
  const p = new PaperEngine();
  const t0 = Date.now();
  const sig = { key: 'KR', mint: 'KR', venue: 'pumpswap', entryPriceSol: 1e-7,
    mcUsd: 10000, momentumPct: 5, trades60: 12, uniqueBuyers: 6, buyShare: 0.75, netBuySol: 3 };
  p.openSignal(sig, t0);
  p.recordShadow(sig, 'lolos_momentum_cap', t0);
  p.onTrade(trade({ key: 'KR', mint: 'KR', priceSol: 1.1e-7 }), t0 + 61000);
  ok(p.signals === 1 && p.balanceSol !== 0.5, 'sebelum reset ada data');
  const at = p.reset(t0 + 70000);
  ok(p.balanceSol === 0.5 && p.signals === 0 && p.tradesToday === 0
    && p.dailyPnlSol === 0 && p.open.length === 0 && p.closed.length === 0,
    'reset: saldo 0,5, sinyal/trade/posisi nol');
  ok(p.stats().momentumCap.lolos_momentum_cap.signals === 0
    && p.stats().exits.exit61s.n === 0, 'reset: shadow cap dan agregat nol');
  ok(at === t0 + 70000 && p.stats().lastResetAt === at, 'waktu reset tercatat');
  const p2 = new PaperEngine({}, p.serialize());
  ok(p2.lastResetAt === at && p2.balanceSol === 0.5, 'lastResetAt restore dari state');
  // Sesudah reset bisa entry lagi (batas harian ikut nol).
  ok(p.openSignal(sig, t0 + 80000).opened, 'entry jalan lagi sesudah reset');
}
// --- Mini App: tombol reset + endpoint konfirmasi ---
{
  const html = renderMiniApp();
  ok(html.includes('Reset data') && html.includes("confirm:'RESET'")
    && html.includes('reset terakhir'), 'UI tombol reset + konfirmasi ketik RESET');
  ok(html.includes('id="clock"') && html.includes('setInterval(tick,1000)')
    && html.includes('data-opened-at') && html.includes('detik lalu')
    && html.includes("timeZone:'Asia/Jakarta'"),
    'UI detik berjalan: jam WIB, umur posisi, penanda update');
  ok((html.match(/setInterval\(/g) || []).length === 2,
    'hanya dua interval: polling 3dtk + tick 1dtk, tidak bocor per posisi');
  let resets = 0;
  const srv = startMiniAppServer({ port: 0,
    stateJson: () => ({ ok: true }),
    resetData: () => { resets++; return { ok: true, lastResetAt: 123 }; } });
  await new Promise(r => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const bad = await fetch(`${base}/api/reset`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' });
  ok(bad.status === 400 && resets === 0, 'reset tanpa konfirmasi RESET ditolak');
  const good = await fetch(`${base}/api/reset`, { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: 'RESET' }) });
  const gj = await good.json();
  ok(good.status === 200 && gj.ok && resets === 1, 'reset dengan konfirmasi RESET jalan');
  srv.close();
}
// --- Audit data: konfirmasi revalidasi burst kedaluwarsa ---
{
  const d = new BurstDetector();
  const t0 = 5_000_000;
  // 10 trade di awal jendela, trigger di trade ke-10 (t0+900).
  for (let i = 0; i < 10; i++) d.add(trade({ owner: `b${i}` }), t0 + i * 100);
  // Konfirmasi 2,5dtk kemudian tapi harga... jendela masih utuh:
  // geser skenario: trigger dibuat dari trade tua.
  const d2 = new BurstDetector();
  for (let i = 0; i < 9; i++) d2.add(trade({ owner: `b${i}` }), t0 + i * 100);
  d2.add(trade({ owner: 'b9' }), t0 + 59500); // trigger, jendela 60dtk pas
  const sig = d2.add(trade({ owner: 'bz' }), t0 + 62000); // 9 trade awal kedaluwarsa
  ok(sig === null && d2.stats.rejectedConfirmationBurst === 1,
    'konfirmasi sesudah burst kedaluwarsa tidak jadi sinyal');
  ok(d.stats.pending >= 0, 'detector pending terbaca');
}
// --- Audit data: exit61 harga deadline, bukan trade sesudahnya ---
{
  const p = new PaperEngine();
  const t0 = Date.now();
  const sig = { key: 'KD', mint: 'KD', venue: 'pumpswap', entryPriceSol: 1e-7,
    mcUsd: 10000, momentumPct: 0, trades60: 12, uniqueBuyers: 6, netBuySol: 3 };
  p.openSignal(sig, t0);
  p.onTrade(trade({ key: 'KD', mint: 'KD', priceSol: 1.2e-7, mcUsd: 12000 }), t0 + 60000);
  const closed = p.onTrade(trade({ key: 'KD', mint: 'KD', priceSol: 2e-7, mcUsd: 20000 }), t0 + 70000);
  const ex61 = closed.find(e => e.sec === 61);
  ok(ex61 && Math.abs(ex61.netPct - 17) < 0.01 && ex61.holdSec === 60,
    'exit61 memakai harga terakhir sebelum deadline (+20% gross)');
  ok(ex61.mcExitUsd === 12000, 'MC exit dari trade sebelum deadline');
}
// --- Audit data: saldo tersedia + tanpa batas 50 trade/hari ---
{
  const p = new PaperEngine();
  const t0 = Date.now();
  const mk = k => ({ key: k, mint: k, venue: 'pumpswap', entryPriceSol: 1e-7,
    mcUsd: 10000, momentumPct: 0, trades60: 12, uniqueBuyers: 6, netBuySol: 3 });
  ok(p.openSignal(mk('A1'), t0).opened, 'posisi dobel 1 dari saldo 0,5');
  ok(p.openSignal(mk('A2'), t0).opened, 'posisi dobel 2 dari saldo 0,5');
  ok(p.openSignal(mk('A3'), t0).rejected === 'saldo_tidak_cukup',
    'posisi dobel 3 ditolak saldo tersedia (0,6 > 0,5)');
  const p2 = new PaperEngine({ startBalanceSol: 100, maxOpenPositions: 100 });
  let opened = 0;
  for (let i = 0; i < 60; i++) if (p2.openSignal(mk('B' + i), t0).opened) opened++;
  ok(opened === 60 && p2.tradesToday === 60, 'tidak ada batas 50 trade per hari');
}
// --- Audit data: harga spot reserves bebas fee ---
{
  const b = Buffer.alloc(160);
  Buffer.from('bddb7fd34ee661ee', 'hex').copy(b, 0);
  b.writeBigUInt64LE(505000000n, 40);      // user bayar 0,505 SOL (termasuk fee)
  b.writeBigUInt64LE(5000000000000n, 48);  // terima 5 jt token
  b[56] = 1;
  b.writeBigUInt64LE(100000000000n, 97);   // virtual SOL 100
  b.writeBigUInt64LE(1000000000000000n, 105); // virtual token 1 miliar
  const evs = parsePumpEvents([`Program data: ${b.toString('base64')}`], 'sigSpot');
  ok(evs.length === 1 && Math.abs(evs[0].priceSol - 1e-7) < 1e-12
    && evs[0].priceSource === 'virtual_reserves_spot',
    'harga bonding spot reserves, bukan harga eksekusi berfee');
  const s = Buffer.alloc(500);
  Buffer.from([62, 47, 55, 10, 165, 3, 220, 42]).copy(s, 0); // sell
  s.writeBigUInt64LE(5000000000000n, 16);  // base 5 jt token
  s.writeBigUInt64LE(100000000000000n, 48); // pool base reserves 100 jt token
  s.writeBigUInt64LE(9000000000n, 56);     // pool quote vault 9 SOL
  s.writeBigUInt64LE(495000000n, 112);     // user terima 0,495 SOL (sesudah fee)
  s.writeBigInt64LE(1000000000n, 392);     // virtual quote +1 SOL (i128 lo)
  const sevs = parsePumpSwapEvents([`Program data: ${s.toString('base64')}`], 'sigSpot2');
  ok(sevs.length === 1 && Math.abs(sevs[0].priceSol - 1e-7) < 1e-12
    && sevs[0].priceSource === 'pool_reserves_spot',
    'harga pumpswap spot reserves efektif, bukan harga eksekusi berfee');
}
// --- Keterangan ringkas: agregat WR/expectancy/median/stale ---
{
  const p = new PaperEngine({ startBalanceSol: 10, maxOpenPositions: 10 });
  const t0 = Date.now();
  const mk = (k, price) => ({ key: k, mint: k, venue: 'pumpswap',
    entryPriceSol: 1e-7, mcUsd: 10000, momentumPct: 0, trades60: 12,
    uniqueBuyers: 6, netBuySol: 3 });
  // 4 trade tertutup exit61: net +7, -13, +17, -3 (biaya 3%).
  const exits = [['S1', 1.1e-7], ['S2', 0.9e-7], ['S3', 1.2e-7], ['S4', 1.0e-7]];
  for (const [k] of exits) p.openSignal(mk(k), t0);
  for (const [k, price] of exits)
    p.onTrade(trade({ key: k, mint: k, priceSol: price }), t0 + 61000);
  const m = p.stats(t0 + 62000).summary;
  ok(m.closedTrades === 4 && m.wins === 2 && m.losses === 2 && m.wrPct === 50,
    'summary: 4 tertutup, menang 2 kalah 2, WR 50%');
  ok(Math.abs(m.expectancyNetPct - 2) < 0.01, 'summary expectancy +2%/trade');
  ok(Math.abs(m.medianNetPct - 2) < 0.01, 'summary median net +2% (genap: rata-rata tengah)');
  ok(m.signalsToday === 4 && m.signalsTotal === 4, 'summary sinyal hari ini');
  ok(m.openPositions === 0 && m.stale === 0 && m.stalePct === 0, 'summary posisi terbuka + stale');
  ok(Math.abs(m.totalPnlSol - (p.balanceSol - 10)) < 1e-9
    && Math.abs(m.expectancySolPerTrade - m.totalPnlSol / 4) < 1e-6,
    'summary PnL total dan expectancy SOL/trade konsisten saldo');
  ok(m.dailyLossLimitSol === 0.2 && m.dailyProfitTargetSol === 1,
    'summary batas rugi/target hari ini');
  // Restore: median dan sinyal hari ini bertahan dari state.
  const p2 = new PaperEngine({ startBalanceSol: 10 }, p.serialize(t0 + 62000));
  const m2 = p2.stats(t0 + 63000).summary;
  ok(m2.medianNetPct === m.medianNetPct && m2.signalsToday === 4
    && m2.closedTrades === 4, 'summary restore dari state');
  // Rollover tengah malam WIB: sinyal/trade/PnL hari ini nol lagi,
  // agregat total tidak ikut nol.
  const besok = t0 + 24 * 3600e3;
  const m3 = p.stats(besok).summary;
  ok(m3.signalsToday === 0 && p.tradesToday === 0 && p.dailyPnlSol === 0
    && m3.closedTrades === 4, 'rollover WIB: harian nol, total tetap');
  // Reset: semua agregat keterangan nol.
  p.reset(besok);
  const m4 = p.stats(besok).summary;
  ok(m4.closedTrades === 0 && m4.wrPct === null && m4.expectancyNetPct === null
    && m4.medianNetPct === null && m4.signalsToday === 0 && m4.totalPnlSol === 0,
    'reset: summary nol semua, WR/expectancy kosong jujur');
  // State lama tanpa netPcts/zeros/signalsToday: migrasi tidak crash.
  const lama = p2.serialize(t0 + 64000);
  delete lama.agg[61].netPcts; delete lama.agg[61].zeros;
  delete lama.signalsToday;
  const pLama = new PaperEngine({ startBalanceSol: 10 }, lama);
  ok(pLama.stats(t0 + 65000).summary.medianNetPct === m.medianNetPct,
    'migrasi state lama: median diturunkan dari posisi tersimpan');
}
// --- Mini App: blok keterangan + tombol salin + guard polling ---
{
  const html = renderMiniApp();
  ok(html.includes('Keterangan ringkas') && html.includes('id="summaryText"')
    && html.includes('Salin keterangan') && html.includes('copySummary'),
    'UI blok keterangan ringkas + tombol salin');
  ok(html.includes('Expectancy:') && html.includes('Sinyal hari ini (lolos cap)')
    && html.includes('Stale exit') && html.includes('Reset terakhir:')
    && html.includes('biaya model'),
    'isi keterangan: expectancy, sinyal, stale, reset, catatan biaya');
  ok(html.includes('loadInFlight'), 'polling tidak tumpang tindih');
  ok((html.match(/setInterval\(/g) || []).length === 2,
    'tetap hanya dua interval sesudah blok keterangan');
}
console.log(`test PASS ${n} check`);
