import puppeteer from 'puppeteer';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const URL='https://shenouda9351.github.io/mic/';
const browser=await puppeteer.launch({headless:'new',args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture=/tmp/tone2.wav','--autoplay-policy=no-user-gesture-required']});
const errs=[];
const p=await browser.newPage();
p.on('pageerror',e=>errs.push('local:'+e.message));
p.on('requestfailed',r=>errs.push('reqfail:'+r.url()));
await p.setViewport({width:390,height:844,deviceScaleFactor:2});
await p.goto(URL,{waitUntil:'networkidle2'});
await p.screenshot({path:'/downloads/shot-home.png'});
await p.click('#goLocal'); await p.click('#localToggle'); await sleep(3000);
const local=await p.evaluate(async()=>{
  if(typeof A==='undefined'||!A.analyser) return {err:'no A'};
  const b=new Uint8Array(1024);let s=0;
  for(let k=0;k<8;k++){await new Promise(r=>setTimeout(r,80));A.analyser.getByteTimeDomainData(b);for(let i=0;i<b.length;i++){const v=(b[i]-128)/128;s+=v*v;}}
  return {rms:+Math.sqrt(s/(b.length*8)).toFixed(4),ctx:A.ctx.state,
    out:+(((A.ctx.baseLatency||0)+(A.ctx.outputLatency||0))*1000).toFixed(0),
    meter:document.getElementById('inMeter').firstElementChild.style.width,
    status:document.getElementById('localStatus').textContent,
    proto:location.protocol, secure:window.isSecureContext};
});
await p.screenshot({path:'/downloads/shot-local.png'});
const s2=await browser.newPage(); await s2.setViewport({width:390,height:844,deviceScaleFactor:2});
await s2.goto(URL,{waitUntil:'networkidle2'}); await s2.click('#goSend');
const code=await s2.evaluate(()=>document.getElementById('code').textContent.trim());
await s2.click('#sendToggle'); await sleep(2500);
await s2.screenshot({path:'/downloads/shot-send.png'});
const r=await browser.newPage(); await r.setViewport({width:900,height:800});
await r.goto(URL,{waitUntil:'networkidle2'}); await r.click('#goRecv');
await r.type('#codeIn',code); await r.click('#recvToggle');
let remote={};
for(let i=0;i<20;i++){ await sleep(1000);
  const st=await r.evaluate(()=>({conn:document.getElementById('rConn').textContent,rtt:document.getElementById('rRtt').textContent,status:document.getElementById('recvStatus').textContent}));
  const pk=await r.evaluate(async()=>{ if(typeof SIG==='undefined'||!SIG.pc) return null; let o=null; (await SIG.pc.getStats()).forEach(x=>{if(x.type==='inbound-rtp'&&x.kind==='audio')o=x.packetsReceived;}); return o;});
  remote={...st,packets:pk};
  if(st.conn.includes('متوصل')) { await sleep(1500); break; }
}
await r.screenshot({path:'/downloads/shot-recv.png'});
console.log(JSON.stringify({local,remote,code,errs:errs.slice(0,10)},null,1));
await browser.close();
