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
  sound: true,
  theme: 'obsidian'     // 'obsidian' | 'emerald' | 'navy'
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

/**
 * Compute a real casino Basic Strategy recommendation for the active hand.
 * Only called on demand when the player taps the Tip button.
 */
export function getBasicStrategyTip(hand, dealerUpcard, allHands, rules, playerStack) {
  if (!hand || !dealerUpcard) return null;
  const dVal = dealerUpcard.value; // 2..11 (11 = Ace)
  const ev = evaluateHand(hand.cards, hand.isSplitHand);
  const allowDouble = canDouble(hand, rules, playerStack);
  const allowSplit = canSplit(hand, allHands, rules, playerStack);
  const allowSurrender = canSurrender(hand, allHands, rules);

  const dLabel = dealerUpcard.rank;

  // 1. Late Surrender check (16 vs 9, 10, A; 15 vs 10)
  if (allowSurrender && !ev.isSoft) {
    if (ev.total === 16 && (dVal === 9 || dVal === 10 || dVal === 11)) {
      return { action: 'Surrender', reason: `16 vs ${dLabel} is a tough spot — surrender saves half your bet.` };
    }
    if (ev.total === 15 && dVal === 10) {
      return { action: 'Surrender', reason: `15 vs ${dLabel} — late surrender is optimal.` };
    }
  }

  // 2. Pair Splitting check
  if (allowSplit) {
    const pairVal = hand.cards[0].value;
    const rank = hand.cards[0].rank;
    if (rank === 'A' || pairVal === 8) {
      return { action: 'Split', reason: `Always split ${rank === 'A' ? 'Aces' : '8s'}.` };
    }
    if (pairVal === 9 && ![7, 10, 11].includes(dVal)) {
      return { action: 'Split', reason: `Split 9s against dealer ${dLabel}.` };
    }
    if (pairVal === 7 && dVal <= 7) {
      return { action: 'Split', reason: `Split 7s against dealer ${dLabel}.` };
    }
    if (pairVal === 6 && (dVal <= 6 && (dVal !== 2 || rules.das))) {
      return { action: 'Split', reason: `Split 6s against dealer ${dLabel}.` };
    }
    if (pairVal === 4 && rules.das && (dVal === 5 || dVal === 6)) {
      return { action: 'Split', reason: `Split 4s vs ${dLabel} (DAS allowed).` };
    }
    if ((pairVal === 2 || pairVal === 3) && dVal <= 7 && (dVal >= 4 || rules.das)) {
      return { action: 'Split', reason: `Split ${pairVal}s against dealer ${dLabel}.` };
    }
  }

  // 3. Soft Totals (hand has an Ace counted as 11)
  if (ev.isSoft) {
    const t = ev.total;
    if (t >= 19) {
      if (t === 19 && dVal === 6 && rules.soft17 === 'H17' && allowDouble) {
        return { action: 'Double', reason: `Double Soft 19 vs ${dLabel} (H17).` };
      }
      return { action: 'Stand', reason: `Stand on Soft ${t}.` };
    }
    if (t === 18) {
      if (dVal >= 2 && dVal <= 6 && allowDouble) {
        return { action: 'Double', reason: `Double Soft 18 against weak dealer ${dLabel}.` };
      }
      if (dVal >= 9) {
        return { action: 'Hit', reason: `Hit Soft 18 against strong dealer ${dLabel}.` };
      }
      return { action: 'Stand', reason: `Stand on Soft 18 vs ${dLabel}.` };
    }
    if (t === 17 && dVal >= 3 && dVal <= 6 && allowDouble) {
      return { action: 'Double', reason: `Double Soft 17 vs ${dLabel}.` };
    }
    if ((t === 15 || t === 16) && dVal >= 4 && dVal <= 6 && allowDouble) {
      return { action: 'Double', reason: `Double Soft ${t} vs ${dLabel}.` };
    }
    if ((t === 13 || t === 14) && (dVal === 5 || dVal === 6) && allowDouble) {
      return { action: 'Double', reason: `Double Soft ${t} vs ${dLabel}.` };
    }
    return { action: 'Hit', reason: `Hit Soft ${t} — you cannot bust.` };
  }

  // 4. Hard Totals
  const t = ev.total;
  if (t >= 17) {
    return { action: 'Stand', reason: `Always stand on Hard ${t}.` };
  }
  if (t >= 13 && t <= 16) {
    if (dVal <= 6) {
      return { action: 'Stand', reason: `Stand on ${t} — let dealer ${dLabel} risk busting.` };
    }
    return { action: 'Hit', reason: `Hit ${t} against dealer ${dLabel}.` };
  }
  if (t === 12) {
    if (dVal >= 4 && dVal <= 6) {
      return { action: 'Stand', reason: `Stand on 12 vs dealer ${dLabel}.` };
    }
    return { action: 'Hit', reason: `Hit 12 against dealer ${dLabel}.` };
  }
  if (t === 11) {
    if (allowDouble && (dVal !== 11 || rules.soft17 === 'H17')) {
      return { action: 'Double', reason: `Double 11 vs dealer ${dLabel}.` };
    }
    return { action: 'Hit', reason: `Hit 11 vs ${dLabel}.` };
  }
  if (t === 10) {
    if (allowDouble && dVal <= 9) {
      return { action: 'Double', reason: `Double 10 vs dealer ${dLabel}.` };
    }
    return { action: 'Hit', reason: `Hit 10 vs ${dLabel}.` };
  }
  if (t === 9) {
    if (allowDouble && dVal >= 3 && dVal <= 6) {
      return { action: 'Double', reason: `Double 9 vs dealer ${dLabel}.` };
    }
    return { action: 'Hit', reason: `Hit 9 vs ${dLabel}.` };
  }

  return { action: 'Hit', reason: `Always hit ${t}.` };
}
