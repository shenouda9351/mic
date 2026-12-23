import puppeteer from 'puppeteer';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const WAV=process.argv[2]||'/tmp/weak.wav';
const URL=process.argv[3]||'http://localhost:8099/';
const VOL=process.argv[4]||'160';
const AGC=process.argv[5]!=='off';
const browser=await puppeteer.launch({headless:'new',args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+WAV,'--autoplay-policy=no-user-gesture-required']});
const p=await browser.newPage();
const errs=[]; p.on('pageerror',e=>errs.push(e.message));
await p.goto(URL,{waitUntil:'networkidle2'});
await p.click('#goLocal');
if(VOL!=='160') await p.evaluate((v)=>{const s=document.getElementById('vol');s.value=v;s.dispatchEvent(new Event('input'));},VOL);
if(!AGC) await p.evaluate(()=>{document.getElementById('agc').click();});
await p.click('#localToggle');
await sleep(4000);
const m=await p.evaluate(async()=>{
  if(typeof A==='undefined'||!A.analyser) return {err:'no A'};
  const read=async(node,iters)=>{const b=new Float32Array(1024);let peak=0,sum=0,n=0;
    for(let k=0;k<iters;k++){await new Promise(r=>setTimeout(r,50));node.getFloatTimeDomainData(b);
      for(let i=0;i<b.length;i++){const v=b[i];sum+=v*v;n++;if(Math.abs(v)>peak)peak=Math.abs(v);}}
    const rms=Math.sqrt(sum/n); return {rms:+rms.toFixed(4),db:+(20*Math.log10(rms+1e-9)).toFixed(1),peak:+peak.toFixed(3)};};
  const out=await read(A.analyser,24);
  const inp=A.inAnalyser? await read(A.inAnalyser,10):null;
  return {in:inp,out,boost:+A.agc.boost.toFixed(2),vol:+A.volGain.gain.value.toFixed(2),
    agcOn:A.agc.on, meter:document.getElementById('inMeter').firstElementChild.style.width,
    hot:document.getElementById('inMeter').classList.contains('hot'),
    boostLbl:document.getElementById('sBoost').textContent,
    clip: out.peak>0.999};
});
console.log(JSON.stringify({wav:WAV.split('/').pop(),vol:VOL,agc:AGC,...m,errs},null,0));
await browser.close();
