// Mesin paper ala choomr. PAPER DIPAKSA: modul ini tidak punya
// jalur eksekusi sungguhan, tidak membaca private key, tidak
// mengirim transaksi. Exit utama 61 detik (order paper), 30/90
// detik pembanding shadow dari sinyal yang sama.
export const wibDay = (now = Date.now()) =>
  new Date(now + 7 * 3600e3).toISOString().slice(0, 10);

export class PaperEngine {
  constructor(cfg = {}, saved = null) {
    this.cfg = {
      exitMainSec: 61, exitsShadowSec: [30, 61, 90], roundTripCostPct: 3,
      sizeBaseSol: 0.1, sizeDoubleSol: 0.2, sizeDoubleMaxMcUsd: 15000,
      sizeDoubleMaxMomentumPct: 15, startBalanceSol: 0.5,
      maxOpenPositions: 3, maxTradesPerDay: 50,
      dailyLossLimitSol: 0.2, dailyProfitTargetSol: 1,
      exitGraceSec: 10, stalePriceAgeSec: 10, maxClosedKept: 500, ...cfg,
    };
    this.balanceSol = saved?.balanceSol ?? this.cfg.startBalanceSol;
    this.day = saved?.day ?? wibDay();
    this.tradesToday = saved?.tradesToday ?? 0;
    this.dailyPnlSol = saved?.dailyPnlSol ?? 0;
    this.open = saved?.open ?? [];
    this.closed = saved?.closed ?? [];
    // Agregat per exit shadow: {n, wins, sumNet, sumPnl, stale}
    this.agg = saved?.agg ?? {};
    for (const sec of this.cfg.exitsShadowSec)
      this.agg[sec] ||= { n: 0, wins: 0, sumNet: 0, sumPnl: 0, stale: 0 };
    this.signals = saved?.signals ?? 0;
    // Shadow momentum cap: exit 61dtk sinyal lolos cap vs tertolak
    // cap (ditolak_momentum_cap), tanpa membuka posisi paper.
    // Expectancy kedua grup dibandingkan di Mini App supaya cap
    // +15% bisa dinilai dari data forward.
    this.shadowOpen = saved?.shadowOpen ?? [];
    this.shadowAgg = saved?.shadowAgg ?? {};
    for (const g of ['lolos_momentum_cap', 'ditolak_momentum_cap'])
      this.shadowAgg[g] ||= { signals: 0, n: 0, wins: 0, sumNet: 0, stale: 0 };
    this._shadowClosedQueue = [];
    this.rejectedRisk = saved?.rejectedRisk ?? {};
    this._seq = saved?.seq ?? 0;
    this.lastResetAt = saved?.lastResetAt ?? null;
  }
  serialize() {
    const momentumCap = {};
    for (const [g, a] of Object.entries(this.shadowAgg)) {
      momentumCap[g] = { signals: a.signals, n: a.n,
        pending: this.shadowOpen.filter(r => r.group === g).length,
        wr: a.n ? +(a.wins / a.n).toFixed(3) : null,
        expectancyNetPct: a.n ? +(a.sumNet / a.n).toFixed(3) : null,
        stale: a.stale };
    }
    return { balanceSol: this.balanceSol, day: this.day, momentumCap,
      tradesToday: this.tradesToday, dailyPnlSol: this.dailyPnlSol,
      open: this.open, closed: this.closed.slice(-this.cfg.maxClosedKept),
      agg: this.agg, signals: this.signals, rejectedRisk: this.rejectedRisk,
      shadowOpen: this.shadowOpen, shadowAgg: this.shadowAgg,
      seq: this._seq, lastResetAt: this.lastResetAt };
  }
  // Reset semua data paper mulai dari 0 (tombol Mini App).
  // Posisi terbuka dibuang, saldo balik modal awal, agregat dan
  // shadow momentum cap nol. Konfigurasi strategi tidak berubah.
  reset(now = Date.now()) {
    this.balanceSol = this.cfg.startBalanceSol;
    this.day = wibDay(now);
    this.tradesToday = 0;
    this.dailyPnlSol = 0;
    this.open = [];
    this.closed = [];
    this.agg = {};
    for (const sec of this.cfg.exitsShadowSec)
      this.agg[sec] = { n: 0, wins: 0, sumNet: 0, sumPnl: 0, stale: 0 };
    this.signals = 0;
    this.shadowOpen = [];
    this.shadowAgg = {};
    for (const g of ['lolos_momentum_cap', 'ditolak_momentum_cap'])
      this.shadowAgg[g] = { signals: 0, n: 0, wins: 0, sumNet: 0, stale: 0 };
    this._shadowClosedQueue = [];
    this.rejectedRisk = {};
    this._seq = 0;
    this.lastResetAt = now;
    return this.lastResetAt;
  }
  _rollDay(now) {
    const d = wibDay(now);
    if (d !== this.day) { this.day = d; this.tradesToday = 0; this.dailyPnlSol = 0; }
  }
  // Sizing dua tingkat meniru conviction terukur choomr: dobel hanya
  // di MC kecil + momentum belum ekstrem. Inti conviction per token
  // dia tidak tertiru (lihat README).
  sizeFor(sig) {
    return (sig.mcUsd < this.cfg.sizeDoubleMaxMcUsd
      && sig.momentumPct <= this.cfg.sizeDoubleMaxMomentumPct)
      ? this.cfg.sizeDoubleSol : this.cfg.sizeBaseSol;
  }
  // Kembalikan {opened: posisi} atau {rejected: alasan}.
  openSignal(sig, now = Date.now()) {
    this._rollDay(now);
    this.signals++;
    const reject = reason => {
      this.rejectedRisk[reason] = (this.rejectedRisk[reason] || 0) + 1;
      return { rejected: reason };
    };
    if (this.open.some(p => p.key === sig.key && !p.exits[this.cfg.exitMainSec]))
      return reject('posisi_sama_terbuka');
    if (this.open.filter(p => !p.exits[this.cfg.exitMainSec]).length >= this.cfg.maxOpenPositions)
      return reject('maks_posisi');
    if (this.tradesToday >= this.cfg.maxTradesPerDay) return reject('maks_trade_harian');
    if (this.dailyPnlSol <= -this.cfg.dailyLossLimitSol) return reject('batas_rugi_harian');
    if (this.dailyPnlSol >= this.cfg.dailyProfitTargetSol) return reject('target_profit_harian');
    const pos = {
      id: ++this._seq, key: sig.key, mint: sig.mint || null, pool: sig.pool || null,
      venue: sig.venue, entryPriceSol: sig.entryPriceSol, mcUsd: sig.mcUsd,
      momentumPct: sig.momentumPct, trades60: sig.trades60,
      uniqueBuyers: sig.uniqueBuyers, buyShare: sig.buyShare ?? null,
      netBuySol: sig.netBuySol,
      sizeSol: this.sizeFor(sig), openedAt: now,
      lastPriceSol: sig.entryPriceSol, lastMcUsd: sig.mcUsd ?? null,
      lastTradeAt: now, exits: {},
    };
    this.open.push(pos);
    this.tradesToday++;
    return { opened: pos };
  }
  // Catat sinyal ke grup shadow momentum cap. Harga entry = harga
  // trade sinyal/konfirmasi; exit dinilai 61dtk sesudahnya.
  recordShadow(sig, group, now = Date.now()) {
    if (!this.shadowAgg[group]) return null;
    if (!(sig.entryPriceSol > 0)) return null;
    const rec = { group, key: sig.key, mint: sig.mint || null,
      pool: sig.pool || null, venue: sig.venue,
      entryPriceSol: sig.entryPriceSol, mcUsd: sig.mcUsd ?? null,
      momentumPct: sig.momentumPct, trades60: sig.trades60,
      uniqueBuyers: sig.uniqueBuyers, buyShare: sig.buyShare ?? null,
      netBuySol: sig.netBuySol, openedAt: now,
      lastPriceSol: sig.entryPriceSol, lastTradeAt: now };
    this.shadowOpen.push(rec);
    this.shadowAgg[group].signals++;
    return rec;
  }
  _closeShadow(rec, priceSol, priceAt, now) {
    const sec = this.cfg.exitMainSec;
    const grossPct = (priceSol / rec.entryPriceSol - 1) * 100;
    const netPct = grossPct - this.cfg.roundTripCostPct;
    const stale = (rec.openedAt + sec * 1000 - priceAt) / 1000 > this.cfg.stalePriceAgeSec;
    const a = this.shadowAgg[rec.group];
    a.n++; a.sumNet += netPct;
    if (netPct > 0) a.wins++;
    if (stale) a.stale++;
    const out = { event: 'shadow_exit', label: rec.group, sec,
      key: rec.key, mint: rec.mint, pool: rec.pool, venue: rec.venue,
      mcUsd: rec.mcUsd, momentumPct: rec.momentumPct,
      trades60: rec.trades60, uniqueBuyers: rec.uniqueBuyers,
      buyShare: rec.buyShare, netBuySol: rec.netBuySol,
      grossPct: +grossPct.toFixed(3), netPct: +netPct.toFixed(3),
      holdSec: +((priceAt - rec.openedAt) / 1000).toFixed(1),
      stale, at: now };
    this._shadowClosedQueue.push(out);
    return out;
  }
  drainShadowClosed() {
    const out = this._shadowClosedQueue;
    this._shadowClosedQueue = [];
    return out;
  }
  _closeExit(pos, sec, priceSol, priceAt, now, mcUsd = null) {
    const grossPct = (priceSol / pos.entryPriceSol - 1) * 100;
    const netPct = grossPct - this.cfg.roundTripCostPct;
    const deadline = pos.openedAt + sec * 1000;
    const priceAgeSec = Math.max(0, (deadline - priceAt) / 1000);
    const rec = {
      sec, at: now, priceSol, grossPct: +grossPct.toFixed(3),
      netPct: +netPct.toFixed(3),
      pnlSol: +(pos.sizeSol * netPct / 100).toFixed(6),
      holdSec: +((priceAt - pos.openedAt) / 1000).toFixed(1),
      stale: priceAgeSec > this.cfg.stalePriceAgeSec,
      // MC exit: dari trade penutup bila ada, selain itu turunan
      // rasio harga dari MC entry (label jujur di Mini App).
      mcExitUsd: mcUsd != null ? Math.round(mcUsd)
        : (pos.mcUsd && pos.entryPriceSol
          ? Math.round(pos.mcUsd * priceSol / pos.entryPriceSol) : null),
      fillModel: 'last_trade_price_cost_model_not_executable_quote',
    };
    pos.exits[sec] = rec;
    const a = this.agg[sec];
    a.n++; a.sumNet += rec.netPct; a.sumPnl += rec.pnlSol;
    if (rec.netPct > 0) a.wins++;
    if (rec.stale) a.stale++;
    if (sec === this.cfg.exitMainSec) {
      this._rollDay(now);
      this.balanceSol = +(this.balanceSol + rec.pnlSol).toFixed(6);
      this.dailyPnlSol = +(this.dailyPnlSol + rec.pnlSol).toFixed(6);
    }
    return { id: pos.id, key: pos.key, mint: pos.mint, pool: pos.pool,
      venue: pos.venue, sizeSol: pos.sizeSol, entryPriceSol: pos.entryPriceSol,
      mcUsd: pos.mcUsd, buyShare: pos.buyShare ?? null, ...rec };
  }
  _prune() {
    this.open = this.open.filter(p => {
      const full = this.cfg.exitsShadowSec.every(s => p.exits[s]);
      if (full) this.closed.push(p);
      return !full;
    });
    if (this.closed.length > this.cfg.maxClosedKept)
      this.closed.splice(0, this.closed.length - this.cfg.maxClosedKept);
  }
  // Trade masuk: update harga terakhir + tutup exit yang deadline-nya lewat.
  onTrade(trade, now = Date.now()) {
    const closed = [];
    for (const pos of this.open) {
      if (pos.key !== trade.key || !(trade.priceSol > 0)) continue;
      pos.lastPriceSol = trade.priceSol;
      if (trade.mcUsd != null) pos.lastMcUsd = trade.mcUsd;
      pos.lastTradeAt = now;
      for (const sec of this.cfg.exitsShadowSec) {
        if (!pos.exits[sec] && now - pos.openedAt >= sec * 1000)
          closed.push(this._closeExit(pos, sec, trade.priceSol, now, now, trade.mcUsd ?? null));
      }
    }
    this.shadowOpen = this.shadowOpen.filter(rec => {
      if (rec.key !== trade.key || !(trade.priceSol > 0)) return true;
      rec.lastPriceSol = trade.priceSol; rec.lastTradeAt = now;
      if (now - rec.openedAt >= this.cfg.exitMainSec * 1000) {
        this._closeShadow(rec, trade.priceSol, now, now);
        return false;
      }
      return true;
    });
    this._prune();
    return closed;
  }
  // Tidak ada trade sesudah deadline+grace: exit harga terakhir
  // diketahui, dilabeli stale bila harga itu tua.
  sweep(now = Date.now()) {
    const closed = [];
    for (const pos of this.open) {
      for (const sec of this.cfg.exitsShadowSec) {
        if (!pos.exits[sec] && now - pos.openedAt >= (sec + this.cfg.exitGraceSec) * 1000)
          closed.push(this._closeExit(pos, sec, pos.lastPriceSol, pos.lastTradeAt, now));
      }
    }
    this.shadowOpen = this.shadowOpen.filter(rec => {
      if (now - rec.openedAt >= (this.cfg.exitMainSec + this.cfg.exitGraceSec) * 1000) {
        this._closeShadow(rec, rec.lastPriceSol, rec.lastTradeAt, now);
        return false;
      }
      return true;
    });
    this._prune();
    return closed;
  }
  stats() {
    const exits = {};
    for (const sec of this.cfg.exitsShadowSec) {
      const a = this.agg[sec];
      exits[`exit${sec}s`] = { n: a.n,
        wr: a.n ? +(a.wins / a.n).toFixed(3) : null,
        expectancyNetPct: a.n ? +(a.sumNet / a.n).toFixed(3) : null,
        totalPnlSol: +a.sumPnl.toFixed(6), stale: a.stale };
    }
    const momentumCap = {};
    for (const [g, a] of Object.entries(this.shadowAgg)) {
      momentumCap[g] = { signals: a.signals, n: a.n,
        pending: this.shadowOpen.filter(r => r.group === g).length,
        wr: a.n ? +(a.wins / a.n).toFixed(3) : null,
        expectancyNetPct: a.n ? +(a.sumNet / a.n).toFixed(3) : null,
        stale: a.stale };
    }
    return { balanceSol: this.balanceSol, day: this.day, momentumCap,
      tradesToday: this.tradesToday, dailyPnlSol: this.dailyPnlSol,
      signals: this.signals, rejectedRisk: this.rejectedRisk, exits,
      lastResetAt: this.lastResetAt };
  }
}
