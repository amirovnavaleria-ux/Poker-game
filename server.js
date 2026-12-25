const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const ADMIN_KEY = 'tyva_admin_2026';
const EMPTY_ROOM_TIMEOUT = 3 * 60 * 1000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const USERS_FILE = path.join(__dirname, 'users.json');
const STATS_FILE = path.join(__dirname, 'stats.json');

function loadJson(file, fallback) {
  try {
    const data = fs.readFileSync(file, 'utf8');
    return JSON.parse(data || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

function saveJson(file, obj) {
  try {
    fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  } catch (e) {
    console.error('Ошибка сохранения', file, e);
  }
}

const users = loadJson(USERS_FILE, {});
const globalStats = loadJson(STATS_FILE, { totalJoins: 0, totalGames: 0 });

const server = http.createServer((req, res) => {
  let urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/') urlPath = '/game.html';

  if (urlPath === '/stats') {
    const name = new URL(req.url, 'http://x').searchParams.get('name') || '';
    const u = users[name] || {};
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      games: u.games || 0,
      wins: u.wins || 0,
      points: u.points || 0,
      coins: u.coins || 0
    }));
    return;
  }

  if (urlPath === '/admin') {
    const key = new URL(req.url, 'http://x').searchParams.get('key') || '';
    if (key !== ADMIN_KEY) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Доступ запрещён');
      return;
    }

    const list = Object.entries(users).map(([name, u]) => ({
      name,
      games: u.games || 0,
      wins: u.wins || 0,
      points: u.points || 0,
      coins: u.coins || 0,
      created: u.created || 0
    })).sort((a, b) => b.points - a.points);

    const accept = req.headers.accept || '';
    if (accept.includes('text/html')) {
      const rows = list.map(p => `
        <tr>
          <td>${escapeHtml(p.name)}</td>
          <td>${p.games}</td>
          <td>${p.wins}</td>
          <td>${p.points}</td>
          <td>${p.coins}</td>
          <td>${p.created ? new Date(p.created).toLocaleString('ru-RU') : '—'}</td>
        </tr>`).join('');

      const html = `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Админ — Тыва Покер</title>
      <style>
        body { font-family: Arial; background: #0a1226; color: #fff; padding: 16px; }
        h1 { color: #c9a227; }
        .box { background: rgba(255,255,255,0.08); padding: 12px; border-radius: 10px; margin-bottom: 14px; }
        table { width: 100%; border-collapse: collapse; font-size: 14px; }
        th, td { padding: 6px; border-bottom: 1px solid rgba(255,255,255,0.1); text-align: left; }
        th { color: #c9a227; }
      </style></head><body>
      <h1>Админ-панель «Тыва Покер♠️»</h1>
      <div class="box">
        <div>Зарегистрировано: <b>${list.length}</b></div>
        <div>Входов в комнаты (всего): <b>${globalStats.totalJoins}</b></div>
        <div>Партий началось: <b>${globalStats.totalGames}</b></div>
      </div>
      <table>
        <tr><th>Имя</th><th>Игр</th><th>Побед</th><th>Очков</th><th>Монет</th><th>Регистрация</th></tr>
        ${rows}
      </table>
      </body></html>`;

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      registered: list.length,
      totalJoins: globalStats.totalJoins,
      totalGames: globalStats.totalGames,
      players: list
    }, null, 2));
    return;
  }

  const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
  const file = path.join(__dirname, safePath);

  fs.readFile(file, (err, data) => {
    if (err) {
      const gameFile = path.join(__dirname, 'game.html');
      fs.readFile(gameFile, (e2, d2) => {
        if (e2) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(d2);
      });
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

function escapeHtml(str) {
  return String(str).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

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

function isTrump(card) {
  return card.key === 'S' || (card.key === 'C' && card.rank === '6');
}

function isSixClubs(card) {
  return card.key === 'C' && card.rank === '6';
}

const rooms = new Map();

function makeRoom(code) {
  return {
    code,
    ownerSeat: 0,
    ownerName: null,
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
    turnTimer: null,
    chat: [],
    finished: false,
    started: false,
    paid: false,
    readySeats: [],
    emptyTimer: null,
    playedCards: new Set()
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
  const allBidsIn = room.phase === 'playing' || room.phase === 'scoring' || room.phase === 'game_over';

  const seatsArr = [0, 1, 2, 3].map(seat => {
    const pl = room.players.find(p => p.seat === seat);
    if (!pl) return null;
    return {
      seat: pl.seat,
      name: pl.name,
      connected: pl.connected,
      isBot: !!pl.isBot,
      bid: allBidsIn ? pl.bid : (pl.bid !== null ? 'hidden' : null),
      tricks: pl.tricks,
      cardsLeft: pl.hand.length
    };
  });

  for (const p of room.players) {
    if (p.isBot) continue;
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
        bids: allBidsIn ? room.bids : [null, null, null, null],
        trickCounts: room.trickCounts,
        scores: room.scores,
        seats: seatsArr,
        hand: p.hand,
        mySeat: p.seat,
        ownerSeat: room.ownerSeat,
        readySeats: room.readySeats || [],
        chat: room.chat.slice(-15)
      }));
    }
  }
  broadcastRoomList();
}

function roomListPayload() {
  const list = [];
  for (const [code, room] of rooms.entries()) {
    list.push({
      code,
      players: room.players.length,
      max: 4,
      phase: room.phase
    });
  }
  return { type: 'rooms', rooms: list };
}

function broadcastRoomList() {
  const payload = JSON.stringify(roomListPayload());
  for (const client of wss.clients) {
    if (client.readyState === 1 && client._inLobby) {
      client.send(payload);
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
  room.turn = room.dealer;
  room.playedCards = new Set();
  broadcast(room);
  scheduleBidTimeout(room);
  scheduleBotBids(room);
}

function botBidValue(room, hand) {
  let count = 0;

  // Тузы (кроме пикового) — +1
  for (const c of hand) {
    if (c.rank === 'A' && c.key !== 'S') count++;
  }

  // 6♠ — +1 (старший козырь, не бьётся)
  if (hand.some(c => c.key === 'S' && c.rank === '6')) count++;

  // 6♣ — +1 только если 6♠ уже вышла (в этой раздаче)
  if (hand.some(c => isSixClubs(c)) && room.playedCards.has('6S')) {
    count++;
  }

  // Старшие пики (A♠, K♠, Q♠) — +1, если пик 2+ и это не 6♠
  const spades = hand.filter(c => c.key === 'S');
  if (spades.length >= 2) {
    for (const c of spades) {
      if (c.rank === 'A' || c.rank === 'K' || c.rank === 'Q') count++;
    }
  }

  if (count > 7) count = 7;
  return count;
}

function scheduleBotBids(room) {
  for (const p of room.players) {
    if (!p.isBot) continue;
    if (p.bid !== null) continue;
    addTimer(room, () => {
      if (room.phase !== 'bidding') return;
      if (p.bid !== null) return;
      p.bid = botBidValue(room, p.hand);
      if (room.players.every(pl => pl.bid !== null)) {
        room.bids = room.players.map(pl => pl.bid);
        room.phase = 'playing';
        room.turn = room.dealer;
        broadcast(room);
        schedulePlayTimeout(room);
        scheduleBotPlay(room);
      } else {
        broadcast(room);
        scheduleBidTimeout(room);
        scheduleBotBids(room);
      }
    }, 1200);
  }
}

function scheduleBidTimeout(room) {
  addTimer(room, () => {
    if (room.phase !== 'bidding') return;
    let changed = false;
    for (const p of room.players) {
      if (p.bid === null) {
        p.bid = p.isBot ? botBidValue(room, p.hand) : 0;
        changed = true;
      }
    }
    if (changed) {
      if (room.players.every(pl => pl.bid !== null)) {
        room.bids = room.players.map(pl => pl.bid);
        room.phase = 'playing';
        room.turn = room.dealer;
        broadcast(room);
        schedulePlayTimeout(room);
        scheduleBotPlay(room);
      } else {
        broadcast(room);
      }
    }
  }, 60000);
}

function legalPlay(room, player, card) {
  if (room.trick.length === 0) return true;

  const lead = room.leadSuit;
  const leadIsTrump = lead === 'S';
  const firstCard = room.trick[0].card;
  const firstIsSixSpades = firstCard.key === 'S' && firstCard.rank === '6';
  const firstIsSixClubs = firstCard.key === 'C' && firstCard.rank === '6';

  const trumps = player.hand.filter(c => isTrump(c));
  const onlySixSpades =
    trumps.length === 1 && trumps[0].key === 'S' && trumps[0].rank === '6';
  if (onlySixSpades) return true;

  if (firstIsSixClubs) {
    const hasTrump = player.hand.some(c => isTrump(c));
    if (hasTrump) return isTrump(card);
    return true;
  }

  if (firstIsSixSpades) {
    const sixClubs = player.hand.find(c => isSixClubs(c));
    if (sixClubs) return isSixClubs(card);

    const spades = player.hand.filter(c => c.key === 'S');
    if (spades.length > 0) {
      let best = spades[0];
      for (const s of spades) if (cardValue(s) > cardValue(best)) best = s;
      return card.id === best.id;
    }
    return true;
  }

  if (leadIsTrump) {
    const hasTrump = player.hand.some(c => isTrump(c));
    if (hasTrump) return isTrump(card);
    return true;
  }

  const hasLead = player.hand.some(c => c.key === lead && !isSixClubs(c));
  if (hasLead) return card.key === lead && !isSixClubs(card);

  if (trumps.length > 0) {
    return isTrump(card);
  }

  return true;
}

function schedulePlayTimeout(room) {
  if (room.turnTimer) clearTimeout(room.turnTimer);
  const expectedTurn = room.turn;

  room.turnTimer = setTimeout(() => {
    if (room.phase !== 'playing') return;
    if (room.turn !== expectedTurn) return;
    const current = room.players.find(p => p.seat === room.turn);
    if (!current) return;
    const legal = current.hand.filter(c => legalPlay(room, current, c));
    if (legal.length === 0) return;
    const card = legal[Math.floor(Math.random() * legal.length)];
    playCard(room, current, card);
  }, 60000);
}

function botPlayCard(room, bot) {
  const legal = bot.hand.filter(c => legalPlay(room, bot, c));
  if (legal.length === 0) return null;

  const trick = room.trick;
  const lead = room.leadSuit;
  const firstCard = trick[0]?.card;
  const firstIsSixSpades = firstCard && firstCard.key === 'S' && firstCard.rank === '6';
  const firstIsSixClubs = firstCard && firstCard.key === 'C' && firstCard.rank === '6';

  // Если ходит первым — ходит старшей картой (туз, король, дама)
  if (trick.length === 0) {
    const order = { 'A': 14, 'K': 13, 'Q': 12, 'J': 11, '10': 10, '9': 9, '8': 8, '7': 7, '6': 6 };
    legal.sort((a, b) => (order[b.rank] || 0) - (order[a.rank] || 0));
    return legal[0];
  }

  // Если в взятке уже есть 6♠ или 6♣ — не тратим старший козырь (если можем сыграть масть лида или младшую)
  const hasSixSpadesInTrick = trick.some(t => t.card.key === 'S' && t.card.rank === '6');
  const hasSixClubsInTrick = trick.some(t => t.card.key === 'C' && t.card.rank === '6');

  // Если можем побить взятку старшим козырем (не 6♠/6♣) — бьём
  const trumpsInHand = bot.hand.filter(c => isTrump(c));
  const seniorTrumps = trumpsInHand.filter(c =>
    !(c.key === 'S' && c.rank === '6') && !(c.key === 'C' && c.rank === '6')
  );

  // Находим текущего победителя взятки
  let best = null;
  for (const t of trick) {
    const c = t.card;
    const isTrumpCard = isTrump(c);
    const isLeadSuit = c.key === lead && !(lead === 'C' && isSixClubs(c));
    if (!isLeadSuit && !isTrumpCard) continue;
    if (!best) { best = t; continue; }
    const bestTrump = isTrump(best.card);
    if (isTrumpCard && !bestTrump) { best = t; continue; }
    if (!isTrumpCard && bestTrump) continue;
    if (cardValue(c) > cardValue(best.card)) best = t;
  }

  // Если в взятке уже есть 6♠/6♣ — не тратим старший козырь, играем масть лида или младшую
  if (hasSixSpadesInTrick || hasSixClubsInTrick) {
    const leadCards = legal.filter(c => c.key === lead && !isSixClubs(c));
    if (leadCards.length > 0) {
      leadCards.sort((a, b) => cardValue(a) - cardValue(b));
      return leadCards[0];
    }
    legal.sort((a, b) => cardValue(a) - cardValue(b));
    return legal[0];
  }

  // Если можем побить взятку старшим козырем — бьём (самым младшим из старших)
  if (best && !isTrump(best.card) && seniorTrumps.length > 0) {
    seniorTrumps.sort((a, b) => cardValue(a) - cardValue(b));
    const candidate = seniorTrumps[0];
    if (legal.some(c => c.id === candidate.id)) return candidate;
  }

  // Если можем побить взятку картой масти лида — бьём старшей из подходящих
  if (best) {
    const leadBeaters = legal.filter(c =>
      c.key === lead && !isSixClubs(c) && cardValue(c) > cardValue(best.card)
    );
    if (leadBeaters.length > 0) {
      leadBeaters.sort((a, b) => cardValue(a) - cardValue(b));
      return leadBeaters[0];
    }
  }

  // Иначе — младшая легальная карта
  legal.sort((a, b) => cardValue(a) - cardValue(b));
  return legal[0];
}

function scheduleBotPlay(room) {
  const current = room.players.find(p => p.seat === room.turn);
  if (!current || !current.isBot) return;

  addTimer(room, () => {
    if (room.phase !== 'playing') return;
    const bot = room.players.find(p => p.seat === room.turn);
    if (!bot || !bot.isBot) return;
    const card = botPlayCard(room, bot);
    if (!card) return;
    playCard(room, bot, card);
  }, 1500);
}

function playCard(room, player, card) {
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }

  const idx = player.hand.findIndex(c => c.id === card.id);
  if (idx === -1) return;
  player.hand.splice(idx, 1);
  room.playedCards.add(card.id);

  if (room.trick.length === 0) room.leadSuit = card.key;
  room.trick.push({ seat: player.seat, card });
  broadcast(room);

  if (room.trick.length === 4) {
    const leadSuit = room.leadSuit;
    let best = null;
    for (const t of room.trick) {
      const c = t.card;
      const isTrumpCard = isTrump(c);
      const isLeadSuit = c.key === leadSuit && !(leadSuit === 'C' && isSixClubs(c));
      if (!isLeadSuit && !isTrumpCard) continue;
      if (!best) { best = t; continue; }
      const bestTrump = isTrump(best.card);
      if (isTrumpCard && !bestTrump) { best = t; continue; }
      if (!isTrumpCard && bestTrump) continue;
      if (cardValue(c) > cardValue(best.card)) best = t;
    }
    const winner = best || room.trick[0];
    room.players.find(p => p.seat === winner.seat).tricks++;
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
        schedulePlayTimeout(room);
        scheduleBotPlay(room);
      }
    }, 700);
  } else {
    room.turn = (player.seat + 1) % 4;
    broadcast(room);
    schedulePlayTimeout(room);
    scheduleBotPlay(room);
  }
}

function scoreRound(room) {
  clearTimers(room);
  for (let i = 0; i < 4; i++) {
    const p = room.players.find(pl => pl.seat === i);
    if (!p) continue;
    const bid = p.bid;
    const taken = p.tricks;
    let pts = 0;
    if (bid === 0) pts = taken === 0 ? 5 : taken;
    else if (taken === bid) pts = 10 * bid;
    else if (taken > bid) pts = taken;
    else pts = -10 * (bid - taken);
    p.score = (p.score || 0) + pts;
    room.scores[i] += pts;
  }
  room.phase = 'scoring';
  broadcast(room);

  addTimer(room, () => {
    if (room.phase !== 'scoring') return;
    if (room.round < 7) {
      if (room.lastTrickWinner !== null) {
        room.dealer = room.lastTrickWinner;
      }
      room.round++;
      startRound(room);
    } else {
      room.phase = 'game_over';
      room.finished = true;
      recordStats(room);
      broadcast(room);
    }
  }, 2000);
}

function recordStats(room) {
  if (!room.finished) return;
  const teamA = room.scores[0] + room.scores[2];
  const teamB = room.scores[1] + room.scores[3];
  room.players.forEach((p) => {
    if (p.isBot) return;
    if (!p.name) return;
    const u = users[p.name];
    if (!u) return;
    u.games = (u.games || 0) + 1;
    u.points = (u.points || 0) + (room.scores[p.seat] || 0);
    const isTeamA = (p.seat === 0 || p.seat === 2);
    const won = isTeamA ? teamA >= teamB : teamB > teamA;
    if (won) u.wins = (u.wins || 0) + 1;
    saveJson(USERS_FILE, users);
  });
}

function removePlayerFromRoom(room, player) {
  if (!room || !player) return;
  const idx = room.players.findIndex(p => p === player);
  if (idx === -1) return;

  const wasOwner = room.ownerSeat === player.seat;
  room.players.splice(idx, 1);

  const hasBots = room.players.some(p => p.isBot);
  const humansLeft = room.players.filter(p => !p.isBot).length;

  if (room.players.length === 0 || (wasOwner && hasBots) || (hasBots && humansLeft === 0)) {
    if (room.emptyTimer) clearTimeout(room.emptyTimer);
    rooms.delete(room.code);
    broadcastRoomList();
    return;
  }

  if (room.players.length === 0) {
    if (wasOwner) room.ownerName = player.name;
    room.readySeats = [];
    if (room.emptyTimer) clearTimeout(room.emptyTimer);
    room.emptyTimer = setTimeout(() => {
      if (room.players.length === 0) {
        rooms.delete(room.code);
        broadcastRoomList();
      }
    }, EMPTY_ROOM_TIMEOUT);
    broadcastRoomList();
  } else {
    if (wasOwner) {
      room.ownerSeat = room.players[0].seat;
    }
    room.readySeats = [];
    broadcast(room);
    broadcastRoomList();
  }
}

wss.on('connection', (ws) => {
  let player = null;
  let room = null;
  let authName = null;
  ws._inLobby = false;

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    if (data.type === 'register') {
      const name = String(data.name || '').trim().slice(0, 14);
      const pass = String(data.pass || '').trim();
      if (!name || !pass) {
        ws.send(JSON.stringify({ type: 'auth_error', message: 'Введите имя и пароль' }));
        return;
      }
      if (users[name]) {
        ws.send(JSON.stringify({ type: 'auth_error', message: 'Имя уже занято' }));
        return;
      }
      users[name] = { pass, games: 0, wins: 0, points: 0, coins: 30, created: Date.now() };
      saveJson(USERS_FILE, users);
      authName = name;
      ws.send(JSON.stringify({ type: 'auth_ok', name }));
      return;
    }

    if (data.type === 'login') {
      const name = String(data.name || '').trim().slice(0, 14);
      const pass = String(data.pass || '').trim();
      const u = users[name];
      if (!u || u.pass !== pass) {
        ws.send(JSON.stringify({ type: 'auth_error', message: 'Неверное имя или пароль' }));
        return;
      }
      authName = name;
      ws.send(JSON.stringify({ type: 'auth_ok', name }));
      return;
    }

    if (data.type === 'lobby') {
      ws._inLobby = true;
      ws.send(JSON.stringify(roomListPayload()));
      return;
    }

    if (data.type === 'join') {
      if (!authName) {
        ws.send(JSON.stringify({ type: 'error', message: 'Сначала войдите' }));
        return;
      }
      if (room) return;
      const code = (data.code || '').toUpperCase().trim();
      if (!code) return;

      if (!rooms.has(code)) rooms.set(code, makeRoom(code));
      room = rooms.get(code);
      ws._inLobby = false;

      if (room.emptyTimer) {
        clearTimeout(room.emptyTimer);
        room.emptyTimer = null;
      }

      const existing = room.players.find(p => p.name === authName);
      if (existing) {
        existing.ws = ws;
        existing.connected = true;
        if (existing.disconnectTimer) {
          clearTimeout(existing.disconnectTimer);
          existing.disconnectTimer = null;
        }
        player = existing;
        broadcast(room);
        return;
      }

      if (room.players.length >= 4) {
        ws.send(JSON.stringify({ type: 'error', message: 'Комната заполнена' }));
        return;
      }

      let seat = 0;
      while (room.players.some(p => p.seat === seat)) seat++;

      player = {
        id: data.id || Math.random().toString(36).slice(2),
        name: authName,
        ws,
        seat,
        hand: [],
        bid: null,
        tricks: 0,
        score: 0,
        connected: true,
        disconnectTimer: null
      };
      room.players.push(player);

      if (room.players.length === 1) {
        room.ownerSeat = seat;
        if (!room.ownerName) room.ownerName = authName;
      }

      if (room.players.length === 4) {
        if (room.phase === 'game_over') {
          const allReady = room.players.every(p => (room.readySeats || []).includes(p.seat));
          if (allReady) {
            room.readySeats = [];
            room.round = 1;
            room.scores = [0, 0, 0, 0];
            room.dealer = Math.floor(Math.random() * 4);
            room.finished = false;
            startRound(room);
          } else {
            broadcast(room);
          }
          return;
        }
        if (room.phase !== 'waiting') {
          broadcast(room);
          return;
        }
        if (!room.paid) {
          const owner = room.players.find(p => p.seat === room.ownerSeat);
          const u = owner && !owner.isBot ? users[owner.name] : null;
          if (!u || (u.coins || 0) < 1) {
            ws.send(JSON.stringify({ type: 'error', message: 'У создателя комнаты недостаточно монет' }));
            room.players.pop();
            return;
          }
          u.coins = (u.coins || 0) - 1;
          saveJson(USERS_FILE, users);
          room.paid = true;
          globalStats.totalJoins = (globalStats.totalJoins || 0) + 1;
          globalStats.totalGames = (globalStats.totalGames || 0) + 1;
          saveJson(STATS_FILE, globalStats);
        }
        room.dealer = Math.floor(Math.random() * 4);
        room.finished = false;
        room.readySeats = [];
        startRound(room);
      } else {
        broadcast(room);
      }
      return;
    }

    if (data.type === 'addBot') {
      if (!room || !player) return;
      if (player.seat !== room.ownerSeat) {
        ws.send(JSON.stringify({ type: 'error', message: 'Добавлять ботов может только создатель' }));
        return;
      }
      if (room.players.length >= 4) {
        ws.send(JSON.stringify({ type: 'error', message: 'Комната заполнена' }));
        return;
      }
      let seat = 0;
      while (room.players.some(p => p.seat === seat)) seat++;
      const botNumber = room.players.filter(p => p.isBot).length + 1;
      const bot = {
        id: 'bot_' + Math.random().toString(36).slice(2),
        name: 'Бот ' + botNumber,
        ws: null,
        seat,
        hand: [],
        bid: null,
        tricks: 0,
        score: 0,
        connected: true,
        isBot: true,
        disconnectTimer: null
      };
      room.players.push(bot);

      if (room.players.length === 4 && room.phase === 'waiting') {
        if (!room.paid) {
          const owner = room.players.find(p => p.seat === room.ownerSeat);
          const u = owner && !owner.isBot ? users[owner.name] : null;
          if (!u || (u.coins || 0) < 1) {
            ws.send(JSON.stringify({ type: 'error', message: 'У создателя комнаты недостаточно монет' }));
            room.players.pop();
            return;
          }
          u.coins = (u.coins || 0) - 1;
          saveJson(USERS_FILE, users);
          room.paid = true;
          globalStats.totalJoins = (globalStats.totalJoins || 0) + 1;
          globalStats.totalGames = (globalStats.totalGames || 0) + 1;
          saveJson(STATS_FILE, globalStats);
        }
        room.dealer = Math.floor(Math.random() * 4);
        room.finished = false;
        room.readySeats = [];
        startRound(room);
      } else {
        broadcast(room);
      }
      return;
    }

    if (data.type === 'removeBot') {
      if (!room || !player) return;
      if (player.seat !== room.ownerSeat) {
        ws.send(JSON.stringify({ type: 'error', message: 'Убирать ботов может только создатель' }));
        return;
      }
      const botIdx = [...room.players].reverse().findIndex(p => p.isBot);
      if (botIdx === -1) return;
      const realIdx = room.players.length - 1 - botIdx;
      room.players.splice(realIdx, 1);
      broadcast(room);
      return;
    }

    if (!room || !player) {
      // no-op
    }

    if (data.type === 'chat') {
      if (!room || !player) return;
      const text = String(data.text || '').slice(0, 200).trim();
      if (!text) return;
      room.chat.push({ name: player.name, seat: player.seat, text, time: Date.now() });
      if (room.chat.length > 50) room.chat.shift();
      broadcast(room);
      return;
    }

    if (data.type === 'voice_offer' || data.type === 'voice_answer' || data.type === 'voice_ice') {
      if (!room || !player) return;
      const targetSeat = Number(data.to);
      const target = room.players.find(p => p.seat === targetSeat);
      if (!target || target.isBot || !target.ws || target.ws.readyState !== 1) return;
      target.ws.send(JSON.stringify({
        type: data.type,
        from: player.seat,
        sdp: data.sdp,
        candidate: data.candidate
      }));
      return;
    }

    if (data.type === 'bid') {
      if (!room || !player) return;
      if (room.phase !== 'bidding') return;
      if (player.bid !== null) return;
      const val = Number(data.value);
      if (isNaN(val) || val < 0 || val > 7) return;
      player.bid = val;
      clearTimers(room);

      if (room.players.every(p => p.bid !== null)) {
        room.bids = room.players.map(p => p.bid);
        room.phase = 'playing';
        room.turn = room.dealer;
        broadcast(room);
        schedulePlayTimeout(room);
        scheduleBotPlay(room);
      } else {
        broadcast(room);
        scheduleBidTimeout(room);
        scheduleBotBids(room);
      }
      return;
    }

    if (data.type === 'play') {
      if (!room || !player) return;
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

    if (data.type === 'leave') {
      if (room && player) {
        removePlayerFromRoom(room, player);
      }
      player = null;
      room = null;
      ws._inLobby = true;
      ws.send(JSON.stringify({ type: 'left' }));
      return;
    }

    if (data.type === 'endGame') {
      if (!room || !player) return;
      if (room.players.length > 1 && player.seat !== room.ownerSeat) {
        ws.send(JSON.stringify({ type: 'error', message: 'Завершить игру может только создатель комнаты' }));
        return;
      }
      clearTimers(room);
      room.phase = 'game_over';
      room.finished = true;
      recordStats(room);
      broadcast(room);
      return;
    }

    if (data.type === 'deleteRoom') {
      const code = (data.code || room?.code || '').toUpperCase();
      const target = rooms.get(code);
      if (!target) {
        ws.send(JSON.stringify(roomListPayload()));
        return;
      }
      const isOwnerInRoom = room && player && target === room && player.seat === target.ownerSeat;
      const isEmptyAndCreator = target.players.length === 0 && target.ownerName === authName;
      if (!isOwnerInRoom && !isEmptyAndCreator) {
        ws.send(JSON.stringify({ type: 'error', message: 'Удалить комнату может только создатель' }));
        return;
      }
      if (target.emptyTimer) clearTimeout(target.emptyTimer);
      for (const p of target.players) {
        if (!p.isBot && p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify({ type: 'left' }));
      }
      rooms.delete(code);
      broadcastRoomList();
      if (room === target) {
        room = null;
        player = null;
        ws._inLobby = true;
      }
      return;
    }

    if (data.type === 'rematch') {
      if (!room || !player) return;
      if (room.phase !== 'game_over') return;
      if (!room.readySeats.includes(player.seat)) {
        room.readySeats.push(player.seat);
      }
      const allReady = room.players.length === 4 &&
        room.players.every(p => room.readySeats.includes(p.seat));
      if (allReady) {
        room.readySeats = [];
        room.round = 1;
        room.scores = [0, 0, 0, 0];
        room.dealer = Math.floor(Math.random() * 4);
        room.finished = false;
        startRound(room);
      } else {
        broadcast(room);
      }
      return;
    }
  });

  ws.on('close', () => {
    if (player && room) {
      player.connected = false;
      broadcast(room);

      if (room.phase === 'waiting' || room.phase === 'game_over') {
        if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
        player.disconnectTimer = setTimeout(() => {
          if (!player.connected && room) {
            removePlayerFromRoom(room, player);
          }
        }, 60000);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Сервер запущен на порту ' + PORT));
