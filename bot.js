'use strict';
/* ============================================================
   Bots do Gringo.
   O bot só usa o que um jogador humano podia saber: as 2 cartas que viu no início,
   as que viu com a Dama e o Rei, e as que ele próprio pôs na mão. Se alguém lhe troca
   uma carta, deixa de a conhecer (a memória guarda rank+naipe do sítio onde ele a viu).
   ============================================================ */
const { cardValue, cardKey } = require('./cards');

const NAMES = ['Bot Rita', 'Bot Zé', 'Bot Lia', 'Bot Tó', 'Bot Mia', 'Bot Rui'];
const UNKNOWN = 6; // valor médio de uma carta que não conhece (média do baralho ≈ 6)

/* Níveis de dificuldade.
   esquece: probabilidade de não guardar uma carta que viu (memória fraca)
   trocaSe: diferença mínima de pontos para valer a pena trocar a carta tirada
   gringoMax: pontuação estimada a partir da qual já não arrisca dizer gringo
   gringoProb: probabilidade de dizer gringo quando pode
   cobreProb: probabilidade de reparar que tem a carta igual à da mesa
   reflexos: [mínimo, máximo] de milissegundos até cobrir
   valeteMin: valor mínimo da carta para a trocar com o Valete */
const NIVEIS = {
  // O fácil diz gringo à toa (gringoMax alto), troca pouco e esquece-se das cartas.
  facil:   { esquece: 0.35, trocaSe: -4, gringoMax: 14, gringoProb: 0.35, cobreProb: 0.55, reflexos: [1800, 3800], valeteMin: 9, cuidado: false },
  normal:  { esquece: 0.10, trocaSe: -2, gringoMax: 7,  gringoProb: 0.5,  cobreProb: 0.85, reflexos: [900, 2600],  valeteMin: 7, cuidado: false },
  // O difícil só diz gringo quando tem mesmo pouco e sabe o que tem.
  dificil: { esquece: 0,    trocaSe: -1, gringoMax: 5,  gringoProb: 0.85, cobreProb: 1,    reflexos: [450, 1200],  valeteMin: 5, cuidado: true },
};
// O nível pode ser de cada bot (p.level) ou da sala (options.botLevel)
const nivelDe = (room, p) => NIVEIS[(p && p.level) || (room && room.options && room.options.botLevel) || 'normal'] || NIVEIS.normal;
const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];

function known(p, s) {
  const c = p.hand[s];
  return c && p.mem && p.mem[s] === cardKey(c) ? c : null;
}
const estimate = (p, s) => { const c = known(p, s); return c ? cardValue(c) : UNKNOWN; };
// Guardar na memória pode falhar nos níveis mais fracos (o bot "esquece-se")
const remember = (p, s, cfg) => {
  p.mem = p.mem || {};
  if (!p.hand[s]) return;
  if (cfg && Math.random() < cfg.esquece) { delete p.mem[s]; return; }
  p.mem[s] = cardKey(p.hand[s]);
};
const slots = (p) => p.hand.map((c, s) => (c ? s : -1)).filter((s) => s >= 0);

// Pior carta (a que mais convém trocar): maior valor estimado
function worstSlot(p) {
  let best = -1, bv = -Infinity;
  for (const s of slots(p)) {
    const v = estimate(p, s) + Math.random() * 0.01;
    if (v > bv) { bv = v; best = s; }
  }
  return { slot: best, value: bv };
}

// Cartas de outros jogadores que se podem escolher (Valete/Rei)
function targets(room, idx) {
  const out = [];
  room.players.forEach((q, i) => {
    if (i === idx || i === room.gringoBy) return;
    q.hand.forEach((c, s) => { if (c) out.push({ tp: i, ts: s }); });
  });
  return out;
}

function shouldGringo(room, idx, p) {
  if (room.gringoBy !== null) return false;
  if (room.turnSeq < room.players.length * 2 + 1) return false; // deixa passar umas voltas
  const cfg = nivelDe(room, p);
  const sl = slots(p);
  if (!sl.length) return false;
  const total = sl.reduce((t, s) => t + estimate(p, s), 0);
  const conhecidas = sl.filter((s) => known(p, s)).length;
  if (total > cfg.gringoMax) return false;
  if (cfg.cuidado) {
    // só arrisca se souber o que tem e se ninguém estiver com menos cartas do que ele
    if (conhecidas < sl.length) return false;
    const alguemMelhor = room.players.some((q, i) => i !== idx && q.hand.filter(Boolean).length < sl.length);
    if (alguemMelhor && total > 3) return false;
  }
  const seguro = conhecidas >= sl.length - 1;
  return Math.random() < (seguro ? cfg.gringoProb : cfg.gringoProb / 2);
}

function decidePower(room, idx, p, pend) {
  const cfg = nivelDe(room, p);
  if (pend.type === 'Q') {
    if (pend.stage === 'pick') {
      const unk = slots(p).filter((s) => !known(p, s));
      if (!unk.length) return { type: 'powerDone' };
      const s = pick(unk);
      remember(p, s, cfg); // vai ver a carta
      return { type: 'qPeek', slot: s };
    }
    return { type: 'powerDone' };
  }
  if (pend.type === 'J') {
    const w = worstSlot(p);
    const t = targets(room, idx);
    if (w.slot < 0 || !t.length || w.value < cfg.valeteMin) return { type: 'powerDone' };
    // o nível difícil dá a carta má a quem tem menos cartas (está mais perto de ganhar)
    let o = pick(t);
    if (cfg.cuidado) {
      const porJogador = {};
      t.forEach((x) => { porJogador[x.tp] = (porJogador[x.tp] || 0) + 1; });
      const melhor = t.filter((x) => porJogador[x.tp] === Math.min(...Object.values(porJogador)));
      o = pick(melhor.length ? melhor : t);
    }
    return { type: 'jSwap', slot: w.slot, tp: o.tp, ts: o.ts };
  }
  if (pend.type === 'K') {
    if (pend.stage === 'pick') {
      const t = targets(room, idx);
      if (!t.length) return { type: 'powerDone' };
      const o = pick(t);
      return { type: 'kPeek', tp: o.tp, ts: o.ts };
    }
    // decidir: viu a carta do outro
    const tg = pend.target;
    const card = tg && room.players[tg.p] && room.players[tg.p].hand[tg.s];
    const w = worstSlot(p);
    const margem = cfg.cuidado ? 0 : 1;
    if (card && w.slot >= 0 && cardValue(card) < w.value - margem) {
      p.mem = p.mem || {};
      p.mem[w.slot] = cardKey(card); // depois da troca fica com esta carta
      return { type: 'kSwap', slot: w.slot };
    }
    return { type: 'powerDone' };
  }
  return { type: 'powerDone' };
}

function decideDrawn(room, idx, p) {
  const cfg = nivelDe(room, p);
  const c = room.drawn;
  const v = cardValue(c);
  const w = worstSlot(p);
  const swapDelta = w.slot >= 0 ? v - w.value : Infinity;

  // Par garantido com uma carta que conhece
  let pairSlot = -1, pairDelta = Infinity;
  for (const s of slots(p)) {
    const k = known(p, s);
    if (k && k.rank === c.rank && -cardValue(k) < pairDelta) { pairDelta = -cardValue(k); pairSlot = s; }
  }
  if (pairSlot >= 0 && pairDelta < 0 && pairDelta <= swapDelta) return { type: 'double', slot: pairSlot };

  if (w.slot >= 0 && swapDelta <= cfg.trocaSe) {
    p.mem = p.mem || {};
    p.mem[w.slot] = cardKey(c); // passa a conhecer esta carta nesse lugar
    return { type: 'swap', slot: w.slot };
  }
  return { type: 'discard' };
}

// Devolve a próxima ação do bot (ou null se não deve fazer nada agora)
function decide(room, idx) {
  const p = room.players[idx];
  if (!p || !p.bot) return null;
  if (room.phase === 'peek') {
    if (p.ready) return null;
    if (p.peekIdx.length !== 2) {
      const cfg = nivelDe(room, p);
      const sel = [];
      while (sel.length < 2) { const s = rnd(4); if (!sel.includes(s)) sel.push(s); }
      p.mem = {};
      sel.forEach((s) => remember(p, s, cfg));
      return { type: 'peek', slots: sel };
    }
    return { type: 'ready' };
  }
  if (room.phase !== 'play') return null;
  const pend = room.pending;
  if (pend && pend.player === idx) return decidePower(room, idx, p, pend);
  if (room.turn !== idx || pend) return null;
  if (!room.drawn) return shouldGringo(room, idx, p) ? { type: 'gringo' } : { type: 'draw' };
  return decideDrawn(room, idx, p);
}

// Se o bot sabe onde tem uma carta igual à da mesa, devolve o lugar (para cobrir)
function snapSlot(room, idx) {
  const p = room.players[idx];
  if (!p || !p.bot || room.phase !== 'play' || !room.snapOpen || !room.discard.length) return -1;
  if (idx === room.gringoBy) return -1;
  const top = room.discard[room.discard.length - 1];
  for (const s of slots(p)) {
    const k = known(p, s);
    // Nunca cobre com um rei vermelho: vale -3, é a melhor carta do jogo.
    // Deitá-lo fora só para ficar com menos uma carta faz subir os pontos.
    if (k && k.rank === top.rank && cardValue(k) >= 0) return s;
  }
  return -1;
}

// Parâmetros do nível escolhido (o servidor usa para os tempos de reação)
const config = (room, p) => nivelDe(room, p);

module.exports = { NAMES, decide, snapSlot, config, NIVEIS };
