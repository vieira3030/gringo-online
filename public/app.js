'use strict';
/* ============================================================
   Gringo Online — cliente
   ============================================================ */
const socket = io();
const $ = (id) => document.getElementById(id);

let S = null;          // estado atual vindo do servidor
let prevS = null;      // estado anterior (para detetar mudanças)
let joined = null;     // { code, name }
let peekSel = [];      // cartas escolhidas na fase de memorizar
let mode = null;       // null | 'double' | 'snap'  (depois de tirar carta)
let jSel = { mine: null, other: null }; // seleção do poder do Valete
let coverSel = null;   // carta de outro jogador escolhida para cobrir a mesa
let coverKey = '';
let lastFxId = 0;
let sideTab = 'log';      // separador visível: 'log' ou 'chat'
let unread = 0;           // mensagens de chat por ler
let lastChatT = 0;        // hora da última mensagem de chat já vista
let bubbles = {};         // última mensagem de cada jogador, para o balão
let matchShownRound = -1;
let lastPendingKey = '';
let resultsShownRound = 0;

const COLORS = ['#e8b64c', '#4aa8ff', '#3ddc84', '#ff8a8d', '#b892ff', '#ffa14a'];
const avatarColor = (i) => COLORS[((i % COLORS.length) + COLORS.length) % COLORS.length];

/* ---------------- Preferências guardadas neste browser ---------------- */
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sem armazenamento */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ok */ } },
};
const Prefs = (() => {
  const defaults = {
    micId: '', camId: '', spkId: '', ptt: false, pttKey: 'KeyV', notify: false, vibrar: true,
    // no telemóvel as câmaras ficam por cima do lugar de cada jogador (a barra lateral fica lá em baixo)
    camMode: window.matchMedia && matchMedia('(max-width: 1000px)').matches ? 'table' : 'dock',
  };
  let data = {};
  try { data = JSON.parse(LS.get('gringo_prefs') || '{}') || {}; } catch (e) { data = {}; }
  return {
    get: (k) => (k in data ? data[k] : defaults[k]),
    set(k, v) { data[k] = v; LS.set('gringo_prefs', JSON.stringify(data)); },
    readList(key) { try { return JSON.parse(LS.get(key) || '[]') || []; } catch (e) { return []; } },
    writeList(key, list) { LS.set(key, JSON.stringify(list)); },
  };
})();
const LOG_ICON = {
  join: '👋', leave: '🚪', start: '🃏', turn: '▶️', draw: '🂠', swap: '🔁', discard: '⬇️', double: '🃏',
  snap: '⚡', steal: '🎯', fail: '❌', gringo: '📣', auto: '🏁', power: '✨', peek: '👁', jswap: '🔀', kswap: '👑',
  end: '🏆', info: 'ℹ️', match: '👑',
};
const NIVEL_TXT = { facil: 'fácil', normal: 'normal', dificil: 'difícil' };
const POWER_NAME = { Q: 'Dama', J: 'Valete', K: 'Rei' };

/* ---------------- Som (Web Audio, sem ficheiros) ---------------- */
const Sound = {
  ctx: null,
  on: localStorage.getItem('gringo_sound') !== '0',
  tone(freqs, { dur = 0.14, type = 'sine', gap = 0.09, vol = 0.12 } = {}) {
    if (!this.on) return;
    try {
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      const t0 = this.ctx.currentTime;
      freqs.forEach((f, i) => {
        const o = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        const st = t0 + i * gap;
        o.type = type;
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, st);
        g.gain.exponentialRampToValueAtTime(vol, st + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, st + dur);
        o.connect(g).connect(this.ctx.destination);
        o.start(st);
        o.stop(st + dur + 0.03);
      });
    } catch (e) { /* sem som */ }
  },
  play(kind) {
    switch (kind) {
      case 'turn': return this.tone([660, 880], { gap: 0.12, dur: 0.2 });
      case 'card': return this.tone([320], { type: 'triangle', dur: 0.08, vol: 0.1 });
      case 'good': return this.tone([523, 659, 784], { gap: 0.07 });
      case 'bad': return this.tone([220, 165], { type: 'sawtooth', gap: 0.12, vol: 0.06, dur: 0.2 });
      case 'power': return this.tone([440, 554, 659, 880], { type: 'triangle', gap: 0.06 });
      case 'gringo': return this.tone([392, 523, 659, 784], { type: 'square', gap: 0.1, vol: 0.06, dur: 0.22 });
      case 'end': return this.tone([523, 659, 784, 1046], { gap: 0.12, dur: 0.3 });
      case 'click': return this.tone([700], { dur: 0.05, vol: 0.06 });
    }
  },
};
function renderSoundBtn() {
  $('soundBtn').textContent = Sound.on ? '🔊' : '🔇';
  $('soundBtn').title = Sound.on ? 'Desligar som' : 'Ligar som';
}
$('soundBtn').onclick = () => {
  Sound.on = !Sound.on;
  localStorage.setItem('gringo_sound', Sound.on ? '1' : '0');
  renderSoundBtn();
  Sound.play('click');
};
renderSoundBtn();

/* ---------------- Chat ---------------- */
const QUICK = ['👍', '😂', '😱', '😭', '🔥', '🤡', 'Boa!', 'Gringo!', 'Não vale!', 'Despacha-te 😴'];
function setTab(t) {
  sideTab = t;
  if (t === 'chat') { unread = 0; $('chatDot').classList.add('hidden'); }
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  $('log').classList.toggle('hidden', t !== 'log');
  $('chatPane').classList.toggle('hidden', t !== 'chat');
  if (t === 'chat') { $('chatList').scrollTop = $('chatList').scrollHeight; $('chatInput').focus(); }
}
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });
function sendChat(text) {
  const t = String(text || '').trim();
  if (!t) return;
  socket.emit('action', { type: 'chat', text: t });
}
let typingSent = 0;
$('chatInput').addEventListener('input', () => {
  const now = Date.now();
  if (now - typingSent > 1500 && $('chatInput').value.trim()) {
    typingSent = now;
    socket.emit('action', { type: 'typing' });
  }
});
$('chatForm').onsubmit = (e) => {
  e.preventDefault();
  sendChat($('chatInput').value);
  $('chatInput').value = '';
};
// Botões de resposta rápida (emojis e frases)
QUICK.forEach((q) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'quick' + (q.length > 3 ? ' txt' : '');
  b.textContent = q;
  b.onclick = () => (q.length > 3 ? sendChat(q) : socket.emit('react', q));
  $('quickRow').appendChild(b);
});

/* ---------------- Avisos (toasts) ---------------- */
// Mostra um aviso no canto. Mensagens repetidas juntam-se numa só (com x2, x3...),
// e no telemóvel mostram-se menos de cada vez para não taparem a mesa.
function toast(text, kind = 'info', icon) {
  const icons = { success: '✅', error: '⚠️', power: '✨', gold: '🔔', info: 'ℹ️' };
  const caixa = $('toasts');
  const maximo = window.innerWidth <= 700 ? 2 : 4;

  // Se a mesma mensagem ainda está no ecrã, só conta mais uma em vez de empilhar
  const igual = [...caixa.children].find((e) => e.dataset.msg === text && !e.classList.contains('out'));
  if (igual) {
    const n = (Number(igual.dataset.n) || 1) + 1;
    igual.dataset.n = n;
    const marca = igual.querySelector('.tn') || igual.appendChild(el('span', 'tn'));
    marca.textContent = '×' + n;
    clearTimeout(Number(igual.dataset.timer));
    igual.dataset.timer = setTimeout(() => {
      igual.classList.add('out');
      setTimeout(() => igual.remove(), 300);
    }, 3800);
    return;
  }

  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.dataset.msg = text;
  t.innerHTML = `<span class="ti">${icon || icons[kind] || 'ℹ️'}</span><span class="tt">${esc(text)}</span>`;
  caixa.appendChild(t);
  while (caixa.children.length > maximo) caixa.firstChild.remove();
  t.dataset.timer = setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 3800);
}

/* ---------------- Janela (modal) ---------------- */
let modalKind = null;
function openModal(html, kind, closable = true) {
  $('modalBody').innerHTML = '';
  if (typeof html === 'string') $('modalBody').innerHTML = html;
  else $('modalBody').appendChild(html);
  $('modalClose').classList.toggle('hidden', !closable);
  $('modal').classList.remove('hidden');
  modalKind = kind;
}
function closeModal() { $('modal').classList.add('hidden'); modalKind = null; }
$('modalClose').onclick = closeModal;
$('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });
document.querySelectorAll('[data-open-rules]').forEach((b) => {
  b.onclick = () => {
    const corpo = $('rulesTpl').content.cloneNode(true);
    // Atalho para a visita guiada, a partir das regras
    const linha = el('div', 'modal-actions');
    linha.appendChild(btn('🎓 Ver tutorial no ecrã', () => Tutorial.comeca(), 'secondary'));
    corpo.appendChild(linha);
    openModal(corpo, 'rules');
  };
});

/* ---------------- Entrar na sala ---------------- */
const params = new URLSearchParams(location.search);
// ?aba=2 dá a este separador uma identidade própria (para testar sozinho com 2 separadores no mesmo PC)
const TAB = (params.get('aba') || '').replace(/[^\w-]/g, '').slice(0, 8);
const sfx = TAB ? '_' + TAB : '';
const tokKey = (code) => 'gringo_' + code + sfx;
const lastKey = 'gringo_last' + sfx;
const nameKey = 'gringo_name' + sfx;
$('nameInput').value = LS.get(nameKey) || (TAB ? '' : LS.get('gringo_name')) || '';
if (params.get('sala')) $('codeInput').value = params.get('sala').toUpperCase();

/* ---------------- Perfil: código pessoal e avatar ----------------
   O código pessoal fica guardado neste browser e vai com cada entrada na sala.
   É por ele que o ranking sabe que és tu, mesmo que escrevas o nome de outra
   maneira — e impede que outra pessoa fique com os teus pontos só por escrever
   o teu nome. Pode ser copiado para outro aparelho (telemóvel, outro PC). */
const AVATARES = ['🦊', '🐼', '🐸', '🐧', '🦉', '🐙', '🦁', '🐯', '🐨', '🐮', '🐷', '🐵',
  '🦄', '🐢', '🦖', '🐝', '🦋', '🐺', '🦈', '🐲', '👻', '👽', '🤠', '🥷'];
const pidKey = 'gringo_pid' + sfx;
const avatarKey = 'gringo_avatar' + sfx;

// Gera um código novo: 16 caracteres ao acaso, suficientes para nunca repetir
function novoPid() {
  const letras = 'abcdefghijkmnopqrstuvwxyz23456789';
  let s = '';
  const n = new Uint8Array(16);
  if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(n);
  else for (let i = 0; i < 16; i++) n[i] = Math.floor(Math.random() * 256);
  for (let i = 0; i < 16; i++) s += letras[n[i] % letras.length];
  return s;
}
function meuPid() {
  let v = LS.get(pidKey);
  if (!v || v.length < 8) { v = novoPid(); LS.set(pidKey, v); }
  return v;
}
// Avatar: se ainda não escolheu nenhum, sai um ao acaso (pode trocar depois)
function meuAvatar() {
  let v = LS.get(avatarKey);
  if (!AVATARES.includes(v)) { v = AVATARES[Math.floor(Math.random() * AVATARES.length)]; LS.set(avatarKey, v); }
  return v;
}
function setMeuAvatar(v) {
  if (!AVATARES.includes(v)) return;
  LS.set(avatarKey, v);
  renderPerfilBtn();
  if (joined) act('setProfile', { avatar: v, pid: meuPid() }); // os outros veem logo o avatar novo
}
function renderPerfilBtn() {
  const b = $('perfilBtn');
  if (b) b.textContent = meuAvatar();
}

function showLanding(msg) {
  joined = null;
  S = null;
  prevS = null;
  lastFxId = 0;
  $('app').classList.add('hidden');
  $('landing').classList.remove('hidden');
  $('joinError').textContent = msg || '';
  setupResume();
}

/* ---------------- Espera no arranque ----------------
   No Render gratuito o servidor adormece e demora até um minuto a acordar.
   Enquanto isso o socket.io guarda o pedido em fila e a resposta não chega,
   por isso é preciso dizer à pessoa o que se passa, senão parece avariado. */
let esperaTimers = [];
const AVISO_MS = 3500;     // ao fim deste tempo, explica-se que o servidor está a acordar
const DESISTIR_MS = 75000; // ao fim deste tempo, desiste-se e oferece-se tentar outra vez

function paraEspera() {
  esperaTimers.forEach(clearTimeout);
  esperaTimers = [];
  $('wakeBox').classList.add('hidden');
  $('wakeText').textContent = '';
  ['createBtn', 'joinBtn', 'resumeBtn'].forEach((id) => {
    const b = $(id);
    b.disabled = false;
    if (b.dataset.txt) { b.textContent = b.dataset.txt; delete b.dataset.txt; }
  });
}

function comecaEspera(botao) {
  paraEspera();
  const b = $(botao);
  b.dataset.txt = b.textContent;
  b.textContent = 'A entrar…';
  ['createBtn', 'joinBtn', 'resumeBtn'].forEach((id) => { $(id).disabled = true; });
  $('joinError').textContent = '';
  esperaTimers.push(setTimeout(() => {
    $('wakeBox').classList.remove('hidden');
    $('wakeText').innerHTML = '<b>O servidor está a acordar.</b> Ele adormece quando ninguém joga há algum tempo, ' +
      'e a primeira entrada pode demorar até um minuto. Não feches a página — entra sozinho assim que estiver pronto.';
  }, AVISO_MS));
  esperaTimers.push(setTimeout(() => {
    paraEspera();
    $('joinError').textContent = 'O servidor não respondeu. Verifica a ligação à internet e tenta outra vez.';
  }, DESISTIR_MS));
}

function join(code, botao) {
  const name = $('nameInput').value.trim() || (joined && joined.name) || '';
  if (!name) { $('joinError').textContent = 'Escreve o teu nome primeiro.'; $('nameInput').focus(); return; }
  LS.set(nameKey, name);
  if (!joined) comecaEspera(botao || (code ? 'joinBtn' : 'createBtn'));
  const token = code ? LS.get(tokKey(code)) : null;
  socket.emit('join', { name, code, token, pid: meuPid(), avatar: meuAvatar() }, (res) => {
    paraEspera();
    if (res.error) {
      if (code && /não existe/.test(res.error)) { LS.del(tokKey(code)); LS.del(lastKey); }
      if (joined) { showLanding(res.error); return; }
      $('joinError').textContent = res.error;
      setupResume();
      return;
    }
    const first = !joined || joined.code !== res.code;
    LS.set(tokKey(res.code), res.token);
    LS.set(lastKey, JSON.stringify({ code: res.code, name, t: Date.now() }));
    joined = { code: res.code, name, spectator: !!res.spectator };
    history.replaceState(null, '', '?sala=' + res.code + (TAB ? '&aba=' + TAB : ''));
    $('landing').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('joinError').textContent = '';
    if (first && res.spectator) toast('A sala já tem jogo a decorrer (ou está cheia): estás a ver como espetador.', 'info', '👁');
    if (Voice.active) Voice.rejoin(); // ligação nova ao servidor: refazer as chamadas
    measureNet();
  });
}
$('createBtn').onclick = () => join('');
$('joinBtn').onclick = () => {
  const c = $('codeInput').value.trim().toUpperCase();
  if (c.length !== 4) { $('joinError').textContent = 'O código tem 4 letras.'; return; }
  join(c);
};
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
$('nameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') ($('codeInput').value.trim() ? $('joinBtn') : $('createBtn')).click();
});

// "Voltar à sala": a identidade fica guardada, por isso fechar o separador sem querer não te deixa de fora
function setupResume() {
  const b = $('resumeBtn');
  let last = null;
  try { last = JSON.parse(LS.get(lastKey) || 'null'); } catch (e) { last = null; }
  if (!last || Date.now() - last.t > 12 * 3600e3 || !LS.get(tokKey(last.code))) { b.classList.add('hidden'); return; }
  b.textContent = `↩ Voltar à sala ${last.code}`;
  b.classList.remove('hidden');
  b.onclick = () => { if (!$('nameInput').value.trim()) $('nameInput').value = last.name; join(last.code, 'resumeBtn'); };
}
setupResume();

// Medir a qualidade da ligação ao servidor (os outros veem uma bolinha verde, amarela ou vermelha)
function measureNet() {
  if (!joined || !socket.connected) return;
  const t = performance.now();
  socket.timeout(4000).emit('rtt', null, (err) => {
    if (!err) socket.emit('net', { rtt: performance.now() - t });
  });
}
setInterval(measureNet, 4000);

function roomLink() { return location.origin + '/?sala=' + (joined ? joined.code : ''); }
// No telemóvel abre a partilha do sistema (WhatsApp, mensagens...); no PC copia o link
function copyLink() {
  const url = roomLink();
  const texto = `Anda jogar Gringo comigo! Sala ${joined ? joined.code : ''}`;
  if (navigator.share && window.matchMedia('(hover: none)').matches) {
    navigator.share({ title: 'Gringo Online', text: texto, url })
      .catch(() => copiarMesmo(url));
    return;
  }
  copiarMesmo(url);
}
function copiarMesmo(url) {
  if (!navigator.clipboard) return toast(url, 'info', '🔗');
  navigator.clipboard.writeText(url).then(
    () => toast('Link copiado! Envia-o aos teus amigos.', 'success', '🔗'),
    () => toast(url, 'info', '🔗'));
}
$('copyBtn').onclick = copyLink;

/* ---------------- Sair da sala ---------------- */
// Volta ao ecrã inicial: avisa o servidor, fecha a voz e limpa tudo o que era desta sala
function sairDaSala() {
  const code = joined ? joined.code : '';
  // A voz sai primeiro, enquanto ainda estamos na sala: assim os outros recebem o aviso
  // e o microfone e a câmara desligam-se mesmo (o indicador do browser apaga-se).
  // Nota: Voice é declarado com const no voice.js, por isso NÃO existe em window.Voice;
  // tem de se testar com typeof, senão isto nunca corria e o microfone ficava ligado.
  try { if (typeof Voice !== 'undefined' && Voice.active) Voice.leave(); } catch (e) { /* não estava na voz */ }
  try { socket.emit('action', { type: 'leave' }); } catch (e) { /* já estava fora */ }
  if (code) LS.del(tokKey(code));
  LS.del(lastKey);
  lastChatT = 0;
  unread = 0;
  bubbles = {};
  mode = null;
  coverSel = null;
  closeModal();
  escondeCartaGrande();
  $('toasts').innerHTML = '';
  $('chatDot').classList.add('hidden');
  history.replaceState(null, '', location.pathname);
  $('codeInput').value = '';
  document.title = 'Gringo Online';
  showLanding('');
}

$('exitBtn').onclick = () => {
  const box = el('div');
  box.appendChild(el('h2', '', '🚪 Sair da sala?'));
  const emJogo = S && (S.phase === 'play' || S.phase === 'peek') && !S.spectator;
  box.appendChild(el('p', 'confirm-text', emJogo
    ? 'Estás a meio de uma ronda. Se saíres, as tuas cartas voltam ao baralho e perdes os pontos deste jogo. Podes sempre voltar a entrar com o código da sala.'
    : 'Voltas ao ecrã inicial. Podes entrar outra vez com o código da sala.'));
  const acoes = el('div', 'modal-actions');
  acoes.appendChild(btn('Ficar', closeModal));
  acoes.appendChild(btn('Sim, sair', () => { closeModal(); sairDaSala(); }, 'danger'));
  box.appendChild(acoes);
  openModal(box, 'sair');
};

/* ---------------- Instalar no telemóvel ---------------- */
// O service worker não guarda o jogo em cache (só os ícones), por isso as
// atualizações aparecem sempre; serve para o jogo poder ir para o ecrã inicial.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
let pedidoInstalar = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  pedidoInstalar = e;
  const b = $('installBtn');
  if (b) b.classList.remove('hidden');
});
window.addEventListener('appinstalled', () => {
  pedidoInstalar = null;
  const b = $('installBtn');
  if (b) b.classList.add('hidden');
});
if ($('installBtn')) {
  $('installBtn').onclick = async () => {
    if (!pedidoInstalar) return;
    pedidoInstalar.prompt();
    await pedidoInstalar.userChoice;
    pedidoInstalar = null;
    $('installBtn').classList.add('hidden');
  };
}

/* ---------------- Ligação ---------------- */
let autoTried = false;
socket.on('connect', () => {
  $('conn').className = 'conn ok';
  $('conn').querySelector('span').textContent = 'Ligado';
  $('conn').title = 'Ligado ao servidor';
  if (joined) { join(joined.code); return; }
  // Abriste um link de sala (ou o browser reabriu o separador) e já tens identidade guardada: entra logo
  if (!autoTried) {
    autoTried = true;
    const c = (params.get('sala') || '').toUpperCase();
    if (c.length === 4 && LS.get(tokKey(c)) && $('nameInput').value.trim()) join(c);
  }
});
socket.on('kicked', () => {
  const code = joined ? joined.code : '';
  Voice.leave(false);
  showLanding('Abriste esta sala noutro separador, por isso aqui foi desligada. Carrega em Entrar para jogar neste. ' +
    '(Para testar sozinho com 2 separadores no mesmo PC, abre o endereço com ?aba=2 no segundo.)');
  if (code) $('codeInput').value = code;
});
socket.on('disconnect', () => {
  $('conn').className = 'conn bad';
  $('conn').querySelector('span').textContent = 'A religar…';
  $('conn').title = 'Sem ligação ao servidor. A tentar voltar a ligar.';
  toast('Ligação perdida. A tentar voltar a ligar…', 'error', '📡');
});
// Enquanto o servidor não responde (a acordar, ou sem rede), a bolinha fica amarela
socket.on('connect_error', () => {
  if (socket.connected) return;
  $('conn').className = 'conn wait';
  $('conn').querySelector('span').textContent = 'A ligar…';
  $('conn').title = 'A tentar chegar ao servidor.';
});
socket.on('toast', (t) => { toast(t.text, t.kind || 'info'); if (t.kind === 'error') Sound.play('bad'); });
socket.on('react', ({ i, emoji }) => { if (S) floatReaction(i, emoji); });
socket.on('state', (s) => {
  s._at = Date.now(); // para os contadores (tempo da jogada, tempo para voltar)
  prevS = S;
  S = s;
  onStateChange();
  render();
  applyFx();
});

const act = (type, extra = {}) => { Sound.play('click'); socket.emit('action', { type, ...extra }); };

/* ---------------- Ajudantes ---------------- */
function esc(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function el(tag, cls, html) {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  if (html !== undefined) d.innerHTML = html;
  return d;
}
function btn(label, onClick, cls = 'secondary', disabled = false) {
  const b = el('button', 'btn ' + cls, label);
  b.onclick = onClick;
  b.disabled = disabled;
  return b;
}
// Bolinha do jogador: avatar escolhido no perfil, 🤖 nos bots, senão a inicial do nome
function avatar(i, name) {
  const pl = S && S.players[i];
  const isBot = pl && pl.bot;
  const emoji = pl && pl.avatar;
  const a = el('div', 'avatar' + (emoji && !isBot ? ' emoji' : ''),
    isBot ? '🤖' : (emoji || esc((name || '?')[0].toUpperCase())));
  a.style.background = avatarColor(i);
  a.dataset.pi = i;
  return a;
}
// Nome de um jogador pelo lugar. Devolve '' se esse lugar já não existir —
// acontece quando alguém sai ou é tirado da mesa mesmo a meio de um desenho.
function nomeDe(i, falha = '') {
  const p = S && S.players && S.players[i];
  return p ? p.name : falha;
}
const isRed = (c) => c.suit === '♥' || c.suit === '♦';
const myTurn = () => S && S.phase === 'play' && S.turn === S.me;
const myPending = () => S && S.pending && S.pending.player === S.me;
const visibleCount = (hand) => hand.filter((c) => c && !c.hidden).length;
// Pode-se cobrir a carta da mesa neste momento?
const mesaAberta = () => S && S.me >= 0 && S.phase === 'play' && S.snapOpen && S.discardTop && S.gringoBy !== S.me;
const canCover = () => mesaAberta() && !myPending();
// Tenho um poder por usar e ainda posso cobrir a mesa com outra carta igual
const cobrirComPoder = () => myPending() && mesaAberta() && S.players[S.me].hand.some(Boolean);
const coverClosed = () => S && !S.options.multiCover && S.covers >= 1;

function cardEl(c, size = '', p, s) {
  const d = el('div', 'card ' + size);
  if (p !== undefined) { d.dataset.p = p; d.dataset.s = s; }
  if (!c) { d.classList.add('empty'); return d; }
  if (c.hidden) {
    d.classList.add('back');
  } else {
    if (isRed(c)) d.classList.add('red');
    const center = ['J', 'Q', 'K'].includes(c.rank)
      ? `<div class="face">${c.rank}</div>`
      : `<div class="pip">${c.suit}</div>`;
    d.innerHTML =
      `<div class="corner tl"><span class="cr">${c.rank}</span><span class="cs">${c.suit}</span></div>${center}` +
      `<div class="corner br"><span class="cr">${c.rank}</span><span class="cs">${c.suit}</span></div>`;
    if (S && S.phase === 'end' && c.value !== undefined) {
      d.appendChild(el('div', 'val' + (c.value < 0 ? ' neg' : ''), c.value));
    }
  }
  if (c.peeking) {
    d.classList.add('peeking');
    d.appendChild(el('div', 'eye', '👁 a ver'));
  }
  return d;
}

/* ---------------- Reações a mudanças de estado ---------------- */
function onStateChange() {
  const s = S;
  const pKey = s.pending ? `${s.pending.type}${s.pending.player}${s.pending.stage}` : '';
  if (pKey !== lastPendingKey) {
    jSel = { mine: null, other: null };
    lastPendingKey = pKey;
    atualizaCartaGrande.ultima = null;
    if (!s.pending) escondeCartaGrande();
  }
  if (!(myTurn() && s.drawn && !s.pending) && !cobrirComPoder()) mode = null;
  if (mode === 'snap' && !s.snapOpen) mode = null;
  // depois de a carta ir mesmo para a mesa, sai-se do modo de cobrir
  if (mode === 'snap' && prevS && s.discardCount !== prevS.discardCount) mode = null;
  if (s.phase !== 'peek') peekSel = [];
  const ck = s.discardTop ? s.discardTop.rank + s.discardTop.suit + s.discardCount : '';
  if (ck !== coverKey || !canCover()) coverSel = null;
  coverKey = ck;

  const wasMyTurn = prevS && prevS.phase === 'play' && prevS.turn === prevS.me;
  if (myTurn() && !wasMyTurn) {
    Sound.play('turn');
    toast('É a tua vez de jogar!', 'gold', '🟢');
    vibrar([60, 70, 60]);
    if (document.hidden) notifyTurn();
  }
  updateTitle();

  // Mensagens de chat novas
  const chat = s.chat || [];
  const fresh = prevS ? chat.filter((m) => m.t > lastChatT) : [];
  if (fresh.length) {
    fresh.forEach((m) => {
      if (m.i >= 0) bubbles[m.i] = { text: m.text, t: Date.now() };
      if (m.i >= 0 && onlyEmoji(m.text)) floatReaction(m.i, m.text.trim());
      if (!m.mine) {
        Sound.play('click');
        if (sideTab !== 'chat') unread++;
      }
    });
    if (unread > 0) $('chatDot').classList.remove('hidden');
    // Quem está no separador da Atividade recebe a mensagem como aviso
    if (sideTab !== 'chat') {
      const ult = chat[chat.length - 1];
      if (!ult.mine) toast(`${ult.name}: ${ult.text.slice(0, 70)}`, 'info', '💬');
    }
    setTimeout(render, 4300);
  }
  if (chat.length) lastChatT = Math.max(lastChatT, chat[chat.length - 1].t);
  if (s.players.some((p, i) => p.typing && i !== s.me)) setTimeout(render, 1200);

  if (s.matchOver && matchShownRound !== s.round) {
    matchShownRound = s.round;
    setTimeout(showMatchEnd, 1100);
  }
  if (!s.matchOver) matchShownRound = -1;
  if (s.phase === 'end' && !s.matchOver && resultsShownRound !== s.round) {
    resultsShownRound = s.round;
    setTimeout(showResults, 900);
  }
  if (s.phase !== 'end' && modalKind === 'results') closeModal();
  if (!s.matchOver && modalKind === 'match') closeModal();
  if (modalKind === 'gringo' && !(myTurn() && !s.drawn && !s.pending)) closeModal();
}

/* Animações e avisos para cada evento do servidor */
/* ---------------- Anúncio grande no meio do ecrã ---------------- */
let anuncioTimer = null;
let anuncioAte = 0; // até quando o anúncio grande está no ecrã
// Mostra um cartaz grande durante uns segundos (poderes, pares, coberturas...)
function anuncio(icone, titulo, sub, cor = '', ms = 2000) {
  const el0 = $('anuncio');
  anuncioAte = Date.now() + ms;
  clearTimeout(anuncioTimer);
  el0.className = 'anuncio ' + cor;
  el0.innerHTML = `<span class="an-ico">${icone}</span><div><div class="an-tit">${esc(titulo)}</div>` +
    (sub ? `<div class="an-sub">${esc(sub)}</div>` : '') + '</div>';
  void el0.offsetWidth;
  el0.classList.add('entra');
  anuncioTimer = setTimeout(() => {
    el0.classList.add('sai');
    setTimeout(() => el0.classList.add('hidden'), 320);
  }, ms);
}

// Mostra em grande a carta que acabei de espreitar (poder da Dama ou do Rei)
function mostraCartaGrande(carta, etiqueta) {
  // o anúncio sai da frente, para não tapar a carta
  clearTimeout(anuncioTimer);
  $('anuncio').classList.add('hidden');
  const z = $('zoomCarta');
  z.classList.remove('hidden');
  z.innerHTML = '';
  const c = cardEl(carta);
  c.classList.add('lg');
  z.appendChild(c);
  z.appendChild(el('div', 'zc-label', etiqueta));
}
function escondeCartaGrande() {
  $('zoomCarta').classList.add('hidden');
  $('zoomCarta').innerHTML = '';
}

/* ---------------- Cartas a voarem ---------------- */
// Faz uma cópia da carta voar de um sítio para o outro. Serve para se perceber
// quem deu o quê a quem: trocas do Valete e do Rei, coberturas e penalizações.
function flyCard(de, para, conteudo, opcoes = {}) {
  if (!de || !para || typeof de.getBoundingClientRect !== 'function') return;
  const r1 = de.getBoundingClientRect();
  const r2 = para.getBoundingClientRect();
  if (!r1.width || !r2.width) return;
  const ms = opcoes.ms || 520;
  const v = el('div', 'fly' + (opcoes.cls ? ' ' + opcoes.cls : ''));
  v.style.width = r2.width + 'px';
  v.style.height = r2.height + 'px';
  v.style.left = r1.left + r1.width / 2 - r2.width / 2 + 'px';
  v.style.top = r1.top + r1.height / 2 - r2.height / 2 + 'px';
  v.innerHTML = conteudo || '';
  document.body.appendChild(v);
  const dx = r2.left + r2.width / 2 - (r1.left + r1.width / 2);
  const dy = r2.top + r2.height / 2 - (r1.top + r1.height / 2);
  const subida = Math.min(60, Math.max(18, Math.abs(dx) * 0.12)); // arco, para não ser uma linha reta
  const giro = opcoes.giro === undefined ? (dx > 0 ? 12 : -12) : opcoes.giro;
  try {
    v.animate([
      { transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 },
      { transform: `translate(${dx / 2}px, ${dy / 2 - subida}px) rotate(${giro}deg) scale(1.1)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) rotate(0deg) scale(1)`, opacity: 0.9 },
    ], { duration: ms, easing: 'cubic-bezier(.3,.7,.3,1)' }).onfinish = () => v.remove();
    setTimeout(() => v.remove(), ms + 400);
  } catch (e) {
    v.remove();
  }
}

// Onde está cada coisa no ecrã
const elSlot = (p, sl) => document.querySelector(`.card[data-p="${p}"][data-s="${sl}"]`);
const elSeat = (p) => (p === S.me ? $('mySeat') : document.querySelector(`.seat[data-p="${p}"]`));
const elMesa = () => document.querySelector('#discard .card');
const elBaralho = () => document.querySelector('#deck .card') || $('deck');
// Carta de costas, para o que ninguém viu
const costas = () => '<div class="card back" style="width:100%;height:100%"></div>';
// Carta virada, igual à que está na mesa
function faceMesa() {
  const c = S.discardTop;
  if (!c) return costas();
  const d = cardEl(c);
  d.style.width = '100%';
  d.style.height = '100%';
  return d.outerHTML;
}

// Decide que voos mostrar para cada tipo de jogada
function voosDaJogada(fx) {
  const cells = fx.cells || [];
  const mesa = elMesa();
  switch (fx.kind) {
    case 'swap': {
      // a carta trocada foi para a mesa; a que ele tirou ficou no lugar dela
      const slot = cells[0] && elSlot(cells[0].p, cells[0].s);
      if (slot && mesa) flyCard(slot, mesa, faceMesa());
      if (slot) flyCard(elBaralho(), slot, costas(), { ms: 420 });
      break;
    }
    case 'discard':
    case 'power': {
      const origem = elSeat(fx.actor) || elBaralho();
      if (mesa) flyCard(origem, mesa, faceMesa());
      break;
    }
    case 'snap': {
      const origem = elSeat(fx.actor);
      if (origem && mesa) flyCard(origem, mesa, faceMesa(), { ms: 420 });
      break;
    }
    case 'double': {
      const slot = cells[0] && elSlot(cells[0].p, cells[0].s);
      if (mesa) flyCard(slot || elSeat(fx.actor) || elBaralho(), mesa, faceMesa(), { ms: 420 });
      break;
    }
    case 'steal': {
      // a carta do outro vai para a mesa e a minha vai para o lugar dela
      const alvo = cells[0] && elSlot(cells[0].p, cells[0].s);
      if (alvo && mesa) flyCard(alvo, mesa, faceMesa(), { ms: 460 });
      const meu = elSeat(fx.actor);
      if (meu && alvo) setTimeout(() => flyCard(meu, alvo, costas(), { ms: 460 }), 180);
      break;
    }
    case 'jswap':
    case 'kswap': {
      // duas cartas a trocar de lugar
      const a = cells[0] && elSlot(cells[0].p, cells[0].s);
      const b = cells[1] && elSlot(cells[1].p, cells[1].s);
      if (a && b) {
        flyCard(a, b, costas(), { ms: 600, giro: 14 });
        flyCard(b, a, costas(), { ms: 600, giro: -14 });
      }
      break;
    }
    case 'fail': {
      // a carta de castigo vem do baralho para a mão
      const castigo = cells[cells.length - 1];
      const slot = castigo && elSlot(castigo.p, castigo.s);
      if (slot) flyCard(elBaralho(), slot, costas(), { ms: 480 });
      break;
    }
    case 'draw': {
      const alvo = document.querySelector('#drawn .card');
      if (alvo) flyCard(elBaralho(), alvo, costas(), { ms: 380 });
      break;
    }
    default:
      break;
  }
}

// Aviso pequeno ligado a um evento da mesa. Num telemóvel, se o anúncio grande
// estiver no ecrã, não se mostra: dizia o mesmo e ainda por cima ficava por cima dele.
function avisoFx(text, kind, icon) {
  if (window.innerWidth <= 700 && Date.now() < anuncioAte) return;
  toast(text, kind, icon);
}

function applyFx() {
  const fx = S.fx;
  if (!fx || fx.id === lastFxId) return;
  const first = lastFxId === 0;
  lastFxId = fx.id;
  if (first) return;

  const mine = fx.actor === S.me;
  const cellEls = (fx.cells || []).map((c) => document.querySelector(`.card[data-p="${c.p}"][data-s="${c.s}"]`)).filter(Boolean);
  const anim = (cls, els) => els.forEach((e) => { e.classList.remove(cls); void e.offsetWidth; e.classList.add(cls); });
  const discard = document.querySelector('#discard .card');
  const involvesMe = (fx.cells || []).some((c) => c.p === S.me);

  if (fx.actor !== null && fx.actor !== S.me) {
    const seat = document.querySelector(`.seat[data-p="${fx.actor}"]`);
    if (seat) anim('fx-seat', [seat]);
  }

  // cartas a voarem (só se o ecrã estiver visível, para não animar em separadores escondidos)
  if (!document.hidden) {
    try { voosDaJogada(fx); } catch (e) { /* uma animação nunca pode partir o jogo */ }
  }

  switch (fx.kind) {
    case 'draw':
      Sound.play('card');
      break;
    case 'swap':
    case 'discard':
      Sound.play('card');
      if (discard) anim('fx-land', [discard]);
      anim('fx-swap', cellEls);
      break;
    case 'snap':
    case 'double':
      Sound.play('good');
      anuncio(fx.kind === 'double' ? '🃏' : '⚡',
        fx.kind === 'double' ? 'PAR!' : 'COBERTA!',
        `${S.players[fx.actor] ? S.players[fx.actor].name : ''} ficou com menos uma carta`, 'bom', 1600);
      if (discard) { anim('fx-land', [discard]); setTimeout(() => anim('fx-good', [discard]), 50); }
      avisoFx(fx.text, 'success', fx.kind === 'snap' ? '⚡' : '🃏');
      break;
    case 'steal': {
      Sound.play('good');
      const dono = (fx.cells || [])[0];
      const nomeDono = dono && S.players[dono.p] ? S.players[dono.p].name : '';
      anuncio('🎯', 'COBRIU COM A CARTA DE OUTRO',
        `${S.players[fx.actor] ? S.players[fx.actor].name : ''} tirou a carta a ${nomeDono}`, 'bom', 2000);
      if (discard) { anim('fx-land', [discard]); setTimeout(() => anim('fx-good', [discard]), 50); }
      anim('fx-swap', cellEls);
      if (!mine && involvesMe) avisoFx(`${nomeDe(fx.actor)} cobriu com uma carta tua e deu-te outra em troca!`, 'power', '🎯');
      else avisoFx(fx.text, 'success', '🎯');
      break;
    }
    case 'fail':
      Sound.play('bad');
      anuncio('❌', 'ENGANOU-SE', `${S.players[fx.actor] ? S.players[fx.actor].name : ''} apanha uma carta sem ver`, 'mau', 1800);
      anim('fx-bad', cellEls);
      avisoFx(fx.text, 'error', '❌');
      break;
    case 'power': {
      Sound.play('power');
      const tipo = (S.pending && S.pending.type) || '';
      const quem = S.players[fx.actor] ? S.players[fx.actor].name : '';
      const txt = {
        Q: ['♛', 'PODER DA DAMA', `${quem} vai ver uma carta sua`],
        J: ['♞', 'PODER DO VALETE', `${quem} troca uma carta às cegas`],
        K: ['♚', 'PODER DO REI', `${quem} espreita uma carta e decide`],
      }[tipo];
      if (txt) anuncio(txt[0], txt[1], txt[2], 'poder', 2200);
      if (discard) anim('fx-land', [discard]);
      if (!mine) avisoFx(fx.text, 'power', '✨');
      break;
    }
    case 'peek':
      Sound.play('power');
      anim('fx-flip', cellEls);
      anim('fx-power', cellEls);
      if (!mine && involvesMe) avisoFx(fx.text.replace('uma carta de ' + nomeDe(S.me), 'uma carta TUA'), 'power', '👁');
      break;
    case 'jswap':
    case 'kswap': {
      Sound.play('power');
      const quem2 = S.players[fx.actor] ? S.players[fx.actor].name : '';
      const outro = (fx.cells || []).map((c) => c.p).find((pp) => pp !== fx.actor);
      const nomeOutro = S.players[outro] ? S.players[outro].name : 'outro jogador';
      anuncio(fx.kind === 'kswap' ? '👑' : '🔀',
        fx.kind === 'kswap' ? 'O REI TROCOU!' : 'TROCA ÀS CEGAS',
        `${quem2} ↔ ${nomeOutro}`, 'poder', 2000);
      anim('fx-swap', cellEls);
      if (!mine && involvesMe) avisoFx(`${nomeDe(fx.actor)} trocou uma carta contigo!`, 'power', '🔀');
      else if (!mine) avisoFx(fx.text, 'power', fx.kind === 'kswap' ? '👑' : '🔀');
      break;
    }
    case 'gringo':
    case 'auto':
      Sound.play('gringo');
      anuncio('📣', fx.kind === 'auto' ? 'AUTOGRINGO!' : 'GRINGO!',
        `${S.players[fx.actor] ? S.players[fx.actor].name : ''} — última volta para os outros`, 'mau', 2600);
      avisoFx(fx.text, 'error', '📣');
      break;
    case 'match':
      Sound.play('end');
      avisoFx(fx.text, 'gold', '👑');
      break;
    case 'end':
      Sound.play('end');
      anim('fx-flip', [...document.querySelectorAll('.card:not(.empty)')]);
      break;
    case 'start':
      Sound.play('good');
      avisoFx(fx.text, 'gold', '🃏');
      // Cartas a serem distribuídas, uma a uma
      [...document.querySelectorAll('.hand .card')].forEach((c, k) => {
        c.style.animation = 'none';
        void c.offsetWidth;
        c.style.animation = `deal .45s cubic-bezier(.2,.9,.3,1.2) ${k * 70}ms backwards`;
        setTimeout(() => { c.style.animation = ''; }, 500 + k * 70);
        if (k < 12) setTimeout(() => Sound.play('card'), k * 70);
      });
      break;
    case 'turn':
      if (!myTurn()) avisoFx(fx.text, 'info', '▶️');
      break;
    case 'join':
    case 'leave':
      Sound.play('click');
      if (!mine) avisoFx(fx.text, 'info', LOG_ICON[fx.kind]);
      break;
    case 'info':
      if (!mine) avisoFx(fx.text, 'info');
      break;
  }
}

/* ---------------- Desenhar ---------------- */
function render() {
  const s = S;
  $('roomCode').textContent = s.code;
  const phaseTxt = { lobby: 'Sala de espera', peek: 'A memorizar', play: 'Em jogo', end: 'Fim da ronda' }[s.phase];
  const total = s.options.rounds;
  const roundTxt = s.round ? (total > 0 ? `Ronda ${s.round}/${total} · ` : `Ronda ${s.round} · `) : '';
  $('roundInfo').textContent = roundTxt + (s.matchOver ? 'Jogo terminado' : phaseTxt);

  const lobby = s.phase === 'lobby';
  $('lobbyPanel').classList.toggle('hidden', !lobby);
  $('piles').classList.toggle('hidden', lobby);
  $('opponents').classList.toggle('hidden', lobby);
  const spec = !!s.spectator;
  $('mySeat').classList.toggle('hidden', lobby || spec);
  $('reactBar').classList.toggle('hidden', spec);
  $('micBtn').classList.toggle('hidden', spec);
  renderSpecBanner();

  if (lobby) renderLobby(); else { renderOpponents(); renderPiles(); if (!spec) renderMySeat(); }
  renderPrompt();
  renderScores();
  renderLog();
  renderChat();
  renderProgress();
  atualizaCartaGrande();

  const gb = $('gringoBanner');
  if (s.phase === 'play' && s.gringoBy !== null) {
    gb.classList.remove('hidden');
    gb.textContent = `📣 ${nomeDe(s.gringoBy)} disse ${s.autogringo ? 'AUTOGRINGO' : 'GRINGO'} · faltam ${s.finalTurnsLeft} jogada(s)`;
  } else gb.classList.add('hidden');
  Voice.paint();
}

function renderLobby() {
  const s = S;
  const p = $('lobbyPanel');
  p.innerHTML = '';
  p.appendChild(el('h3', '', 'Sala de espera'));
  p.appendChild(el('p', '', `Partilha o código <b>${esc(s.code)}</b> ou o link com os teus amigos. Podem jogar de 2 a 6 pessoas.`));
  const share = el('div', 'share-row');
  const inp = el('input');
  inp.value = roomLink();
  inp.readOnly = true;
  inp.onclick = () => inp.select();
  share.appendChild(inp);
  share.appendChild(btn('Copiar', copyLink, 'secondary'));
  p.appendChild(share);
  const list = el('div', 'lobby-players');
  s.players.forEach((pl, i) => {
    const chip = el('div', 'lobby-player');
    chip.appendChild(avatar(i, pl.name));
    chip.appendChild(el('span', '', esc(pl.name) + (i === s.me ? ' (tu)' : '') + (pl.isHost ? ' 👑' : '') +
      (pl.bot && pl.level ? ` <small class="lv">${NIVEL_TXT[pl.level]}</small>` : '')));
    if (pl.bot && s.isHost) {
      const x = el('button', 'chip-x', '✕');
      x.type = 'button';
      x.title = 'Tirar este bot';
      x.onclick = () => act('removeBot', { index: i });
      chip.appendChild(x);
    }
    list.appendChild(chip);
  });
  for (let k = s.players.length; k < 6; k++) list.appendChild(el('div', 'lobby-empty', 'lugar livre'));
  p.appendChild(list);
  if (s.isHost) {
    const row = el('div', 'bot-row');
    row.appendChild(btn('🤖 Adicionar bot', () => act('addBot'), 'secondary', s.players.length >= 6));
    row.appendChild(el('small', '', 'Para completar a mesa ou treinares sozinho.'));
    p.appendChild(row);
  }
  if (s.spectators.length) p.appendChild(el('p', 'spec-line', '👁 A ver: ' + listaEspetadores(s)));
  p.appendChild(optionsBox());
  if (s.spectator) {
    p.appendChild(btn('Sentar-me à mesa', () => act('sit'), 'primary lg', s.players.length >= 6));
    if (s.players.length >= 6) p.appendChild(el('p', '', 'A mesa está cheia. Quando alguém sair podes sentar-te.'));
  } else if (s.isHost) {
    // Sozinho na sala, o botão principal era um botão morto ("à espera de mais jogadores").
    // Agora faz o que desbloqueia a situação: junta um bot e começa.
    if (s.players.length < 2) {
      p.appendChild(btn('🤖 Juntar um bot e começar', () => { act('addBot'); setTimeout(() => act('start'), 350); }, 'primary lg'));
      p.appendChild(el('p', 'lobby-wait', '…ou espera que entre alguém com o código <b>' + esc(s.code) + '</b>.'));
    } else {
      p.appendChild(btn(`Começar jogo (${s.players.length} jogadores)`, () => act('start'), 'primary lg'));
    }
  } else {
    p.appendChild(el('p', '', '⏳ À espera que o anfitrião comece o jogo…'));
  }
}

// Resumo das regras numa linha, para se ver o essencial sem abrir o painel
function resumoRegras(s) {
  const o = s.options;
  const partes = [o.rounds ? `${o.rounds} ronda${o.rounds === 1 ? '' : 's'}` : 'sem limite de rondas'];
  if (o.tourney) partes.push(`torneio de ${o.tourney}`);
  if (o.turnTimer) partes.push(`${o.turnTimer}s por jogada`);
  partes.push(`bots ${NIVEL_TXT[o.botLevel] || 'normal'}`);
  if (o.multiCover) partes.push('coberturas repetidas');
  if (o.autoImmediate) partes.push('acaba ao ficar sem cartas');
  return partes.join(' · ');
}

function optionsBox() {
  const s = S;
  // Painel recolhido por omissão: são cinco definições com explicação, e abertas
  // empurravam o botão de começar para fora do ecrã no telemóvel.
  // Quem o abre fica com ele aberto nas próximas salas (fica guardado no browser).
  const box = el('details', 'options');
  if (LS.get('gringo_regras_abertas') === '1') box.open = true;
  box.addEventListener('toggle', () => LS.set('gringo_regras_abertas', box.open ? '1' : '0'));
  const sum = el('summary', 'options-title',
    `<span>Regras da sala${s.isHost ? '' : ' (escolhidas pelo anfitrião)'}</span><small>${esc(resumoRegras(s))}</small>`);
  box.appendChild(sum);
  // Número de rondas
  const rr = el('div', 'opt' + (s.isHost ? '' : ' ro'));
  const rbox = el('div');
  rbox.appendChild(el('div', '', '<b>Número de rondas</b><small>No fim conta quem tiver menos pontos somados.</small>'));
  const row = el('div', 'rounds-row');
  [1, 3, 5, 10, 20].forEach((n) => {
    const b = el('button', 'pill' + (s.options.rounds === n ? ' on' : ''), String(n));
    b.type = 'button';
    b.disabled = !s.isHost;
    b.onclick = () => act('setOption', { key: 'rounds', value: n });
    row.appendChild(b);
  });
  const inf = el('button', 'pill' + (s.options.rounds === 0 ? ' on' : ''), '∞ sem limite');
  inf.type = 'button';
  inf.disabled = !s.isHost;
  inf.onclick = () => act('setOption', { key: 'rounds', value: 0 });
  row.appendChild(inf);
  if (s.isHost) {
    const num = el('input', 'rounds-num');
    num.type = 'number';
    num.min = 1; num.max = 20;
    num.value = s.options.rounds || '';
    num.placeholder = 'nº';
    num.title = 'Outro número de rondas (1 a 20)';
    num.onchange = () => {
      const n = Math.max(1, Math.min(20, Math.round(Number(num.value) || 0)));
      act('setOption', { key: 'rounds', value: n });
    };
    row.appendChild(num);
  }
  rbox.appendChild(row);
  rr.appendChild(rbox);
  box.appendChild(rr);

  // Torneio: várias partidas seguidas com tabela acumulada
  const to = el('div', 'opt' + (s.isHost ? '' : ' ro'));
  const tobox = el('div');
  tobox.appendChild(el('div', '', '<b>Torneio</b><small>Várias partidas seguidas. Ganha quem vencer mais partidas; em caso de empate, quem tiver menos pontos somados.</small>'));
  const torow = el('div', 'rounds-row');
  [[0, 'desligado'], [3, '3 partidas'], [5, '5 partidas'], [7, '7 partidas'], [10, '10 partidas']].forEach(([n, label]) => {
    const b = el('button', 'pill' + ((s.options.tourney || 0) === n ? ' on' : ''), label);
    b.type = 'button';
    b.disabled = !s.isHost;
    b.onclick = () => act('setOption', { key: 'tourney', value: n });
    torow.appendChild(b);
  });
  tobox.appendChild(torow);
  if (s.tourney) {
    tobox.appendChild(el('small', 'tourney-now',
      s.tourney.over ? '🏆 Torneio terminado. A próxima revanche começa um torneio novo.'
        : `A decorrer: partida ${s.tourney.no} de ${s.tourney.target}.`));
  }
  to.appendChild(tobox);
  box.appendChild(to);

  // Tempo por jogada
  const tr = el('div', 'opt' + (s.isHost ? '' : ' ro'));
  const tbox = el('div');
  tbox.appendChild(el('div', '', '<b>Tempo por jogada</b><small>Quem se distrai perde a vez, em vez de travar a mesa toda.</small>'));
  const trow = el('div', 'rounds-row');
  [[0, 'sem limite'], [20, '20 s'], [30, '30 s'], [45, '45 s'], [60, '60 s'], [90, '90 s']].forEach(([n, label]) => {
    const b = el('button', 'pill' + (s.options.turnTimer === n ? ' on' : ''), label);
    b.type = 'button';
    b.disabled = !s.isHost;
    b.onclick = () => act('setOption', { key: 'turnTimer', value: n });
    trow.appendChild(b);
  });
  tbox.appendChild(trow);
  tr.appendChild(tbox);
  box.appendChild(tr);

  // Nível dos bots (só aparece quando há bots na mesa, ou na sala de espera)
  if (s.players.some((p) => p.bot) || s.phase === 'lobby') {
    const br = el('div', 'opt' + (s.isHost ? '' : ' ro'));
    const bbox = el('div');
    bbox.appendChild(el('div', '', '<b>Nível dos bots</b><small>Muda a memória que têm, os reflexos a cobrir e a coragem para dizer gringo.</small>'));
    const brow = el('div', 'rounds-row');
    [['facil', '🙂 Fácil'], ['normal', '😐 Normal'], ['dificil', '😈 Difícil']].forEach(([v, label]) => {
      const b = el('button', 'pill' + ((s.options.botLevel || 'normal') === v ? ' on' : ''), label);
      b.type = 'button';
      b.disabled = !s.isHost;
      b.onclick = () => act('setOption', { key: 'botLevel', value: v });
      brow.appendChild(b);
    });
    bbox.appendChild(brow);
    br.appendChild(bbox);
    box.appendChild(br);
  }

  const opts = [
    ['multiCover', 'Pode-se cobrir a mesma carta várias vezes', 'Desligado: só o primeiro a cobrir conta; quem cobre depois volta a ficar com a carta e apanha mais uma.'],
    ['autoImmediate', 'Quem fica sem cartas acaba logo a ronda', 'Desligado: os outros ainda jogam mais uma vez, como no Gringo.'],
  ];
  opts.forEach(([key, label, help]) => {
    const row = el('label', 'opt' + (s.isHost ? '' : ' ro'));
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !!s.options[key];
    cb.disabled = !s.isHost;
    cb.onchange = () => act('setOption', { key, value: cb.checked });
    row.appendChild(cb);
    row.appendChild(el('span', '', `<b>${label}</b><small>${help}</small>`));
    box.appendChild(row);
  });
  return box;
}

// Nomes de quem está a ver, com uma marca em quem quer entrar na ronda seguinte
function listaEspetadores(s) {
  return s.spectators.map((x) => esc(x.name) + (x.wants ? ' <b>(quer jogar)</b>' : '')).join(', ');
}

// Botão do anfitrião para tirar alguém da mesa (pede confirmação)
function kickBtn(i) {
  const s = S;
  const p = s.players[i];
  if (!s.isHost || i === s.me || !p) return null;
  const b = el('button', 'mini-btn kick', '✕');
  b.type = 'button';
  b.title = `Tirar ${p.name} da mesa`;
  b.onclick = (e) => {
    e.stopPropagation();
    const box = el('div');
    box.appendChild(el('h2', '', 'Tirar da mesa?'));
    box.appendChild(el('p', 'confirm-text',
      `${esc(p.name)} sai da mesa e as cartas dele voltam ao baralho. ` +
      (p.bot ? 'É um bot, podes juntar outro quando quiseres.' : 'Pode voltar a entrar como espetador, ou sentar-se se houver lugar.')));
    const acoes = el('div', 'modal-actions');
    acoes.appendChild(btn('Cancelar', closeModal));
    acoes.appendChild(btn('Sim, tirar', () => { closeModal(); act('kick', { index: i }); }, 'danger'));
    box.appendChild(acoes);
    openModal(box, 'kick');
  };
  return b;
}

function renderOpponents() {
  const s = S;
  const box = $('opponents');
  box.innerHTML = '';
  const pend = s.pending;
  const targeting = myPending() && ((pend.type === 'J') || (pend.type === 'K' && pend.stage === 'pick'));
  // Com 4 ou mais jogadores, no telemóvel os adversários passam a uma linha compacta
  // (nome à esquerda, cartinhas à direita) para a mesa e a nossa mão caberem no ecrã.
  // O CSS só liga isto até 700 px de largura; no PC fica tudo como estava.
  box.classList.toggle('compacta', s.players.length >= 4);
  box.classList.toggle('a-jogar', s.phase === 'play'); // em jogo, a vez vê-se pela moldura verde

  s.players.forEach((p, i) => {
    if (i === s.me) return;
    const seat = el('div', 'seat');
    seat.dataset.p = i;
    const isTurn = s.phase === 'play' && s.turn === i;
    if (isTurn) seat.classList.add('turn');
    if (!p.connected) seat.classList.add('off');
    if (targeting && i !== s.gringoBy) seat.classList.add('target');

    const head = el('div', 'seat-head');
    const av = avatar(i, p.name);
    if (camOnSeat(i)) av.classList.add('has-cam');
    head.appendChild(av);
    const cards = p.hand.filter(Boolean).length;
    const info = el('div', 'seat-info', `<div class="seat-name"><span class="nm-txt">${esc(p.name)}</span></div><div class="seat-sub">${p.total} pts · ${cards} carta${cards === 1 ? '' : 's'}</div>`);
    const nm = info.firstChild;
    const dot = qDot(i);
    if (dot) nm.appendChild(dot);
    const mb = muteBtn(i);
    if (mb) nm.appendChild(mb);
    const kb = kickBtn(i);
    if (kb) nm.appendChild(kb);
    head.appendChild(info);
    head.appendChild(el('div', 'spacer'));
    const badges = el('div', 'badges');
    if (p.bot) badges.appendChild(el('span', 'badge', 'bot' + (p.level ? ' · ' + NIVEL_TXT[p.level] : '')));
    if (!p.connected && p.graceMs > 0) badges.appendChild(el('span', 'badge red', `a religar <span class="cd" data-until="${s._at + p.graceMs}"></span>`));
    if (isTurn) badges.appendChild(el('span', 'badge green', 'a jogar <span class="thinking"><i></i><i></i><i></i></span>'));
    if (pend && pend.player === i) badges.appendChild(el('span', 'badge purple', 'poder ' + POWER_NAME[pend.type]));
    if (s.gringoBy === i) badges.appendChild(el('span', 'badge red', s.autogringo ? 'autogringo' : 'gringo'));
    if (s.phase === 'peek') badges.appendChild(el('span', 'badge ' + (p.ready ? 'green' : ''), p.ready ? 'pronto' : 'a memorizar'));
    if (p.isHost) badges.appendChild(el('span', 'badge gold', 'anfitrião'));
    if (!p.connected && !(p.graceMs > 0)) badges.appendChild(el('span', 'badge red', 'desligado'));
    head.appendChild(badges);
    seat.appendChild(head);

    const hand = el('div', 'hand');
    p.hand.forEach((c, si) => {
      const ce = cardEl(c, '', i, si);
      if (c && s.gringoBy === i) ce.classList.add('locked');
      if (c && !targeting && canCover() && i !== s.gringoBy) {
        ce.classList.add('clickable', 'c-snap');
        ce.title = `Cobrir a mesa com esta carta (se for ${s.discardTop.rank})`;
        if (coverSel && coverSel.p === i && coverSel.s === si) ce.classList.add('selected');
        ce.onclick = () => {
          Sound.play('click');
          if (!s.players[s.me].hand.some(Boolean)) { act('snapOther', { tp: i, ts: si, slot: null }); return; }
          coverSel = coverSel && coverSel.p === i && coverSel.s === si ? null : { p: i, s: si };
          render();
        };
      }
      if (c && targeting && i !== s.gringoBy) {
        ce.classList.add('clickable', 'c-power');
        if (pend.type === 'J') {
          ce.title = 'Escolher esta carta para trocar';
          if (jSel.other && jSel.other.p === i && jSel.other.s === si) ce.classList.add('selected');
          ce.onclick = () => { Sound.play('click'); jSel.other = { p: i, s: si }; render(); };
        } else {
          ce.title = 'Ver esta carta';
          ce.onclick = () => act('kPeek', { tp: i, ts: si });
        }
      }
      hand.appendChild(ce);
    });
    seat.appendChild(hand);
    const bub = bubbleFor(i);
    if (bub) seat.appendChild(bub);
    box.appendChild(seat);
  });
}

function renderPiles() {
  const s = S;
  // Baralho
  const deck = $('deck');
  deck.innerHTML = '';
  const stack = el('div', 'deck-stack');
  for (let k = 0; k < 3; k++) stack.appendChild(cardEl(s.deckCount ? { hidden: true } : null, 'lg'));
  if (myTurn() && !s.drawn && !s.pending) {
    stack.classList.add('clickable');
    stack.title = 'Tirar uma carta';
    stack.onclick = () => act('draw');
  }
  deck.appendChild(stack);
  $('deckCount').textContent = s.deckCount;

  // Mesa
  const dis = $('discard');
  dis.innerHTML = '';
  const top = s.discardTop ? cardEl(s.discardTop, 'lg') : el('div', 'card lg ghost');
  dis.appendChild(top);

  // Carta tirada
  const dp = $('drawnPile');
  dp.classList.toggle('hidden', !s.drawn);
  const dr = $('drawn');
  dr.innerHTML = '';
  if (s.drawn) {
    const c = cardEl(s.drawn, 'lg');
    if (myTurn()) c.classList.add('fx-flip');
    dr.appendChild(c);
    $('drawnLabel').textContent = myTurn() ? 'A tua carta' : `${nomeDe(s.turn)} está a decidir`;
  }
}

function renderMySeat() {
  const s = S;
  const me = s.players[s.me];
  const locked = s.gringoBy === s.me;
  const pend = s.pending;
  $('mySeat').classList.toggle('turn', myTurn());

  const av = $('myAvatar');
  av.textContent = (me.name[0] || '?').toUpperCase();
  av.style.background = avatarColor(s.me);
  av.dataset.pi = s.me;
  av.classList.toggle('has-cam', camOnSeat(s.me));
  $('myName').textContent = me.name + ' (tu)';
  const myDot = qDot(s.me);
  if (myDot) $('myName').appendChild(myDot);
  const n = me.hand.filter(Boolean).length;
  $('mySub').textContent = `${me.total} pts no total · ${n} carta${n === 1 ? '' : 's'}`;
  const badges = $('myBadges');
  badges.innerHTML = '';
  if (myTurn()) badges.appendChild(el('span', 'badge green', 'a tua vez'));
  if (myPending()) badges.appendChild(el('span', 'badge purple', 'poder ' + POWER_NAME[pend.type]));
  if (locked) badges.appendChild(el('span', 'badge red', 'cartas bloqueadas'));
  if (me.isHost) badges.appendChild(el('span', 'badge gold', 'anfitrião'));

  // Cartas
  const oldBub = $('mySeat').querySelector('.bubble-pop');
  if (oldBub) oldBub.remove();
  const myBub = bubbleFor(s.me);
  if (myBub) $('mySeat').appendChild(myBub);

  const hand = $('myHand');
  hand.innerHTML = '';
  const canPeekPick = s.phase === 'peek' && !me.ready && visibleCount(me.hand) < 2;
  me.hand.forEach((c, i) => {
    const ce = cardEl(c, 'lg', s.me, i);
    if (!c) { hand.appendChild(ce); return; }
    if (locked) ce.classList.add('locked');
    const click = (cls, title, fn) => { ce.classList.add('clickable'); if (cls) ce.classList.add(cls); ce.title = title; ce.onclick = fn; };

    if (canPeekPick) {
      if (peekSel.includes(i)) ce.classList.add('selected');
      click('c-power', 'Ver esta carta', () => {
        Sound.play('click');
        if (peekSel.includes(i)) peekSel = peekSel.filter((x) => x !== i);
        else if (peekSel.length < 2) peekSel.push(i);
        if (peekSel.length === 2) socket.emit('action', { type: 'peek', slots: peekSel });
        render();
      });
    } else if (coverSel && canCover()) {
      click('c-snap', 'Dar esta carta em troca', () => {
        const cs = coverSel;
        coverSel = null;
        act('snapOther', { tp: cs.p, ts: cs.s, slot: i });
      });
    } else if (mode === 'snap' && cobrirComPoder()) {
      // estou a usar um poder, mas quero primeiro pôr outra carta igual por cima
      click('c-snap', `Jogar esta carta igual à mesa (${s.discardTop.rank})`, () => act('snap', { slot: i }));
    } else if (myPending()) {
      if (pend.type === 'Q' && pend.stage === 'pick') click('c-power', 'Ver esta carta', () => act('qPeek', { slot: i }));
      if (pend.type === 'J') {
        if (jSel.mine === i) ce.classList.add('selected');
        click('c-power', 'Escolher esta carta para trocar', () => { Sound.play('click'); jSel.mine = i; render(); });
      }
      if (pend.type === 'K' && pend.stage === 'decide') click('c-power', 'Dar esta carta em troca', () => act('kSwap', { slot: i }));
    } else if (s.phase === 'play' && !locked) {
      if (myTurn() && s.drawn) {
        if (mode === 'double') click('c-snap', 'Jogar par com esta carta', () => act('double', { slot: i }));
        else if (mode === 'snap') click('c-snap', 'Jogar esta carta igual', () => act('snap', { slot: i }));
        else click('', 'Trocar pela carta tirada', () => act('swap', { slot: i }));
      } else if (s.snapOpen && s.discardTop) {
        click('c-snap', `Jogar esta carta (se for ${s.discardTop.rank})`, () => act('snap', { slot: i }));
      }
    }
    hand.appendChild(ce);
  });

  // Botões
  const a = $('actions');
  a.innerHTML = '';
  if (s.phase === 'peek' && !me.ready && visibleCount(me.hand) === 2) {
    a.appendChild(btn('✓ Pronto, já memorizei', () => act('ready'), 'primary lg'));
  }
  if (coverSel && canCover()) {
    a.appendChild(btn('✕ Cancelar', () => { coverSel = null; render(); }, 'secondary'));
  } else if (s.phase === 'play') {
    if (myPending()) {
      // dá para despachar outra carta igual à da mesa sem perder o poder
      if (cobrirComPoder()) {
        a.appendChild(btn(mode === 'snap' ? '✕ Cancelar' : `⚡ Também tenho um ${s.discardTop.rank}`,
          () => { mode = mode === 'snap' ? null : 'snap'; Sound.play('click'); render(); },
          mode === 'snap' ? 'active' : 'secondary'));
      }
      if (pend.type === 'Q' && pend.stage === 'pick') a.appendChild(btn('Não usar o poder', () => act('powerDone')));
      if (pend.type === 'Q' && pend.stage === 'seen') a.appendChild(btn('✓ Feito, já memorizei', () => act('powerDone'), 'primary'));
      if (pend.type === 'J') {
        const ok = jSel.mine !== null && jSel.other !== null;
        a.appendChild(btn('🔀 Trocar as cartas', () => act('jSwap', { slot: jSel.mine, tp: jSel.other.p, ts: jSel.other.s }), 'purple', !ok));
        a.appendChild(btn('Não usar o poder', () => act('powerDone')));
      }
      if (pend.type === 'K' && pend.stage === 'pick') a.appendChild(btn('Não usar o poder', () => act('powerDone')));
      if (pend.type === 'K' && pend.stage === 'decide') a.appendChild(btn('Não trocar', () => act('powerDone')));
    } else if (myTurn() && !s.drawn) {
      a.appendChild(btn('🂠 Tirar carta', () => act('draw'), 'primary lg'));
      if (s.gringoBy === null) a.appendChild(btn('📣 Gringo!', confirmGringo, 'danger lg'));
    } else if (myTurn() && s.drawn) {
      const power = ['Q', 'J', 'K'].includes(s.drawn.rank);
      a.appendChild(btn(power ? `⬇️ Jogar na mesa e usar o poder (${POWER_NAME[s.drawn.rank]})` : '⬇️ Jogar na mesa',
        () => act('discard'), power ? 'purple' : 'secondary'));
      if (me.hand.some(Boolean)) {
        a.appendChild(btn(mode === 'double' ? '✕ Cancelar par' : `🃏 Fazer par de ${s.drawn.rank}`,
          () => { mode = mode === 'double' ? null : 'double'; Sound.play('click'); render(); }, mode === 'double' ? 'active' : 'secondary'));
      }
      if (s.snapOpen && s.discardTop && me.hand.some(Boolean)) {
        a.appendChild(btn(mode === 'snap' ? '✕ Cancelar' : `⚡ Carta igual à mesa (${s.discardTop.rank})`,
          () => { mode = mode === 'snap' ? null : 'snap'; Sound.play('click'); render(); }, mode === 'snap' ? 'active' : 'secondary'));
      }
    }
  }
  if (s.phase === 'end') {
    if (s.matchOver) {
      a.appendChild(btn('👑 Ver classificação final', showMatchEnd, 'secondary'));
      rematchButtons(a);
    } else {
      a.appendChild(btn('🏆 Ver resultados', showResults, 'secondary'));
      if (s.isHost) a.appendChild(btn('Próxima ronda ▶', () => act('newRound'), 'primary'));
    }
  }
}

// Enquanto o poder mostra uma carta, ela aparece em grande no meio do ecrã
function atualizaCartaGrande() {
  const s = S;
  const pend = s.pending;
  if (!pend || pend.player !== s.me) return escondeCartaGrande();
  let achada = null;
  let etiqueta = '';
  s.players.forEach((p, i) => {
    p.hand.forEach((c) => {
      if (c && c.peeking && !c.hidden) {
        achada = c;
        etiqueta = i === s.me ? '👁 A tua carta — memoriza!' : `👁 Carta de ${esc(p.name)} — memoriza!`;
      }
    });
  });
  if (!achada) return escondeCartaGrande();
  const chave = etiqueta + achada.rank + achada.suit;
  if (atualizaCartaGrande.ultima !== chave) {
    atualizaCartaGrande.ultima = chave;
    mostraCartaGrande(achada, etiqueta);
  }
}

function renderPrompt() {
  const s = S;
  const pr = $('prompt');
  let icon = 'ℹ️', cls = '', html = '';
  const me = s.players[s.me];
  const pend = s.pending;
  const turnName = s.players[s.turn] ? esc(s.players[s.turn].name) : '';
  let snapHint = '';
  if (s.phase === 'play' && s.snapOpen && s.discardTop && s.gringoBy !== s.me) {
    snapHint = coverClosed()
      ? `<span class="hint">🔒 O <b>${s.discardTop.rank}</b> já foi coberto — quem cobrir agora é penalizado.</span>`
      : `<span class="hint">⚡ Tens um <b>${s.discardTop.rank}</b>, ou sabes quem tem? Clica nessa carta rápido para cobrir!</span>`;
  }

  if (s.spectator) {
    icon = '👁';
    if (s.phase === 'lobby') html = 'Estás a ver a sala como espetador. Quando houver um lugar livre podes sentar-te.';
    else if (s.phase === 'peek') html = 'Os jogadores estão a memorizar as cartas…';
    else if (s.phase === 'play') html = (pend ? `<b>${turnName}</b> está a usar o poder do <b>${POWER_NAME[pend.type]}</b>…` : `Vez de <b>${turnName}</b>.`) + timerBar();
    else if (s.matchOver) html = `<b>Fim do jogo!</b> ${(s.champions || []).map((i) => esc(nomeDe(i))).join(' e ')} ganhou.`;
    else html = '<b>Fim da ronda!</b> À espera do anfitrião.';
    pr.className = 'prompt';
    pr.innerHTML = `<span class="p-ico">${icon}</span><div>${html}</div>`;
    return;
  }

  if (s.phase === 'lobby') {
    icon = '👥';
    // Sozinho, a frase tem de apontar para o mesmo que o botão grande faz
    html = `À espera de jogadores <b>(${s.players.length}/6)</b>.` +
      (!s.isHost ? ' O anfitrião vai começar o jogo.'
        : s.players.length < 2 ? ' Manda o link aos teus amigos, ou carrega em <b>Juntar um bot e começar</b> para experimentares já.'
          : ' Quando estiverem todos, carrega em <b>Começar jogo</b>.');
  } else if (s.phase === 'peek') {
    const seen = visibleCount(me.hand);
    if (me.ready) { icon = '⏳'; html = 'À espera que os outros memorizem as cartas…'; }
    else if (seen === 2) { icon = '🧠'; cls = 'warn'; html = '<b>Memoriza bem estas 2 cartas!</b> Quando estiveres pronto, carrega em <b>Pronto</b>.<span class="hint">Depois disso deixas de as ver.</span>'; }
    else { icon = '👀'; cls = 'turn'; html = `Escolhe <b>2 das tuas cartas</b> para veres (${peekSel.length}/2).`; }
  } else if (s.phase === 'play' && coverSel && canCover()) {
    icon = '🎯'; cls = 'warn';
    html = `Vais cobrir o <b>${s.discardTop.rank}</b> com a carta de <b>${esc(nomeDe(coverSel.p))}</b>. Agora clica na carta <b>tua</b> que lhe vais dar.<span class="hint">Se a carta dele não for ${s.discardTop.rank}, apanhas uma carta sem ver.</span>`;
  } else if (s.phase === 'play') {
    if (myPending() && mode === 'snap') {
      icon = '⚡'; cls = 'warn';
      html = `Clica na tua carta <b>${s.discardTop.rank}</b> para a pôr por cima. <span class="hint">O poder do ${POWER_NAME[pend.type]} fica à tua espera a seguir.</span>`;
    } else if (myPending()) {
      cls = 'power';
      if (pend.type === 'Q') {
        icon = '♛';
        html = pend.stage === 'pick'
          ? '<b>Poder da Dama:</b> clica numa das <b>tuas</b> cartas para a veres.'
            + (cobrirComPoder() ? `<span class="hint">⚡ Tens outro ${S.discardTop.rank}? Podes pô-lo por cima primeiro, sem perder o poder.</span>` : '')
          : '<b>Memoriza a carta</b> e carrega em <b>Feito</b>.';
      } else if (pend.type === 'J') {
        icon = '♞';
        const step = jSel.mine === null ? 'Escolhe primeiro uma carta <b>tua</b>.' : (jSel.other === null ? 'Agora escolhe uma carta de <b>outro jogador</b>.' : 'Carrega em <b>Trocar as cartas</b> para confirmar.');
        html = `<b>Poder do Valete:</b> trocas uma carta tua com uma de outro jogador, sem ninguém ver. <span class="hint">${step}</span>` +
          (cobrirComPoder() ? `<span class="hint">⚡ Tens outro ${S.discardTop.rank}? Podes pô-lo por cima primeiro, sem perder o poder.</span>` : '');
      } else {
        icon = '♚';
        html = pend.stage === 'pick'
          ? '<b>Poder do Rei:</b> clica numa carta de <b>outro jogador</b> para a veres.'
            + (cobrirComPoder() ? `<span class="hint">⚡ Tens outro ${S.discardTop.rank}? Podes pô-lo por cima primeiro, sem perder o poder.</span>` : '')
          : `Estás a ver a carta de <b>${esc(nomeDe(pend.target.p))}</b>. Para ficares com ela, clica na carta <b>tua</b> que lhe queres dar. <span class="hint">Ou carrega em <b>Não trocar</b>.</span>`;
      }
    } else if (pend) {
      icon = '✨'; cls = 'power';
      html = `<b>${turnName}</b> está a usar o poder do <b>${POWER_NAME[pend.type]}</b>…` + snapHint;
    } else if (s.gringoBy === s.me) {
      icon = '🔒'; cls = 'alert';
      html = `Disseste <b>${s.autogringo ? 'Autogringo' : 'Gringo'}</b>! As tuas cartas estão bloqueadas. Faltam ${s.finalTurnsLeft} jogada(s) dos outros.`;
    } else if (myTurn() && !s.drawn) {
      icon = '🟢'; cls = 'turn';
      html = '<b>É a tua vez!</b> Tira uma carta do baralho' + (s.gringoBy === null ? ', ou diz <b>Gringo</b> se achas que tens menos pontos.' : '.') + snapHint;
    } else if (myTurn() && s.drawn) {
      icon = '🟢'; cls = 'turn';
      const r = s.drawn.rank;
      if (mode === 'double') {
        html = `<b>Fazer par:</b> clica na tua carta <b>${r}</b> para jogares as duas.<span class="hint">Se te enganares, a carta tirada vai para a mesa e apanhas uma carta sem ver.</span>`;
      } else if (mode === 'snap') {
        html = `Clica na tua carta igual à da mesa (<b>${s.discardTop.rank}</b>).`;
      } else {
        const power = ['Q', 'J', 'K'].includes(r)
          ? `<span class="hint">✨ Se jogares este ${POWER_NAME[r]} na mesa, ganhas o poder: ${{ Q: 'ver uma carta tua', J: 'trocar uma carta com outro jogador sem ver', K: 'ver uma carta de outro jogador e decidir se trocas' }[r]}.</span>`
          : '<span class="hint">Tens outra igual? Usa <b>Fazer par</b> para jogar as duas.</span>';
        html = `Tiraste <b>${r}${s.drawn.suit}</b>. Clica numa carta tua para a <b>trocar</b>, ou joga-a na mesa.` + power;
      }
    } else {
      icon = '⏳'; cls = s.snapOpen && s.discardTop && s.gringoBy !== s.me ? 'warn' : '';
      html = `Vez de <b>${turnName}</b>.` + snapHint;
    }
  } else if (s.phase === 'end' && s.matchOver) {
    icon = '👑'; cls = 'warn';
    const ch = s.champions || [];
    const champs = ch.map((i) => esc(nomeDe(i))).join(' e ');
    html = `<b>Fim do jogo!</b> ${ch.length > 1 ? 'Campeões' : 'Campeão'}: <b>${champs}</b>, com menos pontos ao fim de ${s.round === 1 ? '1 ronda' : s.round + ' rondas'}.` +
      (s.isHost ? ' Carrega em <b>Jogo novo</b> para recomeçar do zero.' : ' À espera do anfitrião.');
  } else if (s.phase === 'end') {
    icon = '🏆'; cls = 'warn';
    const w = s.results ? s.results.winners.map((i) => esc(nomeDe(i))).join(' e ') : '';
    html = `<b>Fim da ronda!</b> Ganhou ${w}. Todas as cartas estão à mostra.` + (s.isHost ? ' Carrega em <b>Próxima ronda</b> para continuar.' : ' À espera do anfitrião.');
  }
  if (s.phase === 'play' && !(pend && pend.player !== s.turn)) html += timerBar();
  pr.className = 'prompt ' + cls;
  pr.innerHTML = `<span class="p-ico">${icon}</span><div>${html}</div>`;
}

// Barra com o tempo que falta na jogada (se o anfitrião ligou o temporizador)
function timerBar() {
  const s = S;
  if (s.turnLeftMs == null || !s.options.turnTimer) return '';
  return `<div class="tbar" data-until="${s._at + s.turnLeftMs}" data-total="${s.options.turnTimer * 1000}"><i></i><span class="tsecs"></span></div>`;
}

// Lugar de cada jogador, com empates a partilhar a mesma posição
function placesByTotal(players) {
  const sorted = [...players].map((p) => p.total).sort((a, b) => a - b);
  return players.map((p) => sorted.indexOf(p.total) + 1);
}

function renderScores() {
  const s = S;
  const order = s.players.map((p, i) => ({ p, i })).sort((a, b) => a.p.total - b.p.total);
  const places = placesByTotal(s.players);
  $('scoreList').innerHTML = '';
  order.forEach(({ p, i }) => {
    const row = el('div', 'score-row' + (i === s.me ? ' me' : '') + (s.phase === 'play' && s.turn === i ? ' turn' : ''));
    row.appendChild(el('span', 'pos', s.round ? places[i] : '·'));
    row.appendChild(avatar(i, p.name));
    row.appendChild(el('span', 'nm', esc(p.name) + (i === s.me ? ' (tu)' : '') + (p.connected ? '' : ' · off')));
    const dot = qDot(i);
    if (dot) row.appendChild(dot);
    const mb = muteBtn(i);
    if (mb) row.appendChild(mb);
    row.appendChild(el('span', 'pts', p.total));
    $('scoreList').appendChild(row);
  });
  if (s.spectators.length) $('scoreList').appendChild(el('div', 'spec-line', '👁 A ver: ' + listaEspetadores(s)));
}

// Mensagem só com emojis aparece em tamanho grande
const onlyEmoji = (t) => /^(\p{Extended_Pictographic}|\uFE0F|\u200D|\s){1,6}$/u.test(t);

function renderChat() {
  const list = $('chatList');
  const chat = S.chat || [];
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 50;
  if (!chat.length) {
    list.innerHTML = '<div class="chat-empty">Ainda não há mensagens.<br>Escreve algo para falares com os outros jogadores 👋</div>';
    return;
  }
  list.innerHTML = '';
  chat.forEach((m) => {
    const row = el('div', 'msg' + (m.mine ? ' me' : '') + (onlyEmoji(m.text) ? ' big' : ''));
    row.appendChild(avatar(m.i, m.name));
    const b = el('div', 'bubble');
    if (!m.mine) b.appendChild(el('div', 'who', esc(m.name)));
    b.appendChild(el('div', 'txt', esc(m.text)));
    row.appendChild(b);
    list.appendChild(row);
  });
  const escrevem = S.players.filter((p, i) => p.typing && i !== S.me).map((p) => p.name);
  if (escrevem.length) {
    const t = el('div', 'typing-line',
      `${escrevem.join(', ')} ${escrevem.length > 1 ? 'estão' : 'está'} a escrever <span class="thinking"><i></i><i></i><i></i></span>`);
    list.appendChild(t);
  }
  if (atBottom) list.scrollTop = list.scrollHeight;
}

// Bolinhas no topo com as rondas já jogadas
function renderProgress() {
  const box = $('matchProgress');
  const total = S.options.rounds;
  if (!total || total > 20) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = '';
  // Em torneio, antes das bolinhas vem "Partida 2/5"
  if (S.tourney && !S.tourney.over) {
    const t = el('span', 'tourney-chip', `🏆 ${S.tourney.no}/${S.tourney.target}`);
    t.title = `Torneio: partida ${S.tourney.no} de ${S.tourney.target}`;
    box.appendChild(t);
  }
  for (let i = 1; i <= total; i++) {
    const d = el('span');
    if (i < S.round || (i === S.round && S.phase === 'end')) d.className = 'done';
    else if (i === S.round) d.className = 'now';
    box.appendChild(d);
  }
}

// Balão com a última mensagem, por cima do jogador
function bubbleFor(i) {
  const b = bubbles[i];
  if (!b || Date.now() - b.t > 4000) return null;
  const d = el('div', 'bubble-pop' + (onlyEmoji(b.text) ? ' big' : ''), esc(b.text));
  return d;
}

function renderLog() {
  const log = $('log');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.innerHTML = S.log.map((l) =>
    `<div class="log-item"><span class="li">${LOG_ICON[l.kind] || '•'}</span><span>${esc(l.text)}</span></div>`).join('');
  if (atBottom || !prevS) log.scrollTop = log.scrollHeight;
}

/* ---------------- Janelas específicas ---------------- */
function confirmGringo() {
  const box = el('div');
  box.appendChild(el('h2', '', '📣 Dizer Gringo?'));
  box.appendChild(el('p', 'confirm-text',
    'Se achas que tens menos pontos do que todos, diz Gringo. Nesta vez não jogas, as tuas cartas ficam bloqueadas, os outros jogam mais uma vez e depois mostram-se todas as cartas.'));
  const actions = el('div', 'modal-actions');
  actions.appendChild(btn('Cancelar', closeModal));
  actions.appendChild(btn('Sim, GRINGO!', () => { closeModal(); act('gringo'); }, 'danger'));
  box.appendChild(actions);
  openModal(box, 'gringo');
}

function showResults() {
  const s = S;
  if (!s || s.phase !== 'end' || !s.results) return;
  const box = el('div');
  const w = s.results.winners.map((i) => esc(nomeDe(i))).join(' e ');
  const iWon = s.results.winners.includes(s.me);
  box.appendChild(el('h2', '', iWon ? '🏆 Ganhaste a ronda!' : `🏆 Fim da ronda ${s.round}`));
  box.appendChild(el('p', 'lead', `Vencedor: <b>${w}</b> com ${Math.min(...s.results.scores)} pontos.`));
  const t = el('table', 'results-table');
  t.innerHTML = '<tr><th>Jogador</th><th>Cartas</th><th style="text-align:right">Ronda</th><th style="text-align:right">Total</th></tr>';
  s.players.map((p, i) => ({ p, i })).sort((a, b) => s.results.scores[a.i] - s.results.scores[b.i]).forEach(({ p, i }) => {
    const tr = el('tr', s.results.winners.includes(i) ? 'win' : '');
    tr.appendChild(el('td', '', (s.results.winners.includes(i) ? '🏆 ' : '') + esc(p.name) + (i === s.me ? ' (tu)' : '')));
    const td = el('td');
    const mini = el('div', 'mini');
    p.hand.filter(Boolean).forEach((c) => mini.appendChild(cardEl(c)));
    if (!mini.children.length) mini.textContent = '—';
    td.appendChild(mini);
    tr.appendChild(td);
    tr.appendChild(el('td', 'num', s.results.scores[i]));
    tr.appendChild(el('td', 'num', p.total));
    t.appendChild(tr);
  });
  box.appendChild(t);
  const porRonda = tabelaPorRonda(s);
  if (porRonda) box.appendChild(porRonda);
  const actions = el('div', 'modal-actions');
  actions.appendChild(btn('Ver a mesa', closeModal));
  if (s.isHost) actions.appendChild(btn('Próxima ronda ▶', () => { closeModal(); act('newRound'); }, 'primary'));
  else actions.appendChild(el('span', 'muted', 'À espera do anfitrião…'));
  box.appendChild(actions);
  openModal(box, 'results');
}

// Tabela com os pontos que cada um fez em cada ronda
function tabelaPorRonda(s) {
  const h = s.history || [];
  if (h.length < 2) return null;
  const nomes = s.players.map((p) => p.name);
  const caixa = el('div', 'round-table-wrap');
  caixa.appendChild(el('div', 'panel-title', 'Ronda a ronda'));
  const t = el('table', 'results-table rounds');
  // Nomes curtos para caberem nas colunas, mas sem ficarem todos iguais (Bot Rita / Bot Zé)
  const curto = (n) => {
    const partes = n.split(' ');
    const base = partes.length > 1 && /^bot$/i.test(partes[0]) ? partes.slice(1).join(' ') : partes[0];
    return base.length > 9 ? base.slice(0, 8) + '…' : base;
  };
  let cab = '<tr><th>Ronda</th>';
  nomes.forEach((n) => { cab += `<th style="text-align:right" title="${esc(n)}">${esc(curto(n))}</th>`; });
  t.innerHTML = cab + '</tr>';
  h.forEach((r) => {
    const tr = el('tr');
    tr.appendChild(el('td', '', r.round + 'ª'));
    nomes.forEach((n) => {
      const j = r.names.indexOf(n);
      const v = j >= 0 ? r.scores[j] : null;
      const td = el('td', 'num' + (j >= 0 && r.winners.includes(j) ? ' best' : ''), v === null ? '–' : v);
      tr.appendChild(td);
    });
    t.appendChild(tr);
  });
  // linha dos totais
  const tot = el('tr', 'total-row');
  tot.appendChild(el('td', '', 'Total'));
  s.players.forEach((p) => tot.appendChild(el('td', 'num', p.total)));
  t.appendChild(tot);
  caixa.appendChild(t);
  return caixa;
}

// Prémios divertidos do fim do jogo
function caixaPremios(s) {
  const a = s.awards || [];
  if (!a.length) return null;
  const caixa = el('div', 'awards');
  caixa.appendChild(el('div', 'panel-title', 'Prémios'));
  a.forEach((p) => {
    const linha = el('div', 'award');
    linha.appendChild(el('div', 'aw-ico', p.icone));
    linha.appendChild(el('div', '', `<b>${esc(p.titulo)}</b><small>${esc(p.quem.join(' e '))} — ${esc(p.texto)}</small>`));
    caixa.appendChild(linha);
  });
  return caixa;
}

// Tabela acumulada do torneio (só aparece quando o torneio está ligado)
function caixaTorneio(s) {
  const t = s.tourney;
  if (!t || !t.rows.length) return null;
  const caixa = el('div', 'tourney-box');
  caixa.appendChild(el('div', 'panel-title',
    t.over ? '🏆 Torneio terminado' : `🏆 Torneio — partida ${t.no} de ${t.target}`));
  if (t.over) {
    const quem = t.champions.join(' e ');
    caixa.appendChild(el('p', 'lead', t.champions.length > 1
      ? `${esc(quem)} ganharam o torneio.`
      : `${esc(quem)} é o campeão do torneio.`));
  }
  const tab = el('table', 'results-table');
  tab.innerHTML = '<tr><th>#</th><th>Jogador</th><th style="text-align:right">Partidas ganhas</th><th style="text-align:right">Pontos</th></tr>';
  t.rows.forEach((r, k) => {
    const tr = el('tr', k === 0 && t.over ? 'win' : '');
    tr.innerHTML = `<td>${k + 1}º</td><td>${esc((r.avatar ? r.avatar + ' ' : '') + r.name)}${r.bot ? ' 🤖' : ''}</td>` +
      `<td class="num">${r.wins}</td><td class="num">${r.pts}</td>`;
    tab.appendChild(tr);
  });
  caixa.appendChild(tab);
  if (!t.over) caixa.appendChild(el('small', 'set-hint', `Faltam ${t.target - t.no} partida(s). Carrega em revanche para jogar a seguinte.`));
  return caixa;
}

/* ---------------- Imagem do fim da partida ----------------
   Desenha um cartão num <canvas> com o pódio, a tabela e os prémios.
   No telemóvel abre a partilha do sistema (WhatsApp, etc.); no PC descarrega. */
function desenhaCartaoFinal(s) {
  const L = 1080;                                    // largura fixa
  const ordem = s.players.map((p, i) => ({ p, i })).sort((a, b) => a.p.total - b.p.total);
  const premios = (s.awards || []).slice(0, 3);
  // Altura à medida do conteúdo, para não ficar um vazio enorme em baixo
  const A = 820 + ordem.length * 48 + (premios.length ? premios.length * 46 + 80 : 0) + 90;
  const cv = document.createElement('canvas');
  cv.width = L; cv.height = A;
  const g = cv.getContext('2d');

  // Fundo verde de mesa, com um brilho no meio
  g.fillStyle = '#0d1512';
  g.fillRect(0, 0, L, A);
  const brilho = g.createRadialGradient(L / 2, 380, 60, L / 2, 380, 760);
  brilho.addColorStop(0, '#1d4b38');
  brilho.addColorStop(1, '#0d1512');
  g.fillStyle = brilho;
  g.fillRect(0, 0, L, A);

  const centro = (txt, y, fonte, cor) => {
    g.font = fonte; g.fillStyle = cor; g.textAlign = 'center';
    g.fillText(txt, L / 2, y);
  };

  centro('♠ GRINGO ♥', 100, '700 50px Georgia, serif', '#e8b64c');
  const data = new Date().toLocaleDateString('pt-PT', { day: '2-digit', month: 'long', year: 'numeric' });
  centro(data, 146, '400 26px Inter, sans-serif', '#9fb3aa');

  const champs = s.champions || [];
  const nomes = champs.map((i) => nomeDe(i)).join(' e ');
  centro(champs.length > 1 ? 'CAMPEÕES' : 'CAMPEÃO', 226, '800 32px Inter, sans-serif', '#9fb3aa');
  centro(nomes.slice(0, 26), 292, '800 56px Inter, sans-serif', '#ffffff');
  const rondas = s.round === 1 ? '1 ronda' : s.round + ' rondas';
  centro(`${Math.min(...s.players.map((p) => p.total))} pontos em ${rondas}`, 340, '400 28px Inter, sans-serif', '#e8b64c');

  // Pódio: 2º à esquerda, 1º ao meio, 3º à direita — centrado conforme quantos há
  const lugares = placesByTotal(s.players);
  // Com 3 ou mais: 2º à esquerda, 1º ao meio, 3º à direita. Com dois, 1º e 2º lado a lado.
  const pod = (ordem.length >= 3 ? [ordem[1], ordem[0], ordem[2]] : [ordem[0], ordem[1]]).filter(Boolean);
  const alturas = { 1: 215, 2: 160, 3: 118 };
  const cores = { 1: '#e8b64c', 2: '#c6ccd2', 3: '#c78b52' };
  const baseY = 730;
  const larg = 230;
  const gap = 40;
  const total = pod.length * larg + (pod.length - 1) * gap;
  const x0 = (L - total) / 2;
  pod.forEach((entrada, k) => {
    const lugar = Math.min(lugares[entrada.i], 3);
    const h = alturas[lugar] || 110;
    const x = x0 + k * (larg + gap);
    g.fillStyle = cores[lugar] || '#6b7a74';
    g.fillRect(x, baseY - h, larg, h);
    g.fillStyle = '#0d1512';
    g.font = '800 38px Inter, sans-serif';
    g.textAlign = 'center';
    g.fillText(lugar + 'º', x + larg / 2, baseY - h / 2 + 13);
    g.fillStyle = '#ffffff';
    g.font = '700 30px Inter, sans-serif';
    g.fillText(entrada.p.name.slice(0, 12), x + larg / 2, baseY - h - 54);
    g.fillStyle = '#9fb3aa';
    g.font = '400 26px Inter, sans-serif';
    g.fillText(entrada.p.total + ' pts', x + larg / 2, baseY - h - 22);
    if (lugar === 1) { g.font = '44px serif'; g.fillText('👑', x + larg / 2, baseY - h - 94); }
  });

  // Tabela completa
  let y = 800;
  g.textAlign = 'left';
  g.font = '700 28px Inter, sans-serif';
  g.fillStyle = '#9fb3aa';
  g.fillText('Classificação final', 70, y);
  ordem.forEach((entrada) => {
    y += 48;
    const venceu = champs.includes(entrada.i);
    g.fillStyle = venceu ? 'rgba(232,182,76,0.14)' : 'rgba(255,255,255,0.04)';
    g.fillRect(60, y - 33, L - 120, 42);
    g.fillStyle = venceu ? '#e8b64c' : '#ffffff';
    g.font = '600 28px Inter, sans-serif';
    g.textAlign = 'left';
    g.fillText(`${lugares[entrada.i]}º  ${entrada.p.name.slice(0, 16)}${entrada.p.bot ? ' (bot)' : ''}`, 80, y);
    g.textAlign = 'right';
    g.fillText(String(entrada.p.total), L - 80, y);
  });

  // Prémios
  if (premios.length) {
    y += 70;
    g.textAlign = 'left';
    g.font = '700 28px Inter, sans-serif';
    g.fillStyle = '#9fb3aa';
    g.fillText('Prémios', 70, y);
    premios.forEach((pr) => {
      y += 46;
      g.fillStyle = '#ffffff';
      g.font = '500 25px Inter, sans-serif';
      g.fillText(`${pr.icone}  ${pr.titulo}: ${pr.quem.join(' e ')}`.slice(0, 52), 80, y);
    });
  }

  centro('gringo-online', A - 40, '400 22px Inter, sans-serif', '#6b7a74');
  return cv;
}

function guardarImagemFinal(s) {
  let cv;
  try { cv = desenhaCartaoFinal(s); } catch (e) { toast('Não consegui criar a imagem.', 'error', '⚠️'); return; }
  cv.toBlob((blob) => {
    if (!blob) { toast('Não consegui criar a imagem.', 'error', '⚠️'); return; }
    const nome = `gringo-${new Date().toISOString().slice(0, 10)}.png`;
    const ficheiro = new File([blob], nome, { type: 'image/png' });
    // No telemóvel: partilha do sistema. Se não der, descarrega o ficheiro.
    if (navigator.canShare && navigator.canShare({ files: [ficheiro] })) {
      navigator.share({ files: [ficheiro], title: 'Gringo', text: 'Resultado do Gringo!' })
        .catch(() => descarrega(blob, nome));
      return;
    }
    descarrega(blob, nome);
  }, 'image/png');
}
function descarrega(blob, nome) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Imagem guardada nas transferências.', 'success', '📸');
}

function showMatchEnd() {
  const s = S;
  if (!s || !s.matchOver) return;
  const order = s.players.map((p, i) => ({ p, i })).sort((a, b) => a.p.total - b.p.total);
  const champs = s.champions || [];
  const iWon = champs.includes(s.me);
  const box = el('div');
  box.appendChild(el('h2', '', iWon ? (champs.length > 1 ? '👑 Ganhaste (empate)!' : '👑 És o campeão!') : '👑 Fim do jogo'));
  const nomes = champs.map((i) => esc(nomeDe(i))).join(' e ');
  const verbo = champs.length > 1 ? 'ganharam' : 'ganhou';
  const rondas = s.round === 1 ? '1 ronda' : `${s.round} rondas`;
  box.appendChild(el('p', 'lead',
    `${nomes} ${verbo} com ${Math.min(...s.players.map((p) => p.total))} pontos ao fim de ${rondas}.`));

  // Pódio dos três primeiros
  const pod = el('div', 'podium');
  const placeOf = placesByTotal(s.players);
  const podium = [order[1], order[0], order[2]].filter(Boolean);
  podium.forEach((entry) => {
    const place = Math.min(placeOf[entry.i], 3);
    const c = el('div', 'pod p' + place);
    if (place === 1) c.appendChild(el('div', 'crown', '👑'));
    c.appendChild(avatar(entry.i, entry.p.name));
    c.appendChild(el('div', 'pod-name', esc(entry.p.name) + (entry.i === s.me ? ' (tu)' : '')));
    c.appendChild(el('div', 'pts', entry.p.total + ' pts'));
    c.appendChild(el('div', 'bar', place + 'º'));
    pod.appendChild(c);
  });
  box.appendChild(pod);

  const t = el('table', 'results-table');
  t.innerHTML = '<tr><th>#</th><th>Jogador</th><th style="text-align:right">Pontos</th></tr>';
  order.forEach((entry) => {
    const tr = el('tr', champs.includes(entry.i) ? 'win' : '');
    tr.appendChild(el('td', '', placeOf[entry.i] + 'º'));
    tr.appendChild(el('td', '', esc(entry.p.name) + (entry.i === s.me ? ' (tu)' : '')));
    tr.appendChild(el('td', 'num', entry.p.total));
    t.appendChild(tr);
  });
  box.appendChild(t);
  const porRonda = tabelaPorRonda(s);
  if (porRonda) box.appendChild(porRonda);
  const premios = caixaPremios(s);
  if (premios) box.appendChild(premios);
  const torneio = caixaTorneio(s);
  if (torneio) box.appendChild(torneio);

  const actions = el('div', 'modal-actions');
  actions.appendChild(btn('📸 Guardar imagem', () => guardarImagemFinal(s), 'secondary'));
  actions.appendChild(btn('Fechar', closeModal));
  if (s.spectator) actions.appendChild(el('span', 'muted', 'À espera do anfitrião…'));
  else rematchButtons(actions, true);
  box.appendChild(actions);
  openModal(box, 'match');
  limpaCacheRanking(); // há uma partida nova guardada: o ranking tem de ser lido outra vez
  Sound.play('end');
}

document.addEventListener('keydown', (e) => {
  const typing = document.activeElement && document.activeElement.tagName === 'INPUT';
  // Enter abre o chat rapidamente
  if (e.key === 'Enter' && !typing && !modalKind && joined) { setTab('chat'); e.preventDefault(); return; }
  if (e.key === 'Escape') {
    if (typing) { document.activeElement.blur(); return; }
    if (modalKind) closeModal();
    else if (mode) { mode = null; render(); }
  }
});

/* ============================================================
   Extras: bolinhas de ligação, silenciar, espetadores, revanche,
   reações, aviso de vez, contadores e ranking
   ============================================================ */
const camOnSeat = (i) => Prefs.get('camMode') === 'table' && S.phase !== 'lobby' && Voice.canSeeCam(i);

function qDot(i) {
  const p = S.players[i];
  if (!p || p.bot) return null;
  const q = Voice.qualityOf(i);
  if (q.level === 'off') return null;
  const d = el('span', 'qdot q-' + q.level);
  d.title = q.text;
  return d;
}

function muteBtn(i) {
  const p = S.players[i];
  if (!p || i === S.me || p.bot || !p.voice) return null;
  const on = Voice.isLocalMuted(p.name);
  const b = el('button', 'mini-btn' + (on ? ' on' : ''), on ? '🔕' : '🔇');
  b.type = 'button';
  b.title = on ? `Voltar a ouvir ${p.name}` : `Silenciar ${p.name} só para ti`;
  b.onclick = (e) => { e.stopPropagation(); Voice.toggleLocalMute(p.name); };
  return b;
}

function renderSpecBanner() {
  const b = $('specBanner');
  if (!S.spectator) { b.classList.add('hidden'); return; }
  b.classList.remove('hidden');
  b.innerHTML = '👁 Estás a ver como espetador. Podes escrever no chat.';
  if (S.phase === 'lobby' && S.players.length < 6) {
    b.appendChild(btn('Sentar-me', () => act('sit'), 'primary'));
  } else if (S.phase !== 'lobby') {
    // A meio do jogo só se entra no início da ronda seguinte
    b.appendChild(btn(S.iWant ? '✓ Entras na ronda seguinte (clica para desistir)' : '🪑 Quero entrar na ronda seguinte',
      () => act('wantPlay'), S.iWant ? 'secondary' : 'primary'));
    if (S.iWant) b.appendChild(el('small', 'spec-hint', 'Entras com a média de pontos dos outros, para ninguém ficar com vantagem.'));
  }
}

function rematchButtons(box, inModal) {
  const s = S;
  // Em torneio a meio, a revanche é a partida seguinte da série
  const emTorneio = s.tourney && !s.tourney.over;
  const etiqueta = emTorneio ? `▶ Partida ${s.tourney.no + 1} de ${s.tourney.target}` : '🔁 Revanche';
  if (s.isHost) {
    const n = s.rematch.length;
    box.appendChild(btn('Voltar à sala', () => { if (inModal) closeModal(); act('newMatch'); }, 'secondary'));
    box.appendChild(btn(etiqueta + (n ? ` · ${n} pedem` : ''), () => { if (inModal) closeModal(); act('rematch'); }, 'primary lg'));
  } else {
    const asked = s.rematch.includes(s.me);
    box.appendChild(btn(asked ? '✓ Já pediste' : (emTorneio ? '▶ Quero a partida seguinte' : '🔁 Quero revanche'),
      () => act('rematch'), 'primary', asked));
  }
}

/* Reações que voam a partir do lugar de quem as enviou */
const REACT_BAR = ['👍', '😂', '😱', '😭', '🔥', '👏', '❤️', '🎉'];
REACT_BAR.forEach((e) => {
  const b = el('button', 'quick', e);
  b.type = 'button';
  b.onclick = () => socket.emit('react', e);
  $('reactBar').appendChild(b);
});
function floatReaction(i, emoji) {
  if (!S || i < 0 || document.querySelectorAll('.floater').length > 40) return;
  let anchor = i === S.me ? $('mySeat') : document.querySelector(`.seat[data-p="${i}"]`);
  if (!anchor || !anchor.getBoundingClientRect().width) anchor = document.querySelector('.felt');
  const r = anchor.getBoundingClientRect();
  for (let k = 0; k < 4; k++) {
    setTimeout(() => {
      const f = el('div', 'floater', esc(emoji));
      f.style.left = (r.left + r.width * (0.25 + Math.random() * 0.5)) + 'px';
      f.style.top = (r.top + r.height * 0.4) + 'px';
      f.style.fontSize = (22 + Math.random() * 16) + 'px';
      f.style.setProperty('--dx', (Math.random() * 90 - 45) + 'px');
      document.body.appendChild(f);
      setTimeout(() => f.remove(), 2400);
    }, k * 110 + Math.random() * 120);
  }
}

/* Aviso de "é a tua vez" com o separador em segundo plano */
let blinkTimer = null;
let baseTitle = 'Gringo Online';
function updateTitle() {
  baseTitle = myTurn() ? '🟢 A tua vez — Gringo' : (S && S.phase === 'end' ? '🏆 Fim da ronda — Gringo' : 'Gringo Online');
  if (myTurn() && document.hidden) {
    if (blinkTimer) return;
    let on = true, n = 0;
    document.title = '🔔 É A TUA VEZ!';
    blinkTimer = setInterval(() => {
      on = !on;
      document.title = on ? '🔔 É A TUA VEZ!' : baseTitle;
      if (++n % 17 === 0 && myTurn()) Sound.play('turn'); // lembrete sonoro de ~15 s
    }, 900);
  } else {
    clearInterval(blinkTimer);
    blinkTimer = null;
    document.title = baseTitle;
  }
}
// No telemóvel a barra de cima dobra em duas linhas e a altura varia.
// Guardar a altura real evita que os avisos fiquem por cima dos botões.
function mediTopbar() {
  const h = $('topbar') ? Math.round($('topbar').getBoundingClientRect().height) : 56;
  document.documentElement.style.setProperty('--topbar-h', h + 'px');
}
window.addEventListener('resize', mediTopbar);
window.addEventListener('orientationchange', () => setTimeout(mediTopbar, 250));
// A barra também muda de altura ao entrar na sala e ao aparecer a ronda
if (window.ResizeObserver && $('topbar')) new ResizeObserver(mediTopbar).observe($('topbar'));
mediTopbar();

document.addEventListener('visibilitychange', () => { if (S) updateTitle(); });
window.addEventListener('focus', () => { if (S) updateTitle(); });
// Vibração curta no telemóvel (se o aparelho souber e o jogador quiser).
// Os browsers só deixam vibrar depois de a pessoa tocar no ecrã, por isso espera-se por isso.
let jaTocou = false;
['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
  window.addEventListener(ev, () => { jaTocou = true; }, { once: true, passive: true }));
function vibrar(padrao) {
  try {
    if (!jaTocou || !Prefs.get('vibrar') || !navigator.vibrate) return;
    navigator.vibrate(padrao);
  } catch (e) { /* sem vibração */ }
}

function notifyTurn() {
  if (!Prefs.get('notify') || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification('🟢 É a tua vez no Gringo', { body: 'Sala ' + S.code, tag: 'gringo-turn' });
    n.onclick = () => { window.focus(); n.close(); };
  } catch (e) { /* sem notificações */ }
}

/* Contadores (tempo da jogada, tempo para voltar) */
let lastTickSec = -1;
setInterval(() => {
  const now = Date.now();
  document.querySelectorAll('.tbar').forEach((t) => {
    const left = Math.max(0, +t.dataset.until - now);
    t.firstChild.style.width = Math.min(100, (100 * left) / +t.dataset.total) + '%';
    const secs = Math.ceil(left / 1000);
    t.querySelector('.tsecs').textContent = secs + ' s';
    t.classList.toggle('urgent', secs <= 5);
    if (secs <= 5 && secs > 0 && secs !== lastTickSec && myTurn()) { lastTickSec = secs; Sound.play('click'); }
  });
  document.querySelectorAll('.cd').forEach((c) => {
    c.textContent = Math.max(0, Math.ceil((+c.dataset.until - now) / 1000)) + 's';
  });
}, 250);

/* ---------------- Perfil: avatar e código pessoal ---------------- */
function showPerfil() {
  const box = el('div');
  box.appendChild(el('h2', '', '👤 O teu perfil'));
  box.appendChild(el('p', 'lead', 'O avatar é o que os outros veem no teu lugar. O código pessoal serve para o ranking saber que és tu.'));

  box.appendChild(el('div', 'panel-title', 'Avatar'));
  const grelha = el('div', 'avatar-grid');
  const atual = meuAvatar();
  AVATARES.forEach((em) => {
    const b = el('button', 'avatar-opt' + (em === atual ? ' on' : ''), em);
    b.type = 'button';
    b.onclick = () => {
      setMeuAvatar(em);
      Sound.play('click');
      grelha.querySelectorAll('.avatar-opt').forEach((x) => x.classList.toggle('on', x.textContent === em));
      if (S) render();
    };
    grelha.appendChild(b);
  });
  box.appendChild(grelha);

  box.appendChild(el('div', 'panel-title', 'Código pessoal'));
  box.appendChild(el('p', 'set-hint', 'Guarda-o. Se jogares noutro aparelho, mete lá este código para as partidas contarem todas para o mesmo jogador no ranking.'));
  const linha = el('div', 'share-row');
  const inp = el('input');
  inp.value = meuPid();
  inp.readOnly = true;
  inp.onclick = () => inp.select();
  linha.appendChild(inp);
  linha.appendChild(btn('Copiar', () => {
    if (!navigator.clipboard) return inp.select();
    navigator.clipboard.writeText(meuPid()).then(
      () => toast('Código copiado.', 'success', '📋'),
      () => inp.select());
  }, 'secondary'));
  box.appendChild(linha);

  box.appendChild(el('div', 'panel-title', 'Usar um código de outro aparelho'));
  const linha2 = el('div', 'share-row');
  const novo = el('input');
  novo.placeholder = 'Cola aqui o código';
  novo.maxLength = 32;
  linha2.appendChild(novo);
  linha2.appendChild(btn('Usar', () => {
    const v = novo.value.trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (v.length < 8) { toast('Esse código não parece válido.', 'error', '⚠️'); return; }
    LS.set(pidKey, v);
    inp.value = v;
    novo.value = '';
    if (joined) act('setProfile', { pid: v, avatar: meuAvatar() });
    toast('Pronto. A partir de agora as partidas contam para esse jogador.', 'success', '👤');
  }, 'secondary'));
  box.appendChild(linha2);

  const acoes = el('div', 'modal-actions');
  acoes.appendChild(btn('Fechar', closeModal, 'primary'));
  box.appendChild(acoes);
  openModal(box, 'perfil');
}

/* ---------------- Ranking e estatísticas ----------------
   Três separadores: a tabela geral, o perfil de cada jogador e os
   confrontos diretos entre dois jogadores. Os dados vêm do histórico
   guardado no servidor (/api/ranking e /api/historico). */
let rankCache = null;      // resposta de /api/ranking
let histCache = null;      // resposta de /api/historico
let rankTab = 'tabela';

async function showRanking(tab) {
  rankTab = tab || 'tabela';
  const box = el('div');
  box.appendChild(el('h2', '', '🏅 Ranking'));
  const barra = el('div', 'tabs rank-tabs');
  const corpo = el('div', 'rank-body');
  [['tabela', 'Tabela'], ['perfis', 'Estatísticas'], ['duelos', 'Confrontos']].forEach(([k, label]) => {
    const b = el('button', 'tab' + (rankTab === k ? ' active' : ''), label);
    b.type = 'button';
    b.onclick = () => {
      rankTab = k;
      barra.querySelectorAll('.tab').forEach((x, j) => x.classList.toggle('active', ['tabela', 'perfis', 'duelos'][j] === k));
      pintaRank(corpo);
    };
    barra.appendChild(b);
  });
  box.appendChild(barra);
  box.appendChild(corpo);
  corpo.appendChild(el('p', 'lead', 'A carregar…'));
  openModal(box, 'ranking');

  if (!rankCache) {
    try { rankCache = await (await fetch('/api/ranking')).json(); }
    catch (e) { corpo.innerHTML = ''; corpo.appendChild(el('p', 'lead', 'Não consegui carregar o ranking.')); return; }
  }
  pintaRank(corpo);
}

// Sempre que se acaba uma partida, os dados guardados mudaram
function limpaCacheRanking() { rankCache = null; histCache = null; }

function pintaRank(corpo) {
  corpo.innerHTML = '';
  const d = rankCache;
  if (!d || !d.table.length) {
    corpo.appendChild(el('p', 'lead', 'Ainda não há partidas guardadas. Contam as partidas acabadas com 2 ou mais pessoas (os bots não contam).'));
    avisoArmazenamento(corpo, d);
    return;
  }
  if (rankTab === 'tabela') pintaTabelaGeral(corpo, d);
  else if (rankTab === 'perfis') pintaPerfis(corpo, d);
  else pintaDuelos(corpo, d);
  avisoArmazenamento(corpo, d);
}

function avisoArmazenamento(corpo, d) {
  if (!d || d.kind === 'upstash') return;
  corpo.appendChild(el('p', 'set-hint', d.kind === 'file'
    ? 'Guardado num ficheiro do servidor. No Render gratuito isto perde-se quando ele adormece: vê no LEIA-ME como ligar o Upstash (grátis).'
    : 'Sem armazenamento permanente: o ranking perde-se quando o servidor reinicia.'));
}

const nomeCom = (r) => (r.avatar ? r.avatar + ' ' : '') + r.name;

function pintaTabelaGeral(corpo, d) {
  const t = el('table', 'results-table');
  t.innerHTML = '<tr><th>#</th><th>Jogador</th><th style="text-align:right">Jogos</th><th style="text-align:right">Vitórias</th><th style="text-align:right">%</th><th style="text-align:right">Pts/ronda</th></tr>';
  d.table.forEach((r, k) => {
    const tr = el('tr', (k === 0 ? 'win ' : '') + 'clicavel');
    tr.innerHTML = `<td>${k + 1}</td><td>${esc(nomeCom(r))}</td><td class="num">${r.matches}</td><td class="num">${r.wins}</td><td class="num">${r.winPct}%</td><td class="num">${r.avgPerRound}</td>`;
    tr.title = 'Ver as estatísticas deste jogador';
    tr.onclick = () => { rankTab = 'perfis'; perfilEscolhido = r.id; showRanking('perfis'); };
    t.appendChild(tr);
  });
  corpo.appendChild(t);
  corpo.appendChild(el('div', 'panel-title', 'Últimas partidas'));
  d.recent.forEach((m) => {
    const w = m.winners.length ? m.winners.join(' e ') : 'ganhou um bot';
    const pts = m.players.map((p) => `${esc(p.name)} ${p.total}`).join(' · ');
    corpo.appendChild(el('div', 'log-item', `<span class="li">🏆</span><span>${new Date(m.t).toLocaleDateString('pt-PT')} · <b>${esc(w)}</b> (${m.rounds} ronda${m.rounds === 1 ? '' : 's'}) · ${pts}</span>`));
  });
}

/* --- Estatísticas de um jogador --- */
let perfilEscolhido = null;
function pintaPerfis(corpo, d) {
  const escolha = el('div', 'rank-pick');
  d.table.forEach((r) => {
    const b = el('button', 'pill' + (perfilEscolhido === r.id ? ' on' : ''), nomeCom(r));
    b.type = 'button';
    b.onclick = () => { perfilEscolhido = r.id; pintaRank(corpo); };
    escolha.appendChild(b);
  });
  corpo.appendChild(escolha);
  const r = d.table.find((x) => x.id === perfilEscolhido) || d.table[0];
  perfilEscolhido = r.id;

  corpo.appendChild(el('h3', 'perfil-nome', esc(nomeCom(r))));
  const grelha = el('div', 'stat-grid');
  const cartao = (valor, rotulo, dica) => {
    const c = el('div', 'stat-card');
    c.appendChild(el('div', 'stat-val', String(valor)));
    c.appendChild(el('div', 'stat-lbl', rotulo));
    if (dica) c.title = dica;
    grelha.appendChild(c);
  };
  cartao(r.matches, 'partidas');
  cartao(r.wins, 'vitórias');
  cartao(r.winPct + '%', 'taxa de vitória');
  cartao(r.avgPerRound, 'pontos por ronda', 'Média de pontos que faz em cada ronda. Quanto menos, melhor.');
  cartao(r.rounds, 'rondas jogadas');
  cartao(r.roundWins, 'rondas ganhas');
  cartao(r.best === null || r.best === undefined ? '—' : r.best, 'melhor ronda', 'Menos pontos que já fez numa ronda.');
  cartao(r.gringos, 'gringos');
  cartao(r.covers, 'coberturas certas');
  cartao(r.fails, 'coberturas falhadas');
  cartao(r.pairs, 'pares jogados');
  cartao(r.powers, 'poderes usados');
  corpo.appendChild(grelha);
  if (!r.rounds) corpo.appendChild(el('p', 'set-hint', 'Algumas contas só aparecem nas partidas jogadas depois desta atualização.'));
}

/* --- Confrontos diretos entre dois jogadores --- */
let duelo = { a: null, b: null };
async function pintaDuelos(corpo, d) {
  if (d.table.length < 2) {
    corpo.appendChild(el('p', 'lead', 'São precisos pelo menos dois jogadores com partidas guardadas.'));
    return;
  }
  if (!duelo.a) duelo.a = d.table[0].id;
  if (!duelo.b || duelo.b === duelo.a) duelo.b = (d.table.find((x) => x.id !== duelo.a) || {}).id;

  const linha = (lado, titulo) => {
    corpo.appendChild(el('div', 'panel-title', titulo));
    const caixa = el('div', 'rank-pick');
    d.table.forEach((r) => {
      const b = el('button', 'pill' + (duelo[lado] === r.id ? ' on' : ''), nomeCom(r));
      b.type = 'button';
      b.onclick = () => { duelo[lado] = r.id; pintaRank(corpo); };
      caixa.appendChild(b);
    });
    corpo.appendChild(caixa);
  };
  linha('a', 'Jogador 1');
  linha('b', 'Jogador 2');

  if (duelo.a === duelo.b) { corpo.appendChild(el('p', 'lead', 'Escolhe dois jogadores diferentes.')); return; }

  const alvo = el('div');
  corpo.appendChild(alvo);
  alvo.appendChild(el('p', 'lead', 'A carregar…'));
  if (!histCache) {
    try { histCache = await (await fetch('/api/historico')).json(); }
    catch (e) { alvo.innerHTML = ''; alvo.appendChild(el('p', 'lead', 'Não consegui carregar o histórico.')); return; }
  }
  alvo.innerHTML = '';

  const ra = d.table.find((x) => x.id === duelo.a);
  const rb = d.table.find((x) => x.id === duelo.b);
  const juntos = histCache.matches.filter((m) =>
    m.players.some((p) => p.id === duelo.a) && m.players.some((p) => p.id === duelo.b));
  if (!juntos.length) {
    alvo.appendChild(el('p', 'lead', `${esc(ra.name)} e ${esc(rb.name)} ainda não jogaram nenhuma partida juntos.`));
    return;
  }
  // Quem acabou à frente de quem, partida a partida
  let va = 0, vb = 0, empates = 0, pa = 0, pb = 0;
  juntos.forEach((m) => {
    const ta = m.players.find((p) => p.id === duelo.a).total;
    const tb = m.players.find((p) => p.id === duelo.b).total;
    pa += ta; pb += tb;
    if (ta < tb) va++; else if (tb < ta) vb++; else empates++;
  });
  const marcador = el('div', 'duelo');
  marcador.appendChild(el('div', 'duelo-lado', `<b>${esc(nomeCom(ra))}</b><span class="duelo-n">${va}</span>`));
  marcador.appendChild(el('div', 'duelo-meio', `${juntos.length} partida${juntos.length === 1 ? '' : 's'}<br><small>${empates} empate${empates === 1 ? '' : 's'}</small>`));
  marcador.appendChild(el('div', 'duelo-lado', `<b>${esc(nomeCom(rb))}</b><span class="duelo-n">${vb}</span>`));
  alvo.appendChild(marcador);
  alvo.appendChild(el('p', 'set-hint',
    `Conta quem acabou a partida à frente do outro, mesmo que nenhum dos dois a tenha ganho. ` +
    `Pontos somados: ${esc(ra.name)} ${pa} · ${esc(rb.name)} ${pb}.`));

  alvo.appendChild(el('div', 'panel-title', 'Partidas em comum'));
  juntos.slice(-10).reverse().forEach((m) => {
    const ta = m.players.find((p) => p.id === duelo.a).total;
    const tb = m.players.find((p) => p.id === duelo.b).total;
    const icone = ta < tb ? '🔵' : (tb < ta ? '🔴' : '⚪');
    alvo.appendChild(el('div', 'log-item',
      `<span class="li">${icone}</span><span>${new Date(m.t).toLocaleDateString('pt-PT')} · ${esc(ra.name)} <b>${ta}</b> — <b>${tb}</b> ${esc(rb.name)} (${m.rounds} ronda${m.rounds === 1 ? '' : 's'})</span>`));
  });
}

// (sem argumentos: os onclick passam o evento do rato, que não é um separador)
$('rankBtn').onclick = () => showRanking('tabela');
$('landingRank').onclick = () => showRanking('tabela');
$('perfilBtn').onclick = showPerfil;
$('perfilBtn2').onclick = showPerfil;
renderPerfilBtn();

/* ============================================================
   Tutorial guiado
   Um balão que aponta para partes reais do ecrã, uma de cada vez.
   Serve para quem nunca jogou perceber onde está cada coisa.
   Os passos que falam da mesa só aparecem quando já se está numa sala.
   ============================================================ */
const Tutorial = (() => {
  let passos = [];
  let n = 0;
  let caixa = null;
  let buraco = null;
  let fundo = null;
  const vistoKey = 'gringo_tutorial_visto' + sfx;

  // alvo: id do elemento a destacar (ou null para um balão no meio do ecrã)
  const PASSOS_ENTRADA = [
    { alvo: null, titulo: '👋 Bem-vindo ao Gringo', texto: 'Em menos de um minuto mostro-te onde fica cada coisa. O objetivo do jogo é simples: acabar com <b>menos pontos</b> do que os outros.' },
    { alvo: 'perfilBtn', titulo: 'O teu avatar', texto: 'Aqui escolhes o bicho que te representa na mesa. É também onde está o teu código pessoal, que faz com que as tuas partidas contem sempre para ti no ranking.' },
    { alvo: 'nameInput', titulo: 'O teu nome', texto: 'Escreve o nome que os outros vão ver. Podes mudá-lo quando quiseres.' },
    { alvo: 'createBtn', titulo: 'Criar uma sala', texto: 'Cria uma sala e recebes um código de 4 letras. Mandas o código (ou o link) aos teus amigos e eles entram.' },
    { alvo: 'codeInput', titulo: 'Entrar numa sala', texto: 'Se foi outra pessoa a criar, escreve aqui o código que ela te deu.' },
    { alvo: 'landingRank', titulo: 'Ranking', texto: 'Aqui ficam guardadas todas as partidas: quem ganha mais, quem faz menos pontos por ronda e os confrontos diretos entre dois jogadores.' },
    { alvo: null, titulo: 'Já está', texto: 'Cria uma sala e junta um bot para experimentares sozinho. Quando entrares, carrega outra vez em <b>Ver tutorial</b> para eu te mostrar a mesa.' },
  ];

  const PASSOS_MESA = [
    { alvo: 'myHand', titulo: 'As tuas cartas', texto: 'Tens 4 cartas viradas para baixo. No início podes ver duas à tua escolha — <b>memoriza-as</b>, porque depois voltam a ficar tapadas. As outras duas só descobres a jogar.' },
    { alvo: 'deck', titulo: 'O baralho', texto: 'Na tua vez tiras daqui uma carta. Só tu a vês. Depois decides: ficas com ela (trocando por uma das tuas) ou mandas-la para a mesa.' },
    { alvo: 'discard', titulo: 'A mesa', texto: 'É aqui que as cartas jogadas ficam. Se sabes que tens uma carta igual à que está por cima, clica nela para a <b>cobrir</b>: ficas com menos uma carta. Se te enganares, levas uma carta de castigo.' },
    { alvo: 'actions', titulo: 'Os botões', texto: 'Aparecem aqui conforme o que podes fazer: trocar, jogar na mesa, jogar um par, dizer gringo. O jogo só mostra o que é permitido naquele momento.' },
    { alvo: 'scoreList', titulo: 'Classificação', texto: 'Os pontos vão-se somando ronda a ronda. Lembra-te: ganha quem tiver <b>menos</b>. Os reis vermelhos valem −3, são as melhores cartas do jogo.' },
    { alvo: 'chatDot', titulo: 'Chat e atividade', texto: 'No separador <b>Atividade</b> vês tudo o que foi acontecendo. No <b>Chat</b> falas com os outros, com emojis e frases rápidas.' },
    { alvo: 'micBtn', titulo: 'Falar por voz', texto: 'Carrega no microfone para falares com os outros. O 📷 liga a câmara. Usa auriculares para não haver eco.' },
    { alvo: 'exitBtn', titulo: 'Sair', texto: 'Sais da sala e voltas ao ecrã inicial. Podes voltar a entrar com o mesmo código.' },
    { alvo: null, titulo: 'Boa sorte!', texto: 'Se ficares com dúvidas nas regras das figuras (dama, valete e rei), carrega no <b>?</b> lá em cima.' },
  ];

  function monta() {
    fundo = el('div', 'tut-fundo');
    buraco = el('div', 'tut-buraco');
    caixa = el('div', 'tut-caixa');
    document.body.appendChild(fundo);
    document.body.appendChild(buraco);
    document.body.appendChild(caixa);
    fundo.onclick = fim;
  }

  function fim() {
    [fundo, buraco, caixa].forEach((x) => { if (x && x.parentNode) x.remove(); });
    fundo = buraco = caixa = null;
    passos = [];
    LS.set(vistoKey, '1');
    window.removeEventListener('resize', pinta);
  }

  function pinta() {
    if (!caixa) return;
    const p = passos[n];
    if (!p) return fim();
    const alvo = p.alvo ? $(p.alvo) : null;
    const visivel = alvo && alvo.offsetParent !== null && alvo.getBoundingClientRect().width > 0;

    // Recorte à volta do elemento destacado
    if (visivel) {
      const r = alvo.getBoundingClientRect();
      const m = 8;
      buraco.style.display = 'block';
      buraco.style.left = (r.left - m) + 'px';
      buraco.style.top = (r.top - m) + 'px';
      buraco.style.width = (r.width + 2 * m) + 'px';
      buraco.style.height = (r.height + 2 * m) + 'px';
    } else {
      buraco.style.display = 'none';
    }

    caixa.innerHTML = '';
    caixa.appendChild(el('div', 'tut-passo', `${n + 1} de ${passos.length}`));
    caixa.appendChild(el('h3', '', p.titulo));
    caixa.appendChild(el('p', '', p.texto));
    const linha = el('div', 'tut-botoes');
    linha.appendChild(btn('Sair', fim, 'secondary'));
    if (n > 0) linha.appendChild(btn('‹ Anterior', () => { n--; pinta(); }, 'secondary'));
    linha.appendChild(btn(n === passos.length - 1 ? 'Acabar' : 'Seguinte ›', () => {
      if (n === passos.length - 1) return fim();
      n++;
      pinta();
    }, 'primary'));
    caixa.appendChild(linha);

    // Põe o balão por baixo do elemento; se não couber, por cima; senão ao meio
    caixa.style.left = '0px';
    caixa.style.top = '0px';
    const cr = caixa.getBoundingClientRect();
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (visivel) {
      const r = alvo.getBoundingClientRect();
      let x = r.left + r.width / 2 - cr.width / 2;
      let y = r.bottom + 18;
      if (y + cr.height > H - 10) y = r.top - cr.height - 18;
      if (y < 10) y = Math.max(10, (H - cr.height) / 2);
      x = Math.max(10, Math.min(x, W - cr.width - 10));
      caixa.style.left = x + 'px';
      caixa.style.top = y + 'px';
    } else {
      caixa.style.left = Math.max(10, (W - cr.width) / 2) + 'px';
      caixa.style.top = Math.max(10, (H - cr.height) / 2) + 'px';
    }
  }

  // Arranca o tutorial certo para o sítio onde a pessoa está
  function comeca() {
    if (caixa) fim();
    closeModal();
    const naMesa = !!joined && S && S.phase !== 'lobby';
    passos = naMesa ? PASSOS_MESA : PASSOS_ENTRADA;
    n = 0;
    monta();
    window.addEventListener('resize', pinta);
    pinta();
  }

  // Na primeira visita de sempre, aparece sozinho (uma vez só)
  function talvezPrimeiraVez() {
    if (LS.get(vistoKey) || params.get('sala')) return;
    setTimeout(() => { if (!joined) comeca(); }, 700);
  }

  return { comeca, talvezPrimeiraVez };
})();

$('tutorialBtn').onclick = Tutorial.comeca;
Tutorial.talvezPrimeiraVez();
