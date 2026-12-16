'use strict';
/* ============================================================
   Gringo Online — voz, câmara e definições de dispositivos.
   (carrega depois de app.js: usa $, S, joined, socket, toast, Sound, Prefs, openModal, render)
   ============================================================ */

/* Jogadores silenciados só para mim (guardado pelo nome, assim vale em todas as salas) */
const LocalMute = {
  set: new Set(Prefs.readList('gringo_localmute')),
  key: (name) => String(name || '').trim().toLowerCase(),
  has(name) { return this.set.has(this.key(name)); },
  toggle(name) {
    const k = this.key(name);
    if (this.set.has(k)) this.set.delete(k); else this.set.add(k);
    Prefs.writeList('gringo_localmute', [...this.set]);
  },
};

const Voice = (() => {
  let active = false;      // estou na voz
  let muted = false;       // silêncio total (botão do microfone / tecla M)
  let pttHeld = false;     // estou a segurar a tecla de falar
  let stream = null;       // o meu microfone
  let ctx = null;          // AudioContext só para medir quem fala
  let ice = [];
  let pollTimer = null;
  let statsTimer = null;
  const peers = new Map();   // socketId -> { pc, audio, q, asender, vsender, stream, link, prev }
  const meters = new Map();  // 'me' | socketId -> { an, buf, last, src }
  const speaking = new Set();
  let box = null;
  let camTrack = null;     // a minha câmara (null = desligada)
  let myCamStream = null;
  const tiles = new Map(); // 'me' | socketId -> { el, video, key } (persistem entre renders: mover um vídeo pausa-o)
  let bigKey = null;       // câmara em ponto grande
  let captureKey = false;  // a escolher a tecla de falar

  const nameOf = (sid) => {
    const p = S && S.players.find((x) => x.sid === sid);
    return p ? p.name : 'um jogador';
  };
  const signal = (to, data) => socket.emit('voz:sinal', { to, data });
  const micEnabled = () => !muted && (!Prefs.get('ptt') || pttHeld);
  const gum = (c) => navigator.mediaDevices.getUserMedia(c);
  const keyLabel = (code) => ({ Space: 'Espaço', ShiftLeft: 'Shift', ControlLeft: 'Ctrl', Backquote: '´' }[code]
    || String(code).replace(/^Key|^Digit/, ''));

  /* ---------------- Dispositivos ---------------- */
  async function getAudio() {
    const base = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const id = Prefs.get('micId');
    try {
      return await gum({ audio: id ? { ...base, deviceId: { exact: id } } : base });
    } catch (e) {
      if (id && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
        Prefs.set('micId', '');
        toast('O microfone escolhido já não está ligado. Passei para o do sistema.', 'info', '🎙️');
        return gum({ audio: base });
      }
      throw e;
    }
  }
  async function getVideo() {
    const base = { width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 20 } };
    const id = Prefs.get('camId');
    try {
      return await gum({ video: id ? { ...base, deviceId: { exact: id } } : base });
    } catch (e) {
      if (id && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
        Prefs.set('camId', '');
        toast('A câmara escolhida já não está ligada. Passei para a do sistema.', 'info', '📷');
        return gum({ video: base });
      }
      throw e;
    }
  }

  async function switchMic() {
    if (!active || !stream) return;
    try {
      const ns = await getAudio();
      const nt = ns.getAudioTracks()[0];
      const old = stream.getAudioTracks()[0];
      peers.forEach((p) => { if (p.asender) p.asender.replaceTrack(nt).catch(() => {}); });
      if (old) { stream.removeTrack(old); old.stop(); }
      stream.addTrack(nt);
      const m = meters.get('me');
      if (m && m.src) { try { m.src.disconnect(); } catch (e) { /* ok */ } }
      meters.delete('me');
      meter('me', stream);
      applyMic();
      toast('Microfone mudado.', 'success', '🎙️');
    } catch (e) {
      toast('Não consegui usar esse microfone.', 'error', '🎙️');
    }
  }

  async function switchCam() {
    if (!active || !camTrack) return;
    try {
      const vs = await getVideo();
      const nt = vs.getVideoTracks()[0];
      const old = camTrack;
      old.onended = null;
      camTrack = nt;
      myCamStream = null;
      nt.onended = () => camOff();
      peers.forEach((p) => setCam(p, nt));
      old.stop();
      paint();
    } catch (e) {
      toast('Não consegui usar essa câmara.', 'error', '📷');
    }
  }

  const canPickSpeaker = () => typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  function applySpeaker(a) {
    const id = Prefs.get('spkId');
    if (canPickSpeaker() && a && id) a.setSinkId(id).catch(() => { /* dispositivo desapareceu: fica o do sistema */ });
  }
  function switchSpeaker() {
    peers.forEach((p) => applySpeaker(p.audio));
    if (canPickSpeaker() && !Prefs.get('spkId')) peers.forEach((p) => { if (p.audio) p.audio.setSinkId('').catch(() => {}); });
  }

  /* ---------------- Medidor de quem fala ---------------- */
  function meter(key, ms) {
    try {
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      const src = ctx.createMediaStreamSource(ms);
      src.connect(an);
      meters.set(key, { an, buf: new Uint8Array(an.fftSize), last: 0, src });
    } catch (e) { /* sem medidor: só não há anel verde */ }
  }

  function poll() {
    const now = Date.now();
    let changed = false;
    meters.forEach((m, key) => {
      m.an.getByteTimeDomainData(m.buf);
      let sum = 0;
      for (let i = 0; i < m.buf.length; i++) { const v = (m.buf[i] - 128) / 128; sum += v * v; }
      if (Math.sqrt(sum / m.buf.length) > 0.03) m.last = now;
      const on = now - m.last < 350 && !(key === 'me' && !micEnabled());
      if (on !== speaking.has(key)) { on ? speaking.add(key) : speaking.delete(key); changed = true; }
    });
    if (changed) paint();
  }

  /* ---------------- Qualidade das ligações de voz ---------------- */
  async function statsTick() {
    let changed = false;
    for (const [, peer] of peers) {
      const st = peer.pc.connectionState;
      let level = 'good', rtt = null, loss = 0, jitter = 0;
      if (st === 'failed' || st === 'disconnected') level = 'bad';
      else if (st !== 'connected') { if (!peer.link || peer.link.level !== 'unk') changed = true; peer.link = { level: 'unk' }; continue; }
      try {
        const rep = await peer.pc.getStats();
        let lost = 0, recv = 0;
        rep.forEach((r) => {
          if (r.type === 'candidate-pair' && (r.nominated || r.selected) && r.state === 'succeeded' && typeof r.currentRoundTripTime === 'number') rtt = r.currentRoundTripTime * 1000;
          if (r.type === 'inbound-rtp' && r.kind === 'audio') { lost = r.packetsLost || 0; recv = r.packetsReceived || 0; jitter = (r.jitter || 0) * 1000; }
        });
        const pv = peer.prev || { lost, recv };
        const dl = Math.max(0, lost - pv.lost), dr = Math.max(0, recv - pv.recv);
        peer.prev = { lost, recv };
        loss = dl + dr > 0 ? (100 * dl) / (dl + dr) : 0;
        if (level !== 'bad') {
          if (loss > 8 || (rtt !== null && rtt > 500)) level = 'bad';
          else if (loss > 2.5 || (rtt !== null && rtt > 250) || jitter > 60) level = 'warn';
        }
      } catch (e) { /* sem estatísticas */ }
      if (!peer.link || peer.link.level !== level) changed = true;
      peer.link = { level, rtt, loss, jitter };
    }
    if (changed) { paint(); render(); }
  }

  /* ---------------- Botões do topo e desenho ---------------- */
  function paint() {
    const b = $('micBtn');
    const ptt = Prefs.get('ptt');
    b.classList.toggle('on', active && micEnabled() && (!ptt || pttHeld));
    b.classList.toggle('muted', active && muted);
    b.classList.toggle('ptt', active && ptt && !muted);
    b.dataset.key = keyLabel(Prefs.get('pttKey'));
    b.title = !active ? 'Ativar voz'
      : muted ? 'Voz silenciada (clica para voltar a falar)'
        : ptt ? `Mantém premido (ou a tecla ${keyLabel(Prefs.get('pttKey'))}) para falar`
          : 'A falar (clica para silenciar)';
    $('micOffBtn').classList.toggle('hidden', !active);
    $('camBtn').classList.toggle('hidden', !active);
    $('camBtn').classList.toggle('on', !!camTrack);
    $('camBtn').title = camTrack ? 'Desligar câmara' : 'Ligar câmara';
    if (!S) return;
    renderDock();
    document.querySelectorAll('.seat-head .avatar[data-pi], .lobby-player .avatar[data-pi], .score-row .avatar[data-pi]').forEach((a) => {
      const p = S.players[+a.dataset.pi];
      if (!p) return;
      const isMe = +a.dataset.pi === S.me;
      a.classList.toggle('has-voice', !!p.voice);
      a.classList.toggle('voice-muted', !!p.voice && !!p.muted);
      a.classList.toggle('speaking', !!p.voice && !p.muted && speaking.has(isMe ? 'me' : p.sid));
    });
    // silenciados só para mim
    peers.forEach((peer, sid) => { if (peer.audio) peer.audio.muted = LocalMute.has(nameOf(sid)); });
  }

  /* ---------------- Câmaras ---------------- */
  const camStream = () => (myCamStream && myCamStream.getVideoTracks()[0] === camTrack ? myCamStream : (myCamStream = new MediaStream([camTrack])));
  const tableMode = () => Prefs.get('camMode') === 'table' && S && S.phase !== 'lobby' && !S.spectator;

  function removeTile(key) {
    const t = tiles.get(key);
    if (!t) return;
    tiles.delete(key);
    if (bigKey === key) setBig(null);
    t.video.srcObject = null;
    t.el.remove();
  }

  function setBig(key) {
    bigKey = key;
    tiles.forEach((t, k) => t.el.classList.toggle('big', k === key));
    $('camBackdrop').classList.toggle('hidden', !key);
    positionTiles();
  }

  function makeTile(key) {
    const el = document.createElement('div');
    el.className = 'vtile' + (key === 'me' ? ' me' : '');
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;      // o som sai pelo <audio>; aqui só interessa a imagem
    video.playsInline = true;
    el.appendChild(video);
    el.appendChild(Object.assign(document.createElement('span'), { className: 'vname' }));
    el.appendChild(Object.assign(document.createElement('span'), { className: 'vmute', textContent: '🔇' }));
    el.appendChild(Object.assign(document.createElement('span'), { className: 'qdot vq' }));
    if (key !== 'me') {
      const lm = Object.assign(document.createElement('button'), { className: 'vlm', type: 'button' });
      lm.addEventListener('click', (e) => { e.stopPropagation(); toggleLocalMute(nameOf(key)); });
      el.appendChild(lm);
    }
    el.title = 'Clica para ampliar';
    el.addEventListener('click', () => setBig(bigKey === key ? null : key));
    return { el, video, key };
  }

  function renderDock() {
    const dock = $('videoDock');
    const layer = $('camLayer');
    const table = tableMode();
    const want = new Map(); // chave -> { stream, name, muted, i }
    S.players.forEach((p, i) => {
      if (!p.voice || !p.cam) return;
      if (i === S.me) {
        if (camTrack) want.set('me', { stream: camStream(), name: p.name + ' (tu)', muted: p.muted, i });
      } else {
        const peer = p.sid && peers.get(p.sid);
        if (peer && peer.stream && peer.stream.getVideoTracks().length) want.set(p.sid, { stream: peer.stream, name: p.name, muted: p.muted, i });
      }
    });
    [...tiles.keys()].forEach((k) => { if (!want.has(k)) removeTile(k); });
    want.forEach((w, key) => {
      let t = tiles.get(key);
      if (!t) { t = makeTile(key); tiles.set(key, t); }
      const parent = table ? layer : dock;
      if (t.el.parentNode !== parent) {
        parent.appendChild(t.el);
        t.el.classList.toggle('floating', table);
        if (!table) t.el.removeAttribute('style');
      }
      if (t.video.srcObject !== w.stream) t.video.srcObject = w.stream;
      if (t.video.paused) t.video.play().catch(() => {});
      t.el.querySelector('.vname').textContent = w.name;
      t.el.querySelector('.vmute').style.display = w.muted ? '' : 'none';
      t.el.classList.toggle('speaking', speaking.has(key) && !w.muted);
      t.el.classList.toggle('locmuted', key !== 'me' && LocalMute.has(w.name));
      const lm = t.el.querySelector('.vlm');
      if (lm) lm.textContent = LocalMute.has(w.name) ? '🔊 Voltar a ouvir' : '🔇 Silenciar só para mim';
      const q = qualityOf(w.i);
      const vq = t.el.querySelector('.vq');
      vq.className = 'qdot vq q-' + q.level;
      vq.title = q.text;
      t.i = w.i;
    });
    dock.classList.toggle('hidden', table || want.size === 0);
    positionTiles();
  }

  // Em "câmara na mesa": cada vídeo fica por cima do avatar do jogador, sem sair do sítio no DOM
  let posQueued = false;
  function positionTiles() {
    if (posQueued) return;
    posQueued = true;
    requestAnimationFrame(() => {
      posQueued = false;
      if (!S) return;
      tiles.forEach((t, key) => {
        if (!t.el.classList.contains('floating') || t.el.classList.contains('big')) return;
        const i = key === 'me' ? S.me : S.players.findIndex((p) => p.sid === key);
        const a = i >= 0 && document.querySelector(`.seat-head .avatar[data-pi="${i}"]`);
        const r = a && a.getBoundingClientRect();
        if (!r || !r.width) { t.el.style.display = 'none'; return; }
        t.el.style.display = '';
        t.el.style.left = r.left + 'px';
        t.el.style.top = r.top + 'px';
        t.el.style.width = r.width + 'px';
        t.el.style.height = r.height + 'px';
      });
    });
  }
  window.addEventListener('resize', positionTiles);
  window.addEventListener('scroll', positionTiles, { passive: true, capture: true });
  $('camBackdrop').addEventListener('click', () => setBig(null));

  async function camOn() {
    if (!active || camTrack) return;
    $('camBtn').classList.add('busy');
    try {
      const vs = await getVideo();
      camTrack = vs.getVideoTracks()[0];
    } catch (e) {
      $('camBtn').classList.remove('busy');
      toast(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
        ? 'O browser bloqueou a câmara. Permite-a no cadeado ao lado do endereço.'
        : e && e.name === 'NotFoundError' ? 'Não encontrei nenhuma câmara.' : 'Não consegui abrir a câmara.', 'error', '📷');
      return;
    }
    $('camBtn').classList.remove('busy');
    camTrack.onended = () => camOff(); // alguém desligou a câmara no sistema
    peers.forEach((peer) => setCam(peer, camTrack));
    socket.emit('voz:cam', true);
    paint();
  }

  function camOff(tell = true) {
    if (!camTrack) return;
    const t = camTrack;
    camTrack = null;
    t.onended = null;
    t.stop();
    myCamStream = null;
    peers.forEach((peer) => setCam(peer, null));
    if (tell && active) socket.emit('voz:cam', false);
    removeTile('me');
    paint();
  }

  /* ---------------- Ligações WebRTC ---------------- */
  function closePeer(sid) {
    const peer = peers.get(sid);
    if (!peer) return;
    peers.delete(sid);
    try { peer.pc.close(); } catch (e) { /* ok */ }
    if (peer.audio) { peer.audio.srcObject = null; peer.audio.remove(); }
    const m = meters.get(sid);
    if (m && m.src) { try { m.src.disconnect(); } catch (e) { /* ok */ } }
    meters.delete(sid);
    speaking.delete(sid);
    removeTile(sid);
  }

  // Vídeo pequeno e leve: com até 5 ligações, o upload de quem joga em casa agradece
  function limitVideo(peer) {
    try {
      const prm = peer.vsender.getParameters();
      if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
      prm.encodings[0].maxBitrate = 250000;
      prm.encodings[0].maxFramerate = 15;
      peer.vsender.setParameters(prm).catch(() => {});
    } catch (e) { /* ainda sem negociação: tenta-se de novo quando ligar */ }
  }

  // Põe (ou tira, com null) a minha câmara numa ligação
  function setCam(peer, track) {
    if (!peer.vsender) return;
    peer.vsender.replaceTrack(track).then(() => { if (track) limitVideo(peer); }).catch(() => {});
  }

  function makePeer(sid, initiator) {
    const pc = new RTCPeerConnection({ iceServers: ice });
    const peer = { pc, audio: null, q: Promise.resolve(), link: { level: 'unk' } };
    peers.set(sid, peer);
    stream.getTracks().forEach((t) => {
      const sender = pc.addTrack(t, stream);
      if (t.kind === 'audio') peer.asender = sender;
    });
    // Linha de vídeo sempre presente: ligar/desligar a câmara é só trocar a faixa (sem renegociar).
    // Quem oferece cria-a aqui; quem responde apanha a que vem na oferta (ver 'voz:sinal').
    if (initiator) {
      peer.vsender = pc.addTransceiver('video', { direction: 'sendrecv', streams: [stream] }).sender;
      if (camTrack) setCam(peer, camTrack);
    }
    pc.onicecandidate = (e) => { if (e.candidate) signal(sid, { c: e.candidate }); };
    pc.ontrack = (e) => {
      // O áudio e o vídeo do mesmo jogador chegam no mesmo "stream"
      let ms = e.streams[0];
      if (!ms) { ms = peer.stream || (peer.stream = new MediaStream()); ms.addTrack(e.track); }
      peer.stream = ms;
      if (e.track.kind === 'audio' && !peer.audio) {
        const a = document.createElement('audio');
        a.autoplay = true;
        a.srcObject = ms;
        a.muted = LocalMute.has(nameOf(sid));
        box.appendChild(a);
        applySpeaker(a);
        a.play().catch(() => {});
        peer.audio = a;
        meter(sid, ms);
      }
      paint();
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected' && camTrack) limitVideo(peer);
      if (pc.connectionState === 'failed' && peers.get(sid) === peer) {
        toast(`Não foi possível ligar a voz com ${nameOf(sid)}. A rede pode estar a bloquear (falta um servidor TURN).`, 'error', '🎙️');
        closePeer(sid);
      }
    };
    return peer;
  }

  socket.on('voz:sinal', ({ from, data }) => {
    if (!active || !data) return;
    let peer = peers.get(from);
    if (data.sdp && data.sdp.type === 'offer') {
      if (peer) closePeer(from); // oferta nova: recomeçar limpo
      peer = makePeer(from, false);
    }
    if (!peer) return;
    // As mensagens são tratadas por ordem (as "candidatas" podem chegar enquanto se negocia)
    peer.q = peer.q.then(async () => {
      try {
        if (data.sdp) {
          await peer.pc.setRemoteDescription(data.sdp);
          if (data.sdp.type === 'offer') {
            // O vídeo que veio na oferta passa a ser também de envio (por defeito era só de receção)
            const tr = peer.pc.getTransceivers().find((t) => t.receiver.track.kind === 'video');
            if (tr) {
              tr.direction = 'sendrecv';
              try { tr.sender.setStreams(stream); } catch (e) { /* browsers antigos: o vídeo chega sem stream e trata-se no ontrack */ }
              peer.vsender = tr.sender;
              if (camTrack) setCam(peer, camTrack);
            }
            const ans = await peer.pc.createAnswer();
            await peer.pc.setLocalDescription(ans);
            signal(from, { sdp: peer.pc.localDescription });
          }
        } else if (data.c) {
          await peer.pc.addIceCandidate(data.c);
        }
      } catch (e) { console.warn('voz:', e); }
    });
  });
  socket.on('voz:saiu', ({ from }) => closePeer(from));

  function enter() {
    // Quem chega liga a quem já lá está; os outros ficam à espera da oferta
    socket.emit('voz:entrar', {}, async (res) => {
      if (!res || res.error) { toast((res && res.error) || 'Não deu para entrar na voz.', 'error', '🎙️'); return leave(false); }
      ice = res.ice || [];
      if (muted) socket.emit('voz:mudo', true);
      if (camTrack) socket.emit('voz:cam', true);
      for (const sid of res.peers) {
        try {
          const peer = makePeer(sid, true);
          const offer = await peer.pc.createOffer();
          await peer.pc.setLocalDescription(offer);
          signal(sid, { sdp: peer.pc.localDescription });
        } catch (e) { console.warn('voz:', e); }
      }
    });
  }

  async function start() {
    if (active || !joined || joined.spectator) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('O microfone só funciona em HTTPS (ou em localhost). Abre o jogo pelo endereço https do Render.', 'error', '🎙️');
      return;
    }
    $('micBtn').classList.add('busy');
    try {
      stream = await getAudio();
    } catch (e) {
      $('micBtn').classList.remove('busy');
      const msg = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')
        ? 'O browser bloqueou o microfone. Permite-o no cadeado ao lado do endereço.'
        : e && e.name === 'NotFoundError' ? 'Não encontrei nenhum microfone.' : 'Não consegui abrir o microfone.';
      toast(msg, 'error', '🎙️');
      return;
    }
    $('micBtn').classList.remove('busy');
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    box = box || document.body.appendChild(Object.assign(document.createElement('div'), { hidden: true }));
    active = true;
    muted = false;
    pttHeld = false;
    applyMic();
    meter('me', stream);
    pollTimer = setInterval(poll, 120);
    statsTimer = setInterval(statsTick, 2000);
    enter();
    paint();
    toast(Prefs.get('ptt')
      ? `Voz ligada. Mantém a tecla ${keyLabel(Prefs.get('pttKey'))} premida para falar.`
      : 'Voz ligada. Usa auriculares para não haver eco.', 'success', '🎙️');
  }

  function leave(tell = true) {
    if (tell && active) socket.emit('voz:sair');
    camOff(false);
    active = false;
    muted = false;
    pttHeld = false;
    [...peers.keys()].forEach(closePeer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    meters.clear();
    speaking.clear();
    clearInterval(pollTimer);
    clearInterval(statsTimer);
    pollTimer = statsTimer = null;
    paint();
  }

  function applyMic() {
    if (stream) stream.getAudioTracks().forEach((t) => { t.enabled = micEnabled(); });
  }
  function setMuted(m) {
    if (!active) return;
    muted = m;
    applyMic();
    socket.emit('voz:mudo', muted);
    if (!micEnabled()) speaking.delete('me');
    paint();
  }
  function pttHold(on) {
    if (!active || !Prefs.get('ptt') || pttHeld === on) return;
    if (on && muted) return;
    pttHeld = on;
    applyMic();
    if (!on) speaking.delete('me');
    paint();
  }

  // Ligação nova ao servidor (religou): as chamadas antigas morreram, refazem-se
  function rejoin() {
    [...peers.keys()].forEach(closePeer);
    enter();
  }

  function toggleLocalMute(name) {
    LocalMute.toggle(name);
    toast(LocalMute.has(name) ? `${name} está silenciado só para ti.` : `Voltas a ouvir ${name}.`, 'info', LocalMute.has(name) ? '🔕' : '🔔');
    paint();
    render();
  }

  /* ---------------- Teclado e botão do microfone ---------------- */
  const typingNow = () => {
    const t = document.activeElement;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
  };
  const mic = $('micBtn');
  mic.addEventListener('pointerdown', (e) => {
    if (active && Prefs.get('ptt') && !muted) { e.preventDefault(); pttHold(true); try { mic.setPointerCapture(e.pointerId); } catch (x) { /* ok */ } }
  });
  ['pointerup', 'pointercancel'].forEach((ev) => mic.addEventListener(ev, () => pttHold(false)));
  mic.onclick = () => {
    Sound.play('click');
    if (!active) return start();
    if (Prefs.get('ptt')) { if (muted) setMuted(false); return; }
    setMuted(!muted);
  };
  $('camBtn').onclick = () => { Sound.play('click'); camTrack ? camOff() : camOn(); };
  $('micOffBtn').onclick = () => { Sound.play('click'); leave(); };
  $('settingsBtn').onclick = () => { Sound.play('click'); openSettings(); };

  document.addEventListener('keydown', (e) => {
    if (captureKey) {
      e.preventDefault();
      captureKey = false;
      if (e.code !== 'Escape') Prefs.set('pttKey', e.code);
      paint();
      if (modalKind === 'settings') openSettings();
      return;
    }
    if (e.key === 'Escape' && bigKey) { setBig(null); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || typingNow()) return;
    if (Prefs.get('ptt') && e.code === Prefs.get('pttKey')) {
      if (active) { e.preventDefault(); if (!e.repeat) pttHold(true); }
      return;
    }
    // Tecla M liga/desliga o silêncio (se não estiveres a escrever)
    if (e.key.toLowerCase() === 'm' && !e.repeat && active) setMuted(!muted);
  });
  document.addEventListener('keyup', (e) => { if (e.code === Prefs.get('pttKey')) pttHold(false); });
  window.addEventListener('blur', () => pttHold(false));
  window.addEventListener('pagehide', () => { if (active) leave(); });

  /* ---------------- Definições ---------------- */
  async function listDevices() {
    try {
      const d = await navigator.mediaDevices.enumerateDevices();
      return {
        mics: d.filter((x) => x.kind === 'audioinput' && x.deviceId !== 'default' && x.deviceId !== 'communications'),
        cams: d.filter((x) => x.kind === 'videoinput'),
        spks: d.filter((x) => x.kind === 'audiooutput' && x.deviceId !== 'default' && x.deviceId !== 'communications'),
      };
    } catch (e) { return { mics: [], cams: [], spks: [] }; }
  }

  // Só depois de dar permissão é que o browser mostra os nomes dos dispositivos
  async function unlockLabels() {
    for (const c of [{ audio: true, video: true }, { audio: true }, { video: true }]) {
      try { (await gum(c)).getTracks().forEach((t) => t.stop()); return true; } catch (e) { /* tenta o seguinte */ }
    }
    toast('O browser não deixou ver os dispositivos. Confirma a permissão no cadeado.', 'error', '⚙️');
    return false;
  }

  function selectRow(label, items, current, onPick, emptyText) {
    const row = el('label', 'set-row');
    row.appendChild(el('span', 'set-label', label));
    const sel = el('select');
    sel.appendChild(Object.assign(el('option'), { value: '', textContent: 'Predefinido do sistema' }));
    items.forEach((d, k) => sel.appendChild(Object.assign(el('option'), { value: d.deviceId, textContent: d.label || `${emptyText} ${k + 1}` })));
    sel.value = items.some((d) => d.deviceId === current) ? current : '';
    sel.onchange = () => onPick(sel.value);
    row.appendChild(sel);
    return row;
  }

  async function openSettings() {
    const { mics, cams, spks } = await listDevices();
    const box = el('div', 'settings');
    box.appendChild(el('h2', '', '⚙️ Definições'));
    const noLabels = [...mics, ...cams, ...spks].some((d) => !d.label);
    if (noLabels) {
      const b = btn('Mostrar os nomes dos dispositivos', async () => { if (await unlockLabels()) openSettings(); }, 'secondary');
      box.appendChild(el('p', 'set-hint', 'O browser só mostra os nomes depois de lhe dares permissão.'));
      box.appendChild(b);
    }

    box.appendChild(el('div', 'set-title', 'Voz e vídeo'));
    box.appendChild(selectRow('🎙️ Microfone', mics, Prefs.get('micId'), (v) => { Prefs.set('micId', v); switchMic(); }, 'Microfone'));
    box.appendChild(selectRow('📷 Câmara', cams, Prefs.get('camId'), (v) => { Prefs.set('camId', v); switchCam(); }, 'Câmara'));
    if (canPickSpeaker()) {
      box.appendChild(selectRow('🔊 Colunas / auscultadores', spks, Prefs.get('spkId'), (v) => { Prefs.set('spkId', v); switchSpeaker(); }, 'Saída'));
    } else {
      box.appendChild(el('p', 'set-hint', '🔊 Este browser não deixa escolher as colunas (o Chrome e o Edge deixam). Usa a saída de som do sistema.'));
    }

    // Falar só com a tecla premida
    const pttRow = el('label', 'set-check');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !!Prefs.get('ptt');
    cb.onchange = () => { Prefs.set('ptt', cb.checked); pttHeld = false; applyMic(); paint(); openSettings(); };
    pttRow.appendChild(cb);
    pttRow.appendChild(el('span', '', '<b>Falar só enquanto seguro uma tecla</b><small>Como num walkie-talkie: acaba com a mastigação e a ventoinha. No telemóvel, segura o botão 🎙️.</small>'));
    box.appendChild(pttRow);
    if (Prefs.get('ptt')) {
      const kr = el('div', 'set-row');
      kr.appendChild(el('span', 'set-label', 'Tecla para falar'));
      const kb = btn(captureKey ? 'Carrega numa tecla…' : keyLabel(Prefs.get('pttKey')), () => { captureKey = true; openSettings(); }, captureKey ? 'active' : 'secondary');
      kr.appendChild(kb);
      box.appendChild(kr);
    }

    // Onde aparecem as câmaras
    box.appendChild(el('div', 'set-title', 'Câmaras'));
    const cm = el('div', 'seg');
    [['table', 'Em cima do lugar de cada jogador'], ['dock', 'Quadradinhos na barra lateral']].forEach(([v, label]) => {
      const b = el('button', 'pill' + (Prefs.get('camMode') === v ? ' on' : ''), label);
      b.type = 'button';
      b.onclick = () => { Prefs.set('camMode', v); paint(); render(); openSettings(); };
      cm.appendChild(b);
    });
    box.appendChild(cm);
    box.appendChild(el('p', 'set-hint', 'Clica numa câmara para a ver maior. Clica no 🔇 de um jogador para o silenciar só para ti.'));

    // Avisos
    box.appendChild(el('div', 'set-title', 'Avisos'));
    const nr = el('label', 'set-check');
    const nb = el('input');
    nb.type = 'checkbox';
    nb.checked = !!Prefs.get('notify') && 'Notification' in window && Notification.permission === 'granted';
    nb.disabled = !('Notification' in window);
    nb.onchange = async () => {
      if (nb.checked) {
        const r = await Notification.requestPermission();
        nb.checked = r === 'granted';
        if (r !== 'granted') toast('O browser não deixou mostrar notificações.', 'error', '🔔');
      }
      Prefs.set('notify', nb.checked);
    };
    nr.appendChild(nb);
    nr.appendChild(el('span', '', '<b>Notificação quando é a minha vez</b><small>Aparece mesmo que estejas noutra janela. (O título do separador também pisca e toca um som.)</small>'));
    box.appendChild(nr);

    // Vibração (telemóveis)
    if (navigator.vibrate) {
      const vr = el('label', 'set-check');
      const vb = el('input');
      vb.type = 'checkbox';
      vb.checked = Prefs.get('vibrar') !== false;
      vb.onchange = () => { Prefs.set('vibrar', vb.checked); if (vb.checked) navigator.vibrate(60); };
      vr.appendChild(vb);
      vr.appendChild(el('span', '', '<b>Vibrar quando é a minha vez</b><small>Só funciona em telemóveis Android.</small>'));
      box.appendChild(vr);
    }

    // Instalar no ecrã inicial
    const inst = el('div', 'set-hint');
    const jaInstalado = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
    if (jaInstalado) inst.textContent = '✅ Estás a jogar com o Gringo instalado no aparelho.';
    else if (typeof pedidoInstalar !== 'undefined' && pedidoInstalar) {
      const bi = el('button', 'btn primary', '📲 Instalar no ecrã inicial');
      bi.type = 'button';
      bi.onclick = async () => { pedidoInstalar.prompt(); await pedidoInstalar.userChoice; closeModal(); };
      box.appendChild(el('div', 'set-title', 'Instalar'));
      box.appendChild(bi);
      inst.textContent = 'Fica com ícone próprio e abre sem a barra do browser.';
    } else {
      box.appendChild(el('div', 'set-title', 'Instalar'));
      inst.innerHTML = 'Para pôr o Gringo no ecrã inicial: no <b>Android</b>, menu ⋮ do Chrome → <b>Adicionar ao ecrã principal</b>. ' +
        'No <b>iPhone</b>, botão de partilha do Safari → <b>Adicionar ao ecrã principal</b>.';
    }
    box.appendChild(inst);

    openModal(box, 'settings');
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => { if (typeof modalKind !== 'undefined' && modalKind === 'settings') openSettings(); });
  }

  // Qualidade de um jogador: a pior entre a minha ligação ao servidor e a ligação de voz direta com ele
  const RANK = { good: 0, unk: 0, warn: 1, bad: 2, off: 3 };
  const WORD = { good: 'boa', warn: 'instável', bad: 'má', unk: 'a medir', off: 'sem ligação' };
  function qualityOf(i) {
    const p = S.players[i];
    let level = p.q || 'unk';
    const parts = [`Ligação ao servidor: ${WORD[p.q] || '—'}${p.rtt ? ` (${p.rtt} ms)` : ''}`];
    const link = i !== S.me && p.sid && peers.get(p.sid) && peers.get(p.sid).link;
    if (link && link.level !== 'unk') {
      parts.push(`Voz entre vocês: ${WORD[link.level]}${link.rtt != null ? ` (${Math.round(link.rtt)} ms, ${link.loss.toFixed(0)}% de perdas)` : ''}`);
      if (RANK[link.level] > RANK[level]) level = link.level;
    }
    return { level, text: parts.join('\n') };
  }

  return {
    get active() { return active; },
    paint, rejoin, leave, openSettings, positionTiles, qualityOf, toggleLocalMute,
    isLocalMuted: (name) => LocalMute.has(name),
    canSeeCam: (i) => !!S && S.players[i] && S.players[i].voice && S.players[i].cam,
  };
})();
