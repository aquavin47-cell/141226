// Mini App sederhana: saldo paper, PnL hari ini, trade hari ini,
// posisi open/close satu baris, detail dilipat. Badge PAPER jujur —
// angka ini simulasi harga trade terakhir - biaya model, bukan
// saldo wallet dan bukan janji profit.
import http from 'node:http';

const esc = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderMiniApp() {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>choomr shadow — PAPER</title>
<style>
body{font-family:system-ui,sans-serif;background:#0b0e13;color:#e6e9ee;margin:0;padding:16px;max-width:860px;margin-inline:auto}
.badge{display:inline-block;background:#b58900;color:#111;font-weight:700;border-radius:6px;padding:2px 8px;font-size:13px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:14px 0}
.card{background:#141922;border:1px solid #232b38;border-radius:10px;padding:12px}
.card .k{font-size:12px;color:#8b95a5}.card .v{font-size:22px;font-weight:700;margin-top:4px}
.pos{color:#3fb950}.neg{color:#f85149}
.row{display:flex;justify-content:space-between;gap:8px;padding:7px 10px;border-bottom:1px solid #1c2330;font-size:14px;flex-wrap:wrap}
.mono{font-family:ui-monospace,monospace;font-size:12px;color:#8b95a5}
details{margin-top:16px;background:#10151e;border:1px solid #232b38;border-radius:10px;padding:10px 12px}
summary{cursor:pointer;color:#8b95a5}
h3{margin:18px 0 6px;font-size:15px}
</style></head><body>
<h2 style="margin:0">choomr shadow <span class="badge">PAPER — bukan uang sungguhan</span></h2>
<div class="mono" id="feed">memuat…</div>
<div class="cards">
<div class="card"><div class="k">Saldo paper (SOL)</div><div class="v" id="bal">–</div></div>
<div class="card"><div class="k">PnL hari ini (SOL)</div><div class="v" id="pnl">–</div></div>
<div class="card"><div class="k">Trade hari ini</div><div class="v" id="trades">–</div></div>
<div class="card"><div class="k">Posisi terbuka</div><div class="v" id="open">–</div></div>
</div>
<h3>Posisi terbuka</h3><div id="openList"></div>
<h3>Terakhir ditutup (exit 61dtk)</h3><div id="closedList"></div>
<details><summary>Detail performa &amp; sinyal</summary><pre class="mono" id="detail" style="white-space:pre-wrap"></pre></details>
<script>
const fmt=(n,d=4)=>n==null?'–':Number(n).toFixed(d);
const cls=n=>n>0?'pos':n<0?'neg':'';
async function load(){
 try{
  const s=await (await fetch('/api/state',{cache:'no-store'})).json();
  document.getElementById('feed').textContent=
   'feed '+s.endpoint+' · notifikasi '+s.notifications+' · trade terdecode '+s.trades+
   ' · SOL $'+fmt(s.solUsd,2)+' · sinyal '+s.paper.signals;
  document.getElementById('bal').textContent=fmt(s.paper.balanceSol);
  const pnl=document.getElementById('pnl');pnl.textContent=fmt(s.paper.dailyPnlSol);pnl.className='v '+cls(s.paper.dailyPnlSol);
  document.getElementById('trades').textContent=s.paper.tradesToday;
  document.getElementById('open').textContent=s.openPositions.length;
  document.getElementById('openList').innerHTML=s.openPositions.map(p=>
   '<div class="row"><span>'+p.label+' <span class="mono">'+p.venue+' MC $'+Math.round(p.mcUsd)+'</span></span>'+
   '<span>size '+p.sizeSol+' SOL · umur '+p.ageSec+'dtk</span></div>').join('')||'<div class="row">tidak ada</div>';
  document.getElementById('closedList').innerHTML=s.closedTrades.map(p=>
   '<div class="row"><span>'+p.label+' <span class="mono">'+p.venue+'</span></span>'+
   '<span class="'+cls(p.netPct)+'">'+fmt(p.netPct,2)+'% · '+fmt(p.pnlSol)+' SOL'+(p.stale?' (stale)':'')+'</span></div>').join('')||'<div class="row">belum ada</div>';
  document.getElementById('detail').textContent=JSON.stringify(
   {exit:s.paper.exits,detector:s.detector,rejectedRisk:s.paper.rejectedRisk,
    rejectedFresh:s.rejectedFresh,recentSignals:s.recentSignals},null,1);
 }catch(e){document.getElementById('feed').textContent='gagal memuat state: '+e.message;}
}
load();setInterval(load,5000);
</script></body></html>`;
}

export function startMiniAppServer({ port, stateJson }) {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(stateJson()));
    } else if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(renderMiniApp());
    } else { res.writeHead(404); res.end('not found'); }
  });
  server.on('error', e => console.log(`[choomr] miniapp gagal listen ${port}: ${e.message}`));
  server.listen(port, () => console.log(`[choomr] miniapp listening:${port}`));
  return server;
}
export { esc };
