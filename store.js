'use strict';
/* ============================================================
   Armazenamento: salas (para sobreviverem a reinícios) e histórico de partidas (ranking).

   Três modos, escolhidos sozinhos:
   1. Upstash Redis (grátis, funciona no Render gratuito): define UPSTASH_REDIS_REST_URL e
      UPSTASH_REDIS_REST_TOKEN. Sobrevive a tudo.
   2. Ficheiro (por defeito): ./data/gringo-data.json, ou o que puseres em DATA_FILE.
      Sobrevive a reinícios em computadores normais e em discos persistentes.
      No plano gratuito do Render o disco é apagado quando o serviço adormece, por isso aí usa o modo 1.
   3. Só memória: DATA_FILE=none (o servidor esquece tudo ao reiniciar).
   ============================================================ */
const fs = require('fs');
const path = require('path');

const ROOM_TTL_S = 24 * 3600;      // salas esquecidas ao fim de 24 h sem uso
const MAX_MATCHES = 300;           // histórico guardado

const UP_URL = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const UP_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const FILE = process.env.DATA_FILE === 'none' ? null
  : (process.env.DATA_FILE || path.join(__dirname, 'data', 'gringo-data.json'));

const kind = UP_URL && UP_TOKEN ? 'upstash' : (FILE ? 'file' : 'memory');

let matches = [];                  // histórico em memória (vem do armazenamento no arranque)
const pending = new Map();         // code -> { timer, snap: () => object|null }
let fileData = { rooms: {}, matches: [] };
let fileTimer = null;

// ---------- Upstash (REST, sem dependências) ----------
async function up(cmd) {
  const r = await fetch(UP_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + UP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error('Upstash ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error('Upstash: ' + j.error);
  return j.result;
}

// ---------- Ficheiro ----------
function writeFileNow() {
  if (!FILE) return;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(fileData));
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.warn('Não consegui guardar em ficheiro:', e.message);
  }
}
function scheduleFile() {
  if (fileTimer) return;
  fileTimer = setTimeout(() => { fileTimer = null; writeFileNow(); }, 500);
}

// ---------- API ----------
async function init() {
  const rooms = [];
  try {
    if (kind === 'upstash') {
      const m = await up(['GET', 'gringo:matches']);
      if (m) matches = JSON.parse(m);
      const keys = (await up(['KEYS', 'gringo:room:*'])) || [];
      if (keys.length) {
        const vals = await up(['MGET', ...keys]);
        vals.forEach((v) => { if (v) { try { rooms.push(JSON.parse(v)); } catch (e) { /* ignora */ } } });
      }
    } else if (kind === 'file' && fs.existsSync(FILE)) {
      fileData = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      fileData.rooms = fileData.rooms || {};
      matches = fileData.matches || [];
      const now = Date.now();
      Object.keys(fileData.rooms).forEach((code) => {
        const e = fileData.rooms[code];
        if (e && now - e.t < ROOM_TTL_S * 1000) rooms.push(e.snap); else delete fileData.rooms[code];
      });
    }
  } catch (e) {
    console.warn('Não consegui ler o armazenamento (a começar do zero):', e.message);
  }
  return rooms;
}

async function writeRoom(code, snap) {
  if (kind === 'upstash') {
    await up(['SET', 'gringo:room:' + code, JSON.stringify(snap), 'EX', String(ROOM_TTL_S)]);
  } else if (kind === 'file') {
    fileData.rooms[code] = { t: Date.now(), snap };
    scheduleFile();
  }
}

// Guarda a sala daqui a pouco (junta várias alterações seguidas num só pedido)
function saveRoom(code, snapFn) {
  if (kind === 'memory') return;
  const cur = pending.get(code);
  if (cur) { cur.snap = snapFn; return; }
  const entry = { snap: snapFn, timer: null };
  entry.timer = setTimeout(() => {
    pending.delete(code);
    const s = entry.snap();
    if (s) writeRoom(code, s).catch((e) => console.warn('Guardar sala:', e.message));
  }, 800);
  pending.set(code, entry);
}

function deleteRoom(code) {
  const cur = pending.get(code);
  if (cur) { clearTimeout(cur.timer); pending.delete(code); }
  if (kind === 'upstash') up(['DEL', 'gringo:room:' + code]).catch(() => {});
  else if (kind === 'file') { delete fileData.rooms[code]; scheduleFile(); }
}

// Escreve já tudo o que está pendente (usado quando o servidor vai desligar)
async function flush() {
  const jobs = [];
  pending.forEach((entry, code) => {
    clearTimeout(entry.timer);
    const s = entry.snap();
    if (s) jobs.push(writeRoom(code, s).catch(() => {}));
  });
  pending.clear();
  await Promise.all(jobs);
  if (kind === 'file') { clearTimeout(fileTimer); fileTimer = null; fileData.matches = matches; writeFileNow(); }
}

// ---------- Histórico e ranking ----------
async function addMatch(m) {
  matches.push(m);
  if (matches.length > MAX_MATCHES) matches = matches.slice(-MAX_MATCHES);
  if (kind === 'upstash') up(['SET', 'gringo:matches', JSON.stringify(matches)]).catch((e) => console.warn('Guardar histórico:', e.message));
  else if (kind === 'file') { fileData.matches = matches; scheduleFile(); }
}

const keyOf = (n) => String(n).trim().toLowerCase();
// Cada jogador é identificado pelo código pessoal; só se cai no nome quando não há código
// (partidas antigas, de antes de isto existir).
const idOf = (p) => (p && p.pid ? 'p:' + p.pid : 'n:' + keyOf(p && p.name));

function ranking() {
  const by = new Map();
  for (const m of matches) {
    // Quem ganhou esta partida, por código (ou por nome, nas partidas antigas)
    const venceu = new Set(m.winnerIds && m.winnerIds.length
      ? m.winnerIds
      : m.players.filter((p) => m.winners.includes(p.name)).map(idOf));
    for (const p of m.players) {
      const k = idOf(p);
      if (!by.has(k)) {
        by.set(k, {
          id: k, name: p.name, avatar: p.avatar || '', matches: 0, wins: 0, rounds: 0, roundWins: 0, points: 0,
          best: null, covers: 0, fails: 0, pairs: 0, powers: 0, gringos: 0,
        });
      }
      const r = by.get(k);
      r.name = p.name;                       // fica o nome mais recente
      if (p.avatar) r.avatar = p.avatar;
      r.matches++;
      r.rounds += m.rounds;
      r.roundWins += p.roundWins || 0;
      r.points += p.total;
      if (venceu.has(k)) r.wins++;
      const st = p.st;
      if (st) {
        r.covers += st.covers || 0;
        r.fails += st.fails || 0;
        r.pairs += st.pairs || 0;
        r.powers += st.powers || 0;
        r.gringos += st.gringos || 0;
        if (st.best !== null && st.best !== undefined && (r.best === null || st.best < r.best)) r.best = st.best;
      }
    }
  }
  const table = [...by.values()].map((r) => ({
    id: r.id,
    name: r.name,
    avatar: r.avatar,
    matches: r.matches,
    wins: r.wins,
    winPct: r.matches ? Math.round((100 * r.wins) / r.matches) : 0,
    roundWins: r.roundWins,
    rounds: r.rounds,
    best: r.best,
    covers: r.covers,
    fails: r.fails,
    pairs: r.pairs,
    powers: r.powers,
    gringos: r.gringos,
    avgPerRound: r.rounds ? Math.round((10 * r.points) / r.rounds) / 10 : 0,
  }));
  table.sort((a, b) => b.wins - a.wins || b.winPct - a.winPct || a.avgPerRound - b.avgPerRound || a.name.localeCompare(b.name));
  return {
    kind,
    table,
    recent: matches.slice(-10).reverse(),
    total: matches.length,
  };
}

// Lista das partidas guardadas, em versão leve: serve para a página de estatísticas
// calcular os confrontos diretos entre dois jogadores no browser.
function history() {
  return matches.map((m) => ({
    t: m.t,
    rounds: m.rounds,
    bots: m.bots || 0,
    players: m.players.map((p) => ({ id: idOf(p), name: p.name, total: p.total })),
    winners: m.winnerIds && m.winnerIds.length
      ? m.winnerIds
      : m.players.filter((p) => m.winners.includes(p.name)).map(idOf),
  }));
}

module.exports = { kind, init, saveRoom, deleteRoom, flush, addMatch, ranking, history };
