// Break-time minigames (free roam in the classroom only):
//   pong      1v1 or vs-bot ping pong at the break-corner table
//   chess     2-player chess with 5-minute clocks at the left lounge sofa
//   connect4  2-player Connect Four at the right lounge sofa
//   arcade    solo pixel Snake at the arcade machine (unlocked at Class Lv 3)
//
// Everything here is purely for fun: zero class points, and every match closes
// automatically the moment the teacher leaves free roam or opens a door.

import { initialChess, applyChessMove } from '../public/js/shared/chess.js';
import { ROOMS, BASE } from '../public/js/shared/rooms.js';
import { clamp } from '../public/js/shared/util.js';

const PONG_WIN = 5;
const PONG_HALF_PAD = 0.12;
const PONG_PAD_X = 0.06;
const PONG_TICK_MS = 50; // 20 Hz, only runs while a rally is live
const CHESS_CLOCK_MS = 5 * 60_000;
const C4_ROWS = 6;
const C4_COLS = 7;

// Server-side reach checks for joining each break-corner station (with slight walk-lag margin).
const STATION_REACH = {
  pong: { spot: ROOMS[BASE].pongSpot, reach: 3.0 },
  chess: { spot: ROOMS[BASE].chessSpot, reach: 2.5 },
  connect4: { spot: ROOMS[BASE].connect4Spot, reach: 2.5 },
  arcade: { spot: ROOMS[BASE].arcadeSpot, reach: 2.2 },
};

function emptyC4() {
  return Array.from({ length: C4_ROWS }, () => Array(C4_COLS).fill(null));
}

/** Return the 4 winning [r, c] cells if `color` just connected four, else null. */
export function findConnect4Win(grid, color) {
  const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  for (let r = 0; r < C4_ROWS; r++) {
    for (let c = 0; c < C4_COLS; c++) {
      if (grid[r][c] !== color) continue;
      for (const [dr, dc] of dirs) {
        const cells = [[r, c]];
        for (let k = 1; k < 4; k++) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (grid[nr]?.[nc] === color) cells.push([nr, nc]);
          else break;
        }
        if (cells.length === 4) return cells;
      }
    }
  }
  return null;
}

export class Minigames {
  constructor(game) {
    this.game = game;
    this.pongTimer = null;
    this.chessTimer = null;
    this.pongListeners = new Set();
    this.arcadePlayers = new Set();
    this.arcadeScores = []; // [{ pid, name, score }] top 5 this session
    this.pong = this.freshPong();
    this.chess = this.freshChess();
    this.connect4 = this.freshConnect4();
  }

  freshPong() {
    return {
      status: 'idle', // 'idle' | 'bot' | 'live' | 'over'
      seats: { left: null, right: null },
      spectators: new Set(),
      paddles: { left: 0.5, right: 0.5 },
      ball: { x: 0.5, y: 0.5, vx: 0, vy: 0 },
      score: { left: 0, right: 0 },
      winner: null,
      serveWait: 0,
    };
  }

  freshChess() {
    return {
      status: 'idle', // 'idle' | 'waiting' | 'live' | 'over'
      seats: { w: null, b: null },
      spectators: new Set(),
      state: initialChess(),
      clocks: { w: CHESS_CLOCK_MS, b: CHESS_CLOCK_MS },
      turnAt: null,
      drawOffer: null,
      reason: null,
      winner: null,
    };
  }

  freshConnect4() {
    return {
      status: 'idle', // 'idle' | 'waiting' | 'live' | 'over'
      seats: { r: null, y: null },
      spectators: new Set(),
      grid: emptyC4(),
      turn: 'r',
      winner: null,
      winCells: [],
      last: null,
      reason: null,
    };
  }

  onPong(fn) {
    this.pongListeners.add(fn);
    return () => this.pongListeners.delete(fn);
  }

  emitPong() {
    const frame = this.pongFrame();
    this.pongListeners.forEach((fn) => fn(frame));
  }

  dispose() {
    clearInterval(this.pongTimer);
    clearInterval(this.chessTimer);
    this.pongTimer = null;
    this.chessTimer = null;
  }

  /** Close every active game immediately (called when leaving free roam or the classroom). */
  reset() {
    const hadAny =
      this.pong.status !== 'idle' ||
      this.pong.spectators.size > 0 ||
      this.chess.status !== 'idle' ||
      this.chess.spectators.size > 0 ||
      this.connect4.status !== 'idle' ||
      this.connect4.spectators.size > 0 ||
      this.arcadePlayers.size > 0;
    this.dispose();
    this.pong = this.freshPong();
    this.chess = this.freshChess();
    this.connect4 = this.freshConnect4();
    this.arcadePlayers.clear();
    if (hadAny) this.game.changed();
  }

  /** Which minigame a player is actively seated in (or null). Used to shield them from bonks. */
  playingKind(pid) {
    if (this.pong.seats.left === pid || this.pong.seats.right === pid) return 'pong';
    if (this.chess.seats.w === pid || this.chess.seats.b === pid) return 'chess';
    if (this.connect4.seats.r === pid || this.connect4.seats.y === pid) return 'connect4';
    if (this.arcadePlayers.has(pid)) return 'arcade';
    return null;
  }

  /** Which minigame modal this player is currently in (playing or spectating). */
  openKind(pid) {
    const active = this.playingKind(pid);
    if (active) return active;
    if (this.pong.spectators.has(pid)) return 'pong';
    if (this.chess.spectators.has(pid)) return 'chess';
    if (this.connect4.spectators.has(pid)) return 'connect4';
    return null;
  }

  isPlaying(pid) {
    return this.openKind(pid) !== null;
  }

  /** Leave whatever minigame `pid` is playing or watching. */
  removePlayer(pid) {
    let touched = false;
    if (this.arcadePlayers.delete(pid)) touched = true;

    // Pong
    if (this.pong.spectators.delete(pid)) touched = true;
    if (this.pong.seats.left === pid || this.pong.seats.right === pid) {
      touched = true;
      if (this.pong.seats.left === pid) this.pong.seats.left = null;
      if (this.pong.seats.right === pid) this.pong.seats.right = null;
      // If one player remains, promote them to left and switch to bot practice.
      const remaining = this.pong.seats.left || this.pong.seats.right;
      if (remaining) {
        this.pong.seats = { left: remaining, right: null };
        this.startPong('bot');
      } else {
        this.stopPong();
        const specs = this.pong.spectators;
        this.pong = this.freshPong();
        this.pong.spectators = specs;
      }
    }

    // Chess
    if (this.chess.spectators.delete(pid)) touched = true;
    if (this.chess.seats.w === pid || this.chess.seats.b === pid) {
      touched = true;
      const side = this.chess.seats.w === pid ? 'w' : 'b';
      const other = side === 'w' ? 'b' : 'w';
      this.chess.seats[side] = null;
      if (this.chess.status === 'live' && this.chess.seats[other]) {
        this.finishChess(other, 'left');
      } else if (!this.chess.seats.w && !this.chess.seats.b) {
        this.stopChessClock();
        const specs = this.chess.spectators;
        this.chess = this.freshChess();
        this.chess.spectators = specs;
      } else {
        this.stopChessClock();
        this.chess.status = 'waiting';
        this.chess.drawOffer = null;
      }
    }

    // Connect Four
    if (this.connect4.spectators.delete(pid)) touched = true;
    if (this.connect4.seats.r === pid || this.connect4.seats.y === pid) {
      touched = true;
      const side = this.connect4.seats.r === pid ? 'r' : 'y';
      const other = side === 'r' ? 'y' : 'r';
      this.connect4.seats[side] = null;
      if (this.connect4.status === 'live' && this.connect4.seats[other]) {
        this.connect4.status = 'over';
        this.connect4.winner = other;
        this.connect4.reason = 'left';
      } else if (!this.connect4.seats.r && !this.connect4.seats.y) {
        const specs = this.connect4.spectators;
        this.connect4 = this.freshConnect4();
        this.connect4.spectators = specs;
      } else {
        this.connect4.status = 'waiting';
      }
    }

    if (touched) this.game.changed();
  }

  /** Entry point for POST /api/minigame. */
  handle(p, body = {}) {
    const { kind, op } = body;
    if (op === 'leave') {
      this.removePlayer(p.id);
      return { ok: true };
    }
    if (this.game.mode !== 'free' || this.game.room !== BASE) {
      throw new Error('Minigames are for break time in the classroom');
    }
    if (this.game.isKo(p)) throw new Error('Respawning...');
    if (op === 'join') {
      const st = STATION_REACH[kind];
      if (st && Math.hypot(p.x - st.spot.x, p.y - st.spot.y) > st.reach) {
        throw new Error('Walk up to the table first');
      }
    }

    if (kind === 'pong') return this.handlePong(p, body);
    if (kind === 'chess') return this.handleChess(p, body);
    if (kind === 'connect4') return this.handleConnect4(p, body);
    if (kind === 'arcade') return this.handleArcade(p, body);
    throw new Error('Unknown minigame');
  }

  // ---- Ping Pong --------------------------------------------------------------------

  servePong(dir = Math.random() < 0.5 ? 1 : -1) {
    const angle = (Math.random() - 0.5) * 0.7;
    const speed = 0.65;
    this.pong.ball = {
      x: 0.5,
      y: 0.5,
      vx: Math.cos(angle) * speed * dir,
      vy: Math.sin(angle) * speed,
    };
    this.pong.serveWait = 0.6;
  }

  startPong(mode) {
    this.pong.status = mode;
    this.pong.paddles = { left: 0.5, right: 0.5 };
    this.pong.score = { left: 0, right: 0 };
    this.pong.winner = null;
    this.servePong(1);
    if (!this.pongTimer) {
      this.pongTimer = setInterval(() => this.stepPong(PONG_TICK_MS / 1000), PONG_TICK_MS);
    }
  }

  stopPong() {
    clearInterval(this.pongTimer);
    this.pongTimer = null;
  }

  handlePong(p, body) {
    const op = body.op;
    if (op === 'join') {
      if (this.openKind(p.id) !== 'pong') this.removePlayer(p.id);
      const { seats } = this.pong;
      if (seats.left === p.id || seats.right === p.id) return { ok: true };
      this.pong.spectators.delete(p.id);
      if (!seats.left) {
        seats.left = p.id;
        this.startPong(seats.right ? 'live' : 'bot');
      } else if (!seats.right) {
        seats.right = p.id;
        this.startPong('live');
      } else {
        this.pong.spectators.add(p.id);
      }
      this.game.changed();
      return { ok: true };
    }
    if (op === 'paddle') {
      const y = clamp(Number(body.y), PONG_HALF_PAD, 1 - PONG_HALF_PAD);
      if (!Number.isFinite(y)) return { ok: false };
      if (this.pong.seats.left === p.id) this.pong.paddles.left = y;
      else if (this.pong.seats.right === p.id) this.pong.paddles.right = y;
      else return { ok: false };
      return { ok: true };
    }
    if (op === 'rematch') {
      if (this.pong.seats.left !== p.id && this.pong.seats.right !== p.id) throw new Error('Not at the table');
      this.startPong(this.pong.seats.left && this.pong.seats.right ? 'live' : 'bot');
      this.game.changed();
      return { ok: true };
    }
    throw new Error('Unknown ping pong action');
  }

  stepPong(dt) {
    const pg = this.pong;
    if (pg.status !== 'bot' && pg.status !== 'live') {
      this.stopPong();
      return;
    }
    if (this.game.mode !== 'free' || this.game.room !== BASE) {
      this.reset();
      return;
    }

    // Chill bot opponent on the right when playing solo.
    if (pg.status === 'bot') {
      const target = pg.ball.vx > 0 ? pg.ball.y : 0.5;
      const diff = target - pg.paddles.right;
      const maxStep = 0.62 * dt; // fair speed so players can beat it with angled shots
      pg.paddles.right = clamp(pg.paddles.right + clamp(diff, -maxStep, maxStep), PONG_HALF_PAD, 1 - PONG_HALF_PAD);
    }

    if (pg.serveWait > 0) {
      pg.serveWait = Math.max(0, pg.serveWait - dt);
      this.emitPong();
      return;
    }

    const b = pg.ball;
    b.x += b.vx * dt;
    b.y += b.vy * dt;

    // Top and bottom walls
    if (b.y <= 0.03) {
      b.y = 0.03;
      b.vy = Math.abs(b.vy);
    } else if (b.y >= 0.97) {
      b.y = 0.97;
      b.vy = -Math.abs(b.vy);
    }

    // Left paddle collision
    if (b.vx < 0 && b.x <= PONG_PAD_X + 0.025 && b.x >= PONG_PAD_X - 0.04) {
      const hit = (b.y - pg.paddles.left) / PONG_HALF_PAD;
      if (Math.abs(hit) <= 1.15) {
        const speed = Math.min(1.25, Math.hypot(b.vx, b.vy) * 1.05);
        const angle = clamp(hit, -1, 1) * 0.85;
        b.x = PONG_PAD_X + 0.026;
        b.vx = Math.cos(angle) * speed;
        b.vy = Math.sin(angle) * speed;
      }
    }

    // Right paddle collision
    if (b.vx > 0 && b.x >= 1 - PONG_PAD_X - 0.025 && b.x <= 1 - PONG_PAD_X + 0.04) {
      const hit = (b.y - pg.paddles.right) / PONG_HALF_PAD;
      if (Math.abs(hit) <= 1.15) {
        const speed = Math.min(1.25, Math.hypot(b.vx, b.vy) * 1.05);
        const angle = clamp(hit, -1, 1) * 0.85;
        b.x = 1 - PONG_PAD_X - 0.026;
        b.vx = -Math.cos(angle) * speed;
        b.vy = Math.sin(angle) * speed;
      }
    }

    // Scoring
    if (b.x < 0 || b.x > 1) {
      const scorer = b.x > 1 ? 'left' : 'right';
      pg.score[scorer] += 1;
      if (pg.score[scorer] >= PONG_WIN) {
        pg.status = 'over';
        pg.winner = scorer;
        b.x = 0.5;
        b.y = 0.5;
        b.vx = 0;
        b.vy = 0;
        this.stopPong();
      } else {
        this.servePong(scorer === 'left' ? -1 : 1);
      }
      this.game.changed();
    }
    this.emitPong();
  }

  pongFrame() {
    const pg = this.pong;
    return {
      status: pg.status,
      paddles: { left: +pg.paddles.left.toFixed(3), right: +pg.paddles.right.toFixed(3) },
      ball: [+pg.ball.x.toFixed(3), +pg.ball.y.toFixed(3)],
      score: pg.score,
      winner: pg.winner,
    };
  }

  // ---- Chess ------------------------------------------------------------------------

  startChess() {
    const ch = this.chess;
    ch.status = 'live';
    ch.state = initialChess();
    ch.clocks = { w: CHESS_CLOCK_MS, b: CHESS_CLOCK_MS };
    ch.turnAt = Date.now();
    ch.drawOffer = null;
    ch.reason = null;
    ch.winner = null;
    if (!this.chessTimer) {
      this.chessTimer = setInterval(() => this.checkChessClock(), 1000);
    }
  }

  stopChessClock() {
    clearInterval(this.chessTimer);
    this.chessTimer = null;
    this.chess.turnAt = null;
  }

  finishChess(winner, reason) {
    this.stopChessClock();
    this.chess.status = 'over';
    this.chess.winner = winner;
    this.chess.reason = reason;
    this.chess.drawOffer = null;
  }

  checkChessClock() {
    const ch = this.chess;
    if (ch.status !== 'live' || !ch.turnAt) {
      this.stopChessClock();
      return false;
    }
    const turn = ch.state.turn;
    const left = ch.clocks[turn] - (Date.now() - ch.turnAt);
    if (left <= 0) {
      ch.clocks[turn] = 0;
      this.finishChess(turn === 'w' ? 'b' : 'w', 'timeout');
      this.game.changed();
      return true;
    }
    return false;
  }

  handleChess(p, body) {
    const ch = this.chess;
    const op = body.op;
    if (op === 'join') {
      if (this.openKind(p.id) !== 'chess') this.removePlayer(p.id);
      if (ch.seats.w === p.id || ch.seats.b === p.id) return { ok: true };
      ch.spectators.delete(p.id);
      if (!ch.seats.w) {
        ch.seats.w = p.id;
        if (ch.seats.b) this.startChess();
        else ch.status = 'waiting';
      } else if (!ch.seats.b) {
        ch.seats.b = p.id;
        this.startChess();
      } else {
        ch.spectators.add(p.id);
      }
      this.game.changed();
      return { ok: true };
    }
    const side = ch.seats.w === p.id ? 'w' : ch.seats.b === p.id ? 'b' : null;
    if (!side) throw new Error('You are watching this game');

    if (op === 'move') {
      if (ch.status !== 'live') throw new Error('Waiting for an opponent');
      if (this.checkChessClock()) throw new Error('Time is up');
      if (ch.state.turn !== side) throw new Error('Not your turn');
      const now = Date.now();
      ch.clocks[side] = Math.max(0, ch.clocks[side] - (now - ch.turnAt));
      ch.state = applyChessMove(ch.state, body.from, body.to, body.promo);
      ch.drawOffer = null;
      if (ch.state.status === 'checkmate' || ch.state.status === 'stalemate' || ch.state.status === 'draw') {
        this.finishChess(ch.state.winner, ch.state.status);
      } else {
        ch.turnAt = now;
      }
      this.game.changed();
      return { ok: true };
    }
    if (op === 'resign') {
      if (ch.status !== 'live') throw new Error('No live game');
      this.finishChess(side === 'w' ? 'b' : 'w', 'resign');
      this.game.changed();
      return { ok: true };
    }
    if (op === 'offer-draw') {
      if (ch.status !== 'live') throw new Error('No live game');
      if (ch.drawOffer && ch.drawOffer !== side) {
        this.finishChess(null, 'draw');
      } else {
        ch.drawOffer = side;
      }
      this.game.changed();
      return { ok: true };
    }
    if (op === 'rematch') {
      if (!ch.seats.w || !ch.seats.b) throw new Error('Need two players');
      // Swap colours on rematch so both players get White.
      ch.seats = { w: ch.seats.b, b: ch.seats.w };
      this.startChess();
      this.game.changed();
      return { ok: true };
    }
    throw new Error('Unknown chess action');
  }

  // ---- Connect Four -----------------------------------------------------------------

  startConnect4(first = 'r') {
    const c4 = this.connect4;
    c4.status = 'live';
    c4.grid = emptyC4();
    c4.turn = first;
    c4.winner = null;
    c4.winCells = [];
    c4.last = null;
    c4.reason = null;
  }

  handleConnect4(p, body) {
    const c4 = this.connect4;
    const op = body.op;
    if (op === 'join') {
      if (this.openKind(p.id) !== 'connect4') this.removePlayer(p.id);
      if (c4.seats.r === p.id || c4.seats.y === p.id) return { ok: true };
      c4.spectators.delete(p.id);
      if (!c4.seats.r) {
        c4.seats.r = p.id;
        if (c4.seats.y) this.startConnect4('r');
        else c4.status = 'waiting';
      } else if (!c4.seats.y) {
        c4.seats.y = p.id;
        this.startConnect4('r');
      } else {
        c4.spectators.add(p.id);
      }
      this.game.changed();
      return { ok: true };
    }
    const side = c4.seats.r === p.id ? 'r' : c4.seats.y === p.id ? 'y' : null;
    if (!side) throw new Error('You are watching this game');

    if (op === 'drop') {
      if (c4.status !== 'live') throw new Error('Waiting for an opponent');
      if (c4.turn !== side) throw new Error('Not your turn');
      const col = Number(body.col);
      if (!Number.isInteger(col) || col < 0 || col >= C4_COLS) throw new Error('Pick a column');
      let row = -1;
      for (let r = C4_ROWS - 1; r >= 0; r--) {
        if (!c4.grid[r][col]) {
          row = r;
          break;
        }
      }
      if (row < 0) throw new Error('That column is full');
      c4.grid[row][col] = side;
      c4.last = [row, col];
      const win = findConnect4Win(c4.grid, side);
      if (win) {
        c4.status = 'over';
        c4.winner = side;
        c4.winCells = win;
        c4.reason = 'connect4';
      } else if (c4.grid[0].every(Boolean)) {
        c4.status = 'over';
        c4.winner = null;
        c4.reason = 'draw';
      } else {
        c4.turn = side === 'r' ? 'y' : 'r';
      }
      this.game.changed();
      return { ok: true };
    }
    if (op === 'rematch') {
      if (!c4.seats.r || !c4.seats.y) throw new Error('Need two players');
      c4.seats = { r: c4.seats.y, y: c4.seats.r };
      this.startConnect4('r');
      this.game.changed();
      return { ok: true };
    }
    throw new Error('Unknown Connect Four action');
  }

  // ---- Arcade Snake -----------------------------------------------------------------

  handleArcade(p, body) {
    if (!this.game.unlocked().includes('games')) throw new Error('Unlock the games corner first');
    const op = body.op;
    if (op === 'join') {
      if (this.openKind(p.id) !== 'arcade') this.removePlayer(p.id);
      this.arcadePlayers.add(p.id);
      this.game.changed();
      return { ok: true };
    }
    if (op === 'score') {
      if (!this.arcadePlayers.has(p.id)) throw new Error('Step up to the arcade machine first');
      const score = clamp(Math.floor(Number(body.score) || 0), 0, 500);
      if (score > 0) {
        const existing = this.arcadeScores.find((s) => s.pid === p.id);
        if (existing) {
          existing.name = p.name;
          if (score > existing.score) existing.score = score;
        } else {
          this.arcadeScores.push({ pid: p.id, name: p.name, score });
        }
        this.arcadeScores.sort((a, b) => b.score - a.score);
        this.arcadeScores = this.arcadeScores.slice(0, 5);
        this.game.changed();
      }
      return { ok: true };
    }
    throw new Error('Unknown arcade action');
  }

  // ---- Views ------------------------------------------------------------------------

  nameOf(pid) {
    return pid ? this.game.players.get(pid)?.name || '?' : null;
  }

  /** Compact room-wide summary for baseView (everyone sees which tables are active). */
  publicView() {
    return {
      pong: {
        status: this.pong.status,
        left: this.nameOf(this.pong.seats.left),
        right: this.pong.status === 'bot' ? 'Bot' : this.nameOf(this.pong.seats.right),
        score: this.pong.score,
      },
      chess: {
        status: this.chess.status,
        w: this.nameOf(this.chess.seats.w),
        b: this.nameOf(this.chess.seats.b),
        moves: this.chess.state.moveCount,
      },
      connect4: {
        status: this.connect4.status,
        r: this.nameOf(this.connect4.seats.r),
        y: this.nameOf(this.connect4.seats.y),
        grid: this.connect4.status === 'idle' ? null : this.connect4.grid,
      },
      arcade: {
        top: this.arcadeScores.map(({ name, score }) => ({ name, score })),
      },
    };
  }

  /** Full state of whichever minigame `pid` currently has open, or null. */
  playerView(pid) {
    const kind = this.openKind(pid);
    if (!kind) return null;

    if (kind === 'pong') {
      const pg = this.pong;
      const role = pg.seats.left === pid ? 'left' : pg.seats.right === pid ? 'right' : 'watch';
      return {
        kind: 'pong',
        role,
        status: pg.status,
        leftName: this.nameOf(pg.seats.left),
        rightName: pg.status === 'bot' ? 'Bot' : this.nameOf(pg.seats.right),
        paddles: pg.paddles,
        ball: [+pg.ball.x.toFixed(3), +pg.ball.y.toFixed(3)],
        score: pg.score,
        winAt: PONG_WIN,
        winner: pg.winner,
      };
    }

    if (kind === 'chess') {
      const ch = this.chess;
      const role = ch.seats.w === pid ? 'w' : ch.seats.b === pid ? 'b' : 'watch';
      return {
        kind: 'chess',
        role,
        status: ch.status,
        wName: this.nameOf(ch.seats.w),
        bName: this.nameOf(ch.seats.b),
        state: ch.state,
        clocks: ch.clocks,
        turnAt: ch.turnAt,
        drawOffer: ch.drawOffer,
        winner: ch.winner,
        reason: ch.reason,
      };
    }

    if (kind === 'connect4') {
      const c4 = this.connect4;
      const role = c4.seats.r === pid ? 'r' : c4.seats.y === pid ? 'y' : 'watch';
      return {
        kind: 'connect4',
        role,
        status: c4.status,
        rName: this.nameOf(c4.seats.r),
        yName: this.nameOf(c4.seats.y),
        grid: c4.grid,
        turn: c4.turn,
        winner: c4.winner,
        winCells: c4.winCells,
        last: c4.last,
        reason: c4.reason,
      };
    }

    if (kind === 'arcade') {
      return {
        kind: 'arcade',
        top: this.arcadeScores.map(({ name, score }) => ({ name, score })),
      };
    }
    return null;
  }
}
