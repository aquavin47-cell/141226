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
.nav{display:flex;gap:8px;margin:14px 0 4px;flex-wrap:wrap}
.nav button{background:#141922;color:#8b95a5;border:1px solid #232b38;border-radius:999px;padding:7px 16px;font-size:14px;cursor:pointer}
.nav button.on{background:#1f6feb;color:#fff;border-color:#1f6feb;font-weight:700}
.order{background:#10151e;border:1px solid #232b38;border-radius:10px;padding:10px 12px;margin:8px 0;font-size:14px}
.order .sub{color:#8b95a5;font-size:12px;margin-top:3px;line-height:1.55}
.reset{margin-top:18px;border:1px solid #3a2328;background:#160f12;border-radius:10px;padding:10px 12px}
.reset button{background:#2a1215;color:#f85149;border:1px solid #6e222b;border-radius:8px;padding:8px 14px;font-size:14px;cursor:pointer}
.reset button:disabled{opacity:.4;cursor:not-allowed}
.reset input{background:#0b0e13;color:#e6e9ee;border:1px solid #232b38;border-radius:8px;padding:8px;width:130px;font-size:14px}
.summary{margin-top:18px;background:#10151e;border:1px solid #232b38;border-radius:10px;padding:10px 12px}
.summary pre{white-space:pre-wrap;font-family:ui-monospace,monospace;font-size:13px;line-height:1.6;margin:8px 0;color:#e6e9ee}
.summary button{background:#1f6feb;color:#fff;border:1px solid #1f6feb;border-radius:8px;padding:8px 14px;font-size:14px;cursor:pointer;font-weight:700}
@media(min-width:900px){.nav{position:sticky;top:0;background:#0b0e13;padding:8px 0;z-index:2}}
</style></head><body>
<h2 style="margin:0">choomr shadow <span class="badge">PAPER — bukan uang sungguhan</span></h2>
<div class="mono" id="clock" style="font-size:15px;color:#e6e9ee">--:--:-- WIB</div>
<div class="mono" id="feed">memuat…</div>
<div class="mono" id="updated">update terakhir: –</div>
<div class="nav"><button id="tabDash" class="on" onclick="showTab('dash')">Dashboard</button><button id="tabOrders" onclick="showTab('orders')">Orders</button></div>
<div id="pageDash">
<div class="cards">
<div class="card"><div class="k">Saldo paper (SOL)</div><div class="v" id="bal">–</div></div>
<div class="card"><div class="k">PnL hari ini (SOL)</div><div class="v" id="pnl">–</div></div>
<div class="card"><div class="k">Trade hari ini</div><div class="v" id="trades">–</div></div>
<div class="card"><div class="k">Posisi terbuka</div><div class="v" id="open">–</div></div>
</div>
<h3>Posisi terbuka</h3><div id="openList"></div>
<h3>Terakhir ditutup (exit 61dtk)</h3><div id="closedList"></div>
<div class="summary">
<b>Keterangan ringkas</b> <span class="mono">salin lalu kirim ke Muse</span>
<pre id="summaryText">memuat…</pre>
<button id="copySummaryBtn" onclick="copySummary()">Salin keterangan</button>
<span class="mono" id="copyMsg"></span>
</div>
<details><summary>Detail performa &amp; sinyal</summary><div id="capSummary" style="font-size:14px;margin:8px 0"></div><pre class="mono" id="detail" style="white-space:pre-wrap"></pre></details>
<div class="reset">
<div class="mono" id="lastReset">reset terakhir: belum pernah</div>
<div style="margin-top:8px"><button id="resetBtn" onclick="askReset()">Reset data</button></div>
<div id="resetConfirm" style="display:none;margin-top:10px;font-size:14px">
Hapus semua data paper dan mulai dari 0? Saldo balik 0,5 SOL, posisi terbuka dibuang, log dikosongkan. Bot dan stream tetap jalan.<br>
<span class="mono">Ketik RESET untuk mengaktifkan tombol:</span><br>
<input id="resetText" placeholder="RESET" oninput="document.getElementById('resetGo').disabled=this.value!=='RESET'">
<button id="resetGo" disabled onclick="doReset()">Ya, reset semua data</button>
<button onclick="cancelReset()">Batal</button>
<div class="mono" id="resetMsg"></div>
</div>
</div>
</div>
<div id="pageOrders" style="display:none">
<h3>Order terbuka — detail</h3><div id="ordersOpen"></div>
<h3>Order tertutup — detail (exit 61dtk)</h3><div id="ordersClosed"></div>
<div class="mono">MC sekarang/exit dari trade terakhir; order lama sebelum pencatatan ini bisa tampil –. Hasil net sesudah biaya model 3%.</div>
</div>
<script>
const fmt=(n,d=4)=>n==null?'–':Number(n).toFixed(d);
const usd=n=>n==null?'–':'$'+Math.round(n).toLocaleString('en-US');
function showTab(t){
 document.getElementById('pageDash').style.display=t==='dash'?'':'none';
 document.getElementById('pageOrders').style.display=t==='orders'?'':'none';
 document.getElementById('tabDash').className=t==='dash'?'on':'';
 document.getElementById('tabOrders').className=t==='orders'?'on':'';
}
const trig=t=>'burst '+fmt(t.trades60,0)+' trade · buyer unik '+fmt(t.uniqueBuyers,0)+
 ' · buy share '+(t.buyShare==null?'–':fmt(t.buyShare*100,0)+'%')+
 ' · net buy '+fmt(t.netBuySol,2)+' SOL · momentum '+fmt(t.momentumPct,1)+'%'+(t.momentumSpanSec!=null?' ('+fmt(t.momentumSpanSec,0)+'dtk)':'');
const shadow=o=>Object.entries(o.shadowExits||{}).map(([sec,e])=>
 'exit '+sec+'dtk '+fmt(e.netPct,2)+'%'+(e.stale?' (stale)':'')).join(' · ');
const cls=n=>n>0?'pos':n<0?'neg':'';
// Detik berjalan: satu interval tick 1dtk untuk jam WIB, penanda
// update, dan umur/hitung mundur posisi. Re-render polling hanya
// mengganti elemen [data-opened-at]; tick membaca DOM segar tiap
// detik, jadi tidak ada interval per posisi yang bocor/duplikat.
// serverOffsetMs menyelaraskan jam klien ke updatedAt server.
let serverOffsetMs=0,lastUpdateClientMs=null,lastUpdateServerMs=null,refreshError='';
const serverNowMs=()=>Date.now()+serverOffsetMs;
const wibTime=ms=>new Date(ms).toLocaleTimeString('id-ID',{hour12:false,timeZone:'Asia/Jakarta'});
function tick(){
 const nowMs=serverNowMs();
 document.getElementById('clock').textContent=wibTime(nowMs)+' WIB';
 const u=document.getElementById('updated');
 if(lastUpdateClientMs!=null){
  const ago=Math.max(0,Math.floor((Date.now()-lastUpdateClientMs)/1000));
  u.textContent=(refreshError?'⚠ gagal refresh ('+refreshError+') · ':'')+
   'update terakhir: '+wibTime(lastUpdateServerMs)+' WIB · '+ago+' detik lalu · refresh otomatis 3dtk';
  u.className='mono '+(refreshError?'neg':'pos');
 }else if(refreshError){
  u.textContent='⚠ gagal refresh ('+refreshError+') — mencoba lagi 3dtk…';
  u.className='mono neg';
 }
 document.querySelectorAll('[data-opened-at]').forEach(el=>{
  const opened=+el.dataset.openedAt,target=+el.dataset.exitTarget||61;
  if(!opened) return;
  const age=Math.max(0,Math.floor((nowMs-opened)/1000)),left=target-age;
  el.textContent='umur '+age+'dtk · '+(left>0
   ?'exit '+target+'dtk dalam '+left+'dtk'
   :'target exit '+target+'dtk lewat '+(-left)+'dtk');
 });
}
// Keterangan ringkas siap salin: semua angka dari state yang sama
// dengan dashboard (paper.summary + momentumCap), definisi jujur
// trade tertutup exit utama, net sesudah biaya model.
const sign=(n,d=4)=>n==null?'–':(n>0?'+':'')+fmt(n,d);
const pct=n=>n==null?'–':sign(n,2)+'%';
function summaryText(s){
 const p=s.paper,m=p.summary||{},mc=p.momentumCap||{};
 const when=new Date(s.updatedAt||Date.now()).toLocaleString('id-ID',
  {day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZone:'Asia/Jakarta'});
 const grp=g=>{const a=mc[g]||{};return (a.signals||0)+' sinyal/'+(a.n||0)+' exit'+(m.exitMainSec||61)+
  ' exp '+(a.expectancyNetPct==null?'–':pct(a.expectancyNetPct));};
 return [
  'choomr shadow PAPER — '+when+' WIB',
  'Saldo paper: '+fmt(p.balanceSol)+' SOL (awal '+fmt(m.startBalanceSol,2)+')',
  'PnL hari ini: '+sign(p.dailyPnlSol)+' SOL · PnL total: '+sign(m.totalPnlSol)+' SOL',
  'Trade tertutup: '+(m.closedTrades||0)+' (menang '+(m.wins||0)+' / kalah '+(m.losses||0)+
   (m.zeros?' / seri '+m.zeros:'')+') · WR '+(m.wrPct==null?'–':fmt(m.wrPct,1)+'%'),
  'Expectancy: '+pct(m.expectancyNetPct)+'/trade · '+sign(m.expectancySolPerTrade,6)+
   ' SOL/trade · median '+pct(m.medianNetPct),
  'Posisi terbuka: '+(m.openPositions||0)+' · Sinyal hari ini (lolos cap): '+(m.signalsToday||0)+
   ' · Trade hari ini: '+p.tradesToday,
  'Momentum cap +'+fmt(s.momentumCapPct,0)+'% shadow: lolos '+grp('lolos_momentum_cap')+
   ' · ditolak '+grp('ditolak_momentum_cap'),
  'Stale exit'+(m.exitMainSec||61)+': '+(m.stale||0)+'/'+(m.closedTrades||0)+
   ' ('+(m.stalePct==null?'–':fmt(m.stalePct,1)+'%')+')',
  'Batas hari ini: rugi maks '+fmt(m.dailyLossLimitSol,2)+' SOL · target +'+fmt(m.dailyProfitTargetSol,2)+' SOL',
  'Reset terakhir: '+(p.lastResetAt?new Date(p.lastResetAt).toLocaleString('id-ID',{hour12:false,timeZone:'Asia/Jakarta'})+' WIB':'belum pernah'),
  'Catatan: net sesudah biaya model '+fmt(m.roundTripCostPct,0)+'%, exit '+(m.exitMainSec||61)+'dtk, paper bukan uang sungguhan.',
 ].join('\\n');
}
async function copySummary(){
 const text=document.getElementById('summaryText').textContent;
 const msg=document.getElementById('copyMsg');
 try{
  // Mini App di IP publik http: clipboard API bisa tidak tersedia,
  // fallback textarea + execCommand.
  if(navigator.clipboard&&window.isSecureContext) await navigator.clipboard.writeText(text);
  else{
   const ta=document.createElement('textarea');
   ta.value=text;ta.style.position='fixed';ta.style.opacity='0';
   document.body.appendChild(ta);ta.select();
   const ok=document.execCommand('copy');ta.remove();
   if(!ok) throw new Error('copy ditolak browser');
  }
  msg.textContent='tersalin';
 }catch(e){msg.textContent='gagal salin: '+e.message+' — blok teksnya manual';}
}
function askReset(){document.getElementById('resetConfirm').style.display='';document.getElementById('resetText').focus();}
function cancelReset(){document.getElementById('resetConfirm').style.display='none';document.getElementById('resetText').value='';document.getElementById('resetGo').disabled=true;}
async function doReset(){
 const msg=document.getElementById('resetMsg');
 try{
  const r=await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirm:'RESET'})});
  const j=await r.json();
  if(!r.ok||!j.ok) throw new Error(j.error||('HTTP '+r.status));
  msg.textContent='data direset, mulai dari 0';
  cancelReset(); load();
 }catch(e){msg.textContent='gagal reset: '+e.message;}
}
let loadInFlight=false;
async function load(){
 // Polling 3dtk tidak boleh tumpang tindih: fetch lambat yang
 // selesai belakangan bisa menimpa data lebih baru.
 if(loadInFlight) return;
 loadInFlight=true;
 const t0=Date.now();
 try{
  const s=await (await fetch('/api/state',{cache:'no-store'})).json();
  const t1=Date.now();
  if(s.updatedAt) serverOffsetMs=s.updatedAt-(t0+t1)/2;
  lastUpdateClientMs=t1;lastUpdateServerMs=s.updatedAt||serverNowMs();refreshError='';
  document.getElementById('feed').textContent=
   'feed '+s.endpoint+' · notifikasi '+s.notifications+' · trade terdecode '+s.trades+
   ' · SOL $'+fmt(s.solUsd,2)+(s.solPriceStale?' (BASI '+fmt(s.solUsdAgeSec,0)+'dtk, sinyal ditahan)':'')+' · sinyal '+s.paper.signals;
  document.getElementById('bal').textContent=fmt(s.paper.balanceSol);
  const pnl=document.getElementById('pnl');pnl.textContent=fmt(s.paper.dailyPnlSol);pnl.className='v '+cls(s.paper.dailyPnlSol);
  document.getElementById('trades').textContent=s.paper.tradesToday;
  document.getElementById('lastReset').textContent='reset terakhir: '+
   (s.paper.lastResetAt?new Date(s.paper.lastResetAt).toLocaleString('id-ID',{hour12:false,timeZone:'Asia/Jakarta'})+' WIB':'belum pernah');
  document.getElementById('open').textContent=s.openPositions.length;
  document.getElementById('openList').innerHTML=s.openPositions.map(p=>
   '<div class="row"><span>'+p.label+' <span class="mono">'+p.venue+' MC sekarang '+usd(p.mcUsd)+' (entry '+usd(p.mcEntryUsd)+')</span></span>'+
   '<span>size '+p.sizeSol+' SOL · <span data-opened-at="'+p.openedAt+'" data-exit-target="'+p.exitTargetSec+'">umur '+p.ageSec+'dtk</span></span></div>').join('')||'<div class="row">tidak ada</div>';
  document.getElementById('closedList').innerHTML=s.closedTrades.map(p=>
   '<div class="row"><span>'+p.label+' <span class="mono">'+p.venue+'</span></span>'+
   '<span class="'+cls(p.netPct)+'">'+fmt(p.netPct,2)+'% · '+fmt(p.pnlSol)+' SOL'+(p.stale?' (stale)':'')+'</span></div>').join('')||'<div class="row">belum ada</div>';
  const od=s.orders||{open:[],closed:[]};
  document.getElementById('ordersOpen').innerHTML=od.open.map(p=>
   '<div class="order"><b>'+p.label+'</b> <span class="mono">'+p.venue+'</span> · size '+p.sizeSol+' SOL · <span data-opened-at="'+p.openedAt+'" data-exit-target="'+p.exitTargetSec+'">umur '+p.ageSec+'dtk</span>'+
   '<div class="sub">MC entry '+usd(p.mcEntryUsd)+' → sekarang '+usd(p.mcNowUsd)+'<br>'+trig(p.trigger)+
   '<br>target exit '+p.exitTargetSec+'dtk</div></div>').join('')||'<div class="row">tidak ada</div>';
  document.getElementById('ordersClosed').innerHTML=od.closed.map(p=>
   '<div class="order"><b>'+p.label+'</b> <span class="mono">'+p.venue+'</span> · size '+p.sizeSol+' SOL · hold '+fmt(p.exit.holdSec,0)+'dtk'+
   ' <span class="'+cls(p.exit.netPct)+'">'+fmt(p.exit.netPct,2)+'% · '+fmt(p.exit.pnlSol)+' SOL</span>'+(p.exit.stale?' (stale)':'')+
   '<div class="sub">MC entry '+usd(p.mcEntryUsd)+' → exit '+usd(p.exit.mcExitUsd)+'<br>'+trig(p.trigger)+
   (shadow(p)?'<br>pembanding: '+shadow(p):'')+'</div></div>').join('')||'<div class="row">belum ada</div>';
  const mc=s.paper.momentumCap||{};
  const grp=(label,g)=>label+': '+(g?g.signals:0)+' sinyal, '+(g?g.n:0)+' exit61'+
   (g&&g.expectancyNetPct!=null?', expectancy '+fmt(g.expectancyNetPct,2)+'%':'')+
   (g&&g.pending?', '+g.pending+' menunggu':'');
  document.getElementById('capSummary').innerHTML=
   '<b>Momentum cap +'+fmt(s.momentumCapPct,0)+'%</b> (shadow exit 61dtk, net sesudah biaya 3%)<br>'+
   grp('Lolos cap',mc.lolos_momentum_cap)+'<br>'+
   grp('Ditolak cap',mc.ditolak_momentum_cap);
  document.getElementById('detail').textContent=JSON.stringify(
   {exit:s.paper.exits,momentumCap:mc,detector:s.detector,rejectedRisk:s.paper.rejectedRisk,
    rejectedFresh:s.rejectedFresh,recentSignals:s.recentSignals},null,1);
  const st=document.getElementById('summaryText'),txt=summaryText(s);
  if(st.textContent!==txt) st.textContent=txt;
  tick();
 }catch(e){
  refreshError=e.message;tick();
 }finally{loadInFlight=false;}
}
load();setInterval(load,3000);
tick();setInterval(tick,1000);
</script></body></html>`;
}

export function startMiniAppServer({ port, stateJson, resetData }) {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/reset' && req.method === 'POST') {
      // Konfirmasi kuat wajib: body JSON {confirm:'RESET'} persis.
      // Tanpa itu endpoint menolak — tidak ada reset sekali klik.
      let body = '';
      req.on('data', c => { body += c; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        let ok = false;
        try { ok = JSON.parse(body)?.confirm === 'RESET'; } catch {}
        if (!ok || !resetData) {
          res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ ok: false, error: 'konfirmasi RESET wajib' }));
          return;
        }
        const out = resetData();
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(out));
      });
    } else if (req.url === '/api/state') {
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
