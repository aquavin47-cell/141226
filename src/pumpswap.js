// Adaptasi pola dari repo publik (dibaca 2026-12-12, instruksi install
// repo TIDAK diikuti; tidak ada dependensi baru):
// - v0idum/pump-swap-sdk (Rust): layout BuyEvent/SellEvent pump-amm
//   dari tests/swap_math.rs + math quote constant-product dengan fee
//   per komponen dibulatkan ke atas (src/math.rs).
// - pump-fun/pump-public-docs: IDL pump_amm (discriminator + urutan
//   field event/akun Pool), effective quote reserves =
//   vault + virtual_quote_reserves (i128, bisa negatif), parameter
//   bonding curve awal (virtual token 1,073e15 raw, virtual SOL 30,
//   real token 793,1e12 raw, suplai 1e15 raw = 1 miliar token 6 desimal,
//   fee_basis_points global 100).
// - chainstacklabs/pumpclaw: pola dry-run — cek info, preview trade
//   (quote/fee/slippage) sebelum kirim. Di nixon preview hanya dicatat
//   di log order paper; tidak mengubah keputusan order/filter/risk.
//
// Catatan penting dari IDL: BuyEvent/SellEvent TIDAK membawa base_mint,
// hanya pool + user. Jadi decode log PumpSwap butuh cache pool->mint:
// dari CreatePoolEvent di stream yang sama, atau fetch akun Pool SEKALI
// per pool (bukan getTransaction per trade yang kena 429 di RPC publik).
import { base58 } from './burst-event.js';

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
// Discriminator Anchor event dari IDL pump_amm (pump-public-docs).
const DISC = {
  buy: Buffer.from([103, 244, 82, 31, 44, 245, 119, 119]),
  sell: Buffer.from([62, 47, 55, 10, 165, 3, 220, 42]),
  createPool: Buffer.from([177, 49, 12, 210, 160, 118, 167, 116]),
};
const u64 = (b, o) => (o + 8 <= b.length ? b.readBigUInt64LE(o) : null);
const i128 = (b, o) => {
  if (o + 16 > b.length) return null;
  const lo = b.readBigUInt64LE(o), hi = b.readBigInt64LE(o + 8);
  return hi * (1n << 64n) + lo;
};
const pk = (b, o) => (o + 32 <= b.length ? base58(b.subarray(o, o + 32)) : null);
const num = v => (v == null ? null : Number(v));

// Dekode BuyEvent/SellEvent PumpSwap dari "Program data:" log.
// Offset (discriminator 8B di depan): timestamp@8, base_amount@16,
// pool_base_reserves@48, pool_quote_reserves@56, quote_amount@64,
// lp_bps@72 lp_fee@80 protocol_bps@88 protocol_fee@96,
// user_quote_amount@112, pool@120, user@152, coin_creator@312,
// creator_bps@344 creator_fee@352. Sell: cashback@360/368,
// buyback@376/384, virtual_quote_reserves i128@392, base_supply@409.
// Buy: ix_name string len@401, sesudahnya cashback, buyback,
// virtual_quote_reserves, can_boost, base_supply.
export function parsePumpSwapEvents(logs = [], signature = null) {
  const out = [];
  for (const line of logs) {
    if (!line.startsWith('Program data: ')) continue;
    let b;
    try { b = Buffer.from(line.slice(14), 'base64'); } catch { continue; }
    if (b.length < 184) continue;
    const side = b.subarray(0, 8).equals(DISC.buy) ? 'buy'
      : b.subarray(0, 8).equals(DISC.sell) ? 'sell' : null;
    if (!side) continue;
    const baseRaw = u64(b, 16);
    const userQuoteRaw = u64(b, 112); // SOL nyata keluar (buy) / masuk (sell), fee termasuk
    if (!baseRaw || !userQuoteRaw) continue;
    let virtualQuoteReserves = null, baseSupplyRaw = null, ixName = null;
    if (side === 'sell') {
      virtualQuoteReserves = i128(b, 392);
      baseSupplyRaw = u64(b, 409);
    } else if (b.length >= 405) {
      const nameLen = b.readUInt32LE(401);
      if (nameLen > 0 && nameLen < 64 && 405 + nameLen <= b.length) {
        ixName = b.subarray(405, 405 + nameLen).toString('utf8');
        const tail = 405 + nameLen; // cashback_bps, cashback, buyback_bps, buyback, virtual...
        virtualQuoteReserves = i128(b, tail + 32);
        baseSupplyRaw = u64(b, tail + 49);
      }
    }
    const tokens = Number(baseRaw) / 1e6;
    const sol = Number(userQuoteRaw) / 1e9;
    // Harga spot dari reserves pool sesudah trade:
    // effective quote = vault + virtual_quote_reserves.
    // userQuote/tokens termasuk fee (buy terinflasi, sell
    // terdeflasi) — bias sisi yang sama seperti bonding.
    const baseResRaw = u64(b, 48), quoteResRaw = u64(b, 56);
    let spotPriceSol = null;
    if (baseResRaw > 0n && quoteResRaw != null && virtualQuoteReserves != null) {
      const effQuote = Number(quoteResRaw + virtualQuoteReserves) / 1e9;
      const baseRes = Number(baseResRaw) / 1e6;
      if (effQuote > 0 && baseRes > 0) spotPriceSol = effQuote / baseRes;
    }
    out.push({
      side, pool: pk(b, 120), owner: pk(b, 152), coinCreator: pk(b, 312),
      baseRaw, userQuoteRaw, tokens, sol,
      tradePriceSol: tokens ? sol / tokens : null,
      priceSol: spotPriceSol ?? (tokens ? sol / tokens : null),
      priceSource: spotPriceSol != null ? 'pool_reserves_spot' : 'trade_amount_fallback',
      poolBaseReservesRaw: u64(b, 48), poolQuoteReservesRaw: u64(b, 56),
      virtualQuoteReserves, baseSupplyRaw,
      feeBps: { lp: num(u64(b, 72)), protocol: num(u64(b, 88)), creator: num(u64(b, 344)) },
      feeLamports: num((u64(b, 80) ?? 0n) + (u64(b, 96) ?? 0n) + (u64(b, 352) ?? 0n)),
      ixName, timestamp: num(b.readBigInt64LE(8)), signature,
      eventIndex: out.length, source: 'pumpswap-event',
    });
  }
  return out;
}
export function parsePumpSwapEvent(logs = [], signature = null) {
  return parsePumpSwapEvents(logs, signature)[0] || null;
}

// CreatePoolEvent: timestamp@8, index u16@16, creator@18, base_mint@50,
// quote_mint@82, desimal@114/115, ..., pool@173. Untuk cache pool->mint.
export function parseCreatePoolEvent(logs = []) {
  for (const line of logs) {
    if (!line.startsWith('Program data: ')) continue;
    let b;
    try { b = Buffer.from(line.slice(14), 'base64'); } catch { continue; }
    if (b.length < 205 || !b.subarray(0, 8).equals(DISC.createPool)) continue;
    return { pool: pk(b, 173), baseMint: pk(b, 50), quoteMint: pk(b, 82),
      creator: pk(b, 18), baseDecimals: b[114], quoteDecimals: b[115] };
  }
  return null;
}

// Akun Pool (IDL): disc8, pool_bump@8, index u16@9, creator@11,
// base_mint@43, quote_mint@75, lp_mint@107, pool_base_acct@139,
// pool_quote_acct@171, lp_supply@203, coin_creator@211,
// is_mayhem@243, is_cashback@244, virtual_quote_reserves i128@245.
export function parsePoolAccount(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (b.length < 107) return null;
  return { baseMint: pk(b, 43), quoteMint: pk(b, 75), creator: pk(b, 11),
    coinCreator: pk(b, 211), virtualQuoteReserves: i128(b, 245) };
}

// Cache pool->mint terbatas (hemat RAM): evict tertua sesudah cap.
export class PoolMintCache {
  constructor(max = 4000) { this.max = max; this.map = new Map(); }
  get(pool) { return this.map.get(pool) || null; }
  set(pool, info) {
    if (!pool || !info?.baseMint) return;
    if (this.map.size >= this.max && !this.map.has(pool))
      this.map.delete(this.map.keys().next().value);
    this.map.set(pool, info);
  }
  get size() { return this.map.size; }
}

// ---- Math quote PumpSwap (adaptasi src/math.rs pump-swap-sdk) ----
// Fee tiap komponen dibulatkan KE ATAS sendiri-sendiri, seperti program.
export function feeOn(amountRaw, feesBps = {}) {
  const amt = BigInt(amountRaw);
  let fee = 0n;
  for (const bps of [feesBps.lp, feesBps.protocol, feesBps.creator, feesBps.cashback, feesBps.buyback]) {
    if (!bps) continue;
    fee += (amt * BigInt(Math.round(bps)) + 9999n) / 10000n;
  }
  return fee;
}
const cpOut = (amtIn, resIn, resOut) => {
  const den = BigInt(resIn) + BigInt(amtIn);
  return den === 0n ? 0n : (BigInt(resOut) * BigInt(amtIn)) / den;
};
// Sell base -> quote: gross constant-product, fee dipotong dari gross.
export function quoteSell(baseInRaw, baseReserveRaw, quoteReserveRaw, feesBps = {}, slippagePct = 0) {
  const gross = cpOut(baseInRaw, baseReserveRaw, quoteReserveRaw);
  const fee = feeOn(gross, feesBps);
  const amountOut = gross > fee ? gross - fee : 0n;
  return { grossAmountOut: gross, fee, amountOut,
    minAmountOut: BigInt(Math.floor(Number(amountOut) * (1 - slippagePct / 100))) };
}
// Buy exact quote in: fee dipotong dari spend, curve menerima net-1
// (pembulatan program sendiri, direproduksi SDK).
export function quoteBuyExactQuoteIn(quoteInRaw, baseReserveRaw, quoteReserveRaw, feesBps = {}, slippagePct = 0) {
  const totalBps = [feesBps.lp, feesBps.protocol, feesBps.creator, feesBps.cashback, feesBps.buyback]
    .reduce((a, v) => a + (v || 0), 0);
  const charged = (BigInt(quoteInRaw) * 10000n) / (10000n + BigInt(Math.round(totalBps)));
  const fee = feeOn(charged, feesBps);
  const net = BigInt(quoteInRaw) > fee ? BigInt(quoteInRaw) - fee : 0n;
  const curveIn = net > 0n ? net - 1n : 0n;
  const amountOut = cpOut(curveIn, quoteReserveRaw, baseReserveRaw);
  return { grossAmountOut: amountOut, fee, amountOut,
    minAmountOut: BigInt(Math.floor(Number(amountOut) * (1 - slippagePct / 100))) };
}
// MC lamports cara pump-amm: supply * effective_quote_reserve / base_reserve.
export function marketCapLamports(baseSupplyRaw, baseReserveRaw, effectiveQuoteReserveRaw) {
  if (!baseReserveRaw) return 0n;
  return (BigInt(baseSupplyRaw) * BigInt(effectiveQuoteReserveRaw)) / BigInt(baseReserveRaw);
}
// Effective quote reserves: vault + virtual (i128 bisa negatif).
export function effectiveQuoteReserves(vaultRaw, virtualRaw) {
  const eff = BigInt(vaultRaw ?? 0) + BigInt(virtualRaw ?? 0);
  return eff > 0n ? eff : 0n;
}

// ---- Bonding curve pump.fun (pump-public-docs PUMP_PROGRAM_README) ----
export const BONDING = {
  initialVirtualTokenRaw: 1073000000000000n,
  initialVirtualSolLamports: 30000000000n,
  initialRealTokenRaw: 793100000000000n,
  totalSupplyRaw: 1000000000000000n, // 1 miliar token, 6 desimal
  globalFeeBps: 100, // Global::fee_basis_points; creator fee tiered terpisah
};
export function bondingCurveQuote({ virtualTokenRaw, virtualSolLamports, realTokenRaw } = {}) {
  const vt = BigInt(virtualTokenRaw ?? BONDING.initialVirtualTokenRaw);
  const vs = BigInt(virtualSolLamports ?? BONDING.initialVirtualSolLamports);
  const priceSol = vt ? Number(vs) / 1e9 / (Number(vt) / 1e6) : null;
  return {
    priceSol,
    mcSol: priceSol == null ? null : priceSol * 1e9,
    // Progres curve = fraksi real token terjual (0..1), bukan % MC.
    curveProgress: realTokenRaw == null ? null
      : 1 - Number(BigInt(realTokenRaw)) / Number(BONDING.initialRealTokenRaw),
  };
}

// ---- Pola dry-run pumpclaw: preview sebelum kirim ----
// Murni hitungan, tidak mengirim apa pun. Bila reserves pool diketahui
// (dari event PumpSwap terakhir) quote memakai math program; bila tidak,
// fallback harga spot sinyal dan dilabeli jujur.
export function dryRunPreview({ side = 'buy', sizeSol = 0.1, priceSol = null,
  poolBaseReservesRaw = null, poolQuoteReservesRaw = null,
  virtualQuoteReserves = null, feeBps = null, slippagePct = 15 } = {}) {
  const base = { simulated: true, dryRun: true, side, sizeSol, slippagePct,
    previewModel: 'spot_price_no_reserves' };
  if (side === 'buy' && poolBaseReservesRaw && poolQuoteReservesRaw) {
    const effQuote = effectiveQuoteReserves(poolQuoteReservesRaw, virtualQuoteReserves);
    const q = quoteBuyExactQuoteIn(BigInt(Math.round(sizeSol * 1e9)),
      poolBaseReservesRaw, effQuote, feeBps || {}, slippagePct);
    const tokensOut = Number(q.amountOut) / 1e6;
    return { ...base, previewModel: 'pumpswap_constant_product_fee_tiered',
      expectedTokens: tokensOut, minTokensOut: Number(q.minAmountOut) / 1e6,
      feeSol: Number(q.fee) / 1e9, feeBps: feeBps || null,
      effectivePriceSol: tokensOut ? sizeSol / tokensOut : null };
  }
  if (!(priceSol > 0)) return { ...base, expectedTokens: null, note: 'harga tidak diketahui' };
  const tokens = sizeSol / priceSol;
  return { ...base, expectedTokens: tokens,
    minTokensOut: tokens * (1 - slippagePct / 100), feeSol: null,
    effectivePriceSol: priceSol,
    note: 'preview harga spot; slippage/fee nyata belum termodelkan tanpa reserves' };
}
