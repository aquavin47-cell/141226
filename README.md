# choomr shadow — bot shadow/paper ala choomr

**PAPER DIPAKSA di kode.** Tidak ada jalur live, tidak membaca
private key, tidak mengirim transaksi. Bot ini hanya mengukur:
apakah tiruan mekanis play choomr punya expectancy positif di
stream kita, sebelum bicara uang asli.

Dasar: wallet choomr 7.946 trade/47 hari, expectancy +2,61%/trade,
hold median 61 detik, entry MC median ±$12K. Itu hasil wallet dia,
**bukan janji replikasi ini**.

## Aturan terpasang

- Universe: token lama MC **$6K–$35K** — band p10–p90 entry MC
  choomr asli (7.217 trade terukur: p10 $6,2K, median $16,4K,
  p90 $34,8K; di bawah $5K hanya 6,6% entry dia). Konversi harga SOL polling
  5 menit, fallback harga terakhir diketahui). Token/pool yang
  Create-nya teramati sesi ini (fresh launch / baru migrasi)
  dikecualikan **6 jam**.
- Venue: bonding curve pump.fun + PumpSwap, stream WebSocket
  `logsSubscribe` commitment `confirmed`, decode event dari log
  tanpa `getTransaction` per trade.
- Trigger burst 60 detik: **≥10 trade, buyer unik ≥4, buy share
  ≥0,6, net buy ≥1 SOL, momentum 60 detik ≤+15%** (cap diganti
  dari +35% pada 14 Des 2026: sinyal MC kecil bermomentum tinggi
  expectancy-nya sangat negatif di analisis burst, varian cap
  +15% satu-satunya yang positif di kedua split), lalu
  **konfirmasi 1 buy lanjutan dalam 3 detik** — entry di harga
  trade konfirmasi. Cooldown 600 detik/token.
- Sinyal yang lolos semua syarat tapi momentum di atas cap tidak
  jadi entry; dicatat label `ditolak_momentum_cap` beserta fitur
  burst-nya dan dinilai shadow exit 61 detik, dibandingkan grup
  lolos cap di detail performa Mini App. Kedua grup wajib buy
  konfirmasi yang sama dan grup diputuskan di harga entry,
  supaya perbandingannya apel-ke-apel. Sampel sebelum perubahan
  cap ini populasinya beda, jangan dicampur saat menilai.
- Exit mekanis **61 detik** (order paper), pembanding shadow
  30/90 detik dari sinyal yang sama. Biaya model **3%** pulang-pergi.
- Sizing dua tingkat meniru conviction terukur: **0,1 SOL**, dobel
  **0,2 SOL** hanya bila MC <$15K dan momentum ≤+15%.
- Risk: maks 3 posisi, **tanpa batas jumlah trade per hari**
  (batas 50/hari dihapus 15 Des 2026 atas perintah user),
  berhenti entry bila rugi harian 0,2 SOL atau profit harian
  +1 SOL (hari WIB). Posisi hanya dibuka bila saldo tersedia
  (saldo terealisasi dikurangi eksposur terbuka) mencukupi size.
- State persisten atomik di `data/state.json`, log `data/choomr.jsonl`,
  report berkala `data/choomr-report.jsonl`.
- Mini App port **8790**: Dashboard sederhana (saldo paper, PnL
  hari ini, trade hari ini, posisi open/close satu baris, detail
  performa & sinyal dilipat) + sub menu **Orders** berisi detail
  open/close: MC entry→sekarang/exit, size, umur/hold, trigger
  burst, hasil net, stale, pembanding exit 30/90dtk. Badge PAPER.
  Jam WIB dan umur/hitung mundur exit berjalan tiap detik.
- Blok **Keterangan ringkas** di Dashboard: teks siap salin
  (tombol **Salin keterangan**) berisi jam WIB, saldo, PnL
  hari ini/total, trade tertutup menang/kalah, WR, expectancy
  %/SOL per trade, median, posisi terbuka, sinyal hari ini,
  lolos vs ditolak momentum cap, stale %, batas rugi/target,
  reset terakhir. Angka dari agregat yang sama dengan dashboard;
  WR/expectancy/median dari trade tertutup exit 61dtk, net
  sesudah biaya model 3%.
- Tombol **Reset data** di bawah detail performa Dashboard:
  konfirmasi dua langkah (klik, lalu ketik `RESET`) mengosongkan
  semua data paper mulai dari 0 — saldo balik 0,5 SOL, posisi
  terbuka dibuang, log jsonl dikosongkan — tanpa restart proses,
  stream tetap jalan. Waktu reset terakhir tampil di Mini App.
  **Risiko:** Mini App terbuka di IP publik tanpa login, jadi
  siapa pun yang tahu alamatnya dan mengetik RESET bisa mereset
  data paper ini. Yang hilang hanya data simulasi, bukan uang,
  tapi sampel validasi bisa terhapus orang lain.

## Jalan lokal

```
npm test
npm run demo
npm start
```

Smoke stream publik 20 detik (tanpa kredit API):

```
npm run smoke
```

## Deploy VPS (pm2)

Sesudah repo GitHub dibuat dan di-clone di VPS:

```
cd ~/choomr && npm test
```

```
pm2 start src/index.js --name choomr -- --choomr
```

Mini App: `http://<IP-VPS>:8790/`

Opsional `.env` di folder bot: `HELIUS_API_KEY=...` hanya sebagai
**failover** bila RPC publik diam. Stream utama tetap RPC publik
gratis — stream PumpSwap membakar ±65 ribu kredit Helius/jam,
jangan jadikan Helius endpoint utama.

## Batas jujur

- **Conviction sizing inti choomr tidak tertiru.** Size besar dia
  expectancy +5,90% vs size kecil +1,72%, dan aturan mekanis
  terbaik dari fitur kita hanya menangkap <15% keunggulan itu.
  Bot ini meniru dua tingkat size saja.
- **RPC publik bisa putus/throttle.** Notifikasi hilang = burst
  tidak terlihat = sinyal hilang. Angka paper dari feed yang
  bolong tidak sama dengan hasil wallet choomr.
- **Expectancy belum terbukti.** Fill paper = harga spot reserves
  terakhir pada/sebelum deadline exit dikurangi biaya model 3%,
  bukan quote eksekusi nyata; slippage MC $6–35K bisa lebih
  buruk. Validasi butuh ratusan sinyal lintas jam, expectancy
  exit61 positif konsisten, stale rendah.
- **Definisi data (audit 15 Des 2026).** Harga/MC/momentum memakai
  harga spot reserves sesudah trade (bonding: virtual reserves;
  PumpSwap: effective quote reserves / base reserves), bukan
  harga eksekusi user yang termasuk fee (buy terinflasi, sell
  terdeflasi). Momentum diukur harga pertama→terakhir dalam
  jendela 60 detik dan rentang nyatanya dicatat sebagai
  `momentumSpanSec`. Semua trade masuk detector (tidak ada
  prefilter band yang memotong jendela). Harga SOL lebih tua dari
  15 menit dianggap basi: MC tidak diketahui, sinyal ditahan.
- Umur token tidak diketahui persis: pengecualian fresh hanya
  untuk Create yang teramati sesi ini. Token lama yang pool-nya
  belum ter-resolve mint-nya tampil sebagai alamat pool di Mini App.
