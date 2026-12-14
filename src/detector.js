// Detektor burst aktivitas 60 detik ala choomr.
// Trigger BUKAN momentum harga: ledakan trade/buyer unik/net buy,
// dengan cap momentum supaya tidak mengejar spike yang sudah lari.
export class BurstDetector {
  constructor(cfg = {}) {
    this.cfg = {
      windowSec: 60, minTrades: 10, minUniqueBuyers: 4, minBuyShare: 0.6,
      minNetBuySol: 1, maxMomentumPct: 15, confirmationSec: 3,
      cooldownSec: 600, minMcUsd: 6000, maxMcUsd: 35000,
      maxTrackedKeys: 6000, idleSec: 180, ...cfg,
    };
    this.byKey = new Map();       // key -> trade[] (jendela bergeser)
    this.pending = new Map();     // key -> kandidat menunggu 1 buy konfirmasi
    this.lastSignal = new Map();  // key -> at (cooldown sinyal diterima)
    this.lastReject = new Map();  // key -> at (cooldown pendek gagal konfirmasi)
    this.lastMomentumReject = new Map(); // key -> at (1 shadow tertolak cap / cooldown)
    this.rejectedMomentumQueue = [];     // sinyal ditolak_momentum_cap utk shadow exit
    this.stats = { candidates: 0, accepted: 0, rejectedMomentum: 0,
      rejectedMc: 0, rejectedNoConfirmation: 0, rejectedConfirmationBurst: 0, pending: 0 };
  }
  _window(key, now) {
    const arr = (this.byKey.get(key) || []).filter(t => now - t.at <= this.cfg.windowSec * 1000);
    const buys = arr.filter(t => t.side === 'buy');
    const priced = arr.filter(t => t.priceSol > 0);
    return {
      trades: arr.length, buys: buys.length,
      uniqueBuyers: new Set(buys.map(t => t.owner)).size,
      buyShare: arr.length ? buys.length / arr.length : 0,
      netBuySol: buys.reduce((a, t) => a + (t.sol || 0), 0)
        - arr.filter(t => t.side === 'sell').reduce((a, t) => a + (t.sol || 0), 0),
      momentumPct: priced.length >= 2
        ? (priced[priced.length - 1].priceSol / priced[0].priceSol - 1) * 100 : null,
      // Rentang nyata harga pertama->terakhir di jendela 60dtk.
      // Burst yang meledak dalam 2 detik momentumnya terukur 2 detik,
      // bukan 60; span dicatat supaya labelnya jujur.
      momentumSpanSec: priced.length >= 2
        ? +((priced[priced.length - 1].at - priced[0].at) / 1000).toFixed(1) : null,
    };
  }
  _expire(now) {
    for (const [key, cand] of this.pending) {
      if (now - cand.triggerAt > this.cfg.confirmationSec * 1000) {
        this.pending.delete(key);
        this.lastReject.set(key, now);
        this.stats.rejectedNoConfirmation++;
      }
    }
    this.stats.pending = this.pending.size;
  }
  cleanup(now = Date.now()) {
    this._expire(now);
    let removed = 0;
    for (const [key, arr] of this.byKey) {
      const last = arr.length ? arr[arr.length - 1].at : 0;
      if (now - last > this.cfg.idleSec * 1000 && !this.pending.has(key)) {
        this.byKey.delete(key); removed++;
      }
    }
    for (const [key, at] of this.lastSignal)
      if (now - at > this.cfg.cooldownSec * 1000) this.lastSignal.delete(key);
    for (const [key, at] of this.lastReject)
      if (now - at > 60000) this.lastReject.delete(key);
    for (const [key, at] of this.lastMomentumReject)
      if (now - at > this.cfg.cooldownSec * 1000) this.lastMomentumReject.delete(key);
    while (this.byKey.size > this.cfg.maxTrackedKeys) {
      const oldest = this.byKey.keys().next().value;
      if (this.pending.has(oldest)) break;
      this.byKey.delete(oldest); removed++;
    }
    return { removed, tracked: this.byKey.size };
  }
  // Sinyal yang lolos semua syarat burst + band MC tapi momentum
  // di atas cap: tidak jadi entry, tapi dicatat shadow (exit 61dtk)
  // supaya cap bisa dinilai dari data forward. Satu per token per
  // cooldown, sama seperti sinyal diterima.
  _queueMomentumReject(t, w, now, triggerAt) {
    const last = this.lastMomentumReject.get(t.key);
    if (last != null && now - last < this.cfg.cooldownSec * 1000) return;
    this.lastMomentumReject.set(t.key, now);
    this.rejectedMomentumQueue.push({
      label: 'ditolak_momentum_cap',
      key: t.key, mint: t.mint || null, pool: t.pool || null,
      venue: t.venue, at: now, triggerAt,
      entryPriceSol: t.priceSol, mcUsd: t.mcUsd, mcSol: t.mcSol ?? null,
      momentumPct: +w.momentumPct.toFixed(3), momentumSpanSec: w.momentumSpanSec,
      trades60: w.trades, uniqueBuyers: w.uniqueBuyers,
      buyShare: +w.buyShare.toFixed(3), netBuySol: +w.netBuySol.toFixed(4),
      confirmationDelayMs: triggerAt != null ? now - triggerAt : null,
    });
  }
  drainRejectedMomentum() {
    const out = this.rejectedMomentumQueue;
    this.rejectedMomentumQueue = [];
    return out;
  }
  // trade: {key, mint, pool, venue, owner, side, sol, tokens, priceSol, mcUsd}
  // Kembalikan sinyal bila burst terkonfirmasi 1 buy lanjutan <=3dtk.
  add(trade, now = Date.now()) {
    const t = { ...trade, at: now };
    const arr = this.byKey.get(t.key) || [];
    arr.push(t);
    while (arr.length && now - arr[0].at > 120000) arr.shift();
    if (arr.length > 2000) arr.splice(0, arr.length - 2000);
    this.byKey.delete(t.key); this.byKey.set(t.key, arr); // urutan = terakhir aktif
    this._expire(now);

    const cand = this.pending.get(t.key);
    if (cand) {
      if (now <= cand.triggerAt || t.side !== 'buy') return null;
      // Konfirmasi diterima: cek ulang SEMUA syarat burst + band MC
      // + momentum s.d. harga entry. Tanpa ini sinyal bisa lolos
      // walau trade burst-nya sudah kedaluwarsa dari jendela 60dtk
      // (trades60/buyer/net buy di label tidak lagi memenuhi ambang).
      // Grup lolos vs ditolak cap juga diputuskan di titik entry
      // yang sama, supaya perbandingan shadow-nya apel-ke-apel:
      // keduanya wajib buy konfirmasi <=3dtk, entry di harga itu.
      const w = this._window(t.key, now);
      this.pending.delete(t.key);
      this.stats.pending = this.pending.size;
      const burstOk = w.trades >= this.cfg.minTrades
        && w.uniqueBuyers >= this.cfg.minUniqueBuyers
        && w.buyShare >= this.cfg.minBuyShare
        && w.netBuySol >= this.cfg.minNetBuySol;
      if (!burstOk) {
        this.lastReject.set(t.key, now); this.stats.rejectedConfirmationBurst++;
        return null;
      }
      if (t.mcUsd == null || t.mcUsd < this.cfg.minMcUsd || t.mcUsd > this.cfg.maxMcUsd) {
        this.lastReject.set(t.key, now); this.stats.rejectedMc++; return null;
      }
      if (w.momentumPct == null || w.momentumPct > this.cfg.maxMomentumPct) {
        this.lastReject.set(t.key, now); this.stats.rejectedMomentum++;
        if (w.momentumPct != null) this._queueMomentumReject(t, w, now, cand.triggerAt);
        return null;
      }
      this.lastSignal.set(t.key, now);
      this.stats.accepted++;
      return {
        key: t.key, mint: t.mint || cand.mint, pool: t.pool || cand.pool,
        venue: t.venue, at: now, triggerAt: cand.triggerAt,
        entryPriceSol: t.priceSol, mcUsd: t.mcUsd, mcSol: t.mcSol ?? null,
        momentumPct: +w.momentumPct.toFixed(3), momentumSpanSec: w.momentumSpanSec,
        trades60: w.trades, uniqueBuyers: w.uniqueBuyers,
        buyShare: +w.buyShare.toFixed(3), netBuySol: +w.netBuySol.toFixed(4),
        confirmationDelayMs: now - cand.triggerAt,
      };
    }
    if (t.side !== 'buy') return null;
    if (this.lastSignal.has(t.key) && now - this.lastSignal.get(t.key) < this.cfg.cooldownSec * 1000) return null;
    if (this.lastReject.has(t.key) && now - this.lastReject.get(t.key) < 15000) return null;
    const w = this._window(t.key, now);
    const hit = w.trades >= this.cfg.minTrades
      && w.uniqueBuyers >= this.cfg.minUniqueBuyers
      && w.buyShare >= this.cfg.minBuyShare
      && w.netBuySol >= this.cfg.minNetBuySol;
    if (!hit) return null;
    this.stats.candidates++;
    if (t.mcUsd == null || t.mcUsd < this.cfg.minMcUsd || t.mcUsd > this.cfg.maxMcUsd) {
      this.stats.rejectedMc++; this.lastReject.set(t.key, now); return null;
    }
    // Momentum di atas cap di titik trigger TIDAK langsung dicatat
    // shadow: kandidat tetap menunggu buy konfirmasi yang sama
    // seperti sinyal lolos, grup diputuskan di harga entry.
    // Tanpa ini grup ditolak berisi sinyal yang tidak pernah
    // terkonfirmasi dengan entry lebih awal — perbandingan miring.
    this.pending.set(t.key, { triggerAt: now, mint: t.mint, pool: t.pool });
    this.stats.pending = this.pending.size;
    return null;
  }
}
