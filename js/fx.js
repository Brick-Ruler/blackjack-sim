/**
 * Lightweight 60fps casino visual effects:
 * - Flying 3D casino chips
 * - Custom illustrated SVG Blackjack hand signals
 * - Canvas gold sparkle burst for Natural Blackjack
 */

const SVG_HANDS = {
  hit: `
    <svg viewBox="0 0 64 64" class="hand-signal-svg" aria-hidden="true">
      <g fill="rgba(255,248,235,0.95)" stroke="#d4af37" stroke-width="2" stroke-linejoin="round">
        <path d="M28 10 C28 6, 34 6, 34 10 L34 30 L38 28 C41 27, 43 29, 43 32 L43 34 C46 33, 49 35, 49 38 L49 46 C49 53, 42 58, 33 58 C24 58, 19 52, 19 44 L19 34 C19 30, 22 28, 25 29 L28 30 Z"/>
        <circle cx="31" cy="11" r="2.2" fill="#f2d06b" stroke="none"/>
      </g>
    </svg>`,
  stand: `
    <svg viewBox="0 0 64 64" class="hand-signal-svg" aria-hidden="true">
      <g fill="rgba(255,248,235,0.95)" stroke="#d4af37" stroke-width="1.8" stroke-linejoin="round">
        <path d="M16 34 C14 31, 17 28, 20 30 L23 33 L23 15 C23 12, 27 12, 27 15 L27 29 L29 29 L29 11 C29 8, 33 8, 33 11 L33 29 L35 29 L35 13 C35 10, 39 10, 39 13 L39 30 L41 30 L41 18 C41 15, 45 15, 45 18 L45 43 C45 51, 39 56, 31 56 C23 56, 18 50, 18 42 Z"/>
      </g>
    </svg>`,
  double: `
    <svg viewBox="0 0 64 64" class="hand-signal-svg" aria-hidden="true">
      <g fill="rgba(255,248,235,0.95)" stroke="#d4af37" stroke-width="2" stroke-linejoin="round">
        <path d="M28 11 C28 7, 34 7, 34 11 L34 31 L39 31 C42 31, 44 33, 44 36 L44 46 C44 53, 38 58, 31 58 C23 58, 19 52, 19 45 L19 35 C19 32, 22 30, 25 31 L28 32 Z"/>
        <circle cx="48" cy="18" r="7" fill="#d4af37" stroke="#fff" stroke-width="1.5"/>
        <text x="48" y="21" text-anchor="middle" font-size="8" font-weight="bold" fill="#111" stroke="none">2×</text>
      </g>
    </svg>`,
  split: `
    <svg viewBox="0 0 64 64" class="hand-signal-svg" aria-hidden="true">
      <g fill="rgba(255,248,235,0.95)" stroke="#d4af37" stroke-width="1.8" stroke-linejoin="round">
        <path d="M20 13 C19 9, 24 8, 26 12 L31 29 L36 12 C38 8, 43 9, 42 13 L37 32 L42 33 C45 34, 46 37, 45 40 L44 48 C43 54, 38 58, 31 58 C24 58, 19 53, 19 46 L19 36 C19 33, 21 31, 24 31 Z"/>
      </g>
    </svg>`,
  surrender: `
    <svg viewBox="0 0 64 64" class="hand-signal-svg" aria-hidden="true">
      <g fill="none" stroke="#f2d06b" stroke-width="3" stroke-linecap="round">
        <path d="M14 40 L50 40" stroke-dasharray="4 4"/>
        <path d="M22 24 L42 24"/>
        <polyline points="36,18 43,24 36,30"/>
      </g>
    </svg>`
};

export function getHandSignalSVG(action) {
  return SVG_HANDS[action] || SVG_HANDS.hit;
}

export function flyChip(fromEl, toEl, value = 25, delay = 0) {
  if (!fromEl || !toEl) return;
  const fromRect = fromEl.getBoundingClientRect();
  const toRect = toEl.getBoundingClientRect();
  if (!fromRect.width || !toRect.width) return;

  const chip = document.createElement('div');
  const tier = value >= 500 ? '500' : value >= 100 ? '100' : value >= 25 ? '25' : '5';
  chip.className = `flying-chip chip-${tier}`;
  chip.textContent = `$${value}`;

  const startX = fromRect.left + fromRect.width / 2;
  const startY = fromRect.top + fromRect.height / 2;
  const endX = toRect.left + toRect.width / 2;
  const endY = toRect.top + toRect.height / 2;

  chip.style.left = `${startX}px`;
  chip.style.top = `${startY}px`;
  document.body.appendChild(chip);

  const dx = endX - startX;
  const dy = endY - startY;
  const midY = dy * 0.45 - 28;

  if (typeof chip.animate === 'function') {
    const anim = chip.animate(
      [
        { transform: 'translate(-50%, -50%) scale(0.95)', opacity: 0.95 },
        { transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${midY}px)) scale(1.18) rotate(180deg)`, opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0.75) rotate(360deg)`, opacity: 0.15 }
      ],
      {
        duration: 420,
        delay,
        easing: 'cubic-bezier(0.22, 0.85, 0.3, 1)',
        fill: 'forwards'
      }
    );
    anim.onfinish = () => chip.remove();
  } else {
    setTimeout(() => chip.remove(), 450 + delay);
  }
}

export function spawnGoldBurst(targetEl) {
  if (!targetEl) return;
  const rect = targetEl.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const canvas = document.createElement('canvas');
  canvas.className = 'fx-canvas';
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }

  const colors = ['#f2d06b', '#d4af37', '#fef08a', '#ffffff', '#34d399'];
  const particles = Array.from({ length: 34 }, () => {
    const angle = Math.random() * Math.PI * 2;
    const speed = 2.2 + Math.random() * 5.2;
    return {
      x: cx,
      y: cy,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2.2,
      size: 2.5 + Math.random() * 3.5,
      color: colors[Math.floor(Math.random() * colors.length)],
      alpha: 1,
      decay: 0.018 + Math.random() * 0.015
    };
  });

  function frame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let alive = false;
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.14; // subtle gravity
      p.alpha -= p.decay;
      if (p.alpha > 0) {
        alive = true;
        ctx.globalAlpha = Math.max(0, p.alpha);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (alive) {
      requestAnimationFrame(frame);
    } else {
      canvas.remove();
    }
  }

  requestAnimationFrame(frame);
}

/**
 * Build a physical stacked-chip visual inside a player's chip circle.
 */
export function buildChipStackEl(amount) {
  const wrap = document.createElement('div');
  wrap.className = 'chip-stack-visual';
  if (!amount || amount <= 0) return wrap;

  const denoms = [500, 100, 25, 5];
  const chips = [];
  let rem = Math.floor(amount);

  for (const d of denoms) {
    while (rem >= d && chips.length < 6) {
      chips.push(d);
      rem -= d;
    }
  }
  if (chips.length === 0) chips.push(5);

  chips.forEach((val, idx) => {
    const c = document.createElement('div');
    c.className = `mini-chip chip-${val}`;
    c.style.transform = `translateY(${-idx * 3}px)`;
    if (idx === chips.length - 1) {
      c.textContent = `$${val}`;
    }
    wrap.appendChild(c);
  });

  return wrap;
}

/**
 * Sweep all cards currently on the table into the left-side discard rack.
 */
export function sweepCardsToDiscard(discardRackEl) {
  if (!discardRackEl) return;
  const rackRect = discardRackEl.getBoundingClientRect();
  const targetX = rackRect.left + rackRect.width / 2;
  const targetY = rackRect.top + rackRect.height / 2;

  const cards = document.querySelectorAll('#dealer-cards .card-slot, #seats-container .card-slot');
  cards.forEach((card, idx) => {
    const rect = card.getBoundingClientRect();
    if (!rect.width) return;

    const clone = card.cloneNode(true);
    clone.style.position = 'fixed';
    clone.style.left = `${rect.left}px`;
    clone.style.top = `${rect.top}px`;
    clone.style.marginLeft = '0';
    clone.style.zIndex = '68';
    clone.style.pointerEvents = 'none';
    document.body.appendChild(clone);

    card.style.opacity = '0';

    const dx = targetX - (rect.left + rect.width / 2);
    const dy = targetY - (rect.top + rect.height / 2);

    if (typeof clone.animate === 'function') {
      const anim = clone.animate(
        [
          { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
          { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.32) rotate(-25deg)`, opacity: 0.1 }
        ],
        {
          duration: 340,
          delay: Math.min(idx * 25, 160),
          easing: 'cubic-bezier(0.32, 0, 0.67, 1)',
          fill: 'forwards'
        }
      );
      anim.onfinish = () => clone.remove();
    } else {
      setTimeout(() => clone.remove(), 360);
    }
  });
}
