import { Shoe } from './shoe.js';
import {
  DEFAULT_RULES,
  evaluateHand,
  canDouble,
  canSplit,
  canSurrender,
  shouldDealerHit,
  getBasicStrategyTip
} from './rules.js';
import { sound } from './sound.js';
import { getHandSignalSVG, flyChip, spawnGoldBurst, buildChipStackEl, sweepCardsToDiscard } from './fx.js';
import { RoomClient, getDefaultServerUrl, saveServerUrl } from './net.js';

const STORAGE_KEY = 'royal_felt_blackjack_v1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const formatMoney = (n) => {
  const num = Math.round(n * 100) / 100;
  return Number.isInteger(num) ? `$${num.toLocaleString()}` : `$${num.toFixed(2)}`;
};

function createPlayer(id, name, stack = 1000) {
  return {
    id,
    name,
    stack,
    initialBuyIn: stack,
    totalRebuys: 0,
    currentBet: 0,
    lastBet: 25,
    sittingOut: false,
    insuranceBet: 0,
    hands: []
  };
}

class BlackjackApp {
  constructor() {
    this.rules = { ...DEFAULT_RULES };
    this.lobbyPlayers = [
      { id: 1, name: 'Player 1', stack: 1000 },
      { id: 2, name: 'Player 2', stack: 1000 }
    ];
    this.players = [
      createPlayer(1, 'Player 1', 1000),
      createPlayer(2, 'Player 2', 1000)
    ];
    this.nextPlayerId = 3;
    this.shoe = new Shoe(this.rules.decks, this.rules.penetration);

    this.sessionActive = false;
    this.roundsPlayed = 0;
    this.lobbyMode = 'local'; // 'local' | 'host' | 'join'
    this.isOnline = false;
    this.remoteShoe = null;
    this.net = new RoomClient({
      onJoined: (msg) => {
        this.isOnline = true;
        this.sessionActive = true;
        this.dom.roomCodeText.textContent = `ROOM #${msg.roomCode}`;
        this._showScreen('table');
        this._syncRulesUI();
        this.render();
      },
      onState: (state) => this._applyRemoteState(state),
      onError: (message) => {
        this.dom.lobbyNetError.textContent = message;
        this.dom.lobbyNetError.classList.remove('hidden');
      },
      onClose: () => {
        if (this.isOnline && this.sessionActive) {
          this.isOnline = false;
        }
      }
    });
    this.phase = 'betting'; // betting | dealing | insurance | player_turn | dealer_turn | settlement
    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.activeBetSeatIdx = 0;
    this.activeTurn = { playerIdx: 0, handIdx: 0 };
    this.insuranceIdx = 0;
    this.editingStackPlayerId = null;
    this.isBusy = false;
    this.seenCardUids = new Set();

    this._loadState();
    this._cacheDom();
    this._bindEvents();
    const urlRoom = new URLSearchParams(location.search).get('room');
    if (urlRoom) {
      this.lobbyMode = 'join';
      this.dom.joinRoomCode.value = urlRoom;
    }
    this._syncLobbyUI();
    this._syncRulesUI();
    this._showScreen('lobby');
  }

  _loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.rules) {
        this.rules = { ...DEFAULT_RULES, ...saved.rules };
        this.shoe.configure(this.rules.decks, this.rules.penetration);
      }
      if (saved.sessionActive && Array.isArray(saved.players) && saved.players.length > 0) {
        this.sessionActive = true;
        this.roundsPlayed = saved.roundsPlayed || 0;
        this.players = saved.players.map((p, idx) => ({
          ...createPlayer(p.id || idx + 1, p.name || `Player ${idx + 1}`, p.stack ?? 1000),
          initialBuyIn: p.initialBuyIn ?? p.stack ?? 1000,
          totalRebuys: p.totalRebuys ?? 0,
          lastBet: p.lastBet ?? 25,
          sittingOut: Boolean(p.sittingOut)
        }));
        this.nextPlayerId = Math.max(...this.players.map((p) => p.id)) + 1;
      }
    } catch {
      // ignore corrupted storage
    }
  }

  _saveState() {
    try {
      const data = {
        sessionActive: this.sessionActive,
        roundsPlayed: this.roundsPlayed,
        rules: this.rules,
        players: this.players.map((p) => ({
          id: p.id,
          name: p.name,
          stack: p.stack,
          initialBuyIn: p.initialBuyIn,
          totalRebuys: p.totalRebuys,
          lastBet: p.lastBet,
          sittingOut: p.sittingOut
        }))
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // ignore quota errors
    }
  }

  _cacheDom() {
    this.dom = {
      body: document.body,
      lobbyScreen: document.getElementById('lobby-screen'),
      lobbyServerWrap: document.getElementById('lobby-server-wrap'),
      lobbyServerUrl: document.getElementById('lobby-server-url'),
      lobbyNetError: document.getElementById('lobby-net-error'),
      lobbyJoinPanel: document.getElementById('lobby-join-panel'),
      joinRoomCode: document.getElementById('join-room-code'),
      joinPlayerName: document.getElementById('join-player-name'),
      btnJoinRoom: document.getElementById('btn-join-room'),
      lobbySetupPanels: document.getElementById('lobby-setup-panels'),
      lobbyResumeWrap: document.getElementById('lobby-resume-wrap'),
      btnResumeTable: document.getElementById('btn-resume-table'),
      lobbyPlayersList: document.getElementById('lobby-players-list'),
      btnLobbyAddPlayer: document.getElementById('btn-lobby-add-player'),
      lobbyTheme: document.getElementById('lobby-theme'),
      lobbyDecks: document.getElementById('lobby-decks'),
      lobbyDealerMode: document.getElementById('lobby-dealer-mode'),
      lobbyS17: document.getElementById('lobby-s17'),
      lobbyBjPayout: document.getElementById('lobby-bj-payout'),
      lobbyPenetration: document.getElementById('lobby-penetration'),
      lobbyDouble: document.getElementById('lobby-double'),
      lobbyDas: document.getElementById('lobby-das'),
      lobbySurrender: document.getElementById('lobby-surrender'),
      lobbyInsurance: document.getElementById('lobby-insurance'),
      btnStartTable: document.getElementById('btn-start-table'),

      summaryScreen: document.getElementById('summary-screen'),
      summaryRoundsText: document.getElementById('summary-rounds-text'),
      summaryDealerPnl: document.getElementById('summary-dealer-pnl'),
      summaryPlayersList: document.getElementById('summary-players-list'),
      btnNewTable: document.getElementById('btn-new-table'),

      tableApp: document.getElementById('app'),
      feltBjPayout: document.getElementById('felt-bj-payout'),
      feltDealerRule: document.getElementById('felt-dealer-rule'),
      feltExtraRules: document.getElementById('felt-extra-rules'),
      feltInsuranceBand: document.getElementById('felt-insurance-band'),
      dealerModeBadge: document.getElementById('dealer-mode-badge'),
      discardRack: document.getElementById('discard-rack'),
      discardFill: document.getElementById('discard-fill'),
      discardCount: document.getElementById('discard-count'),
      shoeWidget: document.getElementById('shoe-widget'),
      shoeMouth: document.getElementById('shoe-mouth'),
      shoeFill: document.getElementById('shoe-fill'),
      shoeWedge: document.getElementById('shoe-wedge'),
      shoeCutCard: document.getElementById('shoe-cut-card'),
      shoeCardsLeft: document.getElementById('shoe-cards-left'),
      shoeDecksLabel: document.getElementById('shoe-decks-label'),
      shuffleOverlay: document.getElementById('shuffle-overlay'),
      shuffleDecksText: document.getElementById('shuffle-decks-text'),
      dealerScore: document.getElementById('dealer-score'),
      dealerCards: document.getElementById('dealer-cards'),
      dealerStatus: document.getElementById('dealer-status'),
      dealerHint: document.getElementById('dealer-turn-hint'),

      btnDealerDeal: document.getElementById('btn-dealer-deal'),
      btnDealerReveal: document.getElementById('btn-dealer-reveal'),
      btnDealerHit: document.getElementById('btn-dealer-hit'),
      btnDealerStand: document.getElementById('btn-dealer-stand'),
      btnDealerNext: document.getElementById('btn-dealer-next'),

      btnPerspective: document.getElementById('btn-toggle-perspective'),
      perspectiveLabel: document.getElementById('perspective-label'),
      btnDealerMode: document.getElementById('btn-toggle-dealer-mode'),
      btnPlayersModal: document.getElementById('btn-players-modal'),
      playersCountLabel: document.getElementById('players-count-label'),
      phasePill: document.getElementById('phase-pill'),
      btnRoomBadge: document.getElementById('btn-room-badge'),
      roomCodeText: document.getElementById('room-code-text'),
      countHud: document.getElementById('count-hud'),
      rcVal: document.getElementById('rc-val'),
      tcVal: document.getElementById('tc-val'),
      btnRulesModal: document.getElementById('btn-rules-modal'),

      seatsContainer: document.getElementById('seats-container'),

      dockBetting: document.getElementById('dock-betting'),
      dockInsurance: document.getElementById('dock-insurance'),
      dockPlay: document.getElementById('dock-play'),
      dockSettle: document.getElementById('dock-settle'),

      bettingPlayerName: document.getElementById('betting-player-name'),
      chipRack: document.getElementById('chip-rack'),
      btnBetClear: document.getElementById('btn-bet-clear'),
      btnBetRebet: document.getElementById('btn-bet-rebet'),
      btnBetDouble: document.getElementById('btn-bet-double'),
      btnBetAllin: document.getElementById('btn-bet-allin'),
      btnBetDone: document.getElementById('btn-bet-done'),

      insPlayerName: document.getElementById('ins-player-name'),
      insCost: document.getElementById('ins-cost'),
      btnInsNo: document.getElementById('btn-ins-no'),
      btnInsYes: document.getElementById('btn-ins-yes'),

      turnPlayerName: document.getElementById('turn-player-name'),
      turnHandInfo: document.getElementById('turn-hand-info'),
      btnTip: document.getElementById('btn-tip'),
      tipToast: document.getElementById('tip-toast'),
      tipText: document.getElementById('tip-text'),
      btnCloseTip: document.getElementById('btn-close-tip'),
      btnHit: document.getElementById('btn-hit'),
      btnStand: document.getElementById('btn-stand'),
      btnDouble: document.getElementById('btn-double'),
      btnSplit: document.getElementById('btn-split'),
      btnSurrender: document.getElementById('btn-surrender'),

      btnNextRound: document.getElementById('btn-next-round'),
      btnRebetDeal: document.getElementById('btn-rebet-deal'),

      modalPlayers: document.getElementById('modal-players'),
      playersList: document.getElementById('players-list'),
      btnAddPlayer: document.getElementById('btn-add-player'),

      rulesModalTitle: document.getElementById('rules-modal-title'),
      modalRules: document.getElementById('modal-rules'),
      ruleTheme: document.getElementById('rule-theme'),
      ruleDecks: document.getElementById('rule-decks'),
      rulePenetration: document.getElementById('rule-penetration'),
      ruleDealerMode: document.getElementById('rule-dealer-mode'),
      ruleS17: document.getElementById('rule-s17'),
      ruleBjPayout: document.getElementById('rule-bj-payout'),
      ruleDouble: document.getElementById('rule-double'),
      ruleDas: document.getElementById('rule-das'),
      ruleSurrender: document.getElementById('rule-surrender'),
      ruleInsurance: document.getElementById('rule-insurance'),
      ruleCounting: document.getElementById('rule-counting'),
      ruleSound: document.getElementById('rule-sound'),
      btnReshuffle: document.getElementById('btn-reshuffle'),
      btnEndTable: document.getElementById('btn-end-table'),

      modalStack: document.getElementById('modal-stack'),
      stackPlayerLabel: document.getElementById('stack-player-label'),
      stackInput: document.getElementById('stack-input'),
      btnSaveStack: document.getElementById('btn-save-stack')
    };
  }

  _bindEvents() {
    // Perspective toggle
    this.dom.btnPerspective.addEventListener('click', () => {
      this.rules.dualPerspective = !this.rules.dualPerspective;
      this._saveState();
      this.render();
    });

    // Quick Manual / Auto Dealer toggle (locked while active game is running)
    this.dom.btnDealerMode.addEventListener('click', () => {
      if (this.sessionActive) return;
      this.rules.dealerMode = this.rules.dealerMode === 'manual' ? 'auto' : 'manual';
      this._syncRulesUI();
      this._saveState();
      this.render();
    });

    // Lobby Mode Tabs
    document.querySelectorAll('.mode-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        this.lobbyMode = tab.dataset.mode;
        this.dom.lobbyNetError.classList.add('hidden');
        this._syncLobbyUI();
      });
    });

    this.dom.btnJoinRoom.addEventListener('click', () => this._joinOnlineRoom());

    this.dom.btnRoomBadge.addEventListener('click', () => {
      if (!this.net.roomCode) return;
      const inviteUrl = `${location.origin}${location.pathname}?room=${this.net.roomCode}`;
      navigator.clipboard?.writeText(inviteUrl).catch(() => {});
      this.dom.roomCodeText.textContent = `COPIED #${this.net.roomCode}`;
      setTimeout(() => {
        this.dom.roomCodeText.textContent = `ROOM #${this.net.roomCode}`;
      }, 1400);
    });

    // Lobby Events
    this.dom.btnLobbyAddPlayer.addEventListener('click', () => {
      if (this.lobbyPlayers.length >= 5) return;
      const num = this.lobbyPlayers.length + 1;
      const nextId = Math.max(0, ...this.lobbyPlayers.map((p) => p.id)) + 1;
      this.lobbyPlayers.push({ id: nextId, name: `Player ${num}`, stack: 1000 });
      this._renderLobbyPlayers();
    });

    this.dom.btnResumeTable.addEventListener('click', () => {
      this._showScreen('table');
      this._syncRulesUI();
      this.render();
    });

    this.dom.btnStartTable.addEventListener('click', () => this._startNewTableFromLobby());

    this.dom.btnNewTable.addEventListener('click', () => {
      this._syncLobbyUI();
      this._showScreen('lobby');
    });

    // Optional Basic Strategy Tip button
    this.dom.btnTip.addEventListener('click', () => {
      if (this.phase !== 'player_turn') return;
      const { p, h } = this._getCurrentTurn();
      const tip = getBasicStrategyTip(h, this.dealerCards[0], p ? p.hands : [], this.rules, p ? p.stack : 0);
      if (tip) {
        this.dom.tipText.innerHTML = `<strong>${tip.action}:</strong> ${tip.reason}`;
        this.dom.tipToast.classList.remove('hidden');
      }
    });

    this.dom.btnCloseTip.addEventListener('click', () => {
      this.dom.tipToast.classList.add('hidden');
    });

    // Modal open/close
    this.dom.btnPlayersModal.addEventListener('click', () => {
      this._renderPlayersModal();
      this.dom.modalPlayers.classList.remove('hidden');
    });

    this.dom.btnRulesModal.addEventListener('click', () => {
      this._syncRulesUI();
      this.dom.modalRules.classList.remove('hidden');
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).classList.add('hidden');
      });
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // Add player
    this.dom.btnAddPlayer.addEventListener('click', () => {
      if (this.players.length >= 5) return;
      const num = this.players.length + 1;
      this.players.push(createPlayer(this.nextPlayerId++, `Player ${num}`, 1000));
      this._saveState();
      this._renderPlayersModal();
      this.render();
    });

    // Chip rack betting
    this.dom.chipRack.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        if (this.phase !== 'betting' || this.isBusy) return;
        const val = Number(chip.dataset.value);
        this._placeBetChip(val, chip);
      });
    });

    this.dom.btnBetClear.addEventListener('click', () => {
      const p = this.players[this.activeBetSeatIdx];
      if (!p || this.phase !== 'betting') return;
      if (this.isOnline) {
        this.net.send({ type: 'bet', seatId: p.id, op: 'clear' });
        return;
      }
      p.stack += p.currentBet;
      p.currentBet = 0;
      this._saveState();
      this.render();
    });

    this.dom.btnBetRebet.addEventListener('click', () => {
      const p = this.players[this.activeBetSeatIdx];
      if (!p || this.phase !== 'betting') return;
      if (this.isOnline) {
        this.net.send({ type: 'bet', seatId: p.id, op: 'rebet' });
        sound.playChip();
        return;
      }
      const target = Math.min(p.lastBet || 25, p.stack + p.currentBet);
      p.stack += p.currentBet;
      p.currentBet = target;
      p.stack -= target;
      sound.playChip();
      this._saveState();
      this.render();
    });

    this.dom.btnBetDouble.addEventListener('click', () => {
      const p = this.players[this.activeBetSeatIdx];
      if (!p || this.phase !== 'betting' || p.currentBet === 0) return;
      if (this.isOnline) {
        this.net.send({ type: 'bet', seatId: p.id, op: 'double' });
        sound.playChip();
        return;
      }
      const add = Math.min(p.currentBet, p.stack);
      if (add > 0) {
        p.currentBet += add;
        p.stack -= add;
        sound.playChip();
        this._saveState();
        this.render();
      }
    });

    this.dom.btnBetAllin.addEventListener('click', () => {
      const p = this.players[this.activeBetSeatIdx];
      if (!p || this.phase !== 'betting') return;
      if (this.isOnline) {
        this.net.send({ type: 'bet', seatId: p.id, op: 'max' });
        sound.playChip();
        return;
      }
      if (p.stack > 0) {
        p.currentBet += p.stack;
        p.stack = 0;
        sound.playChip();
        this._saveState();
        this.render();
      }
    });

    this.dom.btnBetDone.addEventListener('click', () => this.startDeal());
    this.dom.btnDealerDeal.addEventListener('click', () => this.startDeal());

    // Insurance
    this.dom.btnInsNo.addEventListener('click', () => this._handleInsurance(false));
    this.dom.btnInsYes.addEventListener('click', () => this._handleInsurance(true));

    // Player play actions
    this.dom.btnHit.addEventListener('click', () => this.playerHit());
    this.dom.btnStand.addEventListener('click', () => this.playerStand());
    this.dom.btnDouble.addEventListener('click', () => this.playerDouble());
    this.dom.btnSplit.addEventListener('click', () => this.playerSplit());
    this.dom.btnSurrender.addEventListener('click', () => this.playerSurrender());

    // Dealer manual controls
    this.dom.btnDealerReveal.addEventListener('click', () => this.dealerRevealHole());
    this.dom.btnDealerHit.addEventListener('click', () => this.dealerHit());
    this.dom.btnDealerStand.addEventListener('click', () => this.dealerStand());
    this.dom.btnDealerNext.addEventListener('click', () => this.resetForNextRound(false));

    // Settlement dock
    this.dom.btnNextRound.addEventListener('click', () => this.resetForNextRound(false));
    this.dom.btnRebetDeal.addEventListener('click', () => this.resetForNextRound(true));

    // Rebuy modal quick buttons
    this.dom.modalStack.querySelectorAll('.quick-set').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.dom.stackInput.value = Number(btn.dataset.set);
      });
    });

    this.dom.btnSaveStack.addEventListener('click', () => {
      const p = this.players.find((x) => x.id === this.editingStackPlayerId);
      if (p && p.stack === 0) {
        const val = Math.max(50, Math.floor(Number(this.dom.stackInput.value) || 0));
        p.stack += val;
        p.totalRebuys += val;
        this._saveState();
        this.render();
      }
      this.dom.modalStack.classList.add('hidden');
    });

    // Rules bindings
    const bindRule = (el, key, parser = (v) => v) => {
      el.addEventListener('change', () => {
        const val = el.type === 'checkbox' ? el.checked : parser(el.value);
        this.rules[key] = val;
        if (key === 'decks' || key === 'penetration') {
          this.shoe.configure(this.rules.decks, this.rules.penetration);
        }
        this._saveState();
        this.render();
      });
    };

    bindRule(this.dom.ruleTheme, 'theme');
    bindRule(this.dom.ruleDecks, 'decks', Number);
    bindRule(this.dom.rulePenetration, 'penetration', Number);
    bindRule(this.dom.ruleDealerMode, 'dealerMode');
    bindRule(this.dom.ruleS17, 'soft17');
    bindRule(this.dom.ruleBjPayout, 'bjPayout', Number);
    bindRule(this.dom.ruleDouble, 'doubleRule');
    bindRule(this.dom.ruleDas, 'das');
    bindRule(this.dom.ruleSurrender, 'surrender');
    bindRule(this.dom.ruleInsurance, 'insurance');
    bindRule(this.dom.ruleCounting, 'showCount');
    this.dom.ruleSound.addEventListener('change', () => {
      this.rules.sound = this.dom.ruleSound.checked;
      sound.enabled = this.rules.sound;
      this._saveState();
    });

    this.dom.btnReshuffle.addEventListener('click', async () => {
      this.dom.modalRules.classList.add('hidden');
      await this._runShuffleAnimation();
    });

    this.dom.btnEndTable.addEventListener('click', () => {
      if (this.phase !== 'betting' && this.phase !== 'settlement') return;
      this.dom.modalRules.classList.add('hidden');
      this.endTable();
    });
  }

  _showScreen(screen) {
    this.dom.lobbyScreen.classList.toggle('hidden', screen !== 'lobby');
    this.dom.tableApp.classList.toggle('hidden', screen !== 'table');
    this.dom.summaryScreen.classList.toggle('hidden', screen !== 'summary');
  }

  _syncLobbyUI() {
    document.querySelectorAll('.mode-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.mode === this.lobbyMode);
    });
    const isOnlineTab = this.lobbyMode !== 'local';
    this.dom.lobbyServerWrap.classList.toggle('hidden', !isOnlineTab);
    this.dom.lobbyJoinPanel.classList.toggle('hidden', this.lobbyMode !== 'join');
    this.dom.lobbySetupPanels.classList.toggle('hidden', this.lobbyMode === 'join');
    if (!this.dom.lobbyServerUrl.value) {
      this.dom.lobbyServerUrl.value = getDefaultServerUrl();
    }
    this.dom.btnStartTable.textContent =
      this.lobbyMode === 'host' ? 'Create Online Room & Deal' : 'Open Table & Start Game';

    this.dom.lobbyResumeWrap.classList.toggle('hidden', !this.sessionActive || this.lobbyMode !== 'local');
    this.dom.lobbyTheme.value = this.rules.theme || 'obsidian';
    this.dom.lobbyDecks.value = String(this.rules.decks);
    this.dom.lobbyDealerMode.value = this.rules.dealerMode;
    this.dom.lobbyS17.value = this.rules.soft17;
    this.dom.lobbyBjPayout.value = String(this.rules.bjPayout);
    this.dom.lobbyPenetration.value = String(this.rules.penetration);
    this.dom.lobbyDouble.value = this.rules.doubleRule;
    this.dom.lobbyDas.checked = this.rules.das;
    this.dom.lobbySurrender.checked = this.rules.surrender;
    this.dom.lobbyInsurance.checked = this.rules.insurance;
    this.dom.body.classList.remove('theme-obsidian', 'theme-emerald', 'theme-navy');
    this.dom.body.classList.add(`theme-${this.rules.theme || 'obsidian'}`);
    this._renderLobbyPlayers();
  }

  _renderLobbyPlayers() {
    this.dom.lobbyPlayersList.innerHTML = '';
    this.lobbyPlayers.forEach((lp) => {
      const row = document.createElement('div');
      row.className = 'lobby-player-row';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.value = lp.name;
      nameInput.maxLength = 16;
      nameInput.placeholder = 'Player Name';
      nameInput.addEventListener('change', () => {
        lp.name = nameInput.value.trim() || 'Player';
      });

      const stackInput = document.createElement('input');
      stackInput.type = 'number';
      stackInput.value = lp.stack;
      stackInput.min = 50;
      stackInput.step = 50;
      stackInput.addEventListener('change', () => {
        lp.stack = Math.max(50, Math.floor(Number(stackInput.value) || 1000));
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-ghost btn-sm';
      delBtn.textContent = '✕';
      delBtn.disabled = this.lobbyPlayers.length <= 1;
      delBtn.addEventListener('click', () => {
        if (this.lobbyPlayers.length <= 1) return;
        this.lobbyPlayers = this.lobbyPlayers.filter((x) => x.id !== lp.id);
        this._renderLobbyPlayers();
      });

      row.append(nameInput, stackInput, delBtn);
      this.dom.lobbyPlayersList.appendChild(row);
    });
    this.dom.btnLobbyAddPlayer.disabled = this.lobbyPlayers.length >= 5;
  }

  async _startNewTableFromLobby() {
    this.rules = {
      ...this.rules,
      theme: this.dom.lobbyTheme.value,
      decks: Number(this.dom.lobbyDecks.value),
      dealerMode: this.dom.lobbyDealerMode.value,
      soft17: this.dom.lobbyS17.value,
      bjPayout: Number(this.dom.lobbyBjPayout.value),
      penetration: Number(this.dom.lobbyPenetration.value),
      doubleRule: this.dom.lobbyDouble.value,
      das: this.dom.lobbyDas.checked,
      surrender: this.dom.lobbySurrender.checked,
      insurance: this.dom.lobbyInsurance.checked
    };

    if (this.lobbyMode === 'host') {
      const serverUrl = (this.dom.lobbyServerUrl.value || '').trim();
      if (!serverUrl) {
        this.dom.lobbyNetError.textContent = 'Enter a WebSocket server URL (e.g. ws://localhost:8766)';
        this.dom.lobbyNetError.classList.remove('hidden');
        return;
      }
      saveServerUrl(serverUrl);
      this.dom.lobbyNetError.classList.add('hidden');
      try {
        await this.net.connect(serverUrl);
        this.net.send({
          type: 'create_room',
          rules: this.rules,
          players: this.lobbyPlayers
        });
      } catch (err) {
        this.dom.lobbyNetError.textContent = err.message || 'Failed to connect to server';
        this.dom.lobbyNetError.classList.remove('hidden');
      }
      return;
    }

    this.isOnline = false;
    this.players = this.lobbyPlayers.map((lp, idx) =>
      createPlayer(idx + 1, lp.name.trim() || `Player ${idx + 1}`, Math.max(50, Math.floor(lp.stack || 1000)))
    );
    this.nextPlayerId = this.players.length + 1;
    this.shoe = new Shoe(this.rules.decks, this.rules.penetration);
    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.phase = 'betting';
    this.activeBetSeatIdx = 0;
    this.roundsPlayed = 0;
    this.sessionActive = true;
    this.seenCardUids.clear();

    this._syncRulesUI();
    this._saveState();
    this._showScreen('table');
    this.render();
  }

  async _joinOnlineRoom() {
    const serverUrl = (this.dom.lobbyServerUrl.value || '').trim();
    const roomCode = (this.dom.joinRoomCode.value || '').trim();
    const name = (this.dom.joinPlayerName.value || '').trim();
    if (!serverUrl || !roomCode) {
      this.dom.lobbyNetError.textContent = 'Enter both the Room Server URL and 4-digit Room Code.';
      this.dom.lobbyNetError.classList.remove('hidden');
      return;
    }
    saveServerUrl(serverUrl);
    this.dom.lobbyNetError.classList.add('hidden');
    try {
      await this.net.connect(serverUrl);
      this.net.send({ type: 'join_room', roomCode, name });
    } catch (err) {
      this.dom.lobbyNetError.textContent = err.message || 'Failed to join room';
      this.dom.lobbyNetError.classList.remove('hidden');
    }
  }

  _applyRemoteState(state) {
    this.rules = { ...this.rules, ...state.rules };
    this.players = state.players;
    this.phase = state.phase;
    this.dealerCards = state.dealerCards;
    this.dealerHoleRevealed = state.dealerHoleRevealed;
    this.activeTurn = state.activeTurn;
    this.insuranceIdx = state.insuranceIdx;
    this.roundsPlayed = state.roundsPlayed;
    this.remoteShoe = state.shoe;

    if (this.net.role === 'player' && this.net.seatId) {
      const idx = this.players.findIndex((p) => p.id === this.net.seatId);
      if (idx >= 0) this.activeBetSeatIdx = idx;
    }

    if (!state.sessionActive) {
      this.endTable(true);
      return;
    }

    this._syncRulesUI();
    this.render();
  }

  endTable(fromRemote = false) {
    if (this.isOnline && !fromRemote) {
      if (this.net.role === 'dealer') {
        this.net.send({ type: 'end_table' });
      }
      return;
    }
    // Return any un-dealt table bets back to player stacks before final tally
    for (const p of this.players) {
      if (p.currentBet > 0) {
        p.stack += p.currentBet;
        p.currentBet = 0;
      }
    }

    let totalPlayerNet = 0;
    this.dom.summaryPlayersList.innerHTML = '';

    const ledger = this.players.map((p) => {
      const invested = (p.initialBuyIn || 0) + (p.totalRebuys || 0);
      const net = p.stack - invested;
      totalPlayerNet += net;
      return { name: p.name, invested, finalStack: p.stack, net };
    }).sort((a, b) => b.net - a.net);

    ledger.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'summary-player-row';

      const info = document.createElement('div');
      info.className = 'summary-p-info';
      const nameEl = document.createElement('span');
      nameEl.className = 'summary-p-name';
      nameEl.textContent = item.name;
      const metaEl = document.createElement('span');
      metaEl.className = 'summary-p-meta';
      metaEl.textContent = `Buy-in ${formatMoney(item.invested)} → Final ${formatMoney(item.finalStack)}`;
      info.append(nameEl, metaEl);

      const pnlEl = document.createElement('span');
      pnlEl.className = `summary-p-pnl ${item.net > 0 ? 'pnl-pos' : item.net < 0 ? 'pnl-neg' : 'pnl-even'}`;
      pnlEl.textContent = item.net > 0 ? `+${formatMoney(item.net)}` : item.net < 0 ? `-${formatMoney(Math.abs(item.net))}` : '$0';

      row.append(info, pnlEl);
      this.dom.summaryPlayersList.appendChild(row);
    });

    const dealerNet = -totalPlayerNet;
    this.dom.summaryRoundsText.textContent = `${this.roundsPlayed} Round${this.roundsPlayed === 1 ? '' : 's'} Played`;
    this.dom.summaryDealerPnl.className = `pnl-val ${dealerNet > 0 ? 'pnl-pos' : dealerNet < 0 ? 'pnl-neg' : 'pnl-even'}`;
    this.dom.summaryDealerPnl.textContent = dealerNet > 0 ? `+${formatMoney(dealerNet)}` : dealerNet < 0 ? `-${formatMoney(Math.abs(dealerNet))}` : '$0';

    this.sessionActive = false;
    this.isOnline = false;
    this.remoteShoe = null;
    this.net.disconnect();
    localStorage.removeItem(STORAGE_KEY);
    this._showScreen('summary');
  }

  _syncRulesUI() {
    this.dom.ruleTheme.value = this.rules.theme || 'obsidian';
    this.dom.ruleDecks.value = String(this.rules.decks);
    this.dom.rulePenetration.value = String(this.rules.penetration);
    this.dom.ruleDealerMode.value = this.rules.dealerMode;
    this.dom.ruleS17.value = this.rules.soft17;
    this.dom.ruleBjPayout.value = String(this.rules.bjPayout);
    this.dom.ruleDouble.value = this.rules.doubleRule;
    this.dom.ruleDas.checked = this.rules.das;
    this.dom.ruleSurrender.checked = this.rules.surrender;
    this.dom.ruleInsurance.checked = this.rules.insurance;
    this.dom.ruleCounting.checked = this.rules.showCount;
    this.dom.ruleSound.checked = this.rules.sound;
    sound.enabled = this.rules.sound;

    // Lock house rules while a game session is active
    const locked = this.sessionActive;
    this.dom.rulesModalTitle.textContent = locked ? 'House Rules (Locked)' : 'Casino Rules & Shoe';
    [
      this.dom.ruleTheme,
      this.dom.ruleDecks,
      this.dom.rulePenetration,
      this.dom.ruleDealerMode,
      this.dom.ruleS17,
      this.dom.ruleBjPayout,
      this.dom.ruleDouble,
      this.dom.ruleDas,
      this.dom.ruleSurrender,
      this.dom.ruleInsurance
    ].forEach((el) => {
      el.disabled = locked;
    });
    if (this.dom.btnEndTable) {
      this.dom.btnEndTable.disabled = this.phase !== 'betting' && this.phase !== 'settlement';
    }
  }

  _placeBetChip(amount, sourceEl = null) {
    const p = this.players[this.activeBetSeatIdx];
    if (!p || p.sittingOut) return;
    if (p.stack < amount) return;
    if (this.isOnline) {
      this.net.send({ type: 'bet', seatId: p.id, op: 'add', amount });
      sound.playChip();
      if (sourceEl) {
        const seat = this.dom.seatsContainer.querySelector(`[data-player-id="${p.id}"]`);
        const target = seat ? seat.querySelector('.bet-pill') : null;
        if (target) flyChip(sourceEl, target, amount);
      }
      return;
    }
    p.stack -= amount;
    p.currentBet += amount;
    sound.playChip();
    this._saveState();
    this.render();
    if (sourceEl) {
      const seat = this.dom.seatsContainer.querySelector(`[data-player-id="${p.id}"]`);
      const target = seat ? seat.querySelector('.bet-pill') : null;
      if (target) flyChip(sourceEl, target, amount);
    }
  }

  _bettingPlayers() {
    return this.players.filter((p) => !p.sittingOut && p.currentBet > 0);
  }

  async _runShuffleAnimation() {
    this.isBusy = true;
    this.dom.shuffleDecksText.textContent = String(this.rules.decks);
    this.dom.shuffleOverlay.classList.remove('hidden');
    sound.playFlip();
    await sleep(320);
    sound.playFlip();
    await sleep(320);
    sound.playFlip();
    await sleep(450);
    this.shoe.shuffle();
    this.dom.shuffleOverlay.classList.add('hidden');
    this.isBusy = false;
    this.render();
  }

  async startDeal() {
    if (this.isBusy || this.phase !== 'betting') return;
    const activePlayers = this._bettingPlayers();
    if (activePlayers.length === 0) return;

    if (this.isOnline) {
      this.net.send({ type: 'start_deal' });
      return;
    }

    if (this.shoe.needsReshuffle()) {
      await this._runShuffleAnimation();
    }

    this.isBusy = true;
    this.phase = 'dealing';
    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.seenCardUids.clear();
    this.dom.dealerStatus.classList.add('hidden');

    for (const p of this.players) {
      p.insuranceBet = 0;
      if (!p.sittingOut && p.currentBet > 0) {
        p.lastBet = p.currentBet;
        p.hands = [{
          cards: [],
          bet: p.currentBet,
          isSplitHand: false,
          isSplitAces: false,
          isDoubled: false,
          isStood: false,
          isSurrendered: false,
          outcome: null,
          payoutLabel: ''
        }];
        p.currentBet = 0;
      } else {
        p.hands = [];
      }
    }
    this.render();

    // Deal 1st card to each player, then dealer's 1st card FACE DOWN
    for (const p of activePlayers) {
      p.hands[0].cards.push(this.shoe.draw(false));
      sound.playCard();
      this.render();
      await sleep(220);
    }
    this.dealerCards.push(this.shoe.draw(true));
    sound.playCard();
    this.render();
    await sleep(220);

    // Deal 2nd card to each player, then dealer's 2nd card (hole card) FACE DOWN
    for (const p of activePlayers) {
      p.hands[0].cards.push(this.shoe.draw(false));
      sound.playCard();
      this.render();
      await sleep(220);
    }
    this.dealerCards.push(this.shoe.draw(true));
    sound.playCard();
    this.render();
    await sleep(260);

    // Real-casino dealer move: scoop/flip the 1st card face up over the 2nd card
    this.shoe.revealCard(this.dealerCards[0]);
    sound.playFlip();
    this.render();
    const firstDealerCard = this.dom.dealerCards.querySelector('.card-slot:first-child');
    if (firstDealerCard) firstDealerCard.classList.add('scoop-flip');
    await sleep(560);

    this.isBusy = false;

    // Offer insurance if dealer upcard is Ace
    if (this.rules.insurance && this.dealerCards[0].rank === 'A') {
      const eligible = activePlayers.some((p) => p.stack >= Math.floor(p.hands[0].bet / 2));
      if (eligible) {
        this.phase = 'insurance';
        this.insuranceIdx = this.players.findIndex((p) => p.hands.length > 0 && p.stack >= Math.floor(p.hands[0].bet / 2));
        this.render();
        return;
      }
    }

    await this._afterInsurance();
  }

  async _handleInsurance(buy) {
    if (this.phase !== 'insurance' || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'insurance', buy });
      return;
    }
    const p = this.players[this.insuranceIdx];
    if (p && buy) {
      const cost = Math.floor(p.hands[0].bet / 2);
      if (p.stack >= cost) {
        p.stack -= cost;
        p.insuranceBet = cost;
        sound.playChip();
      }
    }

    // Find next eligible player
    let next = this.insuranceIdx + 1;
    while (next < this.players.length) {
      const cand = this.players[next];
      if (cand.hands.length > 0 && cand.stack >= Math.floor(cand.hands[0].bet / 2)) {
        break;
      }
      next++;
    }

    if (next < this.players.length) {
      this.insuranceIdx = next;
      this.render();
    } else {
      await this._afterInsurance();
    }
  }

  async _afterInsurance() {
    // Classic US/Vegas Blackjack rule: dealer peeks for 21 when showing Ace or 10/J/Q/K
    const upVal = this.dealerCards[0].value;
    const holeVal = this.dealerCards[1].value;
    const shouldPeek = upVal === 11 || upVal === 10;
    const dealerHasBJ = upVal + holeVal === 21;

    if (shouldPeek) {
      this.isBusy = true;
      this.dom.dealerStatus.textContent = 'Checking for 21…';
      this.dom.dealerStatus.classList.remove('hidden');
      const holeEl = this.dom.dealerCards.querySelector('.card-slot:nth-child(2)');
      if (holeEl) holeEl.classList.add('peeking');
      await sleep(580);
      if (holeEl) holeEl.classList.remove('peeking');

      if (dealerHasBJ) {
        this.dom.dealerStatus.textContent = 'DEALER BLACKJACK!';
        this.shoe.revealCard(this.dealerCards[1]);
        this.dealerHoleRevealed = true;
        sound.playFlip();
        this.render();
        await sleep(520);
        this.isBusy = false;
        this._settleAllHands();
        return;
      }

      this.dom.dealerStatus.textContent = 'No 21 — Play On';
      setTimeout(() => {
        if (this.phase !== 'settlement') {
          this.dom.dealerStatus.classList.add('hidden');
        }
      }, 1100);
      this.isBusy = false;
    }

    // Mark any player natural blackjacks as stood
    for (const p of this.players) {
      if (p.hands.length === 1) {
        const ev = evaluateHand(p.hands[0].cards, false);
        if (ev.isBlackjack) {
          p.hands[0].isStood = true;
        }
      }
    }

    this.phase = 'player_turn';
    this.activeTurn = { playerIdx: 0, handIdx: 0 };
    this._advanceTurn(true);
  }

  _advanceTurn(fromStart = false) {
    this.dom.tipToast.classList.add('hidden');
    let pIdx = fromStart ? 0 : this.activeTurn.playerIdx;
    let hIdx = fromStart ? 0 : this.activeTurn.handIdx;

    while (pIdx < this.players.length) {
      const p = this.players[pIdx];
      while (hIdx < p.hands.length) {
        const h = p.hands[hIdx];
        const ev = evaluateHand(h.cards, h.isSplitHand);
        if (!h.isStood && !h.isSurrendered && !ev.isBust && !ev.isTwentyOne) {
          this.activeTurn = { playerIdx: pIdx, handIdx: hIdx };
          this.render();
          this._scrollActiveSeatIntoView(p.id);
          return;
        }
        hIdx++;
      }
      pIdx++;
      hIdx = 0;
    }

    // All players finished -> Dealer turn
    this._startDealerTurn();
  }

  _scrollActiveSeatIntoView(playerId) {
    const el = this.dom.seatsContainer.querySelector(`[data-player-id="${playerId}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }

  _getCurrentTurn() {
    const p = this.players[this.activeTurn.playerIdx];
    const h = p ? p.hands[this.activeTurn.handIdx] : null;
    return { p, h };
  }

  async playerHit() {
    if (this.phase !== 'player_turn' || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'player_action', op: 'hit' });
      return;
    }
    const { p, h } = this._getCurrentTurn();
    if (!h) return;

    this.isBusy = true;
    if (p) this._playHandSignal(p.id, 'hit');
    await sleep(160);
    h.cards.push(this.shoe.draw(false));
    sound.playCard();
    this.render();
    await sleep(280);

    const ev = evaluateHand(h.cards, h.isSplitHand);
    if (ev.isBust) {
      h.isScratched = true;
      h.outcome = 'lose';
      h.payoutLabel = 'BUST • SWEPT';
      sound.playBust();
      if (p) {
        const seat = this.dom.seatsContainer.querySelector(`[data-player-id="${p.id}"]`);
        const betEl = seat ? seat.querySelector('.bet-pill') : null;
        if (betEl) flyChip(betEl, this.dom.dealerCards, Math.min(500, h.bet));
      }
      this.render();
      await sleep(320);
      this.isBusy = false;
      this._advanceTurn();
    } else if (ev.isTwentyOne) {
      h.isStood = true;
      this.isBusy = false;
      this._advanceTurn();
    } else {
      this.isBusy = false;
      this.render();
    }
  }

  async playerStand() {
    if (this.phase !== 'player_turn' || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'player_action', op: 'stand' });
      return;
    }
    const { p, h } = this._getCurrentTurn();
    if (!h) return;
    this.isBusy = true;
    if (p) this._playHandSignal(p.id, 'stand');
    await sleep(220);
    this.isBusy = false;
    h.isStood = true;
    this._advanceTurn();
  }

  async playerDouble() {
    if (this.phase !== 'player_turn' || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'player_action', op: 'double' });
      return;
    }
    const { p, h } = this._getCurrentTurn();
    if (!canDouble(h, this.rules, p.stack)) return;

    this.isBusy = true;
    this._playHandSignal(p.id, 'double');
    await sleep(180);
    p.stack -= h.bet;
    h.bet *= 2;
    h.isDoubled = true;
    sound.playChip();
    h.cards.push(this.shoe.draw(false));
    sound.playCard();
    this.render();
    await sleep(320);

    const ev = evaluateHand(h.cards, h.isSplitHand);
    if (ev.isBust) {
      h.isScratched = true;
      h.outcome = 'lose';
      h.payoutLabel = 'BUST • SWEPT';
      sound.playBust();
      if (p) {
        const seat = this.dom.seatsContainer.querySelector(`[data-player-id="${p.id}"]`);
        const betEl = seat ? seat.querySelector('.bet-pill') : null;
        if (betEl) flyChip(betEl, this.dom.dealerCards, Math.min(500, h.bet));
      }
      this.render();
      await sleep(320);
    }
    this.isBusy = false;
    h.isStood = true;
    this._advanceTurn();
  }

  async playerSplit() {
    if (this.phase !== 'player_turn' || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'player_action', op: 'split' });
      return;
    }
    const { p, h } = this._getCurrentTurn();
    if (!canSplit(h, p.hands, this.rules, p.stack)) return;

    this.isBusy = true;
    this._playHandSignal(p.id, 'split');
    await sleep(180);
    p.stack -= h.bet;
    sound.playChip();

    const isAces = h.cards[0].rank === 'A';
    const card1 = h.cards[0];
    const card2 = h.cards[1];

    const hand1 = {
      cards: [card1, this.shoe.draw(false)],
      bet: h.bet,
      isSplitHand: true,
      isSplitAces: isAces,
      isDoubled: false,
      isStood: isAces,
      isSurrendered: false,
      outcome: null,
      payoutLabel: ''
    };

    const hand2 = {
      cards: [card2, this.shoe.draw(false)],
      bet: h.bet,
      isSplitHand: true,
      isSplitAces: isAces,
      isDoubled: false,
      isStood: isAces,
      isSurrendered: false,
      outcome: null,
      payoutLabel: ''
    };

    p.hands.splice(this.activeTurn.handIdx, 1, hand1, hand2);
    sound.playCard();
    this.render();
    await sleep(300);
    this.isBusy = false;

    this._advanceTurn();
  }

  async playerSurrender() {
    if (this.phase !== 'player_turn' || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'player_action', op: 'surrender' });
      return;
    }
    const { p, h } = this._getCurrentTurn();
    if (!canSurrender(h, p.hands, this.rules)) return;

    this.isBusy = true;
    this._playHandSignal(p.id, 'surrender');
    await sleep(200);
    this.isBusy = false;
    h.isSurrendered = true;
    p.stack += h.bet * 0.5;
    this._advanceTurn();
  }

  async _startDealerTurn() {
    this.phase = 'dealer_turn';
    this.render();

    if (this.rules.dealerMode === 'auto') {
      await this._runAutoDealer();
    }
    // In 'manual' mode, dealer uses their 180-deg controls to Reveal, Hit, and Stand
  }

  async _runAutoDealer() {
    if (this.phase !== 'dealer_turn' || this.isBusy) return;
    this.isBusy = true;

    const anyLiveHand = this.players.some((p) =>
      p.hands.some((h) => {
        const ev = evaluateHand(h.cards, h.isSplitHand);
        return !h.isSurrendered && !ev.isBust && !ev.isBlackjack;
      })
    );

    if (!this.dealerHoleRevealed) {
      await sleep(350);
      this.shoe.revealCard(this.dealerCards[1]);
      this.dealerHoleRevealed = true;
      sound.playFlip();
      this.render();
      await sleep(450);
    }

    if (anyLiveHand) {
      while (shouldDealerHit(this.dealerCards, this.rules)) {
        this.dealerCards.push(this.shoe.draw(false));
        sound.playCard();
        this.render();
        await sleep(500);
      }
    }

    this.isBusy = false;
    this._settleAllHands();
  }

  async dealerRevealHole() {
    if (this.phase !== 'dealer_turn' || this.dealerHoleRevealed || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'dealer_reveal' });
      return;
    }
    this.isBusy = true;
    this.shoe.revealCard(this.dealerCards[1]);
    this.dealerHoleRevealed = true;
    sound.playFlip();
    this.render();

    const anyLiveHand = this.players.some((p) =>
      p.hands.some((h) => {
        const ev = evaluateHand(h.cards, h.isSplitHand);
        return !h.isSurrendered && !ev.isBust && !ev.isBlackjack;
      })
    );

    if (!anyLiveHand || !shouldDealerHit(this.dealerCards, this.rules)) {
      await sleep(520);
      this.isBusy = false;
      this._settleAllHands();
    } else {
      this.isBusy = false;
      this.render();
    }
  }

  async dealerHit() {
    if (this.phase !== 'dealer_turn' || !this.dealerHoleRevealed || this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'dealer_hit' });
      return;
    }
    if (!shouldDealerHit(this.dealerCards, this.rules)) return;

    this.isBusy = true;
    this.dealerCards.push(this.shoe.draw(false));
    sound.playCard();
    this.render();
    await sleep(350);

    const ev = evaluateHand(this.dealerCards);
    if (ev.isBust) {
      sound.playBust();
      await sleep(420);
      this.isBusy = false;
      this._settleAllHands();
    } else if (!shouldDealerHit(this.dealerCards, this.rules)) {
      await sleep(450);
      this.isBusy = false;
      this._settleAllHands();
    } else {
      this.isBusy = false;
      this.render();
    }
  }

  dealerStand() {
    if (this.phase !== 'dealer_turn' || !this.dealerHoleRevealed || this.isBusy) return;
    if (shouldDealerHit(this.dealerCards, this.rules)) return;
    this._settleAllHands();
  }

  _settleAllHands() {
    this.phase = 'settlement';
    const dealerEv = evaluateHand(this.dealerCards);
    let anyWin = false;
    let anyBJ = false;

    for (const p of this.players) {
      // Insurance payout
      if (p.insuranceBet > 0 && dealerEv.isBlackjack) {
        p.stack += p.insuranceBet * 3; // original + 2:1
      }

      for (const h of p.hands) {
        const ev = evaluateHand(h.cards, h.isSplitHand);

        if (h.isSurrendered) {
          h.outcome = 'surrender';
          h.payoutLabel = `SURRENDER (-${formatMoney(h.bet * 0.5)})`;
          continue;
        }

        if (ev.isBust) {
          h.outcome = 'lose';
          h.payoutLabel = 'BUST';
          continue;
        }

        if (ev.isBlackjack && !dealerEv.isBlackjack) {
          const winAmt = h.bet * this.rules.bjPayout;
          p.stack += h.bet + winAmt;
          h.outcome = 'bj';
          h.payoutLabel = `BLACKJACK +${formatMoney(winAmt)}`;
          anyBJ = true;
          continue;
        }

        if (dealerEv.isBlackjack && !ev.isBlackjack) {
          h.outcome = 'lose';
          h.payoutLabel = 'DEALER BJ';
          continue;
        }

        if (dealerEv.isBust || ev.total > dealerEv.total) {
          p.stack += h.bet * 2;
          h.outcome = 'win';
          h.payoutLabel = `WIN +${formatMoney(h.bet)}`;
          anyWin = true;
        } else if (ev.total === dealerEv.total) {
          p.stack += h.bet;
          h.outcome = 'push';
          h.payoutLabel = 'PUSH';
        } else {
          h.outcome = 'lose';
          h.payoutLabel = 'LOSE';
        }
      }
    }

    if (anyBJ) sound.playBlackjack();
    else if (anyWin) sound.playWin();

    this.roundsPlayed++;
    this._saveState();
    this.render();

    // Trigger celebratory FX for winning / Blackjack seats
    this.players.forEach((p) => {
      const seat = this.dom.seatsContainer.querySelector(`[data-player-id="${p.id}"]`);
      if (!seat) return;
      const stackBtn = seat.querySelector('.seat-stack-btn');
      const hasBJ = p.hands.some((h) => h.outcome === 'bj');
      const hasWin = p.hands.some((h) => h.outcome === 'win');
      if (hasBJ) {
        spawnGoldBurst(seat);
        if (stackBtn) {
          flyChip(this.dom.dealerCards, stackBtn, 100);
          flyChip(this.dom.dealerCards, stackBtn, 25, 90);
        }
      } else if (hasWin && stackBtn) {
        flyChip(this.dom.dealerCards, stackBtn, 25);
      }
    });
  }

  async resetForNextRound(rebetAndDeal = false) {
    if (this.isBusy) return;
    if (this.isOnline) {
      this.net.send({ type: 'next_round' });
      return;
    }
    if (this.dealerCards.length > 0) {
      this.isBusy = true;
      sweepCardsToDiscard(this.dom.discardRack);
      sound.playCard();
      await sleep(380);
      this.isBusy = false;
    }
    this.dealerCards = [];
    this.dealerHoleRevealed = false;
    this.dom.dealerStatus.classList.add('hidden');
    this.phase = 'betting';

    if (this.shoe.needsReshuffle()) {
      await this._runShuffleAnimation();
    }

    for (const p of this.players) {
      p.hands = [];
      p.insuranceBet = 0;
      p.currentBet = 0;
    }

    if (rebetAndDeal) {
      let placed = 0;
      for (const p of this.players) {
        if (!p.sittingOut && p.stack > 0) {
          const amt = Math.min(p.lastBet || 25, p.stack);
          if (amt > 0) {
            p.currentBet = amt;
            p.stack -= amt;
            placed++;
          }
        }
      }
      this._saveState();
      this.render();
      if (placed > 0) {
        this.startDeal();
      }
      return;
    }

    this._saveState();
    this.render();
  }

  _openStackModal(playerId) {
    if (this.phase !== 'betting' && this.phase !== 'settlement') return;
    const p = this.players.find((x) => x.id === playerId);
    if (!p) return;
    // Players can only rebuy/add money if their stack is $0 (busted out)
    if (p.stack > 0) return;
    this.editingStackPlayerId = playerId;
    this.dom.stackPlayerLabel.textContent = `${p.name} busted out — choose rebuy amount`;
    this.dom.stackInput.value = 1000;
    this.dom.modalStack.classList.remove('hidden');
  }

  _renderPlayersModal() {
    const canSitOut = this.phase === 'betting' || this.phase === 'settlement';
    this.dom.playersList.innerHTML = '';

    this.players.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'player-editor-row';

      const nameInput = document.createElement('input');
      nameInput.type = 'text';
      nameInput.value = p.name;
      nameInput.maxLength = 16;
      nameInput.disabled = this.sessionActive;

      const stackInput = document.createElement('input');
      stackInput.type = 'number';
      stackInput.value = p.stack;
      stackInput.disabled = true;

      const sitBtn = document.createElement('button');
      sitBtn.className = 'btn btn-ghost btn-sm';
      sitBtn.textContent = p.sittingOut ? 'Sit In' : 'Sit Out';
      sitBtn.disabled = !canSitOut;
      sitBtn.addEventListener('click', () => {
        p.sittingOut = !p.sittingOut;
        if (p.sittingOut && p.currentBet > 0) {
          p.stack += p.currentBet;
          p.currentBet = 0;
        }
        this._saveState();
        this._renderPlayersModal();
        this.render();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn btn-ghost btn-sm';
      delBtn.textContent = p.stack === 0 ? 'Rebuy' : 'Locked';
      delBtn.disabled = !canSitOut || p.stack > 0;
      delBtn.addEventListener('click', () => {
        this.dom.modalPlayers.classList.add('hidden');
        this._openStackModal(p.id);
      });

      row.append(nameInput, stackInput, sitBtn, delBtn);
      this.dom.playersList.appendChild(row);
    });

    this.dom.btnAddPlayer.disabled = true;
  }

  _playHandSignal(playerId, action) {
    const seat = this.dom.seatsContainer.querySelector(`[data-player-id="${playerId}"]`);
    if (!seat) return;
    const target = seat.querySelector('.hand-box.active-hand') || seat.querySelector('.hand-box') || seat;
    const rect = target.getBoundingClientRect();

    const signals = {
      hit: { label: 'Hit', ripple: true },
      stand: { label: 'Stand', ripple: false },
      double: { label: 'Double', ripple: false },
      split: { label: 'Split', ripple: false },
      surrender: { label: 'Surrender', ripple: false }
    };

    const cfg = signals[action];
    if (!cfg) return;

    const overlay = document.createElement('div');
    overlay.className = `hand-signal-overlay signal-${action}`;
    overlay.style.left = `${rect.left + rect.width / 2}px`;
    overlay.style.top = `${rect.top + rect.height / 2}px`;

    if (cfg.ripple) {
      const ripple = document.createElement('div');
      ripple.className = 'tap-ripple';
      overlay.appendChild(ripple);
    }

    const iconEl = document.createElement('div');
    iconEl.className = 'hand-signal-icon';
    iconEl.innerHTML = getHandSignalSVG(action);

    const labelEl = document.createElement('div');
    labelEl.className = 'hand-signal-label';
    labelEl.textContent = cfg.label;

    overlay.append(iconEl, labelEl);
    document.body.appendChild(overlay);

    setTimeout(() => {
      overlay.remove();
    }, 600);
  }

  _animateNewCardsFromShoe() {
    const newCards = document.querySelectorAll('.card-slot[data-animate-from-shoe="1"]');
    if (newCards.length === 0) return;

    const sourceEl = this.dom.shoeMouth || this.dom.shoeWidget;
    if (!sourceEl) return;
    const shoeRect = sourceEl.getBoundingClientRect();
    const shoeX = shoeRect.left + shoeRect.width / 2;
    const shoeY = shoeRect.top + shoeRect.height / 2;

    if (this.dom.shoeWidget) {
      this.dom.shoeWidget.classList.add('dealing');
      setTimeout(() => this.dom.shoeWidget.classList.remove('dealing'), 200);
    }

    newCards.forEach((el) => {
      el.removeAttribute('data-animate-from-shoe');
      const rect = el.getBoundingClientRect();
      const dx = shoeX - (rect.left + rect.width / 2);
      const dy = shoeY - (rect.top + rect.height / 2);
      const finalTransform = getComputedStyle(el).transform;
      const endTransform = finalTransform && finalTransform !== 'none' ? finalTransform : 'translate3d(0, 0, 0)';

      if (typeof el.animate === 'function') {
        el.animate(
          [
            {
              opacity: 0.25,
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.42) rotate(-22deg)`
            },
            {
              opacity: 0.95,
              transform: `translate3d(${dx * 0.4}px, ${dy * 0.4 - 24}px, 0) scale(0.92) rotate(-7deg)`,
              offset: 0.55
            },
            {
              opacity: 1,
              transform: 'translate3d(0, 2px, 0) scale(1.03) rotate(1deg)',
              offset: 0.88
            },
            {
              opacity: 1,
              transform: endTransform
            }
          ],
          {
            duration: 410,
            easing: 'cubic-bezier(0.2, 0.85, 0.3, 1)'
          }
        );
      }
    });
  }

  _createCardEl(card) {
    const slot = document.createElement('div');
    slot.className = `card-slot${card.faceDown ? ' face-down' : ''}`;
    if (card.uid && !this.seenCardUids.has(card.uid)) {
      slot.dataset.animateFromShoe = '1';
      this.seenCardUids.add(card.uid);
    }

    const inner = document.createElement('div');
    inner.className = 'card-inner';

    const front = document.createElement('div');
    front.className = `card-face card-front ${card.color}`;
    front.innerHTML = `
      <div class="card-corner">
        <span class="card-rank">${card.rank}</span>
        <span class="card-suit-sm">${card.suit}</span>
      </div>
      <div class="card-center-suit">${card.suit}</div>
      <div class="card-corner bottom">
        <span class="card-rank">${card.rank}</span>
        <span class="card-suit-sm">${card.suit}</span>
      </div>
    `;

    const back = document.createElement('div');
    back.className = 'card-face card-back';

    inner.append(front, back);
    slot.appendChild(inner);
    return slot;
  }

  render() {
    // Perspective, Theme & Dealer Mode
    this.dom.body.classList.toggle('dual-perspective', this.rules.dualPerspective);
    this.dom.body.classList.remove('theme-obsidian', 'theme-emerald', 'theme-navy');
    this.dom.body.classList.add(`theme-${this.rules.theme || 'obsidian'}`);
    this.dom.perspectiveLabel.textContent = this.rules.dualPerspective ? 'Dual' : 'Single';
    this.dom.playersCountLabel.textContent = `${this.players.length}`;

    // Dynamic Felt Inscriptions (adapt automatically to table rules)
    this.dom.feltBjPayout.textContent = this.rules.bjPayout === 1.5 ? 'PAYS 3 TO 2' : 'PAYS 6 TO 5';
    this.dom.feltDealerRule.textContent =
      this.rules.soft17 === 'S17'
        ? 'Dealer must draw on 16 and stand on 17'
        : 'Dealer must draw on 16 and hit soft 17';

    const extras = [];
    if (this.rules.doubleRule === 'any') extras.push('DOUBLE ANY 2');
    else if (this.rules.doubleRule === '9-11') extras.push('DOUBLE 9–11');
    else extras.push('DOUBLE 10–11');
    if (this.rules.das) extras.push('DAS');
    if (this.rules.surrender) extras.push('LATE SURRENDER');
    this.dom.feltExtraRules.textContent = extras.join('  •  ');
    this.dom.feltInsuranceBand.classList.toggle('hidden', !this.rules.insurance);

    this.dom.dealerModeBadge.textContent = this.rules.dealerMode.toUpperCase();

    // 3D Shoe widget, Weighted Wedge, Cut Card & 3D Discard rack
    const sTotal = this.isOnline && this.remoteShoe ? this.remoteShoe.totalCards : this.shoe.totalCards;
    const sRem = this.isOnline && this.remoteShoe ? this.remoteShoe.remaining : this.shoe.remaining;
    const sDealt = this.isOnline && this.remoteShoe ? this.remoteShoe.dealtCount : this.shoe.dealtCount;
    const sDiscard = this.isOnline && this.remoteShoe ? this.remoteShoe.discardCount : this.shoe.discardCount;
    const sCutReached = this.isOnline && this.remoteShoe ? this.remoteShoe.needsReshuffle : this.shoe.needsReshuffle();
    const sRC = this.isOnline && this.remoteShoe ? this.remoteShoe.runningCount : this.shoe.runningCount;
    const sTC = this.isOnline && this.remoteShoe ? this.remoteShoe.trueCount : this.shoe.trueCount;

    const pct = Math.max(0, Math.min(100, (sRem / sTotal) * 100));
    this.dom.shoeFill.style.width = `${pct}%`;
    if (this.dom.shoeWedge) {
      this.dom.shoeWedge.style.right = `${4 + (100 - pct) * 0.42}px`;
    }
    this.dom.shoeCardsLeft.textContent = sRem;
    this.dom.shoeDecksLabel.textContent = `${this.rules.decks}D`;
    if (this.dom.shoeCutCard) {
      const cutTarget = Math.floor(sTotal * this.rules.penetration);
      const cardsAhead = Math.max(0, cutTarget - sDealt);
      const cutPct = sRem > 0 ? Math.min(95, (cardsAhead / sRem) * 100) : 0;
      this.dom.shoeCutCard.style.left = `${cutPct}%`;
    }
    if (this.dom.shoeWidget) {
      this.dom.shoeWidget.classList.toggle('cut-reached', sCutReached);
    }

    const discardPct = Math.max(0, Math.min(100, (sDiscard / sTotal) * 100));
    this.dom.discardFill.style.height = `${Math.min(78, discardPct * 0.78)}%`;
    this.dom.discardFill.classList.toggle('has-cards', sDiscard > 0);
    this.dom.discardCount.textContent = sDiscard;

    // Count HUD
    this.dom.countHud.classList.toggle('hidden', !this.rules.showCount);
    this.dom.rcVal.textContent = sRC > 0 ? `+${sRC}` : String(sRC);
    this.dom.tcVal.textContent = sTC > 0 ? `+${sTC.toFixed(1)}` : sTC.toFixed(1);

    this.dom.btnRoomBadge.classList.toggle('hidden', !this.isOnline);

    // Phase pill
    const phaseMap = {
      betting: 'PLACE BETS',
      dealing: 'DEALING…',
      insurance: 'INSURANCE?',
      player_turn: 'PLAYER TURN',
      dealer_turn: 'DEALER TURN',
      settlement: 'ROUND COMPLETE'
    };
    this.dom.phasePill.textContent = phaseMap[this.phase] || '';

    // Dealer cards & score
    this.dom.dealerCards.innerHTML = '';
    this.dealerCards.forEach((c) => this.dom.dealerCards.appendChild(this._createCardEl(c)));

    const dEv = evaluateHand(this.dealerCards);
    this.dom.dealerScore.textContent = dEv.display;
    this.dom.dealerScore.className = 'score-badge';
    if (dEv.total === 0) this.dom.dealerScore.classList.add('empty');
    else if (dEv.isBlackjack) this.dom.dealerScore.classList.add('bj');
    else if (dEv.isBust) this.dom.dealerScore.classList.add('bust');
    else if (dEv.isTwentyOne) this.dom.dealerScore.classList.add('twentyone');

    // Dealer controls (180-deg side)
    const hasBets = this._bettingPlayers().length > 0;
    const isManualDealerTurn = this.phase === 'dealer_turn' && this.rules.dealerMode === 'manual';
    const dealerMustHit = isManualDealerTurn && this.dealerHoleRevealed && shouldDealerHit(this.dealerCards, this.rules);

    this.dom.btnDealerDeal.classList.toggle('hidden', !(this.phase === 'betting' && hasBets && this.rules.dealerMode === 'manual'));
    this.dom.btnDealerReveal.classList.toggle('hidden', !(isManualDealerTurn && !this.dealerHoleRevealed));
    this.dom.btnDealerHit.classList.toggle('hidden', !(isManualDealerTurn && this.dealerHoleRevealed && dealerMustHit));
    this.dom.btnDealerStand.classList.add('hidden');
    this.dom.btnDealerNext.classList.toggle('hidden', !(this.phase === 'settlement' && this.rules.dealerMode === 'manual'));

    this.dom.btnDealerHit.disabled = this.isBusy || !dealerMustHit;

    if (this.phase === 'betting') {
      if (this.rules.dealerMode === 'auto') {
        this.dom.dealerHint.textContent = 'Auto-Dealer active — tap Ready / Deal';
      } else {
        this.dom.dealerHint.textContent = hasBets ? 'Players ready — tap Deal Hand' : 'Waiting for player bets…';
      }
      this.dom.dealerHint.classList.remove('hidden');
    } else if (this.phase === 'player_turn') {
      const { p } = this._getCurrentTurn();
      this.dom.dealerHint.textContent = p ? `${p.name} is acting…` : '';
      this.dom.dealerHint.classList.remove('hidden');
    } else if (isManualDealerTurn && this.dealerHoleRevealed) {
      this.dom.dealerHint.textContent = dealerMustHit
        ? `Must hit below 17 (${dEv.display})`
        : `Reached ${dEv.display} — Dealer must stand`;
      this.dom.dealerHint.classList.remove('hidden');
    } else {
      this.dom.dealerHint.classList.add('hidden');
    }

    // Render seats
    this._renderSeats();

    // Render bottom dock
    this._renderDock();

    // Animate any newly dealt cards from the 3D shoe
    this._animateNewCardsFromShoe();
  }

  _renderSeats() {
    this.dom.seatsContainer.innerHTML = '';

    this.players.forEach((p, idx) => {
      const seat = document.createElement('div');
      const isBetSelected = this.phase === 'betting' && idx === this.activeBetSeatIdx;
      const isTurn = this.phase === 'player_turn' && idx === this.activeTurn.playerIdx;
      const isInsTurn = this.phase === 'insurance' && idx === this.insuranceIdx;

      seat.className = 'seat-card';
      seat.dataset.playerId = p.id;
      if (isBetSelected || isTurn || isInsTurn) seat.classList.add('active-turn');
      if (p.sittingOut) seat.classList.add('sitting-out');

      // Header
      const header = document.createElement('div');
      header.className = 'seat-header';

      const nameEl = document.createElement('span');
      nameEl.className = 'seat-name';
      nameEl.textContent = p.name;

      const stackBtn = document.createElement('button');
      stackBtn.className = 'seat-stack-btn';
      stackBtn.title = 'Tap to customize stack';
      stackBtn.textContent = formatMoney(p.stack);
      stackBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._openStackModal(p.id);
      });

      header.append(nameEl, stackBtn);

      // Hands area
      const handsWrap = document.createElement('div');
      handsWrap.className = 'seat-hands';

      if (p.hands.length === 0) {
        const box = document.createElement('div');
        box.className = 'hand-box';

        const cardMarker = document.createElement('div');
        cardMarker.className = 'card-marker-box empty';

        const chipWrap = document.createElement('div');
        chipWrap.className = 'chip-circle-wrap';

        const chipCircle = document.createElement('div');
        chipCircle.className = `chip-circle${p.currentBet > 0 ? ' has-bet' : ' empty'}`;
        if (p.currentBet > 0) {
          chipCircle.appendChild(buildChipStackEl(p.currentBet));
        }

        const betPill = document.createElement('span');
        betPill.className = `bet-pill${p.currentBet === 0 ? ' empty' : ''}`;
        betPill.textContent = p.sittingOut ? 'SITTING OUT' : (p.currentBet > 0 ? formatMoney(p.currentBet) : 'NO BET');

        chipWrap.append(chipCircle, betPill);
        box.append(chipWrap, cardMarker);
        handsWrap.appendChild(box);
      } else {
        p.hands.forEach((h, hIdx) => {
          const box = document.createElement('div');
          box.className = 'hand-box';
          if (isTurn && hIdx === this.activeTurn.handIdx) box.classList.add('active-hand');
          if (h.isScratched) box.classList.add('scratched');

          const meta = document.createElement('div');
          meta.className = 'hand-meta-row';

          const chipCircle = document.createElement('div');
          chipCircle.className = `chip-circle has-bet${h.isScratched ? ' swept' : ''}`;
          chipCircle.appendChild(buildChipStackEl(h.bet));

          const betPill = document.createElement('span');
          betPill.className = `bet-pill${h.isScratched ? ' swept' : ''}`;
          betPill.textContent = formatMoney(h.bet) + (h.isDoubled ? ' (2×)' : '');

          const ev = evaluateHand(h.cards, h.isSplitHand);
          const scoreBadge = document.createElement('span');
          scoreBadge.className = 'score-badge';
          scoreBadge.textContent = ev.display;
          if (ev.isBlackjack) scoreBadge.classList.add('bj');
          else if (ev.isBust) scoreBadge.classList.add('bust');
          else if (ev.isTwentyOne) scoreBadge.classList.add('twentyone');

          meta.append(chipCircle, betPill, scoreBadge);

          const cardMarker = document.createElement('div');
          cardMarker.className = 'card-marker-box';
          const cardRow = document.createElement('div');
          cardRow.className = 'card-row';
          h.cards.forEach((c) => cardRow.appendChild(this._createCardEl(c)));
          cardMarker.appendChild(cardRow);

          box.append(meta, cardMarker);

          if (h.outcome) {
            const out = document.createElement('span');
            out.className = `outcome-badge outcome-${h.outcome}`;
            out.textContent = h.payoutLabel;
            box.appendChild(out);
          }

          handsWrap.appendChild(box);
        });
      }

      // Footer
      const footer = document.createElement('div');
      footer.className = 'seat-footer';
      if (this.phase === 'betting' && !p.sittingOut) {
        const selBtn = document.createElement('button');
        selBtn.className = 'seat-select-btn';
        selBtn.textContent = isBetSelected ? 'Betting Now' : 'Select Seat';
        selBtn.addEventListener('click', () => {
          this.activeBetSeatIdx = idx;
          this.render();
        });
        footer.appendChild(selBtn);
      }

      seat.addEventListener('click', () => {
        if (this.phase === 'betting' && !p.sittingOut) {
          this.activeBetSeatIdx = idx;
          this.render();
        }
      });

      seat.append(header, handsWrap, footer);
      this.dom.seatsContainer.appendChild(seat);
    });
  }

  _renderDock() {
    this.dom.dockBetting.classList.add('hidden');
    this.dom.dockInsurance.classList.add('hidden');
    this.dom.dockPlay.classList.add('hidden');
    this.dom.dockSettle.classList.add('hidden');

    if (this.phase === 'betting') {
      this.dom.dockBetting.classList.remove('hidden');
      const p = this.players[this.activeBetSeatIdx] || this.players[0];
      const isMyBet = !this.isOnline || (this.net.role === 'player' && p && p.id === this.net.seatId) || (this.net.role === 'dealer');
      this.dom.bettingPlayerName.textContent =
        this.isOnline && this.net.role === 'dealer'
          ? 'Dealer Host — Waiting for players to bet'
          : p
          ? `${p.name} (Stack: ${formatMoney(p.stack)})`
          : '';
      this.dom.chipRack.classList.toggle('hidden', this.isOnline && this.net.role !== 'player');
      this.dom.btnBetDone.disabled = this._bettingPlayers().length === 0 || (this.isOnline && this.net.role === 'player' && this.rules.dealerMode === 'manual');
      if (!isMyBet) this.dom.btnBetDone.disabled = true;
    } else if (this.phase === 'insurance') {
      this.dom.dockInsurance.classList.remove('hidden');
      const p = this.players[this.insuranceIdx];
      if (p) {
        const cost = Math.floor(p.hands[0].bet / 2);
        const myTurn = !this.isOnline || (this.net.role === 'player' && p.id === this.net.seatId);
        this.dom.insPlayerName.textContent = myTurn ? p.name : `Waiting for ${p.name}…`;
        this.dom.insCost.textContent = formatMoney(cost);
        this.dom.btnInsNo.disabled = !myTurn;
        this.dom.btnInsYes.disabled = !myTurn;
      }
    } else if (this.phase === 'player_turn') {
      this.dom.dockPlay.classList.remove('hidden');
      const { p, h } = this._getCurrentTurn();
      if (p && h) {
        const ev = evaluateHand(h.cards, h.isSplitHand);
        const myTurn = !this.isOnline || (this.net.role === 'player' && p.id === this.net.seatId);
        this.dom.turnPlayerName.textContent = myTurn ? p.name : `Waiting for ${p.name}…`;
        this.dom.turnHandInfo.textContent = `Hand: ${ev.display} • Bet: ${formatMoney(h.bet)}`;
        this.dom.btnHit.disabled = this.isBusy || !myTurn;
        this.dom.btnStand.disabled = this.isBusy || !myTurn;
        this.dom.btnDouble.disabled = this.isBusy || !myTurn || !canDouble(h, this.rules, p.stack);
        this.dom.btnSplit.disabled = this.isBusy || !myTurn || !canSplit(h, p.hands, this.rules, p.stack);
        this.dom.btnSurrender.disabled = this.isBusy || !myTurn || !canSurrender(h, p.hands, this.rules);
      }
    } else if (this.phase === 'settlement') {
      this.dom.dockSettle.classList.remove('hidden');
      const canNext = !this.isOnline || this.net.role === 'dealer' || this.rules.dealerMode === 'auto';
      this.dom.btnNextRound.disabled = !canNext;
      this.dom.btnRebetDeal.disabled = this.isOnline || !canNext;
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new BlackjackApp();
});
