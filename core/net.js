/**
 * Client side of the relay protocol.
 *
 * Every sample carries the player slot assigned to its controller, allowing a
 * game to route input and feedback independently for up to eight phones.
 */
export class GameLink {
  constructor({ onOrientation, onCommand, onPresence, onRaceRoster, onRaceState, onRaceStart, onRaceFull, onRaceError, onRaceCharacterError, onPairReady, onPairController, onPairError, pairedOnly = false } = {}) {
    // eslint-disable-next-line no-undef
    this.socket = io({ transports: ['websocket', 'polling'] });
    this.controllers = 0;
    this.slots = [];
    this.rate = 0;
    this.raceRoom = null;
    this.raceName = 'Player';
    this.onRaceRoster = onRaceRoster;
    this.onRaceState = onRaceState;
    this.onRaceStart = onRaceStart;
    this.onRaceFull = onRaceFull;
    this.onRaceError = onRaceError;
    this.onRaceCharacterError = onRaceCharacterError;
    this.onPairReady = onPairReady;
    this.onPairController = onPairController;
    this.onPairError = onPairError;
    this.pairedOnly = pairedOnly;
    this.pairToken = null;

    this.socket.on('connect', () => {
      this.socket.emit('register', 'game');
      if (this.pairToken) this.socket.emit('pair-create', { token: this.pairToken });
      if (this.raceRoom) this.socket.emit('race-join', { room: this.raceRoom, name: this.raceName, character: this.raceCharacter || 'mario' });
    });
    this.socket.on('disconnect', () => {
      if (this.pairedOnly && this.onPairController)
        this.onPairController({ connected: false });
    });

    let samples = 0;
    let mark = performance.now();
    this.socket.on('orientation', (data) => {
      const now = performance.now();
      samples += 1;
      if (now - mark >= 1000) {
        this.rate = (samples * 1000) / (now - mark);
        samples = 0;
        mark = now;
      }
      if (!this.pairedOnly && onOrientation) onOrientation(data, data.slot ?? 0);
    });

    this.socket.on('command', (cmd) => {
      if (!this.pairedOnly && onCommand) onCommand(cmd, cmd.slot ?? 0);
    });
    this.socket.on('paired-orientation', (data) => onOrientation && onOrientation(data, 0));
    this.socket.on('paired-command', (cmd) => onCommand && onCommand(cmd, 0));
    this.socket.on('pair-ready', (payload) => this.onPairReady && this.onPairReady(payload));
    this.socket.on('pair-controller', (payload) => this.onPairController && this.onPairController(payload));
    this.socket.on('pair-error', (payload) => this.onPairError && this.onPairError(payload));
    this.socket.on('race-roster', (payload) => this.onRaceRoster && this.onRaceRoster(payload));
    this.socket.on('race-state', (state) => this.onRaceState && this.onRaceState(state));
    this.socket.on('race-start', (payload) => this.onRaceStart && this.onRaceStart(payload));
    this.socket.on('race-room-full', (payload) => this.onRaceFull && this.onRaceFull(payload));
    this.socket.on('race-join-error', (payload) => this.onRaceError && this.onRaceError(payload));
    this.socket.on('race-character-error', (payload) => this.onRaceCharacterError && this.onRaceCharacterError(payload));
    this.socket.on('race-left', (payload) => this.onRaceState && this.onRaceState({ ...payload, left: true }));

    this.socket.on('presence', (p) => {
      this.controllers = p.controller;
      this.slots = p.slots || [];
      if (onPresence) onPresence(p);
    });

    // Latency probe: the phone echoes these back so we can measure a true
    // round trip. One-way timestamps would need synchronised clocks across two
    // devices, which we do not have.
    this.pingCallbacks = new Map();
    this.socket.on('pong-probe', ({ id }) => {
      const started = this.pingCallbacks.get(id);
      if (started === undefined) return;
      this.pingCallbacks.delete(id);
      if (this.onLatency) this.onLatency(performance.now() - started);
    });
  }

  joinRace(room, name, character = 'mario') {
    this.raceRoom = String(room || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    this.raceName = String(name || 'Player').trim().slice(0, 20) || 'Player';
    this.raceCharacter = String(character || 'mario');
    if (this.socket.connected && this.raceRoom)
      this.socket.emit('race-join', { room: this.raceRoom, name: this.raceName, character: this.raceCharacter });
  }

  selectRaceCharacter(character) {
    this.raceCharacter = String(character || 'mario');
    if (this.raceRoom && this.socket.connected)
      this.socket.emit('race-character-select', { character: this.raceCharacter });
  }

  startRace() {
    if (this.raceRoom && this.socket.connected) this.socket.emit('race-start');
  }

  sendRaceState(state) {
    if (this.raceRoom && this.socket.connected) this.socket.emit('race-state', state);
  }

  feedback(msg) {
    this.socket.emit(this.pairedOnly ? 'paired-feedback' : 'feedback', msg);
  }

  createPairing() {
    if (!this.pairToken) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      this.pairToken = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
    if (this.socket.connected) this.socket.emit('pair-create', { token: this.pairToken });
    return this.pairToken;
  }

  /** Fire a round-trip probe; resolves via onLatency. */
  probeLatency() {
    const id = Math.floor(performance.now() * 1000) % 1e9;
    this.pingCallbacks.set(id, performance.now());
    this.socket.emit('ping-probe', { id });
    // Don't leak entries when a phone drops mid-probe.
    setTimeout(() => this.pingCallbacks.delete(id), 5000);
  }
}
