export const DEFAULT_RULES = {
  decks: 6,
  penetration: 0.75,
  dealerMode: 'manual', // 'manual' | 'auto'
  soft17: 'S17',        // 'S17' | 'H17'
  bjPayout: 1.5,        // 1.5 (3:2) | 1.2 (6:5)
  doubleRule: 'any',    // 'any' | '9-11' | '10-11'
  das: true,
  surrender: true,
  insurance: true,
  showCount: false,
  dualPerspective: true,
  sound: true
};

/**
 * Evaluate visible cards in a hand.
 */
export function evaluateHand(cards, isSplitHand = false) {
  const visible = cards.filter((c) => !c.faceDown);
  if (visible.length === 0) {
    return {
      total: 0,
      isSoft: false,
      isBust: false,
      isBlackjack: false,
      isTwentyOne: false,
      display: '—'
    };
  }

  let total = 0;
  let aces = 0;

  for (const card of visible) {
    total += card.value;
    if (card.rank === 'A') aces++;
  }

  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }

  const isSoft = aces > 0;
  const isBust = total > 21;
  const isBlackjack = !isSplitHand && visible.length === 2 && total === 21;
  const isTwentyOne = total === 21;

  let display = String(total);
  if (isBlackjack) {
    display = 'BJ 21';
  } else if (isBust) {
    display = `BUST (${total})`;
  } else if (isSoft && total < 21 && visible.length >= 2) {
    display = `${total - 10} / ${total}`;
  }

  return {
    total,
    isSoft,
    isBust,
    isBlackjack,
    isTwentyOne,
    display
  };
}

export function canDouble(hand, rules, playerStack) {
  if (!hand || hand.cards.length !== 2 || hand.isDoubled || hand.isStood) return false;
  if (hand.isSplitAces) return false;
  if (hand.isSplitHand && !rules.das) return false;
  if (playerStack < hand.bet) return false;

  const { total } = evaluateHand(hand.cards, hand.isSplitHand);
  if (rules.doubleRule === '9-11') return total >= 9 && total <= 11;
  if (rules.doubleRule === '10-11') return total === 10 || total === 11;
  return true;
}

export function canSplit(hand, allHands, rules, playerStack) {
  if (!hand || hand.cards.length !== 2) return false;
  if (allHands.length >= 4) return false;
  if (playerStack < hand.bet) return false;
  const [c1, c2] = hand.cards;
  return c1.value === c2.value;
}

export function canSurrender(hand, allHands, rules) {
  if (!rules.surrender) return false;
  if (!hand || hand.cards.length !== 2) return false;
  if (allHands.length > 1) return false; // only initial hand
  return true;
}

export function shouldDealerHit(cards, rules) {
  const { total, isSoft } = evaluateHand(cards);
  if (total < 17) return true;
  if (total === 17 && isSoft && rules.soft17 === 'H17') return true;
  return false;
}
