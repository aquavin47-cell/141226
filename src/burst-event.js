// Dekode event trade pump.fun langsung dari "Program data:" di log.
// Layout terverifikasi dari sampel live 2026-12-11 vs getTransaction:
// discriminator 8B | mint pubkey @8 | solAmount u64 lamports @40 |
// tokenAmount u64 (6 desimal) @48 | isBuy u8 @56 | user pubkey @57.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s || '1';
}
const PUMP_TRADE_DISC = 'bddb7fd34ee661ee';
// CreateEvent pump.fun: discriminator Anchor sha256("event:CreateEvent"),
// layout terverifikasi sampel live 2026-12-12: discriminator 8B |
// name string | symbol string | uri string | mint pubkey |
// bondingCurve pubkey | user pubkey | creator pubkey |
// timestamp i64 | virtualTokenReserves u64 | virtualSolReserves u64 |
// realTokenReserves u64 | tokenTotalSupply u64 (raw, 6 desimal) | ...
const PUMP_CREATE_DISC = '1b72a94ddeeb6376';

export function parseCreateEvent(logs = [], signature = null) {
  for (const line of logs) {
    if (!line.startsWith('Program data: ')) continue;
    let b;
    try { b = Buffer.from(line.slice(14), 'base64'); } catch { continue; }
    if (b.length < 8 || b.subarray(0, 8).toString('hex') !== PUMP_CREATE_DISC) continue;
    try {
      let o = 8;
      const str = () => {
        const len = b.readUInt32LE(o); o += 4;
        if (len > 4096 || o + len > b.length) throw new Error('string create tidak valid');
        const s = b.subarray(o, o + len).toString('utf8'); o += len; return s;
      };
      const name = str(), symbol = str(); str(); // uri tidak disimpan
      if (o + 32 * 4 + 8 + 8 * 4 > b.length) continue;
      const mint = base58(b.subarray(o, o + 32)); o += 32;
      o += 32; // bonding curve
      const user = base58(b.subarray(o, o + 32)); o += 32;
      const creator = base58(b.subarray(o, o + 32)); o += 32;
      const timestamp = Number(b.readBigInt64LE(o)); o += 8;
      o += 8 * 3; // virtual token/sol reserves, real token reserves
      const supplyTokens = Number(b.readBigUInt64LE(o)) / 1e6;
      if (!mint || !(supplyTokens > 0)) continue;
      return { mint, name, symbol, user, creator, timestamp, supplyTokens, signature, source: 'pump-create' };
    } catch { continue; }
  }
  return null;
}

// Semua trade event dalam satu tx: bundle/multi-buy satu transaksi
// berisi beberapa event; mengambil yang pertama saja mengecilkan
// burst/volume/buyer unik. eventIndex membedakan dedupe duplikat
// notifikasi dari trade sah berjumlah sama dalam tx yang sama.
export function parsePumpEvents(logs = [], signature = null) {
  const out = [];
  for (const line of logs) {
    if (!line.startsWith('Program data: ')) continue;
    let b;
    try { b = Buffer.from(line.slice(14), 'base64'); } catch { continue; }
    if (b.length < 89 || b.subarray(0, 8).toString('hex') !== PUMP_TRADE_DISC) continue;
    const sol = Number(b.readBigUInt64LE(40)) / 1e9;
    const tokens = Number(b.readBigUInt64LE(48)) / 1e6;
    if (!sol || !tokens) continue;
    // Harga spot sesudah trade dari virtual reserves
    // (timestamp@89, virtualSolReserves@97, virtualTokenReserves@105).
    // sol/tokens adalah harga eksekusi user termasuk fee: buy
    // terinflasi, sell terdeflasi, jadi momentum/MC/exit yang
    // memakai harga itu bias menurut sisi trade. Spot reserves
    // bebas fee; biaya tetap dimodelkan 3% di paper.
    let spotPriceSol = null;
    if (b.length >= 113) {
      const vSol = Number(b.readBigUInt64LE(97)) / 1e9;
      const vTok = Number(b.readBigUInt64LE(105)) / 1e6;
      if (vSol > 0 && vTok > 0) spotPriceSol = vSol / vTok;
    }
    out.push({
      mint: base58(b.subarray(8, 40)),
      owner: base58(b.subarray(57, 89)),
      side: b[56] ? 'buy' : 'sell',
      sol, tokens, tradePriceSol: sol / tokens,
      priceSol: spotPriceSol ?? (sol / tokens),
      priceSource: spotPriceSol != null ? 'virtual_reserves_spot' : 'trade_amount_fallback',
      slot: null, blockTime: null, signature, eventIndex: out.length,
      source: 'pump-event',
    });
  }
  return out;
}
export function parsePumpEvent(logs = [], signature = null) {
  return parsePumpEvents(logs, signature)[0] || null;
}
