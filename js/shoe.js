const SUITS = [
  { symbol: '♠', name: 'spades', color: 'black' },
  { symbol: '♥', name: 'hearts', color: 'red' },
  { symbol: '♦', name: 'diamonds', color: 'red' },
  { symbol: '♣', name: 'clubs', color: 'black' }
];

const RANKS = [
  { rank: 'A', value: 11, hiLo: -1 },
  { rank: '2', value: 2, hiLo: 1 },
  { rank: '3', value: 3, hiLo: 1 },
  { rank: '4', value: 4, hiLo: 1 },
  { rank: '5', value: 5, hiLo: 1 },
  { rank: '6', value: 6, hiLo: 1 },
  { rank: '7', value: 7, hiLo: 0 },
  { rank: '8', value: 8, hiLo: 0 },
  { rank: '9', value: 9, hiLo: 0 },
  { rank: '10', value: 10, hiLo: -1 },
  { rank: 'J', value: 10, hiLo: -1 },
  { rank: 'Q', value: 10, hiLo: -1 },
  { rank: 'K', value: 10, hiLo: -1 }
];

export class Shoe {
  constructor(decks = 6, penetration = 0.75) {
    this.decks = decks;
    this.penetration = penetration;
    this.cards = [];
    this.runningCount = 0;
    this._uidCounter = 1;
    this.shuffle();
  }

  get totalCards() {
    return this.decks * 52;
  }

  get remaining() {
    return this.cards.length;
  }

  get dealtCount() {
    return this.totalCards - this.cards.length;
  }

  get discardCount() {
    return this.dealtCount;
  }

  get remainingDecks() {
    return Math.max(0.5, this.cards.length / 52);
  }

  get trueCount() {
    return this.runningCount / this.remainingDecks;
  }

  needsReshuffle() {
    return this.dealtCount >= Math.floor(this.totalCards * this.penetration) || this.cards.length < 15;
  }

  configure(decks, penetration) {
    const changed = this.decks !== decks;
    this.decks = decks;
    this.penetration = penetration;
    if (changed) {
      this.shuffle();
    }
  }

  shuffle() {
    const deckCards = [];
    for (let d = 0; d < this.decks; d++) {
      for (const suit of SUITS) {
        for (const r of RANKS) {
          deckCards.push({
            rank: r.rank,
            value: r.value,
            hiLo: r.hiLo,
            suit: suit.symbol,
            color: suit.color,
            faceDown: false
          });
        }
      }
    }
    // Fisher-Yates shuffle
    for (let i = deckCards.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deckCards[i], deckCards[j]] = [deckCards[j], deckCards[i]];
    }
    this.cards = deckCards;
    this.runningCount = 0;
  }

  draw(faceDown = false) {
    if (this.cards.length === 0) {
      this.shuffle();
    }
    const card = { ...this.cards.pop(), faceDown, uid: `c_${this._uidCounter++}` };
    if (!faceDown) {
      this.runningCount += card.hiLo;
    }
    return card;
  }

  revealCard(card) {
    if (card && card.faceDown) {
      card.faceDown = false;
      this.runningCount += card.hiLo;
    }
  }
}
