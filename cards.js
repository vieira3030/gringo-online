'use strict';
// Cartas: partilhado entre o servidor e os bots.
const SUITS = ['♥', '♦', '♠', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function cardValue(c) {
  if (c.rank === 'A') return 1;
  if (c.rank === 'K') return (c.suit === '♥' || c.suit === '♦') ? -3 : 10;
  if (c.rank === 'J' || c.rank === 'Q') return 10;
  return parseInt(c.rank, 10);
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function newDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push({ rank: r, suit: s });
  return shuffle(d);
}
const cardText = (c) => c.rank + c.suit;
// Cada carta é única (só há um baralho), por isso rank+naipe serve de identificador.
const cardKey = (c) => c.rank + c.suit;

module.exports = { SUITS, RANKS, cardValue, shuffle, newDeck, cardText, cardKey };
