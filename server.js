'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const { cardValue, newDeck, shuffle, cardText } = require('./cards');
const store = require('./store');
const bot = require('./bot');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/ranking', (req, res) => res.json(store.ranking()));
// Histórico completo (leve), para a página de estatísticas calcular confrontos diretos
app.get('/api/historico', (req, res) => res.json({ kind: store.kind, matches: store.history() }));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 6;
const MIN_PLAYERS = 2;
const GRACE_MS = Number(process.env.GRACE_MS) || 15000; // tempo para voltar depois de a ligação cair
const RESTORE_GRACE_MS = 60000;      // idem, depois de o servidor reiniciar
const EMPTY_ROOM_MS = 30 * 60 * 1000; // sala sem humanos é apagada ao fim disto
const TURN_TIMERS = [0, 20, 30, 45, 60, 90];
const REACTIONS = ['👍', '😂', '😱', '😭', '🔥', '🤡', '👏', '❤️', '🎉', '😴'];
const rooms = new Map();

// ---------- Voz (WebRTC) ----------
// O servidor só faz de telefonista: a voz vai direta entre browsers.
// STUN (grátis) chega na maioria das redes. Para redes restritas (escolas, dados móveis)
// define a variável de ambiente ICE_SERVERS com uma lista JSON que inclua um servidor TURN, por exemplo:
// [{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:o.teu.turn:443","username":"user","credential":"pass"}]
const DEFAULT_ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
function iceServers() {
  try {
    if (process.env.ICE_SERVERS) {
      const list = JSON.parse(process.env.ICE_SERVERS);
      if (Array.isArray(list) && list.length) return list;
    }
  } catch (e) {
    console.warn('ICE_SERVERS não é JSON válido; a usar só STUN.');
  }
  return DEFAULT_ICE;
}

// ---------- Ajudantes ----------
function makeCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do {
    c = '';
    for (let i = 0; i < 4; i++) c += L[Math.floor(Math.random() * L.length)];
  } while (rooms.has(c));
  return c;
}

// Avatares que os jogadores podem escolher (o servidor só aceita estes)
const AVATARS = ['🦊', '🐼', '🐸', '🐧', '🦉', '🐙', '🦁', '🐯', '🐨', '🐮', '🐷', '🐵',
  '🦄', '🐢', '🦖', '🐝', '🦋', '🐺', '🦈', '🐲', '👻', '👽', '🤠', '🥷'];
const cleanAvatar = (v) => (AVATARS.includes(v) ? v : '');
// Nome do jogador: sem caracteres de HTML nem de controlo, no máximo 16 letras
const cleanName = (v) => String(v || '')
  .replace(/[<>&"'`\\]/g, '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u001f\u007f]/g, '')
  .trim()
  .slice(0, 16);
// O código pessoal identifica a pessoa no ranking, mesmo que escreva o nome de outra maneira
const cleanPid = (v) => String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);

function makePlayer(token, socketId, name, extra) {
  return Object.assign({
    token, socketId, name, pid: '', avatar: '', connected: true, hand: [], peekIdx: [], ready: false, total: 0, roundWins: 0,
    graceUntil: 0, graceTimer: null, joinedAt: Date.now(), rtt: 0, rttAt: 0, qSeen: null,
    stats: { covers: 0, fails: 0, pairs: 0, powers: 0, gringos: 0, best: null, fastest: null },
  }, extra || {});
}

function newRoom(code) {
  return {
    code, players: [], spectators: [], hostToken: null, phase: 'lobby', deck: [], discard: [], log: [],
    round: 0, dealer: -1, turn: 0, drawn: null, pending: null, snapOpen: false, gringoBy: null,
    autogringo: false, finalTurnsLeft: 0, results: null, fxId: 0, fx: null, covers: 0,
    chat: [], chatId: 0, matchOver: false, champions: null, history: [], awards: [],
    // rounds: 0 = sem limite, senão 1..20
    // multiCover: pode-se cobrir a mesma carta mais do que uma vez
    // autoImmediate: quem fica sem cartas acaba logo a ronda (senão os outros jogam mais uma vez)
    // turnTimer: segundos por jogada (0 = sem limite)
    // tourney: 0 = sem torneio, senão 2..10 partidas seguidas com tabela acumulada
    options: { multiCover: false, autoImmediate: false, rounds: 5, turnTimer: 0, botLevel: 'normal', tourney: 0 },
    tourney: null,
    rematch: [], recorded: false,
    turnSeq: 0, armedSeq: -1, deadline: null, turnTimer: null, botKey: null, botTimer: null, botSnapKey: null,
    cleanupTimer: null,
  };
}

const cardsLeft = (p) => p.hand.filter(Boolean).length;
// Soma 1 a uma estatística do jogador (as contas vão desde o início do jogo)
function conta(p, chave, valor = 1) {
  if (!p.stats) p.stats = { covers: 0, fails: 0, pairs: 0, powers: 0, gringos: 0, best: null, fastest: null };
  p.stats[chave] = (p.stats[chave] || 0) + valor;
}
const connectedCount = (room) => room.players.filter((p) => p.connected).length;
const humanCount = (room) => room.players.filter((p) => p.connected && !p.bot).length;
const pname = (room, i) => room.players[i].name;
// Está na sala ou ainda está dentro do tempo de graça para voltar
const present = (p) => p.connected || (p.graceUntil > Date.now());

// ---------- Registo + efeitos visuais ----------
// Cada evento entra no registo e gera um "fx" que os clientes usam para animar cartas e mostrar avisos.
function event(room, kind, text, cells, actor) {
  room.fxId++;
  room.fx = { id: room.fxId, kind, text, cells: cells || [], actor: actor === undefined ? null : actor };
  room.log.push({ kind, text });
  if (room.log.length > 60) room.log.shift();
}

// ---------- Lógica do jogo ----------
function drawFromDeck(room) {
  if (room.deck.length === 0) {
    if (room.discard.length <= 1) return null;
    const top = room.discard.pop();
    room.deck = shuffle(room.discard);
    room.discard = [top];
    room.log.push({ kind: 'info', text: 'O baralho acabou — a pilha da mesa foi baralhada.' });
  }
  return room.deck.pop();
}

function startRound(room) {
  seatWaitingSpectators(room);
  // Mantém quem ainda está dentro do tempo de graça: uma falha de rede de 2 segundos
  // no fim de uma ronda não pode deixar a pessoa de fora do jogo (e sem os seus pontos).
  room.players = room.players.filter((p) => present(p));
  room.deck = newDeck();
  room.discard = [];
  room.drawn = null;
  room.pending = null;
  room.snapOpen = false;
  room.covers = 0;
  room.gringoBy = null;
  room.autogringo = false;
  room.finalTurnsLeft = 0;
  room.results = null;
  room.rematch = [];
  for (const p of room.players) {
    p.hand = [room.deck.pop(), room.deck.pop(), room.deck.pop(), room.deck.pop()];
    p.peekIdx = [];
    p.ready = false;
    p.mem = {};
  }
  room.dealer = (room.dealer + 1) % room.players.length;
  room.turn = room.dealer;
  room.phase = 'peek';
  room.champions = null;
  room.round++;
  event(room, 'start', `Ronda ${room.round} — cada jogador escolhe 2 cartas para memorizar.`);
}

function eligible(room, i) {
  const p = room.players[i];
  return !!p && present(p) && i !== room.gringoBy;
}

function advance(room) {
  const n = room.players.length;
  room.drawn = null;
  room.pending = null;
  room.turnSeq++;
  for (let k = 1; k <= n; k++) {
    const i = (room.turn + k) % n;
    if (eligible(room, i)) {
      room.turn = i;
      const q = room.players[i];
      // Chegou a vez a alguém sem ligação: dá-lhe o tempo de graça completo a partir de agora
      if (!q.connected) armGrace(room, q);
      return;
    }
  }
  endRound(room);
}

function startPlay(room) {
  room.phase = 'play';
  room.turn = room.dealer;
  advance(room);
  if (room.phase === 'play') event(room, 'turn', `O jogo começou! Começa ${pname(room, room.turn)}.`);
}

function finishTurn(room) {
  const idx = room.turn;
  room.drawn = null;
  room.pending = null;
  if (room.gringoBy !== null && idx !== room.gringoBy) {
    room.finalTurnsLeft--;
    if (room.finalTurnsLeft <= 0) return endRound(room);
  }
  advance(room);
}

// Alguém não jogou (tempo esgotado ou não voltou a tempo): a carta tirada vai para a mesa, sem poder
function forfeitTurn(room, text) {
  const idx = room.turn;
  if (room.drawn) { room.discard.push(room.drawn); room.snapOpen = true; room.covers = 0; }
  room.drawn = null;
  event(room, 'info', text, [], idx);
  finishTurn(room);
}

function declareGringo(room, idx, auto) {
  room.gringoBy = idx;
  room.autogringo = auto;
  room.finalTurnsLeft = room.players.filter((p, i) => i !== idx && present(p)).length;
  if (auto && room.options.autoImmediate) {
    event(room, 'auto', `${pname(room, idx)} ficou sem cartas: AUTOGRINGO! Contam-se os pontos.`, [], idx);
    return endRound(room);
  }
  if (!auto) conta(room.players[idx], 'gringos');
  event(room, auto ? 'auto' : 'gringo', auto
    ? `${pname(room, idx)} ficou sem cartas: AUTOGRINGO! Os outros jogam mais uma vez.`
    : `${pname(room, idx)} disse GRINGO! As cartas dele ficam bloqueadas. Os outros jogam mais uma vez.`, [], idx);
  if (room.finalTurnsLeft <= 0) endRound(room);
}

// Quem diz (auto)gringo não joga mais nessa ronda. Se a vez era dele, passa já ao seguinte.
// A carta que tivesse acabado de tirar vai para a mesa (tem de ir para algum lado).
function passTurnIfGringo(room, idx) {
  if (room.phase !== 'play' || room.turn !== idx || room.gringoBy !== idx) return;
  if (room.drawn) {
    room.discard.push(room.drawn);
    room.drawn = null;
    room.snapOpen = true;
    room.covers = 0;
    room.snapAt = Date.now();
  }
  room.pending = null;
  advance(room);
}

function endRound(room) {
  room.phase = 'end';
  room.drawn = null;
  room.pending = null;
  room.snapOpen = false;
  const scores = room.players.map((p) => p.hand.filter(Boolean).reduce((s, c) => s + cardValue(c), 0));
  const min = Math.min(...scores);
  const winners = [];
  scores.forEach((s, i) => { if (s === min) winners.push(i); });
  room.players.forEach((p, i) => { p.total += scores[i]; });
  winners.forEach((i) => { room.players[i].roundWins = (room.players[i].roundWins || 0) + 1; });
  room.results = { scores, winners };
  room.history.push({ round: room.round, names: room.players.map((p) => p.name), scores: scores.slice(), winners: winners.slice() });
  room.players.forEach((p, i) => {
    if (p.stats && (p.stats.best === null || scores[i] < p.stats.best)) p.stats.best = scores[i];
  });
  event(room, 'end', `Fim da ronda! Ganhou ${winners.map((i) => pname(room, i)).join(' e ')} com ${min} pontos.`);

  // Último jogo? (rounds = 0 significa jogar sem limite de rondas)
  const target = room.options.rounds;
  if (target > 0 && room.round >= target) {
    room.matchOver = true;
    const best = Math.min(...room.players.map((p) => p.total));
    const champs = room.players.map((p, i) => ({ p, i })).filter(({ p }) => p.total === best).map(({ i }) => i);
    room.champions = champs;
    room.awards = computeAwards(room);
    event(room, 'match', `FIM DO JOGO após ${room.round === 1 ? '1 ronda' : room.round + ' rondas'}! ` +
      `${champs.length > 1 ? 'Campeões' : 'Campeão'}: ${champs.map((i) => pname(room, i)).join(' e ')}, com ${best} pontos.`);
    recordMatch(room);
    updateTourney(room);
  }
}

/* ---------------- Torneio: várias partidas seguidas ----------------
   A tabela vai somando as partidas ganhas e os pontos de cada jogador.
   Ganha o torneio quem tiver mais partidas ganhas; em caso de empate,
   quem tiver menos pontos somados. */
function updateTourney(room) {
  const alvo = room.options.tourney;
  if (!alvo || alvo < 2) { room.tourney = null; return; }
  if (!room.tourney) room.tourney = { no: 1, target: alvo, rows: [], over: false, champions: [] };
  const t = room.tourney;
  t.target = alvo;
  room.players.forEach((p, i) => {
    let r = t.rows.find((x) => x.token === p.token);
    if (!r) { r = { token: p.token, name: p.name, bot: !!p.bot, avatar: p.avatar || '', wins: 0, pts: 0, matches: 0 }; t.rows.push(r); }
    r.name = p.name;
    r.avatar = p.avatar || r.avatar;
    r.matches++;
    r.pts += p.total;
    if ((room.champions || []).includes(i)) r.wins++;
  });
  t.rows.sort((a, b) => b.wins - a.wins || a.pts - b.pts || a.name.localeCompare(b.name));
  if (t.no >= t.target) {
    t.over = true;
    const maisVitorias = Math.max(...t.rows.map((r) => r.wins));
    const candidatos = t.rows.filter((r) => r.wins === maisVitorias);
    const menosPontos = Math.min(...candidatos.map((r) => r.pts));
    t.champions = candidatos.filter((r) => r.pts === menosPontos).map((r) => r.name);
    event(room, 'match', `🏆 FIM DO TORNEIO de ${t.target} partidas! ` +
      `${t.champions.length > 1 ? 'Campeões' : 'Campeão'}: ${t.champions.join(' e ')}.`);
  }
}

// Prémios do fim do jogo, a partir do que foi acontecendo
function computeAwards(room) {
  const out = [];
  const vivos = room.players.filter((p) => p.stats);
  // melhor em cada categoria (só conta se alguém fez mesmo alguma coisa)
  const melhor = (chave, min, filtro) => {
    const cands = vivos.filter((p) => filtro(p));
    if (!cands.length) return null;
    const v = cands.reduce((m, p) => {
      const x = p.stats[chave];
      return m === null ? x : (min ? Math.min(m, x) : Math.max(m, x));
    }, null);
    const quem = cands.filter((p) => p.stats[chave] === v);
    return quem.length === cands.length && cands.length > 1 ? null : { quem: quem.map((p) => p.name), v };
  };
  const add = (icone, titulo, r, texto) => { if (r) out.push({ icone, titulo, quem: r.quem, texto: texto(r.v) }); };

  add('⚡', 'Reflexos de gato', melhor('fastest', true, (p) => p.stats.fastest !== null),
    (v) => `cobriu a mesa em ${(v / 1000).toFixed(1)} s`);
  add('🎯', 'Rei das coberturas', melhor('covers', false, (p) => p.stats.covers > 0),
    (v) => `${v} carta${v === 1 ? '' : 's'} coberta${v === 1 ? '' : 's'}`);
  add('🤦', 'Mão mais rápida do que a cabeça', melhor('fails', false, (p) => p.stats.fails > 1),
    (v) => `${v} engano${v === 1 ? '' : 's'}`);
  add('🃏', 'Fazedor de pares', melhor('pairs', false, (p) => p.stats.pairs > 0),
    (v) => `${v} par${v === 1 ? '' : 'es'}`);
  add('✨', 'Mestre das figuras', melhor('powers', false, (p) => p.stats.powers > 1),
    (v) => `usou ${v} poder${v === 1 ? '' : 'es'}`);
  add('📣', 'Gatilho fácil', melhor('gringos', false, (p) => p.stats.gringos > 1),
    (v) => `disse gringo ${v} vezes`);
  add('🧠', 'Melhor ronda', melhor('best', true, (p) => p.stats.best !== null),
    (v) => `acabou uma ronda com ${v} ponto${v === 1 || v === -1 ? '' : 's'}`);
  return out.slice(0, 5);
}

// Guarda a partida no histórico (só conta com 2 ou mais pessoas de verdade)
function recordMatch(room) {
  if (room.recorded || room.round < 1) return;
  room.recorded = true;
  const humans = room.players.filter((p) => !p.bot);
  if (humans.length < 2) return;
  const best = Math.min(...room.players.map((p) => p.total));
  store.addMatch({
    t: Date.now(),
    rounds: room.round,
    // pid = código pessoal; é por ele que o ranking agrupa (o nome escrito pode mudar)
    players: humans.map((p) => ({
      name: p.name,
      pid: p.pid || '',
      avatar: p.avatar || '',
      total: p.total,
      roundWins: p.roundWins || 0,
      st: p.stats ? {
        covers: p.stats.covers || 0, fails: p.stats.fails || 0, pairs: p.stats.pairs || 0,
        powers: p.stats.powers || 0, gringos: p.stats.gringos || 0,
        best: p.stats.best === null ? null : p.stats.best,
      } : null,
    })),
    winners: humans.filter((p) => p.total === best).map((p) => p.name),
    // Vencedores também por código pessoal: se dois jogadores tiverem o mesmo nome,
    // a vitória vai só para quem a ganhou.
    winnerIds: humans.filter((p) => p.total === best)
      .map((p) => (p.pid ? 'p:' + p.pid : 'n:' + p.name.trim().toLowerCase())),
    bots: room.players.length - humans.length,
  });
}

function resetMatch(room) {
  recordMatch(room);
  // Torneio a decorrer: a revanche é a partida seguinte. Se o torneio já acabou,
  // começa um novo (a tabela volta a zeros).
  if (room.tourney) {
    if (room.tourney.over) room.tourney = null;
    else room.tourney.no++;
  }
  room.players.forEach((pl) => {
    pl.total = 0; pl.roundWins = 0; pl.hand = []; pl.ready = false; pl.peekIdx = []; pl.mem = {};
    pl.stats = { covers: 0, fails: 0, pairs: 0, powers: 0, gringos: 0, best: null, fastest: null };
  });
  room.history = [];
  room.awards = [];
  room.phase = 'lobby';
  room.round = 0;
  room.dealer = -1;
  room.matchOver = false;
  room.champions = null;
  room.results = null;
  room.drawn = null;
  room.pending = null;
  room.discard = [];
  room.deck = [];
  room.snapOpen = false;
  room.covers = 0;
  room.gringoBy = null;
  room.rematch = [];
  room.recorded = false;
}

// Penalização: o jogador apanha uma carta do baralho sem a ver
function penalize(room, idx) {
  const p = room.players[idx];
  const pen = drawFromDeck(room);
  if (!pen) return null;
  const empty = p.hand.indexOf(null);
  const s = empty >= 0 ? empty : p.hand.length;
  p.hand[s] = pen;
  return { p: idx, s };
}

// Já alguém cobriu a carta da mesa e só se pode cobrir uma vez?
const coverClosed = (room) => !room.options.multiCover && room.covers >= 1;

// Cartas de outros jogadores que se podem escolher com o Valete ou o Rei
/* Travão de ritmo (balde de fichas): cada ligação tem 15 fichas e ganha 10 por
   segundo. Cada ação gasta uma. Jogar normalmente nunca esgota o balde. */
const RATE_MAX = 15;
const RATE_POR_SEG = 10;
function rateOk(socket) {
  const agora = Date.now();
  const d = socket.data;
  if (d.fichas === undefined) { d.fichas = RATE_MAX; d.fichasT = agora; }
  d.fichas = Math.min(RATE_MAX, d.fichas + ((agora - d.fichasT) * RATE_POR_SEG) / 1000);
  d.fichasT = agora;
  if (d.fichas < 1) return false;
  d.fichas -= 1;
  return true;
}

function validTarget(room, idx, tp, ts) {
  if (!Number.isInteger(tp) || !Number.isInteger(ts)) return false;
  if (tp === idx || tp === room.gringoBy) return false;
  const t = room.players[tp];
  return !!(t && ts >= 0 && ts < t.hand.length && t.hand[ts]);
}
function hasTargets(room, idx) {
  return room.players.some((p, i) => i !== idx && i !== room.gringoBy && cardsLeft(p) > 0);
}

const POWER_TXT = {
  Q: 'ver uma das suas cartas',
  J: 'trocar uma carta com outro jogador sem ver nenhuma',
  K: 'ver uma carta de outro jogador e decidir se a troca',
};

// Depois de a carta tirada ir para a mesa: se for Q, J ou K o jogador ganha o poder
function afterDrawnPlayed(room, idx, card) {
  if (room.phase !== 'play') return;
  if (['Q', 'J', 'K'].includes(card.rank)) {
    const me = room.players[idx];
    const possible =
      (card.rank === 'Q' && cardsLeft(me) > 0) ||
      (card.rank === 'J' && cardsLeft(me) > 0 && hasTargets(room, idx)) ||
      (card.rank === 'K' && hasTargets(room, idx));
    if (possible) {
      room.pending = { type: card.rank, player: idx, stage: 'pick', target: null, reveal: [] };
      conta(me, 'powers');
      event(room, 'power', `${pname(room, idx)} jogou ${cardText(card)} e pode ${POWER_TXT[card.rank]}.`, [], idx);
      return;
    }
  }
  finishTurn(room);
}

// ---------- Tempo de graça (ligação que cai) ----------
function armGrace(room, p, ms = GRACE_MS) {
  clearTimeout(p.graceTimer);
  p.graceUntil = Date.now() + ms;
  p.graceTimer = setTimeout(() => { p.graceTimer = null; graceExpired(room, p); }, ms);
}
function clearGrace(p) {
  clearTimeout(p.graceTimer);
  p.graceTimer = null;
  p.graceUntil = 0;
}
function transferHost(room) {
  const next = room.players.find((x) => x.connected && !x.bot);
  room.hostToken = next ? next.token : null;
}
const peekBlocked = (room) => room.players.some((x) => !x.ready && present(x));

function graceExpired(room, p) {
  if (p.connected || !rooms.has(room.code)) return;
  p.graceUntil = 0;
  const idx = room.players.indexOf(p);
  if (idx < 0) return;
  if (p.token === room.hostToken) transferHost(room);
  if (room.phase === 'peek' && !peekBlocked(room)) {
    event(room, 'leave', `${p.name} não voltou a tempo.`);
    startPlay(room);
  } else if (room.phase === 'play' && room.turn === idx) {
    forfeitTurn(room, `${p.name} não voltou a tempo e perdeu a vez.`);
  }
  broadcast(room);
}

// ---------- Temporizador por jogada ----------
function clearTurnTimer(room) {
  clearTimeout(room.turnTimer);
  room.turnTimer = null;
  room.deadline = null;
  room.armedSeq = -1;
}
function syncTurnTimer(room) {
  const t = room.options.turnTimer;
  const cur = room.players[room.turn];
  if (room.phase !== 'play' || !t || !cur || cur.bot) { clearTurnTimer(room); return; }
  if (room.armedSeq === room.turnSeq && room.turnTimer) return;
  clearTurnTimer(room);
  room.armedSeq = room.turnSeq;
  room.deadline = Date.now() + t * 1000;
  const seq = room.turnSeq;
  room.turnTimer = setTimeout(() => {
    room.turnTimer = null;
    if (room.phase !== 'play' || room.turnSeq !== seq) return;
    forfeitTurn(room, `${pname(room, room.turn)} ficou sem tempo e perdeu a vez.`);
    broadcast(room);
  }, t * 1000);
}

// ---------- Bots ----------
const BOT_SCALE = Number(process.env.BOT_SCALE) || 1; // (para testes: 0.1 = bots 10x mais rápidos)
const rand = (a, b) => Math.round((a + Math.floor(Math.random() * (b - a))) * BOT_SCALE);
const stateKey = (room) =>
  `${room.round}:${room.phase}:${room.turnSeq}:${room.drawn ? 1 : 0}:${room.pending ? room.pending.stage : '-'}:${room.fxId}`;

function botStep(room, p) {
  const idx = room.players.indexOf(p);
  if (idx < 0 || humanCount(room) === 0) return;
  const a = bot.decide(room, idx);
  if (!a) return;
  const before = stateKey(room);
  handleAction(room, idx, a, () => {});
  // Salvaguarda: se a jogada não mudou nada, faz uma jogada simples para o jogo não encravar
  if (room.phase === 'play' && stateKey(room) === before) {
    const fb = room.pending ? { type: 'powerDone' } : room.drawn ? { type: 'discard' } : { type: 'draw' };
    handleAction(room, idx, fb, () => {});
    if (stateKey(room) === before) console.warn('Bot encravado em', before);
  }
}

function scheduleBots(room) {
  if (humanCount(room) === 0) return;
  if (room.phase === 'peek') {
    room.players.forEach((p) => {
      if (p.bot && !p.ready && !p.botBusy) {
        p.botBusy = true;
        setTimeout(() => {
          p.botBusy = false;
          if (rooms.get(room.code) === room && room.phase === 'peek' && !p.ready) botStep(room, p);
        }, rand(1200, 2800));
      }
    });
    return;
  }
  if (room.phase !== 'play') return;
  const cur = room.players[room.turn];
  if (cur && cur.bot) {
    const key = stateKey(room);
    if (room.botKey !== key) {
      room.botKey = key;
      clearTimeout(room.botTimer);
      room.botTimer = setTimeout(() => {
        if (rooms.get(room.code) === room && room.phase === 'play' && room.players[room.turn] === cur) botStep(room, cur);
      }, room.pending ? rand(1300, 2200) : rand(1000, 1900));
    }
  }
  // Cobrir a mesa: os bots que sabem onde têm a carta igual tentam, com reflexos humanos
  if (room.snapOpen && room.discard.length) {
    const k = `${room.round}:${room.discard.length}:${room.covers}`;
    if (room.botSnapKey !== k) {
      room.botSnapKey = k;
      room.players.forEach((p, i) => {
        if (!p.bot || bot.snapSlot(room, i) < 0) return;
        const cfg = bot.config(room, p);
        // nos níveis mais fracos o bot nem sempre repara que tem a carta igual
        if (Math.random() > cfg.cobreProb) return;
        setTimeout(() => {
          if (rooms.get(room.code) !== room || room.phase !== 'play') return;
          if (`${room.round}:${room.discard.length}:${room.covers}` !== k || coverClosed(room)) return;
          const j = room.players.indexOf(p);
          const s = j < 0 ? -1 : bot.snapSlot(room, j);
          if (s >= 0) handleAction(room, j, { type: 'snap', slot: s }, () => {});
        }, rand(cfg.reflexos[0], cfg.reflexos[1]));
      });
    }
  }
}

// ---------- Guardar e restaurar salas ----------
function snapshot(room) {
  const s = {
    code: room.code, hostToken: room.hostToken, phase: room.phase, deck: room.deck, discard: room.discard,
    log: room.log, round: room.round, dealer: room.dealer, turn: room.turn, drawn: room.drawn, pending: room.pending,
    snapOpen: room.snapOpen, gringoBy: room.gringoBy, autogringo: room.autogringo, finalTurnsLeft: room.finalTurnsLeft,
    results: room.results, fxId: room.fxId, fx: room.fx, covers: room.covers, chat: room.chat, chatId: room.chatId,
    matchOver: room.matchOver, champions: room.champions, options: room.options, rematch: room.rematch,
    recorded: room.recorded, turnSeq: room.turnSeq, history: room.history || [], awards: room.awards || [],
    tourney: room.tourney || null,
    players: room.players.map((p) => ({
      token: p.token, name: p.name, pid: p.pid || '', avatar: p.avatar || '', hand: p.hand, peekIdx: p.peekIdx, ready: p.ready, total: p.total,
      roundWins: p.roundWins, bot: !!p.bot, level: p.level || null, mem: p.mem || {}, stats: p.stats || null,
    })),
  };
  return JSON.parse(JSON.stringify(s));
}

function restoreRoom(s) {
  if (!s || !s.code || rooms.has(s.code)) return;
  const room = Object.assign(newRoom(s.code), s);
  room.options = Object.assign({ multiCover: false, autoImmediate: false, rounds: 5, turnTimer: 0, botLevel: 'normal', tourney: 0 }, s.options);
  room.tourney = s.tourney || null;
  room.spectators = [];
  room.players = (s.players || []).map((p) => makePlayer(p.token, null, p.name, Object.assign({}, p, {
    connected: !!p.bot, socketId: null,
  })));
  if (room.phase === 'lobby') {
    // Na sala de espera quem sai deixa de ocupar lugar; só os bots ficam
    room.players = room.players.filter((p) => p.bot);
    if (!room.players.some((p) => p.token === room.hostToken)) room.hostToken = null;
  } else {
    room.players.forEach((p) => { if (!p.bot) armGrace(room, p, RESTORE_GRACE_MS); });
  }
  rooms.set(room.code, room);
  scheduleCleanup(room);
}

// Tira um jogador da mesa e acerta tudo o que aponta para a posição dele.
// As cartas que tinha voltam ao baralho, para continuarem a ser 52.
function removePlayerAt(room, idx) {
  const p = room.players[idx];
  if (!p) return null;
  clearTimeout(p.graceTimer);
  p.graceTimer = null;

  // Devolver as cartas ao baralho
  const voltam = p.hand.filter(Boolean);
  if (voltam.length) room.deck = shuffle(room.deck.concat(voltam));
  p.hand = [];

  const eraGringo = room.gringoBy === idx;
  const eraVez = room.turn === idx;
  room.players.splice(idx, 1);

  // Índices maiores do que o removido passam a valer menos um
  const ajusta = (i) => (i === null || i === undefined || i < 0 ? i : (i > idx ? i - 1 : (i === idx ? -1 : i)));
  room.dealer = room.dealer > idx ? room.dealer - 1 : (room.dealer === idx ? -1 : room.dealer);
  room.gringoBy = eraGringo ? null : ajusta(room.gringoBy);
  room.turn = Math.max(0, ajusta(room.turn) === -1 ? idx : ajusta(room.turn));
  if (room.turn >= room.players.length) room.turn = 0;
  if (room.pending) {
    const dono = ajusta(room.pending.player);
    const alvo = room.pending.target ? ajusta(room.pending.target.p) : null;
    if (dono < 0 || (room.pending.target && alvo < 0)) room.pending = null;
    else {
      room.pending.player = dono;
      if (room.pending.target) room.pending.target.p = alvo;
      room.pending.reveal = (room.pending.reveal || [])
        .map((r) => ({ p: ajusta(r.p), s: r.s })).filter((r) => r.p >= 0);
    }
  }
  room.chat.forEach((m) => { if (m.i >= 0) m.i = ajusta(m.i); });
  room.rematch = room.rematch.filter((t) => t !== p.token);
  room.fx = null;

  if (p.token === room.hostToken) transferHost(room);

  // Se quem saiu tinha dito gringo, ou já não há com quem jogar, a ronda acaba
  if (room.phase === 'play' || room.phase === 'peek') {
    if (room.players.filter((x) => present(x)).length < MIN_PLAYERS) {
      event(room, 'leave', `${p.name} saiu: ficaram poucos jogadores e a ronda acabou.`);
      endRound(room);
    } else if (eraGringo) {
      event(room, 'leave', `${p.name} saiu depois de dizer gringo: contam-se os pontos.`);
      endRound(room);
    } else if (room.phase === 'peek' && !peekBlocked(room)) {
      startPlay(room);
    } else if (room.phase === 'play' && eraVez) {
      room.drawn = null;
      room.pending = null;
      room.turn = (idx - 1 + room.players.length) % room.players.length;
      advance(room);
    }
  }
  return p;
}

// Espetadores à espera de lugar entram no início da ronda seguinte.
// Entram com a média dos pontos dos outros, para não terem vantagem por chegarem tarde.
function seatWaitingSpectators(room) {
  const esperam = room.spectators.filter((x) => x.connected && x.wants);
  if (!esperam.length) return;
  const totais = room.players.map((p) => p.total);
  const media = totais.length ? Math.round(totais.reduce((a, b) => a + b, 0) / totais.length) : 0;
  esperam.forEach((sp) => {
    if (room.players.length >= MAX_PLAYERS) return;
    const i = room.spectators.indexOf(sp);
    if (i >= 0) room.spectators.splice(i, 1);
    const p = makePlayer(sp.token, sp.socketId, sp.name, { total: media, pid: sp.pid || '', avatar: sp.avatar || '' });
    room.players.push(p);
    if (!room.hostToken) room.hostToken = p.token;
    event(room, 'join', media
      ? `${p.name} entrou para a mesa com ${media} pontos (a média dos outros).`
      : `${p.name} entrou para a mesa.`);
  });
}

function scheduleCleanup(room) {
  clearTimeout(room.cleanupTimer);
  room.cleanupTimer = null;
  if (humanCount(room) > 0) return;
  room.cleanupTimer = setTimeout(() => {
    if (rooms.get(room.code) === room && humanCount(room) === 0) destroyRoom(room);
  }, EMPTY_ROOM_MS);
}

function destroyRoom(room) {
  clearTimeout(room.turnTimer);
  clearTimeout(room.botTimer);
  clearTimeout(room.cleanupTimer);
  room.players.forEach((p) => clearTimeout(p.graceTimer));
  rooms.delete(room.code);
  store.deleteRoom(room.code);
}

// ---------- Qualidade da ligação (medida por cada cliente até ao servidor) ----------
function netQuality(p) {
  if (p.bot) return 'good';
  if (!p.connected) return 'off';
  const now = Date.now();
  if (!p.rttAt) return now - p.joinedAt < 15000 ? 'unk' : 'bad';
  if (now - p.rttAt > 15000) return 'bad';
  return p.rtt < 150 ? 'good' : p.rtt < 400 ? 'warn' : 'bad';
}

// ---------- Vista personalizada de cada jogador ----------
// me = índice do jogador, ou -1 para um espetador
function view(room, me, viewerToken) {
  const reveal = room.phase === 'end';
  const meP = me >= 0 ? room.players[me] : null;
  const pend = room.pending;
  const now = Date.now();
  const isRevealed = (i, s) => !!(pend && pend.reveal.some((r) => r.p === i && r.s === s));
  return {
    code: room.code,
    phase: room.phase,
    round: room.round,
    me,
    spectator: me < 0,
    isHost: !!meP && meP.token === room.hostToken,
    turn: room.turn,
    gringoBy: room.gringoBy,
    autogringo: room.autogringo,
    finalTurnsLeft: room.finalTurnsLeft,
    snapOpen: room.snapOpen,
    covers: room.covers,
    options: room.options,
    deckCount: room.deck.length,
    discardTop: room.discard.length ? room.discard[room.discard.length - 1] : null,
    discardCount: room.discard.length,
    drawn: room.drawn ? (room.turn === me ? room.drawn : { hidden: true }) : null,
    pending: pend ? { type: pend.type, player: pend.player, stage: pend.stage, target: pend.target } : null,
    turnLeftMs: room.deadline && room.phase === 'play' ? Math.max(0, room.deadline - now) : null,
    fx: room.fx,
    spectators: room.spectators.filter((x) => x.connected).map((x) => ({ name: x.name, avatar: x.avatar || '', wants: !!x.wants })),
    iWant: me < 0 && room.spectators.some((x) => x.token === viewerToken && x.wants),
    rematch: room.rematch.map((t) => room.players.findIndex((p) => p.token === t)).filter((i) => i >= 0),
    players: room.players.map((p, i) => ({
      name: p.name,
      avatar: p.avatar || '',
      bot: !!p.bot,
      level: p.level || null,
      connected: p.connected,
      graceMs: !p.connected && p.graceUntil > now ? p.graceUntil - now : 0,
      q: netQuality(p),
      rtt: p.rtt || 0,
      total: p.total,
      ready: p.ready,
      isHost: p.token === room.hostToken,
      sid: p.connected && !p.bot ? p.socketId : null,
      voice: !!p.voice,
      muted: !!p.muted,
      cam: !!p.cam,
      typing: !!(p.typingUntil && p.typingUntil > now),
      stats: p.stats || null,
      hand: p.hand.map((c, s) => {
        if (c === null) return null;
        const peeking = isRevealed(i, s);
        const show = reveal ||
          (i === me && room.phase === 'peek' && !p.ready && p.peekIdx.includes(s)) ||
          (peeking && pend.player === me);
        return show
          ? { rank: c.rank, suit: c.suit, value: cardValue(c), peeking }
          : { hidden: true, peeking };
      }),
    })),
    results: room.results,
    log: room.log.slice(-30),
    chat: room.chat.slice(-60).map((m) => ({ i: m.i, name: m.name, text: m.text, t: m.t, mine: m.tok === viewerToken })),
    matchOver: room.matchOver,
    tourney: room.tourney ? {
      no: room.tourney.no,
      target: room.tourney.target,
      over: !!room.tourney.over,
      champions: room.tourney.champions || [],
      rows: room.tourney.rows.map((r) => ({ name: r.name, avatar: r.avatar || '', bot: !!r.bot, wins: r.wins, pts: r.pts, matches: r.matches })),
    } : null,
    champions: room.champions || null,
    history: room.history || [],
    awards: room.awards || [],
  };
}

function afterBroadcast(room) {
  scheduleBots(room);
  store.saveRoom(room.code, () => (rooms.get(room.code) === room ? snapshot(room) : null));
}

function broadcast(room) {
  syncTurnTimer(room); // antes de enviar, para o estado já levar o tempo que falta
  room.players.forEach((p, i) => {
    if (p.connected && !p.bot && p.socketId) io.to(p.socketId).emit('state', view(room, i, p.token));
    p.qSeen = netQuality(p);
  });
  room.spectators.forEach((sp) => {
    if (sp.connected) io.to(sp.socketId).emit('state', view(room, -1, sp.token));
  });
  afterBroadcast(room);
}

// ---------- Ações dos jogadores (e dos bots) ----------
function handleAction(room, idx, a, err) {
  const p = room.players[idx];
  if (!p || !a) return;
  const isHost = p.token === room.hostToken;
  const myTurn = room.phase === 'play' && room.turn === idx;
  const pend = room.pending;
  const myPower = (type) => pend && pend.player === idx && pend.type === type;
  const validSlot = (s) => Number.isInteger(s) && s >= 0 && s < p.hand.length && p.hand[s] !== null;

  switch (a.type) {
    case 'start':
    case 'newRound': {
      if (!isHost) return err('Só o anfitrião pode começar.');
      if (room.phase !== 'lobby' && room.phase !== 'end') return;
      if (room.matchOver) return err('O jogo acabou. Começa um jogo novo.');
      if (connectedCount(room) < MIN_PLAYERS) return err('São precisos pelo menos 2 jogadores (podes juntar um bot).');
      startRound(room);
      break;
    }
    case 'newMatch': {
      // Recomeçar do zero: pontos a 0 e volta à sala de espera
      if (!isHost) return err('Só o anfitrião pode começar um jogo novo.');
      if (room.phase === 'play' || room.phase === 'peek') return err('Acaba a ronda primeiro.');
      resetMatch(room);
      event(room, 'start', `${p.name} começou um jogo novo. Pontos a zero!`);
      break;
    }
    case 'rematch': {
      // Revanche: o anfitrião recomeça logo; os outros pedem
      if (room.phase !== 'end' || !room.matchOver || p.bot) return;
      if (isHost) {
        if (connectedCount(room) < MIN_PLAYERS) return err('São precisos pelo menos 2 jogadores.');
        resetMatch(room);
        event(room, 'start', `Revanche! ${p.name} recomeçou o jogo.`, [], idx);
        startRound(room);
      } else if (!room.rematch.includes(p.token)) {
        room.rematch.push(p.token);
        event(room, 'info', `${p.name} quer revanche.`, [], idx);
      }
      break;
    }
    case 'addBot': {
      if (!isHost || room.phase !== 'lobby') return;
      if (room.players.length >= MAX_PLAYERS) return err('Sala cheia (máximo 6 jogadores).');
      const name = bot.NAMES.find((n) => !room.players.some((x) => x.name === n)) || 'Bot ' + (room.players.length + 1);
      const nivel = ['facil', 'normal', 'dificil'].includes(a.level) ? a.level : (room.options.botLevel || 'normal');
      room.players.push(makePlayer(crypto.randomUUID(), null, name, { bot: true, level: nivel }));
      event(room, 'join', `${name} entrou na sala.`);
      break;
    }
    case 'kick': {
      // O anfitrião tira alguém da mesa (por exemplo, quem fechou o browser e não volta)
      if (!isHost) return err('Só o anfitrião pode tirar jogadores da mesa.');
      const alvo = room.players[a.index];
      if (!alvo) return;
      if (alvo.token === room.hostToken) return err('Não te podes tirar a ti próprio.');
      const nome = alvo.name;
      removePlayerAt(room, a.index);
      event(room, 'leave', `${nome} foi tirado da mesa pelo anfitrião.`);
      const sock = alvo.socketId && io.sockets.sockets.get(alvo.socketId);
      if (sock) {
        sock.emit('toast', { kind: 'error', text: 'O anfitrião tirou-te da mesa. Podes voltar a entrar como espetador.' });
        sock.data.token = null;
      }
      break;
    }
    case 'leave': {
      // O jogador sai por vontade própria e volta ao ecrã inicial
      const nome = p.name;
      removePlayerAt(room, idx);
      event(room, 'leave', `${nome} saiu do jogo.`);
      const sock = p.socketId && io.sockets.sockets.get(p.socketId);
      if (sock) {
        sock.leave(room.code);
        sock.data.token = null;
        sock.data.code = null;
      }
      if (connectedCount(room) === 0 && !room.players.some((x) => !x.bot)) scheduleCleanup(room);
      break;
    }
    case 'removeBot': {
      if (!isHost || room.phase !== 'lobby') return;
      const t = room.players[a.index];
      if (!t || !t.bot) return;
      room.players.splice(a.index, 1);
      event(room, 'leave', `${t.name} saiu da sala.`);
      break;
    }
    case 'typing': {
      // Avisa os outros que este jogador está a escrever (expira sozinho)
      p.typingUntil = Date.now() + 3000;
      break;
    }
    case 'chat': {
      if (!pushChat(room, p, idx, a.text, err)) return;
      p.typingUntil = 0;
      break;
    }
    case 'peek': {
      if (room.phase !== 'peek' || p.ready || p.peekIdx.length === 2) return;
      const sel = Array.isArray(a.slots) ? a.slots : [];
      if (sel.length !== 2 || sel[0] === sel[1] || !sel.every((s) => Number.isInteger(s) && s >= 0 && s < 4)) return;
      p.peekIdx = sel;
      break;
    }
    case 'ready': {
      if (room.phase !== 'peek' || p.peekIdx.length !== 2 || p.ready) return;
      p.ready = true;
      if (!peekBlocked(room)) startPlay(room);
      break;
    }
    case 'draw': {
      if (!myTurn) return err('Não é a tua vez.');
      if (room.drawn || pend) return;
      const c = drawFromDeck(room);
      if (!c) { endRound(room); break; }
      room.drawn = c;
      event(room, 'draw', `${p.name} tirou uma carta do baralho.`, [], idx);
      break;
    }
    case 'swap': {
      if (!myTurn || !room.drawn || pend) return;
      if (!validSlot(a.slot)) return;
      const old = p.hand[a.slot];
      p.hand[a.slot] = room.drawn;
      room.drawn = null;
      room.discard.push(old);
      room.snapOpen = true;
      room.covers = 0;
      room.snapAt = Date.now();
      event(room, 'swap', `${p.name} trocou uma carta e jogou ${cardText(old)}.`, [{ p: idx, s: a.slot }], idx);
      // O poder é da figura que vai para a mesa, mesmo que tenha saído da mão:
      // se eu tirar um Rei e jogar a minha Dama, fico com o Rei e uso o poder da Dama.
      afterDrawnPlayed(room, idx, old);
      break;
    }
    case 'discard': {
      if (!myTurn || !room.drawn || pend) return;
      const c = room.drawn;
      room.drawn = null;
      room.discard.push(c);
      room.snapOpen = true;
      room.covers = 0;
      room.snapAt = Date.now();
      event(room, 'discard', `${p.name} jogou ${cardText(c)} na mesa.`, [], idx);
      afterDrawnPlayed(room, idx, c);
      break;
    }
    case 'double': {
      // Jogar a carta tirada junto com uma carta igual da mão (uma cobre a outra)
      if (!myTurn || !room.drawn || pend) return;
      if (!validSlot(a.slot)) return;
      const c = room.drawn;
      const mine = p.hand[a.slot];
      room.drawn = null;
      room.snapOpen = true;
      if (mine.rank === c.rank) {
        p.hand[a.slot] = null;
        room.discard.push(c, mine);
        room.covers = 1; // já houve uma carta a cobrir
        conta(p, 'pairs');
        event(room, 'double', `${p.name} jogou um par: ${cardText(c)} + ${cardText(mine)}!`, [{ p: idx, s: a.slot }], idx);
        if (cardsLeft(p) === 0 && room.gringoBy === null) declareGringo(room, idx, true);
        afterDrawnPlayed(room, idx, c);
      } else {
        room.discard.push(c);
        room.covers = 0;
        room.snapAt = Date.now();
        conta(p, 'fails');
        const cell = penalize(room, idx);
        event(room, 'fail', `${p.name} tentou fazer par mas enganou-se (${cardText(mine)} ≠ ${c.rank}). Apanha uma carta sem ver.`,
          [{ p: idx, s: a.slot }].concat(cell ? [cell] : []), idx);
        finishTurn(room);
      }
      break;
    }
    case 'gringo': {
      if (!myTurn || room.drawn || pend) return;
      if (room.gringoBy !== null) return err('Já alguém disse Gringo.');
      declareGringo(room, idx, false);
      if (room.phase === 'play') advance(room);
      break;
    }
    case 'snap': {
      // Cobrir a carta da mesa com uma carta igual da própria mão
      if (room.phase !== 'play') return;
      if (idx === room.gringoBy) return err('Disseste Gringo: as tuas cartas estão bloqueadas.');
      if (!room.snapOpen || !room.discard.length) return err('Ainda não há carta na mesa para cobrir.');
      if (!validSlot(a.slot)) return;
      const top = room.discard[room.discard.length - 1];
      const c = p.hand[a.slot];
      if (c.rank !== top.rank) {
        conta(p, 'fails');
        const cell = penalize(room, idx);
        event(room, 'fail', `${p.name} enganou-se (mostrou ${cardText(c)}, não é ${top.rank}) e apanha uma carta sem ver.`,
          [{ p: idx, s: a.slot }].concat(cell ? [cell] : []), idx);
      } else if (coverClosed(room)) {
        conta(p, 'fails');
        const cell = penalize(room, idx);
        event(room, 'fail', `${p.name} chegou tarde: o ${top.rank} já tinha sido coberto. Fica com o ${cardText(c)} e apanha uma carta sem ver.`,
          [{ p: idx, s: a.slot }].concat(cell ? [cell] : []), idx);
      } else {
        room.discard.push(c);
        p.hand[a.slot] = null;
        room.covers++;
        conta(p, 'covers');
        if (room.snapAt) {
          const ms = Date.now() - room.snapAt;
          if (p.stats.fastest === null || ms < p.stats.fastest) p.stats.fastest = ms;
        }
        event(room, 'snap', `${p.name} cobriu com ${cardText(c)}!`, [], idx);
        if (cardsLeft(p) === 0 && room.gringoBy === null) {
          declareGringo(room, idx, true);
          passTurnIfGringo(room, idx);
        }
      }
      break;
    }
    case 'snapOther': {
      // Cobrir a carta da mesa com uma carta igual de OUTRO jogador e dar-lhe uma carta nossa
      if (room.phase !== 'play') return;
      if (idx === room.gringoBy) return err('Disseste Gringo: as tuas cartas estão bloqueadas.');
      if (!room.snapOpen || !room.discard.length) return err('Ainda não há carta na mesa para cobrir.');
      if (!validTarget(room, idx, a.tp, a.ts)) return err('Não podes usar essa carta.');
      const hasCards = cardsLeft(p) > 0;
      if (hasCards && !validSlot(a.slot)) return err('Escolhe a carta tua que lhe vais dar.');
      const t = room.players[a.tp];
      const top = room.discard[room.discard.length - 1];
      const c = t.hand[a.ts];
      if (c.rank !== top.rank) {
        conta(p, 'fails');
        const cell = penalize(room, idx);
        event(room, 'fail', `${p.name} tentou cobrir com uma carta de ${t.name}, mas era ${cardText(c)}. Apanha uma carta sem ver.`,
          [{ p: a.tp, s: a.ts }].concat(cell ? [cell] : []), idx);
      } else if (coverClosed(room)) {
        conta(p, 'fails');
        const cell = penalize(room, idx);
        event(room, 'fail', `${p.name} chegou tarde: o ${top.rank} já tinha sido coberto. Apanha uma carta sem ver.`,
          [{ p: a.tp, s: a.ts }].concat(cell ? [cell] : []), idx);
      } else {
        room.discard.push(c);
        room.covers++;
        if (hasCards) {
          t.hand[a.ts] = p.hand[a.slot];
          p.hand[a.slot] = null;
        } else {
          t.hand[a.ts] = null;
        }
        conta(p, 'covers');
        event(room, 'steal', `${p.name} cobriu com o ${cardText(c)} de ${t.name}` +
          (hasCards ? ' e deu-lhe uma carta sua!' : '!'), [{ p: a.tp, s: a.ts }], idx);
        if (cardsLeft(p) === 0 && room.gringoBy === null) {
          declareGringo(room, idx, true);
          passTurnIfGringo(room, idx);
        } else if (cardsLeft(t) === 0 && room.gringoBy === null) {
          declareGringo(room, a.tp, true);
          passTurnIfGringo(room, a.tp);
        }
      }
      break;
    }
    // Trocar de avatar (ou gravar o código pessoal) sem ter de sair e voltar a entrar
    case 'setProfile': {
      const av = cleanAvatar(a.avatar);
      const pi = cleanPid(a.pid);
      if (av) p.avatar = av;
      if (pi) p.pid = pi;
      break;
    }
    case 'setOption': {
      if (!isHost || (room.phase !== 'lobby' && room.phase !== 'end')) return;
      if (!['multiCover', 'autoImmediate', 'rounds', 'turnTimer', 'botLevel', 'tourney'].includes(a.key)) return;
      if (a.key === 'tourney') {
        const n = Math.round(Number(a.value));
        if (!Number.isFinite(n) || n < 0 || n > 10 || n === 1) return err('O torneio tem de ser entre 2 e 10 partidas (ou desligado).');
        room.options.tourney = n;
        if (!n) room.tourney = null;                       // desligado: a tabela desaparece
        else if (room.tourney) room.tourney.target = n;    // já a decorrer: só muda o alvo
      } else if (a.key === 'rounds') {
        const n = Math.round(Number(a.value));
        if (!Number.isFinite(n) || n < 0 || n > 20) return err('As rondas têm de ser entre 1 e 20 (ou sem limite).');
        room.options.rounds = n;
      } else if (a.key === 'botLevel') {
        if (!['facil', 'normal', 'dificil'].includes(a.value)) return;
        room.options.botLevel = a.value;
        room.players.forEach((x) => { if (x.bot) x.level = a.value; });
      } else if (a.key === 'turnTimer') {
        const n = Math.round(Number(a.value));
        if (!TURN_TIMERS.includes(n)) return;
        room.options.turnTimer = n;
      } else {
        room.options[a.key] = !!a.value;
      }
      const txt = {
        multiCover: room.options.multiCover ? 'pode-se cobrir a mesma carta várias vezes' : 'só se pode cobrir uma vez (quem chega tarde é penalizado)',
        autoImmediate: room.options.autoImmediate ? 'quem fica sem cartas acaba logo a ronda' : 'quando alguém fica sem cartas, os outros jogam mais uma vez',
        rounds: room.options.rounds === 0 ? 'jogo sem limite de rondas' : `o jogo tem ${room.options.rounds} ronda(s)`,
        turnTimer: room.options.turnTimer ? `cada jogada tem ${room.options.turnTimer} segundos` : 'sem limite de tempo por jogada',
        botLevel: `os bots passam a jogar no nível ${{ facil: 'fácil', normal: 'normal', dificil: 'difícil' }[room.options.botLevel]}`,
        tourney: room.options.tourney ? `torneio de ${room.options.tourney} partidas` : 'torneio desligado (cada partida conta por si)',
      }[a.key];
      event(room, 'info', `Regra alterada: ${txt}.`, [], idx);
      break;
    }

    // ----- Poderes das figuras -----
    case 'qPeek': {
      if (!myPower('Q') || pend.stage !== 'pick' || !validSlot(a.slot)) return;
      pend.stage = 'seen';
      pend.reveal = [{ p: idx, s: a.slot }];
      event(room, 'peek', `${p.name} está a ver uma das suas cartas.`, [{ p: idx, s: a.slot }], idx);
      break;
    }
    case 'jSwap': {
      if (!myPower('J') || !validSlot(a.slot)) return;
      if (!validTarget(room, idx, a.tp, a.ts)) return err('Escolhe uma carta de outro jogador.');
      const t = room.players[a.tp];
      [p.hand[a.slot], t.hand[a.ts]] = [t.hand[a.ts], p.hand[a.slot]];
      event(room, 'jswap', `${p.name} trocou uma carta com ${t.name} (ninguém viu).`,
        [{ p: idx, s: a.slot }, { p: a.tp, s: a.ts }], idx);
      finishTurn(room);
      break;
    }
    case 'kPeek': {
      if (!myPower('K') || pend.stage !== 'pick') return;
      if (!validTarget(room, idx, a.tp, a.ts)) return err('Escolhe uma carta de outro jogador.');
      pend.stage = 'decide';
      pend.target = { p: a.tp, s: a.ts };
      pend.reveal = [{ p: a.tp, s: a.ts }];
      event(room, 'peek', `${p.name} está a ver uma carta de ${pname(room, a.tp)}.`, [{ p: a.tp, s: a.ts }], idx);
      break;
    }
    case 'kSwap': {
      if (!myPower('K') || pend.stage !== 'decide' || !validSlot(a.slot)) return;
      const tg = pend.target;
      if (!validTarget(room, idx, tg.p, tg.s)) {
        pend.stage = 'pick'; pend.target = null; pend.reveal = [];
        err('Essa carta já não está disponível. Escolhe outra.');
        break;
      }
      const t = room.players[tg.p];
      [p.hand[a.slot], t.hand[tg.s]] = [t.hand[tg.s], p.hand[a.slot]];
      event(room, 'kswap', `${p.name} viu a carta de ${t.name} e decidiu trocar!`,
        [{ p: idx, s: a.slot }, { p: tg.p, s: tg.s }], idx);
      finishTurn(room);
      break;
    }
    case 'powerDone': {
      if (!pend || pend.player !== idx) return;
      if (pend.type === 'K' && pend.stage === 'decide') event(room, 'info', `${p.name} viu a carta e decidiu não trocar.`, [], idx);
      else if (pend.stage === 'pick') event(room, 'info', `${p.name} não usou o poder.`, [], idx);
      finishTurn(room);
      break;
    }
    default:
      return;
  }
  broadcast(room);
}

// Mensagem de chat (jogadores e espetadores). Devolve false se não foi enviada.
function pushChat(room, who, idx, rawText, err) {
  const text = String(rawText || '').trim().slice(0, 200);
  if (!text) return false;
  const now = Date.now();
  // Travão simples contra spam: no máximo 1 mensagem a cada 700 ms
  if (who.lastChat && now - who.lastChat < 700) { err('Calma, estás a escrever rápido demais.'); return false; }
  who.lastChat = now;
  room.chat.push({ i: idx, name: idx >= 0 ? who.name : who.name + ' 👁', text, t: now, tok: who.token });
  if (room.chat.length > 120) room.chat.shift();
  room.chatId = (room.chatId || 0) + 1;
  return true;
}

// ---------- Ligações ----------
io.on('connection', (socket) => {
  socket.on('join', (data, cb) => {
    cb = typeof cb === 'function' ? cb : () => {};
    data = data || {};
    // O cliente já escapa tudo o que desenha, mas o nome vai parar a dezenas de
    // sítios (chat, atividade, avisos, imagem final); tirar aqui os caracteres de
    // HTML evita que um descuido futuro num innerHTML se transforme num problema.
    const name = cleanName(data.name);
    if (!name) return cb({ error: 'Escreve o teu nome.' });
    let code = String(data.code || '').trim().toUpperCase();
    let room;
    if (!code) {
      code = makeCode();
      room = newRoom(code);
      rooms.set(code, room);
    } else {
      room = rooms.get(code);
      if (!room) return cb({ error: 'Essa sala não existe. Confirma o código.' });
    }
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;

    // Se o mesmo jogador abriu a sala noutro separador, o separador antigo é desligado da sala
    const kickOld = (oldSid) => {
      if (!oldSid || oldSid === socket.id) return;
      const old = io.sockets.sockets.get(oldSid);
      if (!old) return;
      if (old.data.voice) io.to(code).emit('voz:saiu', { from: old.id });
      old.data.code = null;
      old.data.token = null;
      old.data.voice = false;
      old.leave(code);
      old.emit('kicked');
    };

    const pid = cleanPid(data.pid);
    const avatar = cleanAvatar(data.avatar);
    const tok = data.token;
    let p = tok && room.players.find((x) => x.token === tok);
    let sp = !p && tok ? room.spectators.find((x) => x.token === tok) : null;
    let asSpectator = false;
    if (p) {
      if (p.connected) kickOld(p.socketId);
      p.pid = pid || p.pid;
      p.avatar = avatar || p.avatar;
      p.socketId = socket.id;
      p.voice = false;
      p.muted = false;
      p.cam = false;
      p.joinedAt = Date.now();
      p.rttAt = 0;
      clearGrace(p);
      if (!p.connected) event(room, 'join', `${p.name} voltou a ligar-se.`);
      p.connected = true;
    } else if (sp) {
      if (sp.connected) kickOld(sp.socketId);
      sp.socketId = socket.id;
      sp.connected = true;
      sp.name = name;
      sp.pid = pid || sp.pid;
      sp.avatar = avatar || sp.avatar;
      asSpectator = true;
    } else if (room.phase !== 'lobby' || room.players.length >= MAX_PLAYERS) {
      // Chegou tarde ou a sala está cheia: entra como espetador
      sp = { token: crypto.randomUUID(), socketId: socket.id, name, pid, avatar, connected: true };
      room.spectators.push(sp);
      asSpectator = true;
      event(room, 'join', `${name} está a ver o jogo.`);
    } else {
      p = makePlayer(crypto.randomUUID(), socket.id, name, { pid, avatar });
      room.players.push(p);
      if (!room.hostToken) room.hostToken = p.token;
      event(room, 'join', `${p.name} entrou na sala.`);
    }
    socket.data.code = code;
    socket.data.token = (p || sp).token;
    socket.join(code);
    cb({ ok: true, code, token: (p || sp).token, spectator: asSpectator });
    broadcast(room);
  });

  const ctx = () => {
    const room = rooms.get(socket.data.code);
    if (!room) return null;
    const p = room.players.find((x) => x.token === socket.data.token);
    return p ? { room, p } : null;
  };

  socket.on('action', (a) => {
    // Travão de ritmo por ligação: um cliente estragado (ou mal-intencionado) não
    // consegue inundar o servidor. Dá para umas 15 jogadas por segundo em rajada,
    // muito acima do que qualquer pessoa carrega, e repõe-se sozinho.
    if (!rateOk(socket)) return;
    const room = rooms.get(socket.data.code);
    if (!room || !a || typeof a !== 'object') return;
    const err = (m) => socket.emit('toast', { kind: 'error', text: m });
    const idx = room.players.findIndex((p) => p.token === socket.data.token);
    if (idx >= 0) return handleAction(room, idx, a, err);

    // Espetadores só podem escrever no chat e sentar-se (na sala de espera, se houver lugar)
    const si = room.spectators.findIndex((x) => x.token === socket.data.token);
    if (si < 0) return;
    const sp = room.spectators[si];
    if (a.type === 'chat') {
      if (pushChat(room, sp, -1, a.text, err)) broadcast(room);
    } else if (a.type === 'leave') {
      const i = room.spectators.indexOf(sp);
      if (i >= 0) room.spectators.splice(i, 1);
      socket.leave(room.code);
      socket.data.token = null;
      socket.data.code = null;
      broadcast(room);
    } else if (a.type === 'wantPlay') {
      if (room.players.length >= MAX_PLAYERS && !sp.wants) return err('A mesa está cheia. Fico atento a lugares livres.');
      sp.wants = !sp.wants;
      event(room, 'info', sp.wants
        ? `${sp.name} quer entrar na ronda seguinte.`
        : `${sp.name} já não quer entrar.`);
      broadcast(room);
    } else if (a.type === 'sit') {
      if (room.phase !== 'lobby') return err('Só podes sentar-te na sala de espera.');
      if (room.players.length >= MAX_PLAYERS) return err('A sala está cheia.');
      room.spectators.splice(si, 1);
      const p = makePlayer(sp.token, sp.socketId, sp.name, { pid: sp.pid || '', avatar: sp.avatar || '' });
      room.players.push(p);
      if (!room.hostToken) room.hostToken = p.token;
      event(room, 'join', `${p.name} sentou-se à mesa.`);
      broadcast(room);
    }
  });

  // Reações que voam pelo ecrã (não vão para o registo nem para o chat)
  socket.on('react', (emoji) => {
    const c = ctx();
    if (!c || !REACTIONS.includes(emoji)) return;
    const now = Date.now();
    if (c.p.lastReact && now - c.p.lastReact < 250) return;
    c.p.lastReact = now;
    io.to(c.room.code).emit('react', { i: c.room.players.indexOf(c.p), emoji });
  });

  // Qualidade da ligação: o cliente mede o tempo de ida e volta ao servidor e diz-nos
  socket.on('rtt', (_, ack) => { if (typeof ack === 'function') ack(); });
  socket.on('net', (m) => {
    const c = ctx();
    if (!c || !m || typeof m.rtt !== 'number' || !Number.isFinite(m.rtt)) return;
    c.p.rtt = Math.max(0, Math.min(9999, Math.round(m.rtt)));
    c.p.rttAt = Date.now();
    if (netQuality(c.p) !== c.p.qSeen) broadcast(c.room);
  });

  // ---------- Voz: sinalização ----------
  socket.on('voz:entrar', (data, cb) => {
    cb = typeof cb === 'function' ? cb : () => {};
    const c = ctx();
    if (!c) return cb({ error: 'Sem sala.' });
    c.p.voice = true;
    c.p.muted = false;
    c.p.cam = false;
    socket.data.voice = true;
    // Quem já está na voz fica à espera; quem chega liga a todos
    const peers = c.room.players
      .filter((x) => x.connected && x.voice && x.socketId !== socket.id)
      .map((x) => x.socketId);
    cb({ ok: true, peers, ice: iceServers() });
    broadcast(c.room);
  });

  socket.on('voz:sinal', (m) => {
    if (!m || typeof m !== 'object' || !m.data || typeof m.data !== 'object') return;
    if (!socket.data.voice) return;
    const target = io.sockets.sockets.get(String(m.to));
    // Só se reencaminha entre pessoas da mesma sala que estão na voz
    if (!target || target.data.code !== socket.data.code || !target.data.voice) return;
    if (JSON.stringify(m.data).length > 20000) return;
    target.emit('voz:sinal', { from: socket.id, data: m.data });
  });

  socket.on('voz:mudo', (muted) => {
    const c = ctx();
    if (!c || !c.p.voice) return;
    c.p.muted = !!muted;
    broadcast(c.room);
  });

  // Câmara: só quem está na voz (o vídeo viaja nas mesmas ligações do áudio)
  socket.on('voz:cam', (on) => {
    const c = ctx();
    if (!c || !c.p.voice) return;
    c.p.cam = !!on;
    broadcast(c.room);
  });

  socket.on('voz:sair', () => {
    const c = ctx();
    if (!socket.data.voice) return;
    socket.data.voice = false;
    socket.to(socket.data.code).emit('voz:saiu', { from: socket.id });
    if (c) {
      c.p.voice = false;
      c.p.muted = false;
      c.p.cam = false;
      broadcast(c.room);
    }
  });

  socket.on('disconnect', () => {
    // (a socket já saiu da sala, por isso avisa-se com io.to)
    if (socket.data.voice && socket.data.code) io.to(socket.data.code).emit('voz:saiu', { from: socket.id });
    const room = rooms.get(socket.data.code);
    if (!room) return;

    const si = room.spectators.findIndex((x) => x.token === socket.data.token && x.socketId === socket.id);
    if (si >= 0) {
      room.spectators.splice(si, 1);
      broadcast(room);
      return;
    }

    const idx = room.players.findIndex((p) => p.token === socket.data.token);
    if (idx < 0) return;
    const p = room.players[idx];
    if (p.socketId !== socket.id) return; // já voltou noutra ligação
    p.voice = false;
    p.muted = false;
    p.cam = false;

    if (room.phase === 'lobby') {
      room.players.splice(idx, 1);
      event(room, 'leave', `${p.name} saiu da sala.`);
      if (p.token === room.hostToken) transferHost(room);
    } else {
      // Em jogo: tem 15 segundos para voltar antes de perder a vez
      p.connected = false;
      event(room, 'leave', `${p.name} desligou-se. Tem ${GRACE_MS / 1000} segundos para voltar.`);
      armGrace(room, p);
    }
    if (humanCount(room) === 0) scheduleCleanup(room);
    broadcast(room);
  });
});

// Quem deixou de dar sinal (rede a falhar) passa a vermelho para os outros
setInterval(() => {
  rooms.forEach((room) => {
    if (room.players.some((p) => !p.bot && netQuality(p) !== p.qSeen)) broadcast(room);
  });
}, 4000);

// ---------- Arranque e fecho ----------
async function shutdown() {
  rooms.forEach((room) => store.saveRoom(room.code, () => snapshot(room)));
  try { await Promise.race([store.flush(), new Promise((r) => setTimeout(r, 4000))]); } catch (e) { /* segue */ }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

(async () => {
  const snaps = await store.init();
  snaps.forEach(restoreRoom);
  server.listen(PORT, () => {
    console.log(`Gringo online a correr em http://localhost:${PORT}`);
    console.log(`Armazenamento: ${store.kind}` + (rooms.size ? ` · ${rooms.size} sala(s) restaurada(s)` : ''));
  });
})();

module.exports = { rooms, broadcast };
