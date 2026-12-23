'use strict';

const $ = (s, r = document) => r.querySelector(s);
const el = (id) => document.getElementById(id);

/* =========================================================
   shared audio state
   ========================================================= */
const A = {
  ctx: null,
  stream: null,
  src: null,
  gain: null,
  analyser: null,
  msDest: null,
  audioEl: null,
  volume: 1,
  muted: false,
  feedbackGuard: false,
  inDevice: '',
  outDevice: '',
  wakeLock: null,
  running: false,
  localMode: false,
  meterEl: null,
  meterRAF: 0,
};

function ensureCtx() {
  if (!A.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    A.ctx = new AC({ latencyHint: 'interactive' });
  }
  if (A.ctx.state !== 'running') A.ctx.resume().catch(() => {});
  return A.ctx;
}

function setAudioSession() {
  // iOS 17+: keep output on the loudspeaker while the mic is open
  try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) {}
}

function stopStream() {
  if (A.stream) {
    A.stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
    A.stream = null;
  }
  if (A.src) { try { A.src.disconnect(); } catch (e) {} A.src = null; }
  if (A.gain) { try { A.gain.disconnect(); } catch (e) {} }
  if (A.analyser) { try { A.analyser.disconnect(); } catch (e) {} }
}

async function openMic() {
  const audio = {
    echoCancellation: A.feedbackGuard,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 1,
  };
  if (A.inDevice) audio.deviceId = { exact: A.inDevice };
  const old = A.stream;
  const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
  if (old) old.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
  A.stream = stream;
  await refreshDevices();
  return stream;
}

function applyGain() {
  if (!A.gain) return;
  const v = A.muted ? 0 : A.volume;
  A.gain.gain.value = A.localMode ? v : 0;
}

function routeOut() {
  const ctx = A.ctx;
  try { A.analyser.disconnect(); } catch (e) {}
  const wantSink = A.localMode && A.outDevice && A.audioEl && typeof A.audioEl.setSinkId === 'function';
  if (wantSink) {
    if (!A.msDest) A.msDest = ctx.createMediaStreamDestination();
    A.analyser.connect(A.msDest);
    if (A.audioEl.srcObject !== A.msDest.stream) A.audioEl.srcObject = A.msDest.stream;
    A.audioEl.play().catch(() => {});
    A.audioEl.setSinkId(A.outDevice).catch((err) => {
      say('localStatus', 'المخرج ده مش متاح على الجهاز — رجعنا للمخرج الافتراضي.', 'err');
      A.outDevice = '';
      el('outSel').value = '';
      routeOut();
    });
  } else {
    A.analyser.connect(ctx.destination);
  }
}

/* ---------- meters ---------- */
function setMeter(rms, peak) {
  const box = A.meterEl;
  if (!box) return;
  const pct = Math.min(100, Math.round(rms * 320));
  box.firstElementChild.style.width = pct + '%';
  box.classList.toggle('hot', peak > 0.92);
}

function startMeter(box) {
  A.meterEl = box;
  cancelAnimationFrame(A.meterRAF);
  if (!A.analyser) return;
  const buf = new Uint8Array(A.analyser.fftSize);
  const loop = () => {
    A.analyser.getByteTimeDomainData(buf);
    let peak = 0, sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    setMeter(Math.sqrt(sum / buf.length), peak);
    A.meterRAF = requestAnimationFrame(loop);
  };
  loop();
}

function stopMeter() {
  cancelAnimationFrame(A.meterRAF);
  A.meterRAF = 0;
  if (A.meterEl) { A.meterEl.firstElementChild.style.width = '0%'; A.meterEl.classList.remove('hot'); }
}

/* ---------- wake lock ---------- */
async function requestWakeLock() {
  const s = el('sWake');
  if (!('wakeLock' in navigator)) { if (s) s.textContent = 'مش مدعوم'; return; }
  try {
    A.wakeLock = await navigator.wakeLock.request('screen');
    if (s) s.textContent = 'ثابتة ✓';
    A.wakeLock.addEventListener('release', () => { if (s && A.running) s.textContent = 'اتقفلت'; });
  } catch (e) {
    if (s) s.textContent = 'مش متاح';
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && A.running) {
    if (A.ctx && A.ctx.state !== 'running') A.ctx.resume().catch(() => {});
    if (!A.wakeLock || A.wakeLock.released) requestWakeLock();
  }
});

/* ---------- devices ---------- */
function fillSelect(sel, list, current, fallbackLabel) {
  const keep = current || '';
  sel.innerHTML = '';
  const o0 = document.createElement('option');
  o0.value = '';
  o0.textContent = fallbackLabel;
  sel.appendChild(o0);
  list.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || ('جهاز ' + (i + 1));
    sel.appendChild(o);
  });
  sel.value = keep;
}

async function refreshDevices() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  let devs = [];
  try { devs = await navigator.mediaDevices.enumerateDevices(); } catch (e) { return; }
  const ins = devs.filter(d => d.kind === 'audioinput');
  const outs = devs.filter(d => d.kind === 'audiooutput');
  fillSelect(el('inSel'), ins, A.inDevice, 'تلقائي — مايك الموبايل');

  const sinkOk = !!(window.HTMLMediaElement && HTMLMediaElement.prototype.setSinkId);
  const hint = el('outHint');
  if (!sinkOk || outs.length === 0) {
    el('outSel').disabled = true;
    if (hint) hint.textContent = 'الجهاز ده مش بيسمح للموقع يختار مخرج الصوت. غيّر المخرج من زرار البلوتوث/الصوت في الموبايل نفسه.';
  } else {
    el('outSel').disabled = false;
    fillSelect(el('outSel'), outs, A.outDevice, 'مخرج الموبايل الافتراضي');
    if (hint) hint.textContent = 'لو الصوت مش طالع من السماعة الكبيرة، اختارها هنا.';
    const bt = outs.find(d => /bluetooth|headset|buds|airpods|jbl|anker|soundcore|سماعة|هيدفون/i.test(d.label || ''));
    const btn = el('btBtn');
    if (btn) {
      if (bt) { btn.classList.remove('hide'); btn.dataset.id = bt.deviceId; btn.textContent = '🎧 ' + bt.label; }
      else btn.classList.add('hide');
    }
  }
}

if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => { refreshDevices().catch(() => {}); });
}

/* ---------- helpers ---------- */
function say(id, text, cls) {
  const n = el(id);
  if (!n) return;
  n.textContent = text;
  n.className = 'status' + (cls ? ' ' + cls : '');
}

function show(id) {
  ['home', 'local', 'send', 'recv'].forEach(s => el(s).classList.toggle('hide', s !== id));
}

/* =========================================================
   LOCAL MODE: mic -> output on this device
   ========================================================= */
async function startLocal() {
  try {
    setAudioSession();
    const ctx = ensureCtx();
    await openMic();
    A.localMode = true;
    if (A.src) { try { A.src.disconnect(); } catch (e) {} }
    A.src = ctx.createMediaStreamSource(A.stream);
    if (!A.gain) A.gain = ctx.createGain();
    if (!A.analyser) {
      A.analyser = ctx.createAnalyser();
      A.analyser.fftSize = 1024;
      A.analyser.smoothingTimeConstant = 0.55;
    }
    // local path: mic -> volume -> meter -> output
    A.src.connect(A.gain);
    A.gain.connect(A.analyser);
    applyGain();
    routeOut();
    startMeter(el('inMeter'));
    requestWakeLock();
    A.running = true;
    el('localToggle').textContent = 'إيقاف المايك';
    el('localToggle').classList.add('off');
    say('localStatus', 'شغال ✓ اتكلم عادي.', 'ok');
    updateLocalStats();
    return true;
  } catch (e) {
    const msg = (e && e.name === 'NotAllowedError')
      ? 'الموقع مش مسموح له بالمايك. من إعدادات المتصفح: اسمح بالمايك، أو افتح الصفحة في كروم/سفاري.'
      : (e && e.name === 'NotFoundError')
        ? 'مفيش مايك متاح على الجهاز.'
        : 'مش قادر أشغّل المايك: ' + (e && e.message ? e.message : e);
    say('localStatus', msg, 'err');
    return false;
  }
}

function stopLocal() {
  stopStream();
  stopMeter();
  A.running = false;
  A.localMode = false;
  el('localToggle').textContent = 'شغّل المايك';
  el('localToggle').classList.remove('off');
  say('localStatus', 'متوقف.');
  if (A.wakeLock && A.wakeLock.release) { try { A.wakeLock.release(); } catch (e) {} A.wakeLock = null; }
  el('sOut').textContent = '—';
  el('sState').textContent = '—';
}

let localTimer = 0;
function updateLocalStats() {
  clearInterval(localTimer);
  localTimer = setInterval(() => {
    if (!A.ctx || !A.running || !A.localMode) return;
    const base = A.ctx.baseLatency || 0;
    const out = A.ctx.outputLatency || 0;
    el('sOut').textContent = Math.round((base + out) * 1000) + ' ms';
    el('sState').textContent = A.ctx.state === 'running' ? 'شغال' : A.ctx.state;
  }, 600);
}

/* =========================================================
   REMOTE MODE: WebRTC over wifi, signalling on a public MQTT broker
   ========================================================= */
const SIG = {
  client: null,
  code: '',
  role: null,
  pc: null,
  connected: false,
  helloTimer: 0,
  offerBusy: false,
  statsTimer: 0,
};

const BROKERS = ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];

function topicFor(code) { return 'miclink1/' + code; }

function makeCode() {
  let n = '';
  const b = new Uint32Array(1);
  (window.crypto || window.msCrypto).getRandomValues(b);
  n = String(b[0] % 1000000).padStart(6, '0');
  return n;
}

function mqttConnect() {
  return new Promise((resolve, reject) => {
    if (typeof mqtt === 'undefined') return reject(new Error('مكتبة الاتصال مش محمّلة'));
    let i = 0;
    const attempt = () => {
      if (i >= BROKERS.length) return reject(new Error('تعذر الوصول لسيرفر التوصيل'));
      const url = BROKERS[i++];
      let settled = false;
      let c;
      try {
        c = mqtt.connect(url, {
          clientId: 'ml' + Math.random().toString(16).slice(2, 12),
          connectTimeout: 6000,
          reconnectPeriod: 0,
          clean: true,
          keepalive: 30,
        });
      } catch (e) { return attempt(); }
      const ok = () => {
        if (settled) return;
        settled = true;
        c.removeListener('close', bad);
        resolve(c);
      };
      const bad = () => {
        if (settled) return;
        settled = true;
        try { c.end(true); } catch (e) {}
        attempt();
      };
      c.once('connect', ok);
      c.once('error', bad);
      c.once('close', bad);
      setTimeout(() => { if (!settled) bad(); }, 7000);
    };
    attempt();
  });
}

function sigSend(obj) {
  if (!SIG.client) return;
  obj.id = SIG.client.options.clientId;
  try {
    SIG.client.publish(topicFor(SIG.code), JSON.stringify(obj), { qos: 0 });
  } catch (e) {}
}

async function joinSignalling(code, role, onMsg) {
  const c = await mqttConnect();
  SIG.client = c;
  SIG.code = code;
  SIG.role = role;
  await new Promise((res, rej) => {
    c.subscribe(topicFor(code), { qos: 0 }, (err) => err ? rej(err) : res());
    setTimeout(res, 3000);
  });
  c.on('message', (t, payload) => {
    let m;
    try { m = JSON.parse(payload.toString()); } catch (e) { return; }
    if (!m || m.id === c.options.clientId) return;
    onMsg(m);
  });
  c.on('close', () => {
    if (SIG.role) say(SIG.role === 'tx' ? 'sendStatus' : 'recvStatus', 'الاتصال بالسيرفر اتقطع.', 'err');
  });
  return c;
}

function newPC() {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }],
    bundlePolicy: 'max-bundle',
  });
  const tag = SIG.role === 'tx' ? 'sConn' : 'rConn';
  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    const map = { new: 'مستني', connecting: 'بيتصل…', connected: 'متوصل ✓', disconnected: 'انقطع', failed: 'فشل', closed: 'مقفول' };
    const n = el(tag);
    if (n) n.textContent = map[st] || st;
    if (st === 'connected') {
      SIG.connected = true;
      clearInterval(SIG.helloTimer);
      if (SIG.role === 'tx') say('sendStatus', 'متوصل ✓ الصوت شغال.', 'ok');
      else say('recvStatus', 'متوصل ✓ بتسمع دلوقتي.', 'ok');
      startStats();
    }
    if (st === 'failed' || st === 'disconnected') {
      SIG.connected = false;
      if (SIG.role === 'rx') startHello();
    }
  };
  return pc;
}

function waitIce(pc, ms = 2500) {
  return new Promise(res => {
    if (pc.iceGatheringState === 'complete') return res();
    let done = false;
    const finish = () => { if (done) return; done = true; pc.removeEventListener('icegatheringstatechange', chk); res(); };
    const chk = () => { if (pc.iceGatheringState === 'complete') finish(); };
    pc.addEventListener('icegatheringstatechange', chk);
    setTimeout(finish, ms);
  });
}

function tuneSdp(sdp) {
  try {
    sdp = sdp.replace(/(a=fmtp:\d+ [^\r\n]*minptime=)\d+/g, '$1' + '10');
    if (!/\r\na=ptime:/.test(sdp)) sdp = sdp.replace(/(m=audio [^\r\n]*\r\n)/, '$1a=ptime:10\r\n');
  } catch (e) {}
  return sdp;
}

function lowLatencyReceivers(pc) {
  pc.getReceivers().forEach(r => {
    try { r.jitterBufferTarget = 0; } catch (e) {}
    try { r.playoutDelayHint = 0; } catch (e) {}
  });
}

/* ---------- sender ---------- */
async function startSend() {
  try {
    setAudioSession();
    const ctx = ensureCtx();
    await openMic();
    A.localMode = false;
    if (A.src) { try { A.src.disconnect(); } catch (e) {} }
    A.src = ctx.createMediaStreamSource(A.stream);
    if (!A.gain) A.gain = ctx.createGain();
    if (!A.analyser) {
      A.analyser = ctx.createAnalyser();
      A.analyser.fftSize = 1024;
      A.analyser.smoothingTimeConstant = 0.55;
    }
    // sender path: mic -> meter -> silent sink (keeps the graph alive, no local echo)
    A.gain.gain.value = 0;
    A.src.connect(A.analyser);
    A.analyser.connect(A.gain);
    A.gain.connect(ctx.destination);
    startMeter(el('sendMeter'));
    A.running = true;
    requestWakeLock();

    SIG.code = el('code').textContent.trim();
    say('sendStatus', 'بفتح قناة التوصيل…');
    await joinSignalling(SIG.code, 'tx', onSenderMsg);
    say('sendStatus', 'الكود ' + SIG.code + ' — مستني الجهاز التاني.', 'ok');
    el('sendToggle').textContent = 'إيقاف البث';
    el('sendToggle').classList.add('off');
    el('codePill').textContent = 'الكود شغال';
    el('codePill').classList.add('on');
    return true;
  } catch (e) {
    say('sendStatus', 'مش قادر أبدأ: ' + (e && e.message ? e.message : e), 'err');
    return false;
  }
}

async function onSenderMsg(m) {
  if (m.t === 'hello') {
    if (SIG.connected || SIG.offerBusy) return;
    SIG.offerBusy = true;
    try {
      const pc = newPC();
      SIG.pc = pc;
      A.stream.getAudioTracks().forEach(t => pc.addTrack(t, A.stream));
      const offer = await pc.createOffer();
      offer.sdp = tuneSdp(offer.sdp);
      await pc.setLocalDescription(offer);
      await waitIce(pc);
      sigSend({ t: 'offer', sdp: pc.localDescription.sdp });
      say('sendStatus', 'الجهاز التاني لقي الكود — بوصّل…');
    } catch (e) {
      say('sendStatus', 'فشل التوصيل: ' + (e && e.message ? e.message : e), 'err');
    } finally {
      SIG.offerBusy = false;
    }
  } else if (m.t === 'answer') {
    if (!SIG.pc || SIG.pc.signalingState === 'stable') return;
    try { await SIG.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }); }
    catch (e) { say('sendStatus', 'فشل استكمال التوصيل.', 'err'); }
  }
}

function stopSend() {
  clearInterval(SIG.helloTimer);
  clearInterval(SIG.statsTimer);
  if (SIG.pc) { try { SIG.pc.close(); } catch (e) {} SIG.pc = null; }
  if (SIG.client) { try { sigSend({ t: 'bye' }); SIG.client.end(true); } catch (e) {} SIG.client = null; }
  SIG.connected = false;
  stopStream();
  stopMeter();
  A.running = false;
  el('sendToggle').textContent = 'شغّل المايك وابدأ البث';
  el('sendToggle').classList.remove('off');
  el('codePill').textContent = 'الكود';
  el('codePill').classList.remove('on');
  say('sendStatus', 'متوقف.');
  el('sConn').textContent = '—';
  el('sRtt').textContent = '—';
}

/* ---------- receiver ---------- */
async function startRecv() {
  const code = (el('codeIn').value || '').replace(/\D/g, '').slice(0, 6);
  if (code.length !== 6) { say('recvStatus', 'اكتب الكود ٦ أرقام.', 'err'); return false; }
  try {
    ensureCtx();
    say('recvStatus', 'بفتح قناة التوصيل…');
    SIG.code = code;
    await joinSignalling(code, 'rx', onRecvMsg);
    el('recvToggle').textContent = 'إلغاء';
    el('recvToggle').classList.add('off');
    startHello();
    say('recvStatus', 'مستني الموبايل يبدأ البث…', 'ok');
    return true;
  } catch (e) {
    say('recvStatus', 'مش قادر أتصل: ' + (e && e.message ? e.message : e), 'err');
    return false;
  }
}

function startHello() {
  clearInterval(SIG.helloTimer);
  const tick = () => { if (!SIG.connected) sigSend({ t: 'hello' }); };
  tick();
  SIG.helloTimer = setInterval(tick, 1400);
}

async function onRecvMsg(m) {
  if (m.t === 'offer') {
    if (SIG.connected) return;
    try {
      if (SIG.pc) { try { SIG.pc.close(); } catch (e) {} }
      const pc = newPC();
      SIG.pc = pc;
      pc.ontrack = (ev) => {
        lowLatencyReceivers(pc);
        const stream = (ev.streams && ev.streams[0]) ? ev.streams[0] : new MediaStream([ev.track]);
        attachRemote(stream);
      };
      await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
      const ans = await pc.createAnswer();
      ans.sdp = tuneSdp(ans.sdp);
      await pc.setLocalDescription(ans);
      await waitIce(pc);
      sigSend({ t: 'answer', sdp: pc.localDescription.sdp });
      lowLatencyReceivers(pc);
      say('recvStatus', 'لاقيت الموبايل — بوصّل…');
    } catch (e) {
      say('recvStatus', 'فشل التوصيل: ' + (e && e.message ? e.message : e), 'err');
    }
  }
}

function attachRemote(stream) {
  const ctx = ensureCtx();
  A.remoteStream = stream;
  A.src = ctx.createMediaStreamSource(stream);
  if (!A.gain) A.gain = ctx.createGain();
  if (!A.analyser) {
    A.analyser = ctx.createAnalyser();
    A.analyser.fftSize = 1024;
    A.analyser.smoothingTimeConstant = 0.55;
  }
  A.gain.gain.value = A.volume;
  A.src.connect(A.gain);
  A.gain.connect(A.analyser);
  A.analyser.connect(ctx.destination);
  startMeter(el('recvMeter'));
  A.running = true;
}

function stopRecv() {
  clearInterval(SIG.helloTimer);
  clearInterval(SIG.statsTimer);
  if (SIG.pc) { try { SIG.pc.close(); } catch (e) {} SIG.pc = null; }
  if (SIG.client) { try { SIG.client.end(true); } catch (e) {} SIG.client = null; }
  SIG.connected = false;
  stopStream();
  stopMeter();
  A.running = false;
  el('recvToggle').textContent = 'اتصل';
  el('recvToggle').classList.remove('off');
  say('recvStatus', 'متوقف.');
  el('rConn').textContent = '—';
  el('rRtt').textContent = '—';
  el('rJit').textContent = '—';
}

/* ---------- stats ---------- */
function startStats() {
  clearInterval(SIG.statsTimer);
  SIG.statsTimer = setInterval(async () => {
    const pc = SIG.pc;
    if (!pc) return;
    let rtt = null, jit = null;
    try {
      const stats = await pc.getStats();
      stats.forEach(r => {
        if (r.type === 'candidate-pair' && (r.selected || r.nominated) && r.currentRoundTripTime != null) {
          rtt = r.currentRoundTripTime;
        }
        if (r.type === 'inbound-rtp' && r.kind === 'audio' && r.jitterBufferEmittedCount) {
          jit = r.jitterBufferDelay / r.jitterBufferEmittedCount;
        }
      });
    } catch (e) {}
    const rttTxt = rtt == null ? '—' : Math.round(rtt * 1000) + ' ms';
    if (SIG.role === 'tx') {
      el('sRtt').textContent = rttTxt;
    } else {
      el('rRtt').textContent = rttTxt;
      el('rJit').textContent = jit == null ? '—' : Math.round(jit * 1000) + ' ms';
    }
  }, 1500);
}

/* =========================================================
   wiring
   ========================================================= */
function init() {
  // audio element used when a specific output device is chosen
  A.audioEl = new Audio();
  A.audioEl.autoplay = true;
  A.audioEl.setAttribute('playsinline', '');
  A.audioEl.setAttribute('webkit-playsinline', '');
  document.body.appendChild(A.audioEl);

  el('goLocal').onclick = () => { show('local'); refreshDevices().catch(() => {}); };
  el('goSend').onclick = () => {
    el('code').textContent = makeCode();
    show('send');
  };
  el('goRecv').onclick = () => { show('recv'); el('codeIn').focus(); };
  document.querySelectorAll('[data-home]').forEach(b => {
    b.onclick = () => {
      if (A.running && el('local').classList.contains('hide') === false) stopLocal();
      if (SIG.client) { SIG.role === 'tx' ? stopSend() : stopRecv(); }
      show('home');
    };
  });

  el('localToggle').onclick = async () => {
    if (A.running && A.localMode) { stopLocal(); return; }
    el('localToggle').disabled = true;
    await startLocal();
    el('localToggle').disabled = false;
  };

  el('inSel').onchange = async (e) => {
    A.inDevice = e.target.value;
    if (A.running && A.localMode) { await startLocal(); }
    else if (A.running && SIG.role === 'tx') {
      say('sendStatus', 'غيّرت المايك — وقف البث وابدأه تاني.', 'err');
    }
  };

  el('outSel').onchange = (e) => {
    A.outDevice = e.target.value;
    if (A.running && A.localMode) routeOut();
  };

  el('vol').oninput = (e) => {
    A.volume = Number(e.target.value) / 100;
    el('volLbl').textContent = e.target.value + '%';
    if (A.localMode) applyGain();
    if (SIG.role === 'rx' && A.gain && !A.muted) A.gain.gain.value = A.volume;
  };

  el('rvol').oninput = (e) => {
    const v = Number(e.target.value) / 100;
    el('rvolLbl').textContent = e.target.value + '%';
    if (A.gain && SIG.role === 'rx') A.gain.gain.value = v;
  };

  el('mute').onchange = (e) => {
    A.muted = e.target.checked;
    if (A.localMode) applyGain();
    else if (SIG.role === 'tx' && A.stream) {
      A.stream.getAudioTracks().forEach(t => { t.enabled = !A.muted; });
    }
  };

  el('agc').onchange = async (e) => {
    A.feedbackGuard = e.target.checked;
    if (A.running && A.localMode) {
      say('localStatus', 'بعيد التشغيل بالوضع الجديد…');
      await startLocal();
    }
  };

  el('sendToggle').onclick = async () => {
    if (SIG.client) { stopSend(); return; }
    el('sendToggle').disabled = true;
    await startSend();
    el('sendToggle').disabled = false;
  };

  el('recvToggle').onclick = async () => {
    if (SIG.client) { stopRecv(); return; }
    el('recvToggle').disabled = true;
    await startRecv();
    el('recvToggle').disabled = false;
  };

  el('codeIn').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  });

  const btBtn = el('btBtn');
  if (btBtn) {
    btBtn.onclick = () => {
      const id = btBtn.dataset.id;
      if (!id) return;
      A.outDevice = id;
      el('outSel').value = id;
      if (A.running && A.localMode) routeOut();
      else say('localStatus', 'هيتطبّق لما تشغّل المايك.', 'ok');
    };
  }
  const fb = el('recvFallback');
  if (fb) {
    fb.onclick = () => {
      if (!A.remoteStream) { say('recvStatus', 'لسه مفيش صوت واصل.', 'err'); return; }
      try { A.analyser.disconnect(); } catch (e) {}
      A.audioEl.srcObject = A.remoteStream;
      A.audioEl.play().then(() => say('recvStatus', 'شغّلت الصوت من المسار الاحتياطي.', 'ok'))
        .catch(() => say('recvStatus', 'المتصفح رافض يشغّل الصوت — دوس تاني.', 'err'));
    };
  }
  document.addEventListener('click', () => {
    if (A.ctx && A.ctx.state !== 'running') A.ctx.resume().catch(() => {});
  });

  refreshDevices().catch(() => {});
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
