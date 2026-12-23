import puppeteer from 'puppeteer';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const URL=process.argv[2]||'http://localhost:8099/';
const SHOT=process.argv[3]==='shot';
const browser=await puppeteer.launch({headless:'new',args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture=/tmp/weak.wav','--autoplay-policy=no-user-gesture-required']});
const errs=[];
const p=await browser.newPage(); p.on('pageerror',e=>errs.push('local:'+e.message));
await p.setViewport({width:390,height:844,deviceScaleFactor:2});
await p.goto(URL,{waitUntil:'networkidle2'});
await p.click('#goLocal'); await p.click('#localToggle'); await sleep(3500);
if(SHOT) await p.screenshot({path:'/downloads/shot-local.png'});
const local=await p.evaluate(()=>({status:document.getElementById('localStatus').textContent,boost:document.getElementById('sBoost').textContent,meter:document.getElementById('inMeter').firstElementChild.style.width,vol:document.getElementById('volLbl').textContent}));

const s=await browser.newPage(); s.on('pageerror',e=>errs.push('send:'+e.message));
await s.setViewport({width:390,height:844,deviceScaleFactor:2});
await s.goto(URL,{waitUntil:'networkidle2'}); await s.click('#goSend');
const code=await s.evaluate(()=>document.getElementById('code').textContent.trim());
await s.click('#sendToggle'); await sleep(3000);
const sendMeter=await s.evaluate(()=>document.getElementById('sendMeter').firstElementChild.style.width);
const r=await browser.newPage(); r.on('pageerror',e=>errs.push('recv:'+e.message));
await r.setViewport({width:900,height:800});
await r.goto(URL,{waitUntil:'networkidle2'}); await r.click('#goRecv');
await r.type('#codeIn',code); await r.click('#recvToggle');
let remote={};
for(let i=0;i<20;i++){ await sleep(1000);
  const st=await r.evaluate(()=>({conn:document.getElementById('rConn').textContent,rtt:document.getElementById('rRtt').textContent}));
  const pk=await r.evaluate(async()=>{ if(typeof SIG==='undefined'||!SIG.pc) return null; let o=null;(await SIG.pc.getStats()).forEach(x=>{if(x.type==='inbound-rtp'&&x.kind==='audio')o=x.packetsReceived;}); return o;});
  remote={...st,packets:pk};
  if(st.conn.includes('متوصل')&&pk>50) break;
}
const senderConn=await s.evaluate(()=>document.getElementById('sConn').textContent);
if(SHOT){ await s.screenshot({path:'/downloads/shot-send.png'}); await r.screenshot({path:'/downloads/shot-recv.png'}); }
console.log(JSON.stringify({local,sendMeter,code,remote,senderConn,errs},null,0));
await browser.close();
