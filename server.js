const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const server = http.createServer((req, res) => {
  const file = path.join(__dirname, 'game.html');
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Ошибка загрузки game.html');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

const SUITS = [
  { key: 'S', sym: '♠', red: false },
  { key: 'C', sym: '♣', red: false },
  { key: 'D', sym: '♦', red: true },
  { key: 'H', sym: '♥', red: true }
];
const RANKS = ['6','7','8','9','10','J','Q','K','A'];
const REMOVED = new Set(['6H','7H','8H','6D','7D','8D','7C','8C']);

function buildDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) {
    const id = r + s.key;
    if (!REMOVED.has(id)) d.push({ rank: r, suit: s.sym, key: s.key, red: s.red, id });
  }
  return d;
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function cardValue(c) {
  if (c.key === 'S' && c.rank === '6') return 1000;
  if (c.key === 'C' && c.rank === '6') return 900;
  const rv = RANKS.indexOf(c.rank);
  if (c.key === 'S') return 500 + rv;
  return rv;
}

function estimateBid(hand) {
  let strength = 0;
  for (const c of hand) {
    if (c.key === 'S' && c.rank === '6') strength += 1.8;
    else if (c.key === 'C' && c.rank === '6') strength += 1.5;
    else if (c.key === 'S') strength += 0.6 + RANKS.indexOf(c.rank) * 0.08;
    else if (c.rank === 'A') strength += 0.5;
    else if (c.rank === 'K') strength += 0.3;
    else if (c.rank === 'Q') strength += 0.15;
  }
  let bid = Math.round(strength);
  if (bid < 0) bid = 0;
  if (bid > 4) bid = 4;
  return bid;
}

const rooms = new Map();

function makeRoom(code) {
  return {
    code,
    ownerSeat: 0,
    players: [],
    phase: 'waiting',
    round: 1,
    scores: [0, 0, 0, 0],
    dealer: 0,
    turn: 0,
    trick: [],
    leadSuit: null,
    bids: [null, null, null, null],
    trickCounts: [0, 0, 0, 0],
    lastTrickWinner: null,
    timers: [],
    turnTimer: null
  };
}

function clearTimers(room) {
  if (!room.timers) return;
  for (const t of room.timers) clearTimeout(t);
  room.timers = [];
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
}

function addTimer(room, fn, ms) {
  const t = setTimeout(fn, ms);
  room.timers.push(t);
  return t;
}

function broadcast(room) {
  for (const p of room.players) {
    if (p.ws && p.ws.readyState === 1) {
      p.ws.send(JSON.stringify({
        type: 'state',
        phase: room.phase,
        round: room.round,
        code: room.code,
        turn: room.turn,
        dealer: room.dealer,
        trick: room.trick,
        leadSuit: room.leadSuit,
        bids: room.phase === 'bidding' ? [null, null, null, null] : room.bids,
        trickCounts: room.trickCounts,
        scores: room.scores,
        seats: room.players.map(pl => ({
          seat: pl.seat,
          name: pl.name,
          isBot: !!pl.isBot,
          connected: pl.connected,
          bid: pl.bid,
          tricks: pl.tricks,
          cardsLeft: pl.hand.length
        })),
        hand: p.hand,
        mySeat: p.seat,
        ownerSeat: room.ownerSeat
      }));
    }
  }
}

function startRound(room) {
  clearTimers(room);
  const deck = shuffle(buildDeck());
  room.players.forEach((p, i) => {
    p.hand = deck.slice(i * 7, i * 7 + 7);
    p.bid = null;
    p.tricks = 0;
  });
  room.trick = [];
  room.leadSuit = null;
  room.bids = [null, null, null, null];
  room.trickCounts = [0, 0, 0, 0];
  room.lastTrickWinner = null;
  room.phase = 'bidding';
  room.turn = (room.dealer + 1) % 4;
  broadcast(room);
  scheduleBotBids(room);
  scheduleHumanBidTimeout(room);
}

function scheduleHumanBidTimeout(room) {
  addTimer(room, () => {
    if (room.phase !== 'bidding') return;
    let changed = false;
    for (const p of room.players) {
      if (!p.isBot && p.bid === null) {
        p.bid = 0;
        changed = true;
      }
    }
    if (changed) {
      if (room.players.every(pl => pl.bid !== null)) {
        room.bids = room.players.map(pl => pl.bid);
        room.phase = 'playing';
        room.turn = (room.dealer + 1) % 4;
        broadcast(room);
        scheduleBotTurn(room);
        scheduleHumanPlayTimeout(room);
      } else {
        broadcast(room);
      }
    }
  }, 60000);
}

function scheduleBotBids(room) {
  room.players.forEach((p, i) => {
    if (p.isBot) {
      addTimer(room, () => {
        if (room.phase !== 'bidding') return;
        if (p.bid !== null) return;
        p.bid = estimateBid(p.hand);
        if (room.players.every(pl => pl.bid !== null)) {
          room.bids = room.players.map(pl => pl.bid);
          room.phase = 'playing';
          room.turn = (room.dealer + 1) % 4;
          broadcast(room);
          scheduleBotTurn(room);
          scheduleHumanPlayTimeout(room);
        } else {
          broadcast(room);
        }
      }, 400 + i * 250);
    }
  });
}

function legalPlay(room, player, card) {
  if (room.trick.length === 0) return true;

  const lead = room.leadSuit;
  const first = room.trick[0].card;
  const isSixSpadesLead = first.key === 'S' && first.rank === '6';

  if (isSixSpadesLead) {
    const sixClubs = player.hand.find(c => c.key === 'C' && c.rank === '6');
    if (sixClubs) return card.key === 'C' && card.rank === '6';

    const spades = player.hand.filter(c => c.key === 'S');
    if (spades.length > 0) {
      let best = spades[0];
      for (const s of spades) if (cardValue(s) > cardValue(best)) best = s;
      return card.id === best.id;
    }
    return true;
  }

  const hasLead = player.hand.some(c => c.key === lead);
  if (hasLead) return card.key === lead;

  const spades = player.hand.filter(c => c.key === 'S');
  if (spades.length > 0) {
    if (spades.length === 1 && spades[0].rank === '6') return true;
    return card.key === 'S';
  }
  return true;
}

function botChooseCard(room, player) {
  const legal = player.hand.filter(c => legalPlay(room, player, c));
  if (legal.length === 0) return null;
  if (legal.length === 1) return legal[0];

  const partnerSeat = (player.seat + 2) % 4;
  const leadSeat = room.trick.length > 0 ? room.trick[0].seat : null;
  const isFollowingPartner = room.trick.length > 0 && leadSeat === partnerSeat;

  let currentWinner = null;
  if (room.trick.length > 0) {
    currentWinner = room.trick[0];
    for (let i = 1; i < room.trick.length; i++) {
      if (cardValue(room.trick[i].card) > cardValue(currentWinner.card)) {
        currentWinner = room.trick[i];
      }
    }
  }

  if (room.trick.length === 0) {
    const nonTrump = legal.filter(c => !(c.key === 'S') && !(c.key === 'C' && c.rank === '6'));
    const pool = nonTrump.length > 0 ? nonTrump : legal;
    pool.sort((a, b) => cardValue(b) - cardValue(a));
    return pool[0];
  }

  if (isFollowingPartner && currentWinner && currentWinner.seat === partnerSeat) {
    legal.sort((a, b) => cardValue(a) - cardValue(b));
    return legal[0];
  }

  const winning = legal.filter(c => cardValue(c) > cardValue(currentWinner.card));
  if (winning.length > 0) {
    winning.sort((a, b) => cardValue(a) - cardValue(b));
    return winning[0];
  }

  legal.sort((a, b) => cardValue(a) - cardValue(b));
  return legal[0];
}

function scheduleBotTurn(room) {
  if (room.phase !== 'playing') return;
  const p = room.players[room.turn];
  if (!p || !p.isBot) {
    scheduleHumanPlayTimeout(room);
    return;
  }

  addTimer(room, () => {
    if (room.phase !== 'playing') return;
    const current = room.players[room.turn];
    if (!current || !current.isBot) return;
    const card = botChooseCard(room, current);
    if (card) playCard(room, current, card);
  }, 700);
}

function scheduleHumanPlayTimeout(room) {
  if (room.turnTimer) clearTimeout(room.turnTimer);
  const expectedTurn = room.turn;

  room.turnTimer = setTimeout(() => {
    if (room.phase !== 'playing') return;
    if (room.turn !== expectedTurn) return;
    const current = room.players[room.turn];
    if (!current || current.isBot) return;
    const legal = current.hand.filter(c => legalPlay(room, current, c));
    if (legal.length === 0) return;
    const card = legal[Math.floor(Math.random() * legal.length)];
    playCard(room, current, card);
  }, 60000);
}

function playCard(room, player, card) {
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }

  const idx = player.hand.findIndex(c => c.id === card.id);
  if (idx === -1) return;
  player.hand.splice(idx, 1);

  if (room.trick.length === 0) room.leadSuit = card.key;
  room.trick.push({ seat: player.seat, card });
  broadcast(room);

  if (room.trick.length === 4) {
    let winner = room.trick[0];
    for (let i = 1; i < 4; i++) {
      if (cardValue(room.trick[i].card) > cardValue(winner.card)) winner = room.trick[i];
    }
    room.players[winner.seat].tricks++;
    room.trickCounts[winner.seat]++;
    room.lastTrickWinner = winner.seat;
    room.turn = winner.seat;
    room.trick = [];
    room.leadSuit = null;

    addTimer(room, () => {
      if (room.phase !== 'playing') return;
      if (room.players.every(p => p.hand.length === 0)) {
        scoreRound(room);
      } else {
        broadcast(room);
        scheduleBotTurn(room);
      }
    }, 700);
  } else {
    room.turn = (player.seat + 1) % 4;
    broadcast(room);
    scheduleBotTurn(room);
  }
}

function scoreRound(room) {
  clearTimers(room);
  for (let i = 0; i < 4; i++) {
    const p = room.players[i];
    const bid = p.bid;
    const taken = p.tricks;
    let pts = 0;
    if (bid === 0) pts = taken === 0 ? 5 : taken;
    else if (taken === bid) pts = 10 * bid;
    else if (taken > bid) pts = taken;
    else pts = -10 * (bid - taken);
    p.score += pts;
    room.scores[i] += pts;
  }
  room.phase = 'scoring';
  broadcast(room);
}

wss.on('connection', (ws) => {
  let player = null;
  let room = null;

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    if (data.type === 'join') {
      if (room) return;
      const code = (data.code || '').toUpperCase().trim();
      if (!code) return;

      if (!rooms.has(code)) rooms.set(code, makeRoom(code));
      room = rooms.get(code);

      const existing = room.players.find(
        p => !p.isBot && p.name === (data.name || '').slice(0, 14)
      );
      if (existing) {
        existing.ws = ws;
        existing.connected = true;
        player = existing;
        broadcast(room);
        return;
      }

      if (room.players.length >= 4) {
        ws.send(JSON.stringify({ type: 'error', message: 'Комната заполнена' }));
        return;
      }

      const seat = room.players.length;
      player = {
        id: data.id || Math.random().toString(36).slice(2),
        name: (data.name || 'Игрок ' + (seat + 1)).slice(0, 14),
        ws,
        seat,
        hand: [],
        bid: null,
        tricks: 0,
        score: 0,
        connected: true,
        isBot: false
      };
      room.players.push(player);

      if (room.players.length === 1) {
        room.ownerSeat = seat;
      }

      const botsNeeded = 4 - room.players.length;
      if (botsNeeded > 0 && data.fillBots) {
        for (let i = 0; i < botsNeeded; i++) {
          const botSeat = room.players.length;
          room.players.push({
            id: 'bot-' + botSeat,
            name: 'Бот ' + (botSeat + 1),
            ws: null,
            seat: botSeat,
            hand: [],
            bid: null,
            tricks: 0,
            score: 0,
            connected: true,
            isBot: true
          });
        }
      }

      if (room.players.length === 4) {
        room.dealer = Math.floor(Math.random() * 4);
        startRound(room);
      } else {
        broadcast(room);
      }
      return;
    }

    if (!room || !player) return;

    if (data.type === 'bid') {
      if (room.phase !== 'bidding') return;
      if (player.bid !== null) return;
      const val = Number(data.value);
      if (isNaN(val) || val < 0 || val > 7) return;
      player.bid = val;
      clearTimers(room);

      if (room.players.every(p => p.bid !== null)) {
        room.bids = room.players.map(p => p.bid);
        room.phase = 'playing';
        room.turn = (room.dealer + 1) % 4;
        broadcast(room);
        scheduleBotTurn(room);
        scheduleHumanPlayTimeout(room);
      } else {
        broadcast(room);
        scheduleHumanBidTimeout(room);
      }
      return;
    }

    if (data.type === 'play') {
      if (room.phase !== 'playing') return;
      if (room.turn !== player.seat) return;

      const idx = player.hand.findIndex(c => c.id === data.cardId);
      if (idx === -1) return;
      const card = player.hand[idx];

      if (!legalPlay(room, player, card)) {
        ws.send(JSON.stringify({ type: 'error', message: 'Нельзя: нужно следовать масти или козырю' }));
        return;
      }

      playCard(room, player, card);
      return;
    }

    if (data.type === 'nextRound') {
      if (room.phase !== 'scoring') return;
      if (room.round < 7) {
        if (room.lastTrickWinner !== null) {
          room.dealer = room.lastTrickWinner;
        }
        room.round++;
        startRound(room);
      } else {
        room.phase = 'game_over';
        broadcast(room);
      }
      return;
    }

    if (data.type === 'endGame') {
      if (!room) return;
      const realPlayers = room.players.filter(p => !p.isBot);
      if (realPlayers.length > 1 && player.seat !== room.ownerSeat) {
        ws.send(JSON.stringify({ type: 'error', message: 'Завершить игру может только создатель комнаты' }));
        return;
      }
      clearTimers(room);
      room.phase = 'game_over';
      broadcast(room);
      return;
    }
  });

  ws.on('close', () => {
    if (player && room) {
      player.connected = false;
      broadcast(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Сервер запущен на порту ' + PORT));
