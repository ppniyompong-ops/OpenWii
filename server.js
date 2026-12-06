'use strict';

/**
 * OpenWii — LAN relay server.
 *
 * Serves the clients and pipes messages between them:
 *   /                     → game launcher
 *   /controller           → phone controller (the "remote", shared by all games)
 *   /games/<slug>/        → a game's PC client
 *
 * The server holds no game state. It is a dumb, low-latency switchboard so the
 * phone's orientation stream reaches the PC with as few hops as possible.
 */

const { exec } = require('child_process');
const express = require('express');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { ensureCert, localAddresses } = require('./scripts/gen-cert');

const PORT = Number(process.env.PORT) || 8443;
const FORCE_HTTP = process.env.HTTP === '1';
const GAMES_DIR = path.join(__dirname, 'games');

const app = express();
// no-cache (NOT no-store): browsers must revalidate every file against its
// ETag on each load, so a plain reload after a git pull always runs current
// code — while unchanged files still come back as cheap 304s. Heuristic
// freshness on module scripts otherwise happily serves a stale game.js.
const NO_CACHE = { setHeaders: (res) => res.set('Cache-Control', 'no-cache') };
// Keep the shared remote pinned to its one source and never let iOS retain a
// stale copy when the player returns to /controller or reloads the page.
app.get(['/controller', '/controller/'], (req, res) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'controller.html'));
});
app.get('/controller.js', (req, res) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'controller.js'));
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], ...NO_CACHE }));
app.use('/games', (req, res, next) => {
  if (req.path !== '/mario-kart' && !req.path.startsWith('/mario-kart/')) return res.sendStatus(404);
  next();
}, express.static(GAMES_DIR, { extensions: ['html'], ...NO_CACHE }));
// The shared motion engine, imported directly by games as ES modules.
app.use('/core', express.static(path.join(__dirname, 'core'), NO_CACHE));
// Three.js straight from node_modules — no build step, no bundler.
app.use('/vendor/three', express.static(path.join(__dirname, 'node_modules', 'three', 'build')));
app.use('/vendor/three-examples', express.static(path.join(__dirname, 'node_modules', 'three', 'examples', 'jsm')));
app.use('/assets', express.static(path.join(__dirname, 'assets'), NO_CACHE));
// Optional audio overrides. Gitignored: nothing copyrighted ships by default.
app.use('/audio', express.static(path.join(__dirname, 'audio'), { fallthrough: true }));

/**
 * Discover games from disk rather than a hardcoded list: a game is any folder
 * under games/ with an index.html. Dropping in a new folder is the whole
 * install step.
 *
 * game.json may set `hidden: true` to keep a game off the menu (still
 * reachable by URL) and `order` (lower first) to pin its menu position;
 * unordered games follow alphabetically.
 */
function listGames() {
  let entries;
  try {
    entries = fs.readdirSync(GAMES_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((e) => e.isDirectory() && e.name === 'mario-kart' && fs.existsSync(path.join(GAMES_DIR, e.name, 'index.html')))
    .map((e) => {
      const meta = { title: e.name, tagline: '', emoji: '🎮' };
      try {
        Object.assign(meta, JSON.parse(fs.readFileSync(path.join(GAMES_DIR, e.name, 'game.json'), 'utf8')));
      } catch { /* game.json is optional */ }
      return { slug: e.name, url: `/games/${e.name}/`, ...meta };
    })
    .filter((g) => !g.hidden)
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.title.localeCompare(b.title));
}

app.get('/api/games', (_req, res) => res.json(listGames()));

/**
 * A fresh id per server run. Clients tie their saved calibration to it, so
 * calibration happens once when you `npm start` and is then inherited by every
 * page for the life of that run — restart the server and you calibrate again.
 */
const BOOT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
app.get('/api/session', (_req, res) => res.json({ bootId: BOOT_ID }));

const tls = FORCE_HTTP ? null : ensureCert();
const server = tls ? https.createServer(tls, app) : http.createServer(app);
const scheme = tls ? 'https' : 'http';

const lanIp = localAddresses()[0] || 'localhost';
const externalUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
const publicBaseUrl = externalUrl ? new URL(externalUrl).origin : null;
const controllerUrl = publicBaseUrl
  ? `${publicBaseUrl}/controller`
  : `${scheme}://${lanIp}:${PORT}/controller`;

// The PC client fetches this to render a scannable join code.
app.get('/api/pairing', async (req, res) => {
  try {
    const pairToken = String(req.query.token || '').trim();
    if (pairToken && !/^[a-f0-9]{32}$/i.test(pairToken))
      return res.status(400).json({ error: 'Invalid pairing token' });
    const url = new URL(controllerUrl);
    if (pairToken) url.searchParams.set('pair', pairToken);
    res.set('Cache-Control', 'no-store, max-age=0');
    const qr = await QRCode.toDataURL(url.href, {
      margin: 1,
      width: 320,
      color: { dark: '#0b0e14', light: '#ffffff' },
    });
    res.json({ url: url.href, qr });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const io = new Server(server, {
  // Orientation samples are tiny and constant; skip the polling handshake.
  transports: ['websocket', 'polling'],
  pingInterval: 10000,
  pingTimeout: 5000,
  cors: { origin: '*' },
});

/** socket.id → 'game' | 'controller' */
const roles = new Map();
const pairedControllerSockets = new Set();
const pairTokenByController = new Map();
const pairedGameByController = new Map();
const controllerByPairedGame = new Map();
const pairTokenByGame = new Map();
const gameByPairToken = new Map();

function countOf(role) {
  let n = 0;
  for (const r of roles.values()) if (r === role) n += 1;
  return n;
}

/**
 * Each phone keeps a stable player slot so games can route input and feedback
 * to the right driver.
 */
const MAX_PLAYERS = 8;
const slots = new Array(MAX_PLAYERS).fill(null);   // index → socket.id

function assignSlot(socketId) {
  const free = slots.indexOf(null);
  if (free === -1) return -1;
  slots[free] = socketId;
  return free;
}

function releaseSlot(socketId) {
  const i = slots.indexOf(socketId);
  if (i !== -1) slots[i] = null;
}

const slotOf = (socketId) => slots.indexOf(socketId);

// Online race relay: a room has a hard 12-driver cap. Each browser keeps its
// own camera and local simulation; only driver transforms are relayed.
const MAX_RACE_PLAYERS = 8;
const RACE_CHARACTERS = ["mario", "luigi", "peach", "yoshi", "toad", "bowser", "donkey-kong", "koopa"];
const racePlayers = new Map(); // socket.id -> { room, name, character, state }
const raceRoomName = (room) => "race:" + room;
function raceRoster(room) {
  return [...racePlayers.entries()]
    .filter(([, player]) => player.room === room)
    .map(([id, player]) => ({
      id, name: player.name, character: player.character, state: player.state
    }));
}
function emitRaceRoster(room) {
  io.to(raceRoomName(room)).emit("race-roster", {
    room, max: MAX_RACE_PLAYERS, players: raceRoster(room)
  });
}


function broadcastPresence() {
  let unpairedControllers = 0;
  for (const [id, role] of roles)
    if (role === 'controller' && !pairedControllerSockets.has(id)) unpairedControllers += 1;
  io.emit('presence', {
    game: countOf('game'),
    controller: unpairedControllers,
    slots: slots.map((id, i) => ({ slot: i, occupied: id !== null })),
  });
}

function unbindPairedController(controllerId, notifyController = true) {
  const gameId = pairedGameByController.get(controllerId);
  if (!gameId) return;
  pairedGameByController.delete(controllerId);
  if (controllerByPairedGame.get(gameId) === controllerId)
    controllerByPairedGame.delete(gameId);
  io.sockets.sockets.get(gameId)?.emit('pair-controller', { connected: false });
  if (notifyController)
    io.sockets.sockets.get(controllerId)?.emit('pair-status', { connected: false });
}

function bindPairedController(controllerId, gameId) {
  const controller = io.sockets.sockets.get(controllerId);
  const game = io.sockets.sockets.get(gameId);
  if (!controller || !game || roles.get(controllerId) !== 'controller' || roles.get(gameId) !== 'game') return false;
  if (controllerByPairedGame.has(gameId) && controllerByPairedGame.get(gameId) !== controllerId) {
    controller.emit('pair-error', { reason: 'screen-already-paired' });
    return false;
  }
  pairedGameByController.set(controllerId, gameId);
  controllerByPairedGame.set(gameId, controllerId);
  controller.emit('slot', { slot: 0, paired: true });
  controller.emit('pair-status', { connected: true });
  game.emit('pair-controller', { connected: true });
  return true;
}

function clearGamePairing(gameId) {
  const token = pairTokenByGame.get(gameId);
  const controllerId = controllerByPairedGame.get(gameId);
  if (controllerId) unbindPairedController(controllerId);
  if (token) gameByPairToken.delete(token);
  pairTokenByGame.delete(gameId);
}

io.on('connection', (socket) => {
  socket.on('pair-create', (payload = {}) => {
    if (roles.get(socket.id) !== 'game') return;
    const token = String(payload && typeof payload === 'object' ? payload.token || '' : '').trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(token)) {
      socket.emit('pair-error', { reason: 'invalid-token' });
      return;
    }
    const claimedBy = gameByPairToken.get(token);
    if (claimedBy && claimedBy !== socket.id) {
      socket.emit('pair-error', { reason: 'token-in-use' });
      return;
    }
    clearGamePairing(socket.id);
    pairTokenByGame.set(socket.id, token);
    gameByPairToken.set(token, socket.id);
    socket.emit('pair-ready', { token });
    const waiting = [...pairTokenByController.entries()].find(([controllerId, value]) =>
      value === token && pairedControllerSockets.has(controllerId) && !pairedGameByController.has(controllerId));
    if (waiting) bindPairedController(waiting[0], socket.id);
  });

  socket.on("race-join", (payload = {}) => {
    if (roles.get(socket.id) !== "game") return;
    const room = String(payload.room || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
    if (!room) return socket.emit("race-join-error", { message: "Invalid room code" });
    const name = String(payload.name || "Player").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 20) || "Player";
    const requestedCharacter = RACE_CHARACTERS.includes(payload.character) ? payload.character : "mario";
    const current = racePlayers.get(socket.id);
    if (current && current.room === room) {
      current.name = name;
      if (RACE_CHARACTERS.includes(requestedCharacter) &&
          !raceRoster(room).some(p => p.id !== socket.id && p.character === requestedCharacter))
        current.character = requestedCharacter;
      socket.emit("race-roster", { room, max: MAX_RACE_PLAYERS, players: raceRoster(room) });
      emitRaceRoster(room);
      return;
    }
    if (current) {
      socket.leave(raceRoomName(current.room));
      racePlayers.delete(socket.id);
      emitRaceRoster(current.room);
    }
    const occupied = new Set(raceRoster(room).map(p => p.character));
    const character = occupied.has(requestedCharacter)
      ? RACE_CHARACTERS.find(id => !occupied.has(id))
      : requestedCharacter;
    if (raceRoster(room).length >= MAX_RACE_PLAYERS || !character) {
      socket.emit("race-room-full", { room, max: MAX_RACE_PLAYERS });
      return;
    }
    racePlayers.set(socket.id, { room, name, character, state: null });
    socket.join(raceRoomName(room));
    socket.emit("race-roster", { room, max: MAX_RACE_PLAYERS, players: raceRoster(room) });
    emitRaceRoster(room);
    console.log(`[race] ${name} joined ${room} (${raceRoster(room).length}/${MAX_RACE_PLAYERS})`);
  });

  socket.on("race-character-select", (payload = {}) => {
    const player = racePlayers.get(socket.id);
    if (!player) return;
    const character = String(payload.character || "");
    if (!RACE_CHARACTERS.includes(character)) return;
    const conflict = raceRoster(player.room).find(p => p.id !== socket.id && p.character === character);
    if (conflict) {
      socket.emit("race-character-error", {
        character, assigned: player.character, occupiedBy: conflict.name
      });
      return;
    }
    player.character = character;
    emitRaceRoster(player.room);
  });

  socket.on("race-start", () => {
    const player = racePlayers.get(socket.id);
    if (player) socket.to(raceRoomName(player.room)).emit("race-start", { from: player.name });
  });

  socket.on("race-state", (state = {}) => {
    const player = racePlayers.get(socket.id);
    if (!player || !state || !["x", "y", "z", "heading"].every(k => Number.isFinite(state[k]))) return;
    player.state = {
      x: Math.max(-10000, Math.min(10000, state.x)),
      y: Math.max(-1000, Math.min(1000, state.y)),
      z: Math.max(-10000, Math.min(10000, state.z)),
      heading: state.heading,
      character: String(state.character || "mario").slice(0, 24),
      color: /^#[0-9a-f]{6}$/i.test(state.color) ? state.color : "#55c8ff"
    };
    socket.to(raceRoomName(player.room)).emit("race-state", {
      id: socket.id, name: player.name, ...player.state
    });
  });

  socket.on('register', (registration) => {
    const details = registration && typeof registration === 'object' ? registration : {};
    const role = typeof registration === 'string' ? registration : details.role;
    if (role !== 'game' && role !== 'controller') return;
    roles.set(socket.id, role);

    if (role === 'controller') {
      const pairToken = String(details.pairToken || '').trim().toLowerCase();
      if (pairToken) {
        pairedControllerSockets.add(socket.id);
        if (!/^[a-f0-9]{32}$/.test(pairToken)) {
          socket.emit('pair-error', { reason: 'invalid-token' });
          broadcastPresence();
          return;
        }
        pairTokenByController.set(socket.id, pairToken);
        const gameId = gameByPairToken.get(pairToken);
        if (gameId) {
          if (bindPairedController(socket.id, gameId))
            console.log(`[io] remote paired to screen (${socket.id})`);
        } else {
          socket.emit('pair-status', { connected: false });
        }
        broadcastPresence();
        return;
      }
      socket.join(role);
      const slot = assignSlot(socket.id);
      if (slot === -1) {
        socket.emit('slot-denied', { reason: 'all player slots full', max: MAX_PLAYERS });
        console.log(`[io] controller rejected — ${MAX_PLAYERS} slots full (${socket.id})`);
        return;
      }
      socket.emit('slot', { slot });
      console.log(`[io] controller connected as player ${slot + 1} (${socket.id})`);
    } else {
      socket.join(role);
      console.log(`[io] game connected (${socket.id})`);
    }
    broadcastPresence();
  });

  // Latency probe. Echoed straight back so the game can measure a true round
  // trip — a one-way timestamp would need synchronised clocks across devices.
  socket.on('ping-probe', (data) => socket.to('controller').emit('ping-probe', data));
  socket.on('pong-probe', (data) => socket.to('game').emit('pong-probe', data));

  // Phone → PC.
  //
  // NOT volatile. Socket.IO discards volatile packets whenever the transport
  // reports itself unwritable, which on the long-polling transport is most of
  // the time — so a connection that falls back to polling (easy to trigger with
  // a self-signed cert) drops effectively the entire orientation stream while
  // ordinary emits still get through. That failure is invisible: the phone
  // connects, commands work, and the blade simply never moves. The payload is
  // ~100 bytes at 60Hz; the rate cap on the sender is the real backpressure.
  socket.on('orientation', (data) => {
    if (pairedControllerSockets.has(socket.id)) return;
    socket.to('game').emit('orientation', { ...data, slot: slotOf(socket.id) });
  });

  socket.on('paired-orientation', (data) => {
    const gameId = pairedGameByController.get(socket.id);
    if (gameId && data && typeof data === 'object')
      io.to(gameId).emit('paired-orientation', { ...data, slot: 0 });
  });

  socket.on('motion', (data) => {
    if (pairedControllerSockets.has(socket.id)) return;
    socket.to('game').emit('motion', { ...data, slot: slotOf(socket.id) });
  });

  socket.on('paired-motion', (data) => {
    const gameId = pairedGameByController.get(socket.id);
    if (gameId && data && typeof data === 'object')
      io.to(gameId).emit('paired-motion', { ...data, slot: 0 });
  });

  // Phone → PC control actions: calibrate, start, pause, sensitivity nudges.
  socket.on('command', (data) => {
    if (pairedControllerSockets.has(socket.id)) return;
    socket.to('game').emit('command', { ...data, slot: slotOf(socket.id) });
  });

  socket.on('paired-command', (data) => {
    const gameId = pairedGameByController.get(socket.id);
    if (gameId && data && typeof data === 'object')
      io.to(gameId).emit('paired-command', { ...data, slot: 0 });
  });

  // PC → phone feedback: hits (haptics), score, game state.
  //
  // A message with a `slot` goes to that one phone only — e.g. a multiplayer
  // slice should buzz the hand that swung it, not every hand in the lobby.
  // Anything without a slot broadcasts to every controller, unchanged from
  // before slots existed — every existing single-player game's feedback
  // calls omit it, so this is purely additive.
  socket.on('feedback', (data) => {
    if (typeof data.slot === 'number' && slots[data.slot]) {
      io.to(slots[data.slot]).emit('feedback', data);
    } else {
      socket.to('controller').emit('feedback', data);
    }
  });

  socket.on('paired-feedback', (data) => {
    if (roles.get(socket.id) !== 'game') return;
    const controllerId = controllerByPairedGame.get(socket.id);
    if (controllerId) io.to(controllerId).emit('paired-feedback', data);
  });

  socket.on('disconnect', () => {
    const racePlayer = racePlayers.get(socket.id);
    if (racePlayer) {
      racePlayers.delete(socket.id);
      socket.to(raceRoomName(racePlayer.room)).emit("race-left", { id: socket.id });
      emitRaceRoster(racePlayer.room);
    }
    const role = roles.get(socket.id);
    if (role === 'game') clearGamePairing(socket.id);
    if (pairedControllerSockets.has(socket.id)) unbindPairedController(socket.id, false);
    pairedControllerSockets.delete(socket.id);
    pairTokenByController.delete(socket.id);
    roles.delete(socket.id);
    releaseSlot(socket.id);
    if (role) console.log(`[io] ${role} disconnected (${socket.id})`);
    broadcastPresence();
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const line = '─'.repeat(52);
  console.log(`\n${line}`);
  console.log('  🕹  OpenWii — your phone is the remote');
  console.log(line);
  console.log(`  Launcher      ${publicBaseUrl || `${scheme}://localhost:${PORT}/`}`);
  console.log(`  Phone remote  ${controllerUrl}`);
  const games = listGames();
  console.log(`\n  ${games.length} game${games.length === 1 ? '' : 's'}:`);
  for (const g of games) console.log(`    ${g.emoji}  ${g.title}  →  ${g.url}`);
  if (!tls && !publicBaseUrl) {
    console.log('\n  ⚠  Running plain HTTP. Phone sensors will NOT work off');
    console.log('     localhost — browsers gate the IMU behind a secure context.');
  } else if (!tls) {
    console.log('\n  🔒  HTTPS is provided by the public tunnel.');
  } else {
    console.log('\n  ⚠  Self-signed cert: the phone will show a warning once.');
    console.log('     Tap Advanced → Proceed. Sensors need HTTPS to unlock.');
  }

  // One command, whole console: npm start also opens the TV browser — its
  // own Chrome profile so the autoplay flag genuinely applies (handing the
  // URL to an already-running Chrome silently drops process flags).
  // HTTP dev mode and NO_OPEN=1 skip this.
  if (tls && process.platform === 'darwin' && !process.env.NO_OPEN) {
    exec('open -na "Google Chrome" --args'
      + ' --user-data-dir="$HOME/.openwii-chrome" --no-first-run --no-default-browser-check'
      + ` --autoplay-policy=no-user-gesture-required --new-window https://localhost:${PORT}/`);
    console.log('\n  📺 Opening the console in Chrome (autoplay enabled)…');
    console.log('     Skip with NO_OPEN=1 npm start.');
  }
  console.log(`${line}\n`);
});
