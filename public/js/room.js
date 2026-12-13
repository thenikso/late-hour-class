// Draws a room, the answer zones and every avatar on one canvas.
//
// Three layers, back to front:
//   1. the shell: floor, front wall, windows, chairs (painted once per room in room-shell.js).
//   2. everything that stands on the floor: furniture, avatars, the cat, the
//      ball. Drawn every frame in "baseline" order (the line on the floor each
//      one stands on), so whoever is further down the screen is in front.
//   3. labels (names, zone letters, points) at screen resolution, so text stays sharp.

import { TILE, SCREEN, FLOOR, TROPHY_SLOTS, zones, LETTERS } from './shared/world.js';
import { ROOMS, BASE, DOOR, FEET, thingsIn, seatAt } from './shared/rooms.js';
import { ROOM_CATS, DRINKS, MAX_HEARTS } from './shared/fun.js';
import {
  drawAvatar,
  drawHat,
  hatRise,
  drawEmote,
  drawCat,
  drawWeapon,
  drawProp,
  drawBall,
  drawTrophy,
  TROPHY_SIZE,
  tileset,
  panorama,
  whenReady,
} from './sprites.js';
import { W, H, WALL, GOLD, paintShell, drawThing, catAt } from './room-shell.js';

export const ROOM_SIZE = { W, H };

const ZONE_COLORS = ['#4cb3ff', '#ffcf4a', '#5ee08a', '#ff8ad8', '#c39bff', '#ff9f5a'];
const LINE_COLORS = ['#4cb3ff', '#ffcf4a']; // the two ends of an opinion line
const PARTY = ['#ff5d5d', '#ffcf4a', '#5ee08a', '#4cb3ff', '#ff8ad8', '#c39bff'];
const INK = '#1b1230';
const PAPER = '#f6f0ff';
const FONT = 'Monocraft, ui-monospace, monospace';
const DRINK_MS = 2600;

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Room {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.shells = new Map(); // room id -> painted shell
    for (const image of [tileset, panorama]) {
      whenReady(image, () => this.shells.clear()); // repaint once the art has loaded
    }
    this.players = new Map(); // id -> { meta, x, y, rx, ry, dir, moving, online }
    this.state = null;
    this.roomId = BASE;
    this.selfId = null;
    this.scale = 2;
    this.dpr = 1;
    this.showNames = true;
    this.target = null; // { x, y }: where a tap is sending our avatar
    this.cat = null; // first classroom cat (kept for convenience)
    this.cats = []; // all visible cats (classroom + adopted) for E · pet
    this.petPos = new Map(); // owner id -> { x, y, flip }
    this.pong = null; // latest live pong frame for the tiny in-room table animation
    // short-lived effects
    this.emotes = new Map(); // player id -> { e, t0 }
    this.hops = new Map(); // player id -> start time
    this.swings = new Map(); // player id -> { t0, weapon }
    this.shots = []; // { weapon, from, to, splash, t0 }
    this.drinks = new Map(); // player id -> { t0, drink }
    this.floats = []; // { id, text, color, t0 }
    this.sparks = []; // { x, y, vx, vy, color, t0 }
    this.ball = { x: 0, y: 0, rx: 0, ry: 0 };
    this.skew = 0; // server clock minus ours
  }

  // ---- what the server tells us ------------------------------------------------------------

  setState(state) {
    const moved = state.room !== this.roomId; // the class walked into another room
    this.state = state;
    this.roomId = state.room;
    this.skew = (state.serverNow || Date.now()) - Date.now();
    if (state.ball) this.setBall(state.ball[0], state.ball[1]);
    this.showNewPoints(state.question);

    const seen = new Set();
    for (const p of state.players) {
      seen.add(p.id);
      const cur = this.players.get(p.id);
      if (!cur) {
        this.players.set(p.id, { meta: p, x: p.x, y: p.y, rx: p.x, ry: p.y, dir: p.dir, moving: false, online: p.online });
      } else {
        // The server put this player somewhere (a seat, another room): no gliding across the room.
        if (moved || p.warp !== cur.meta.warp) {
          Object.assign(cur, { x: p.x, y: p.y, rx: p.x, ry: p.y, dir: p.dir, moving: false });
        }
        cur.meta = p;
      }
    }
    for (const id of this.players.keys()) {
      if (!seen.has(id)) this.players.delete(id);
    }
  }

  /** Results just came out: the points rise from each avatar. */
  showNewPoints(q) {
    const first = !this.shownPoints;
    this.shownPoints ||= new Map();
    if (q?.status !== 'revealed') return;
    for (const card of q.wall || []) {
      const key = `${q.key}:${card.pid}`;
      if (this.shownPoints.get(key) === card.points) continue;
      this.shownPoints.set(key, card.points);
      if (first) continue; // a page reload is not news
      for (const id of card.ids) {
        this.float(id, `+${card.points}`, card.improved ? '#5ee08a' : GOLD);
        if (card.improved) this.sparkle(id, 18);
      }
    }
  }

  setPositions(list) {
    for (const [id, x, y, dir, moving, online] of list) {
      const p = this.players.get(id);
      if (!p || id === this.selfId) continue; // our own avatar moves here first
      Object.assign(p, { x, y, dir, moving: !!moving, online: !!online });
    }
  }

  /** Our own avatar: moved by the keys on this page, without waiting for the server. */
  setLocal(id, x, y, dir, moving) {
    const p = this.players.get(id);
    if (p) Object.assign(p, { x, y, rx: x, ry: y, dir, moving, online: true });
  }

  setBall(x, y) {
    this.ball.x = x;
    this.ball.y = y;
  }

  setPong(frame) {
    this.pong = frame;
  }

  /** An event from the server's fx stream. */
  fx(ev) {
    const t = performance.now();
    if (ev.t === 'emote') this.emotes.set(ev.id, { e: ev.e, t0: t });
    if (ev.t === 'hop' && !still()) this.hops.set(ev.id, t);
    if (ev.t === 'drink') {
      this.drinks.set(ev.id, { t0: t, drink: ev.drink || 'coffee' });
      const def = DRINKS.find((d) => d.id === ev.drink) || DRINKS[0];
      this.float(ev.id, ev.healed ? `+1 ♥ ${def.name}` : def.name, def.color);
    }
    if (ev.t === 'pet') {
      this.emotes.set(ev.id, { e: 'heart', t0: t });
      this.float(ev.id, ev.name ? `purr (${ev.name})` : 'purr!', '#ff8ad8');
      this.sparkle(ev.id, 6);
    }
    if (ev.t === 'bonk') {
      if (ev.by) this.swings.set(ev.by, { t0: t, weapon: ev.weapon || 'pillow' });
      if (!still()) this.hops.set(ev.id, t);
      this.sparkle(ev.id, ev.ko ? 16 : 8);
      const word = ev.ko ? 'KO!' : ev.weapon === 'mallet' ? 'BOING!' : ev.weapon === 'balloon' ? 'SPLASH!' : 'bonk!';
      this.float(ev.id, word, ev.ko ? '#ff5d5d' : GOLD);
    }
    if (ev.t === 'shot') {
      if (ev.by) this.swings.set(ev.by, { t0: t, weapon: ev.weapon || 'plane' });
      if (!still()) this.shots.push({ weapon: ev.weapon, from: ev.from, to: ev.to, splash: ev.splash || 0, t0: t });
    }
    if (ev.t === 'respawn') {
      this.sparkle(ev.id, 14);
      this.float(ev.id, 'back!', '#5ee08a');
    }
    if (ev.t === 'handin') this.sparkle(ev.id);
  }

  /** A few pixels of confetti popping out of one avatar. */
  sparkle(id, n = 12) {
    const p = this.players.get(id);
    if (!p || still()) return;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) {
      this.sparks.push({
        x: (p.rx + 0.5) * TILE,
        y: (p.ry - 0.2) * TILE,
        vx: (Math.random() - 0.5) * 60,
        vy: -30 - Math.random() * 50,
        color: PARTY[i % PARTY.length],
        t0,
      });
    }
  }

  /** A short text that rises from an avatar, like "+85". */
  float(id, text, color = GOLD) {
    this.floats.push({ id, text, color, t0: performance.now() });
  }

  /** The class rewards in the room (see shared/fun.js). */
  get unlocked() {
    return this.state?.klass?.unlocked || [];
  }

  has(reward) {
    return this.roomId === BASE && this.unlocked.includes(reward);
  }

  // ---- size and coordinates ------------------------------------------------------------------

  fit(availW, availH) {
    const s = Math.min(availW / W, availH / H);
    this.scale = s >= 1 ? Math.max(1, Math.floor(s * 2) / 2) : s;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.style.width = `${W * this.scale}px`;
    this.canvas.style.height = `${H * this.scale}px`;
    this.canvas.width = Math.round(W * this.scale * this.dpr);
    this.canvas.height = Math.round(H * this.scale * this.dpr);
  }

  /** Where the screen sits, in CSS px relative to the canvas's top-left corner. */
  screenRect() {
    const s = TILE * this.scale;
    return { left: SCREEN.x * s, top: SCREEN.y * s, width: SCREEN.w * s, height: SCREEN.h * s };
  }

  /** A click or tap on the page, as a player position in the room (so the feet land on the tap). */
  spotAt(clientX, clientY) {
    const box = this.canvas.getBoundingClientRect();
    const s = TILE * this.scale;
    return { x: (clientX - box.left) / s - FEET.x, y: (clientY - box.top) / s - FEET.y };
  }

  // ---- drawing ---------------------------------------------------------------------------------

  draw(t) {
    const g = this.g;
    const k = this.scale * this.dpr;
    if (!this.shells.has(this.roomId)) this.shells.set(this.roomId, paintShell(this.roomId));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(this.shells.get(this.roomId), 0, 0, W * k, H * k);
    g.setTransform(k, 0, 0, k, 0, 0);

    // On the floor and the wall, under everything that stands.
    const q = this.state?.question;
    const rapidQ = q?.kind === 'rapid' && q.status === 'open' ? q : null;
    const zoneQ = (q?.kind === 'choice' && q.zones) || rapidQ ? q : null;
    const lineQ = q?.kind === 'line' ? q : null;
    if (zoneQ) this.drawZones(zoneQ, t);
    if (lineQ) this.drawLine(lineQ);
    if (this.state?.door) this.drawOpenDoor(t);
    if (this.target) this.drawTarget(t);
    this.drawShelf();
    this.drawWallRewards(t);

    // Everything that stands on the floor, sorted back to front by baseline.
    const players = [...this.players.values()].filter((p) => (p.online || p.meta.id === this.selfId) && !p.meta.gone);
    for (const p of players) {
      p.rx += (p.x - p.rx) * 0.3; // glide towards where the server says they are
      p.ry += (p.y - p.ry) * 0.3;
    }
    const standing = [
      ...thingsIn(this.roomId, this.unlocked)
        .filter((thing) => !thing.def.flat)
        .map((thing) => ({
          baseline: thing.baseline,
          draw: () => {
            drawThing(g, thing);
            if (thing.kind === 'pingpong') this.drawMiniPong(thing);
            if (this.roomId === BASE && thing.kind === 'sofa' && thing.x < 12) this.drawMiniChess(thing, t);
            if (this.roomId === BASE && thing.kind === 'sofa' && thing.x > 18) this.drawMiniConnect4(thing, t);
          },
        })),
      ...players.map((p) => ({ baseline: p.ry + FEET.y, draw: () => this.drawPlayer(p, t) })),
      ...this.floorRewards(t, players),
    ];
    standing.sort((a, b) => a.baseline - b.baseline);
    for (const item of standing) item.draw();

    this.drawShots(t);
    this.drawSparks(t);
    this.drawEmotes(t, players);

    // Labels at screen resolution so text stays crisp.
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (zoneQ) this.drawZoneLabels(zoneQ);
    if (lineQ) this.drawLineLabels(lineQ);
    if (this.roomId === BASE && this.state?.mode === 'free') this.drawStationLabels();
    if (this.showNames) this.drawNames(players);
    this.drawFloats(t);
  }

  /** One avatar: standing, walking, sipping coffee, hopping or sitting, with its hat and marks. */
  drawPlayer(p, t) {
    const g = this.g;
    const id = p.meta.id;
    const fx = (p.rx + FEET.x) * TILE; // the point between the feet
    const fy = (p.ry + FEET.y) * TILE;
    const chair = ROOMS[this.roomId].seats[p.moving ? -1 : seatAt(this.roomId, p.rx, p.ry)];
    p.sitting = !!chair && Math.abs(p.rx - chair.x) < 0.15 && Math.abs(p.ry - chair.y) < 0.15;

    // A hop: a short arc, 350 ms.
    const hopStart = this.hops.get(id);
    const hop = hopStart && !p.sitting ? (t - hopStart) / 350 : 1;
    if (hopStart && hop >= 1) this.hops.delete(id);
    const up = hop < 1 ? Math.round(Math.sin(Math.PI * hop) * 7) : 0;

    // Coffee / beverage sip in free roam (cancels as soon as the avatar walks or sits).
    const drinkEv = this.drinks.get(id);
    const drinkStart = drinkEv?.t0 || 0;
    const drinking = !!drinkStart && !p.moving && !p.sitting && t - drinkStart < DRINK_MS;
    if (drinkStart && !drinking) this.drinks.delete(id);

    const serverNow = Date.now() + this.skew;
    const ko = this.state?.mode === 'free' && !!p.meta.koUntil && p.meta.koUntil > serverNow;

    if (id === this.state?.spotlight?.pid) this.drawSpotlight(fx, fy);
    const mates = this.state?.me?.partners || [];
    if (mates.length && (id === this.selfId || mates.some((mate) => mate.id === id))) {
      // Pair work: a ring under you and your partner.
      g.strokeStyle = '#5ee08a';
      g.lineWidth = 1;
      g.beginPath();
      g.ellipse(fx, fy - 1, 9, 3.5, 0, 0, Math.PI * 2);
      g.stroke();
    }

    let head;
    const ay = p.sitting ? fy + 4 : fy - up;
    if (ko) g.globalAlpha = 0.55;
    if (p.sitting) {
      head = drawAvatar(g, p.meta.avatar, 'sit', 'up', 0, fx, ay);
    } else {
      g.fillStyle = 'rgba(0,0,0,0.3)'; // the shadow shrinks a little during a hop
      g.fillRect(fx - 5 + (up ? 1 : 0), fy - 1, 10 - (up ? 2 : 0), 2);
      const phase = (p.meta.avatar * 97) % 400; // idle breathing out of step with the others
      const pose = p.moving ? 'walk' : drinking ? 'drink' : 'idle';
      const frame = p.moving ? Math.floor(t / 130) % 4 : Math.floor((t + phase) / 280) % 4;
      head = drawAvatar(g, p.meta.avatar, pose, p.dir || 'down', frame, fx, ay);
    }
    if (p.meta.hat && head) drawHat(g, p.meta.hat, head, fx, ay);
    g.globalAlpha = 1;

    // Held break-time toy weapon in free roam in the classroom (hidden when seated, KO'd, or during class).
    if (this.state?.mode === 'free' && this.roomId === BASE && !p.sitting && !ko && p.meta.weapon) {
      const sw = this.swings.get(id);
      const swAge = sw ? t - sw.t0 : 999;
      if (sw && swAge > 240) this.swings.delete(id);
      const jab = swAge < 240 ? Math.sin((Math.PI * swAge) / 240) * 5 : 0;
      const flip = p.dir === 'left';
      const ox = flip ? -7 - jab : 7 + jab;
      const oy = -7 - (swAge < 240 ? 2 : 0);
      drawWeapon(g, p.meta.weapon, fx + ox, ay + oy, flip);
    }

    // Where labels start: above the head, and above the hat if there is one.
    p.labelY = fy - (p.sitting ? 17 : 25) - hatRise(p.meta.hat);

    // Spinning pixel stars while dizzy/respawning, or small hearts when damaged in free roam.
    if (ko) {
      for (let i = 0; i < 3; i++) {
        const a = (still() ? 0 : t / 220) + (i * Math.PI * 2) / 3;
        g.fillStyle = GOLD;
        g.fillRect(Math.round(fx + Math.cos(a) * 6), Math.round(p.labelY + 2 + Math.sin(a) * 2), 2, 2);
      }
    } else if (this.state?.mode === 'free' && p.meta.hearts !== undefined && p.meta.hearts < MAX_HEARTS) {
      for (let i = 0; i < MAX_HEARTS; i++) {
        const hx = Math.round(fx - 6 + i * 5);
        const hy = Math.round(p.labelY + 1);
        g.fillStyle = i < p.meta.hearts ? '#ff5d5d' : 'rgba(27,18,48,0.75)';
        g.fillRect(hx, hy, 3, 2);
        g.fillRect(hx + 1, hy + 2, 1, 1);
      }
    }

    if (id === this.selfId) {
      // A small bobbing arrow: "this one is you".
      const top = p.labelY - 3 - up + Math.sin(t / 200) * 1.5;
      g.fillStyle = GOLD;
      g.fillRect(fx - 2, top, 5, 2);
      g.fillRect(fx - 1, top + 2, 3, 2);
      g.fillRect(fx, top + 4, 1, 1);
    }
  }

  /** On the spot: a pool of light. */
  drawSpotlight(fx, fy) {
    const g = this.g;
    g.fillStyle = 'rgba(255, 233, 150, 0.16)';
    g.beginPath();
    g.moveTo(fx - 3, fy - 60);
    g.lineTo(fx + 3, fy - 60);
    g.lineTo(fx + 12, fy);
    g.lineTo(fx - 12, fy);
    g.fill();
    g.fillStyle = 'rgba(255, 233, 150, 0.4)';
    g.beginPath();
    g.ellipse(fx, fy, 12, 4, 0, 0, Math.PI * 2);
    g.fill();
  }

  /** The door is open: it glows, and arrows on the floor point at it. */
  drawOpenDoor(t) {
    const g = this.g;
    const x = DOOR.x * TILE;
    const y = (DOOR.y - 1) * TILE;
    const pulse = still() ? 0.6 : 0.45 + 0.3 * Math.sin(t / 220);
    g.fillStyle = GOLD;
    g.globalAlpha = pulse;
    g.fillRect(x + 1, 70, 14, WALL.bottom - 70); // light through the doorway
    g.globalAlpha = 0.25 + pulse * 0.4;
    g.fillRect(x - 2, y + TILE, 20, 14); // and spilling onto the floor
    g.globalAlpha = 1;
    const slide = still() ? 0 : Math.floor(t / 250) % 3;
    g.fillStyle = INK;
    for (let i = 0; i < 3; i++) {
      // Three little arrows walking towards the door.
      const ax = x + 26 + i * 9 - slide * 3;
      const ay = y + TILE + 6;
      g.fillRect(ax + 1, ay - 2, 1, 5);
      g.fillRect(ax, ay - 1, 1, 3);
      g.fillRect(ax - 1, ay, 1, 1);
    }
  }

  /** Where a tap is sending our avatar: a small pulsing ring on the floor. */
  drawTarget(t) {
    const g = this.g;
    const r = 3 + (still() ? 0 : Math.sin(t / 150));
    g.strokeStyle = GOLD;
    g.lineWidth = 1;
    g.beginPath();
    g.ellipse((this.target.x + FEET.x) * TILE, (this.target.y + FEET.y) * TILE, r * 1.6, r * 0.7, 0, 0, Math.PI * 2);
    g.stroke();
  }

  /** Concept trophies, each on its bit of shelf on the front wall. */
  drawShelf() {
    const g = this.g;
    (this.state?.trophies || []).forEach((trophy, i) => {
      const slot = TROPHY_SLOTS[i];
      if (!slot) return;
      const x = slot.x * TILE;
      const y = slot.y * TILE - 3;
      g.fillStyle = '#5b3a1e';
      g.fillRect(x, y + TROPHY_SIZE - 1, TROPHY_SIZE, 2);
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(x, y + TROPHY_SIZE + 1, TROPHY_SIZE, 1);
      drawTrophy(g, trophy.sprite, x, y);
    });
  }

  /** Class rewards on the wall and ceiling: fairy lights and the disco ball. */
  drawWallRewards(t) {
    const g = this.g;
    if (this.has('lights')) {
      const blink = still() ? 0 : Math.floor(t / 450);
      for (const [x0, x1] of [[0.6, 10], [22, 31.4]]) {
        const bulbs = 12;
        let last = null;
        for (let i = 0; i <= bulbs; i++) {
          const u = i / bulbs;
          const x = Math.round((x0 + (x1 - x0) * u) * TILE);
          const y = Math.round((0.7 + Math.sin(Math.PI * u) * 0.7) * TILE); // the string sags in the middle
          if (last) {
            g.strokeStyle = INK;
            g.lineWidth = 1;
            g.beginPath();
            g.moveTo(last[0] + 0.5, last[1] + 0.5);
            g.lineTo(x + 0.5, y + 0.5);
            g.stroke();
          }
          last = [x, y];
          if (i === 0 || i === bulbs) continue;
          const lit = (i + blink) % 3 !== 0;
          g.fillStyle = PARTY[i % PARTY.length];
          g.globalAlpha = lit ? 1 : 0.45;
          g.fillRect(x - 1, y + 1, 3, 3);
          if (lit) {
            g.globalAlpha = 0.25;
            g.fillRect(x - 2, y, 5, 5);
          }
          g.globalAlpha = 1;
        }
      }
    }
    if (this.has('disco')) {
      drawProp(g, 'disco', 8.5 * TILE, 3.4 * TILE);
      g.fillStyle = INK;
      g.fillRect(8.5 * TILE, 0, 1, 1.3 * TILE);
      const party = this.state.mode === 'review' || !!this.state.finale;
      if (party && !still()) {
        // Slow coloured spots sweeping the floor at results time.
        for (let i = 0; i < 6; i++) {
          const a = t / 1400 + (i * Math.PI) / 3;
          g.fillStyle = PARTY[i];
          g.globalAlpha = 0.16;
          g.beginPath();
          g.ellipse((16 + Math.cos(a) * (6 + i * 1.4)) * TILE, (12 + Math.sin(a * 1.3) * 3.6) * TILE, 22, 9, 0, 0, Math.PI * 2);
          g.fill();
        }
        g.globalAlpha = 1;
      }
    }
  }

  /** Tiny pixel chessboard on a little table at the left lounge sofa. */
  drawMiniChess(thing, t) {
    const g = this.g;
    const mg = this.state?.minigames?.chess;
    const waiting = this.state?.mode === 'free' && mg?.status === 'waiting';
    const x = Math.round(thing.x * TILE + 12);
    const y = Math.round(thing.y * TILE - 3);
    // Wooden table frame
    g.fillStyle = waiting && !still() && Math.floor(t / 350) % 2 ? GOLD : '#1b1230';
    g.fillRect(x - 1, y - 1, 24, 14);
    g.fillStyle = '#8a5a2b';
    g.fillRect(x, y, 22, 12);
    // 8x8 perspective-foreshortened pixel chessboard (2x1 px squares)
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        g.fillStyle = (r + c) % 2 === 0 ? '#eee2ff' : '#4a387a';
        g.fillRect(x + 3 + c * 2, y + 2 + r, 2, 1);
      }
    }
    // Tiny dark & gold chess piece silhouettes on the back/front ranks
    for (let c = 0; c < 8; c += 2) {
      g.fillStyle = '#1b1230';
      g.fillRect(x + 3 + c * 2, y + 1, 1, 2);
      g.fillStyle = '#ffcf4a';
      g.fillRect(x + 4 + c * 2, y + 8, 1, 2);
    }
  }

  /** Iconic upright blue Connect Four rack at the right lounge sofa (live discs when playing!). */
  drawMiniConnect4(thing, t) {
    const g = this.g;
    const mg = this.state?.minigames?.connect4;
    const waiting = this.state?.mode === 'free' && mg?.status === 'waiting';
    const x = Math.round(thing.x * TILE + 13);
    const y = Math.round(thing.y * TILE - 6);
    // Legs + outer outline
    g.fillStyle = waiting && !still() && Math.floor(t / 350) % 2 ? GOLD : '#1b1230';
    g.fillRect(x - 1, y - 1, 22, 16);
    g.fillRect(x - 2, y + 13, 4, 3);
    g.fillRect(x + 18, y + 13, 4, 3);
    // Bright royal blue Connect Four frame
    g.fillStyle = '#3660d8';
    g.fillRect(x, y, 20, 14);
    g.fillStyle = '#4f7cf0';
    g.fillRect(x, y, 20, 1);
    // 7x6 slots: show live board if playing, else a classic sample red/gold pattern
    const sample = [
      [null, null, null, null, null, null, null],
      [null, null, null, 'y', null, null, null],
      [null, null, 'r', 'y', null, null, null],
      [null, 'r', 'y', 'r', 'y', null, null],
      [null, 'y', 'r', 'y', 'r', null, null],
      ['r', 'r', 'y', 'r', 'y', 'y', null],
    ];
    const grid = mg?.grid || sample;
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 7; c++) {
        const v = grid[r]?.[c];
        g.fillStyle = v === 'r' ? '#ff5d5d' : v === 'y' ? '#ffcf4a' : '#120d22';
        g.fillRect(x + 2 + c * 2 + (c > 3 ? 1 : 0), y + 1 + r * 2, 1, 1);
      }
    }
  }

  /** Animated paper airplanes and water balloons in flight during free roam. */
  drawShots(t) {
    const g = this.g;
    this.shots = this.shots.filter((s) => t - s.t0 < 480);
    for (const s of this.shots) {
      const age = t - s.t0;
      const fly = Math.min(1, age / 260);
      const sx = (s.from[0] + (s.to[0] - s.from[0]) * fly + FEET.x) * TILE;
      const sy = (s.from[1] + (s.to[1] - s.from[1]) * fly + FEET.y - 0.5) * TILE;
      if (fly < 1) {
        const arc = s.weapon === 'balloon' ? Math.sin(Math.PI * fly) * 10 : 0;
        drawWeapon(g, s.weapon, sx, sy - arc, s.to[0] < s.from[0]);
      } else if (s.splash) {
        const k = (age - 260) / 220;
        const rad = s.splash * TILE * (0.35 + k * 0.65);
        g.strokeStyle = '#5ee08a';
        g.globalAlpha = Math.max(0, 1 - k);
        g.lineWidth = 1.5;
        g.beginPath();
        g.ellipse((s.to[0] + FEET.x) * TILE, (s.to[1] + FEET.y - 0.1) * TILE, rad, rad * 0.45, 0, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
      }
    }
  }

  /** Crisp labels over break-corner stations in free roam so everyone spots them immediately. */
  drawStationLabels() {
    const g = this.g;
    const s = this.scale;
    const mg = this.state?.minigames || {};
    const size = Math.max(9, Math.round(3.6 * s));
    g.font = `bold ${size}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';

    const items = [
      { x: 1.8, y: 16.45, text: 'DRINKS', color: '#4cb3ff' },
      {
        x: 7.5,
        y: 16.35,
        text: mg.chess?.status === 'waiting' ? 'CHESS · join!' : mg.chess?.status === 'live' ? 'CHESS · live' : 'CHESS',
        color: mg.chess?.status === 'waiting' ? '#5ee08a' : GOLD,
      },
      {
        x: 16,
        y: 15.65,
        text:
          mg.pong?.status === 'live'
            ? `PING PONG ${mg.pong.score.left}-${mg.pong.score.right}`
            : mg.pong?.status === 'bot'
              ? 'PING PONG · join!'
              : 'PING PONG',
        color: mg.pong?.status === 'bot' ? '#5ee08a' : GOLD,
      },
      {
        x: 24.5,
        y: 16.35,
        text: mg.connect4?.status === 'waiting' ? 'CONNECT 4 · join!' : mg.connect4?.status === 'live' ? 'CONNECT 4 · live' : 'CONNECT 4',
        color: mg.connect4?.status === 'waiting' ? '#5ee08a' : GOLD,
      },
    ];
    if (this.has('games')) {
      items.push({ x: 11, y: 15.75, text: 'ARCADE', color: '#ff8ad8' });
    }

    for (const it of items) {
      const px = it.x * TILE * s;
      const py = it.y * TILE * s;
      const w = g.measureText(it.text).width + 8;
      g.fillStyle = 'rgba(11,7,22,0.82)';
      g.fillRect(px - w / 2, py - size - 3, w, size + 5);
      g.strokeStyle = 'rgba(255,207,74,0.45)';
      g.lineWidth = 1;
      g.strokeRect(px - w / 2 + 0.5, py - size - 2.5, w - 1, size + 4);
      g.fillStyle = it.color;
      g.fillText(it.text, px, py);
    }
  }

  /** Tiny bouncing ping pong ball on the in-room table while a rally is live. */
  drawMiniPong(thing) {
    const pg = this.pong;
    if (!pg || (pg.status !== 'live' && pg.status !== 'bot')) return;
    if (this.state?.mode !== 'free' || this.roomId !== BASE) return;
    const g = this.g;
    const tx = thing.x * TILE + 6;
    const ty = thing.y * TILE + 8;
    const tw = 36;
    const th = 15;
    g.fillStyle = GOLD;
    g.fillRect(Math.round(tx + 1), Math.round(ty + pg.paddles.left * th - 2), 2, 4);
    g.fillStyle = '#4cb3ff';
    g.fillRect(Math.round(tx + tw - 3), Math.round(ty + pg.paddles.right * th - 2), 2, 4);
    g.fillStyle = PAPER;
    g.fillRect(Math.round(tx + pg.ball[0] * tw - 1), Math.round(ty + pg.ball[1] * th - 1), 2, 2);
  }

  /** Class rewards and pets on the floor: the ball, classroom cats and adopted cats. */
  floorRewards(t, players = []) {
    const g = this.g;
    const out = [];
    const mode = this.state?.mode;
    const calm = mode === 'present' || mode === 'seating' || still();
    const shadow = (x, y, w) => {
      g.fillStyle = 'rgba(0,0,0,0.3)';
      g.fillRect(x - w / 2, y - 1, w, 2);
    };
    const drawZzz = (x, y) => {
      if (still()) return;
      g.fillStyle = PAPER;
      const z = Math.floor(t / 600) % 3;
      g.fillRect(x + 6 + z, y - 16 - z * 3, 2, 1);
      g.fillRect(x + 7 + z, y - 15 - z * 3, 1, 1);
      g.fillRect(x + 6 + z, y - 14 - z * 3, 2, 1);
    };

    if (this.has('games')) {
      // The ball rolls only in free roam; otherwise it waits by the arcade machine.
      const b = this.ball;
      const home = ROOMS[BASE].ballHome;
      const [bx, by] = mode === 'free' ? [b.x, b.y] : [home.x, home.y];
      b.rx += (bx - b.rx) * 0.35;
      b.ry += (by - b.ry) * 0.35;
      const x = (b.rx + FEET.x) * TILE;
      const y = (b.ry + FEET.y) * TILE;
      out.push({
        baseline: b.ry + FEET.y,
        draw: () => {
          shadow(x, y, 8);
          drawBall(g, x, y);
        },
      });
    }

    // Classroom cats: Mochi is always here; higher class levels bring more friends.
    this.cats = [];
    this.cat = null;
    if (this.roomId === BASE) {
      const serverNow = Date.now() + this.skew;
      for (const rc of ROOM_CATS) {
        if (rc.reward && !this.has(rc.reward)) continue;
        const cat = catAt(serverNow, calm, this.unlocked, rc.seed);
        const entry = { id: rc.id, name: rc.name, coat: rc.coat, ...cat };
        this.cats.push(entry);
        if (!this.cat) this.cat = entry;
        const x = (cat.x + FEET.x) * TILE;
        const y = (cat.y + FEET.y) * TILE;
        out.push({
          baseline: cat.y + FEET.y,
          draw: () => {
            shadow(x, y, 10);
            drawCat(g, cat.pose, x, y, cat.flip, rc.coat);
            if (cat.pose === 'sleep') drawZzz(x, y);
          },
        });
      }
    }

    // Adopted personal cats follow their owners smoothly and nap beside them during explanations.
    const activeOwners = new Set();
    for (const p of players) {
      if (!p.meta.cat) continue;
      const pid = p.meta.id;
      activeOwners.add(pid);
      const off = { up: [0, 0.72], down: [0, -0.68], left: [0.75, 0.1], right: [-0.75, 0.1] }[p.dir] || [0.7, 0.1];
      const tx = Math.max(FLOOR.x, Math.min(FLOOR.x + FLOOR.w - 1, p.rx + (p.sitting ? 0.65 : off[0])));
      const ty = Math.max(FLOOR.y, Math.min(FLOOR.y + FLOOR.h - 1, p.ry + (p.sitting ? 0.15 : off[1])));
      let pos = this.petPos.get(pid);
      if (!pos || Math.hypot(tx - pos.x, ty - pos.y) > 5) {
        pos = { x: tx, y: ty, flip: false };
        this.petPos.set(pid, pos);
      } else {
        const dx = tx - pos.x;
        const dy = ty - pos.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.08) {
          pos.x += dx * 0.12;
          pos.y += dy * 0.12;
          if (Math.abs(dx) > 0.02) pos.flip = dx < 0;
        }
      }
      const moving = !calm && !p.sitting && Math.hypot(tx - pos.x, ty - pos.y) > 0.14;
      const pose = calm || p.sitting ? 'sleep' : moving ? (Math.floor(t / 180) % 2 ? 'walk' : 'stand') : 'sit';
      this.cats.push({ id: `pet-${pid}`, name: p.meta.cat.name, coat: p.meta.cat.coat, x: pos.x, y: pos.y, owner: p.meta.name });
      const x = (pos.x + FEET.x) * TILE;
      const y = (pos.y + FEET.y) * TILE;
      const coat = p.meta.cat.coat;
      const flip = pos.flip;
      out.push({
        baseline: pos.y + FEET.y,
        draw: () => {
          shadow(x, y, 9);
          drawCat(g, pose, x, y, flip, coat);
          if (pose === 'sleep') drawZzz(x, y);
        },
      });
    }
    for (const pid of this.petPos.keys()) {
      if (!activeOwners.has(pid)) this.petPos.delete(pid);
    }
    return out;
  }

  drawSparks(t) {
    const g = this.g;
    this.sparks = this.sparks.filter((s) => t - s.t0 < 900);
    for (const s of this.sparks) {
      const k = (t - s.t0) / 1000;
      g.fillStyle = s.color;
      g.fillRect(Math.round(s.x + s.vx * k), Math.round(s.y + s.vy * k + 120 * k * k), 2, 2);
    }
  }

  /** Emote bubbles: a small white bubble over the head for a couple of seconds. */
  drawEmotes(t, players) {
    const g = this.g;
    for (const p of players) {
      const emote = this.emotes.get(p.meta.id);
      if (!emote) continue;
      const age = t - emote.t0;
      if (age > 2600) {
        this.emotes.delete(p.meta.id);
        continue;
      }
      const x = Math.round((p.rx + 0.5) * TILE) - 8;
      const rise = age < 120 ? 3 - Math.round(age / 40) : 0; // pops up into place
      const y = Math.round(p.labelY - (this.showNames ? 9 : 2)) - 17 + rise;
      g.globalAlpha = age > 2200 ? 1 - (age - 2200) / 400 : 1;
      g.fillStyle = INK;
      g.fillRect(x + 1, y, 14, 16);
      g.fillRect(x, y + 1, 16, 14);
      g.fillRect(x + 6, y + 16, 4, 1);
      g.fillRect(x + 7, y + 17, 2, 1);
      g.fillStyle = PAPER;
      g.fillRect(x + 2, y + 1, 12, 14);
      g.fillRect(x + 1, y + 2, 14, 12);
      g.fillRect(x + 7, y + 15, 2, 1);
      drawEmote(g, emote.e, x + 2, y + 2);
      g.globalAlpha = 1;
    }
  }

  // ---- labels (drawn at screen resolution) -------------------------------------------------------

  /** Text with a dark outline, readable on any floor. */
  outlined(text, x, y) {
    const g = this.g;
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(11,7,22,0.9)';
    g.lineWidth = Math.max(3, this.scale * 1.6);
    g.strokeText(text, x, y);
    g.fillText(text, x, y);
  }

  drawNames(players) {
    const g = this.g;
    const size = Math.max(10, Math.round(4.2 * this.scale));
    g.font = `${size}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    for (const p of players) {
      if (p.labelY === undefined) continue;
      const x = (p.rx + 0.5) * TILE * this.scale;
      const y = p.labelY * this.scale;
      const w = g.measureText(p.meta.name).width + 8;
      g.fillStyle = 'rgba(11,7,22,0.7)';
      g.fillRect(x - w / 2, y - size - 2, w, size + 4);
      g.fillStyle = p.meta.id === this.selfId ? GOLD : PAPER;
      g.fillText(p.meta.name, x, y + 1);
    }
  }

  drawFloats(t) {
    const g = this.g;
    this.floats = this.floats.filter((f) => t - f.t0 < 2200);
    g.font = `bold ${Math.max(12, Math.round(6 * this.scale))}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'bottom';
    for (const f of this.floats) {
      const p = this.players.get(f.id);
      if (!p || p.labelY === undefined) continue;
      const k = (t - f.t0) / 2200;
      g.globalAlpha = k > 0.75 ? (1 - k) * 4 : 1;
      g.fillStyle = f.color;
      this.outlined(f.text, (p.rx + 0.5) * TILE * this.scale, (p.labelY - 12 - (still() ? 8 : k * 16)) * this.scale);
    }
    g.globalAlpha = 1;
  }

  // ---- answering by standing: zones and the opinion line -------------------------------------------

  drawZones(q, t) {
    const g = this.g;
    // A rapid round lights up each line's answer for a moment. Its zone order is the
    // student's own: the projector has none, so it never lights a zone.
    const order = q.order || q.options.map((_, i) => i);
    const revealed = q.kind === 'rapid' ? q.phase === 'show' && !!q.order : q.status === 'revealed';
    const answer = q.kind === 'rapid' ? q.rowAnswer : q.correct;
    const correct = revealed && answer !== null && answer !== undefined ? [].concat(answer) : [];
    zones(order.length).forEach((z, i) => {
      const color = ZONE_COLORS[i % ZONE_COLORS.length];
      const right = correct.includes(order[i]);
      // After the reveal the right zone glows green and the others fade.
      g.globalAlpha = revealed ? (right ? 0.4 + 0.1 * Math.sin(t / 150) : 0.1) : 0.26;
      g.fillStyle = right ? '#5ee08a' : color;
      g.fillRect(z.x * TILE + 2, z.y * TILE, z.w * TILE - 4, z.h * TILE);
      g.globalAlpha = 1;
      g.strokeStyle = color;
      g.lineWidth = 1;
      g.setLineDash([3, 3]);
      g.strokeRect(z.x * TILE + 2.5, z.y * TILE + 0.5, z.w * TILE - 5, z.h * TILE - 1);
      g.setLineDash([]);
    });
  }

  drawZoneLabels(q) {
    if (!q.order) return; // a rapid round on the projector: every student has their own labels
    const g = this.g;
    const s = this.scale;
    zones(q.order.length).forEach((z, i) => {
      const option = q.order[i];
      const x = (z.x + z.w / 2) * TILE * s;
      const y = (z.y + 0.2) * TILE * s;
      const big = Math.max(14, Math.round(10 * s));
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.font = `bold ${big}px ${FONT}`;
      g.fillStyle = ZONE_COLORS[i % ZONE_COLORS.length];
      this.outlined(LETTERS[i], x, y);

      // The option's words, wrapped to the zone's width, four lines at most.
      const small = Math.max(9, Math.round(3.6 * s));
      g.font = `${small}px ${FONT}`;
      g.fillStyle = PAPER;
      const maxWidth = z.w * TILE * s - 16;
      const lines = [''];
      for (const word of String(q.options[option]).split(/\s+/)) {
        const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
        if (g.measureText(longer).width <= maxWidth || !lines.at(-1)) lines[lines.length - 1] = longer;
        else lines.push(word);
      }
      if (lines.length > 4) lines.splice(4, Infinity, '…');
      lines.forEach((line, n) => this.outlined(line, x, y + big + 4 + n * (small + 3)));

      if (q.counts && q.status === 'revealed') {
        g.font = `bold ${Math.max(12, Math.round(6 * s))}px ${FONT}`;
        g.fillStyle = GOLD;
        g.textBaseline = 'bottom';
        this.outlined(`${q.counts[option]}`, x, (z.y + z.h - 0.2) * TILE * s);
      }
    });
  }

  /** An opinion line: the floor fades from one colour to the other, with a ruler along the front. */
  drawLine(q) {
    const g = this.g;
    const x0 = (FLOOR.x + 0.5) * TILE;
    const x1 = (FLOOR.x + FLOOR.w - 0.5) * TILE;
    const y = (FLOOR.y + 0.55) * TILE;
    const fade = g.createLinearGradient(x0, 0, x1, 0);
    fade.addColorStop(0, LINE_COLORS[0]);
    fade.addColorStop(1, LINE_COLORS[1]);
    g.fillStyle = fade;
    g.globalAlpha = 0.14;
    g.fillRect(FLOOR.x * TILE, (FLOOR.y + 1) * TILE, FLOOR.w * TILE, (FLOOR.h - 1) * TILE);
    g.globalAlpha = 1;
    g.fillRect(x0, y, x1 - x0, 3);
    g.fillStyle = INK;
    for (let i = 0; i <= 4; i++) {
      g.fillRect(Math.round(x0 + ((x1 - x0) * i) / 4), y - 2, 1, 7); // quarter marks
    }
    if (q.status === 'revealed' && q.average !== null && q.average !== undefined) {
      // Where the class stands on average.
      const ax = Math.round(x0 + ((x1 - x0) * q.average) / 100);
      g.fillStyle = PAPER;
      g.fillRect(ax - 2, y - 5, 5, 2);
      g.fillRect(ax - 1, y - 3, 3, 2);
      g.fillRect(ax, y - 1, 1, 2);
    }
  }

  drawLineLabels(q) {
    const g = this.g;
    const s = this.scale;
    const y = (FLOOR.y + 1.2) * TILE * s;
    g.font = `bold ${Math.max(11, Math.round(5.5 * s))}px ${FONT}`;
    g.textBaseline = 'top';
    g.textAlign = 'left';
    g.fillStyle = LINE_COLORS[0];
    this.outlined(`◀ ${q.labels[0]}`, (FLOOR.x + 0.5) * TILE * s, y);
    g.textAlign = 'right';
    g.fillStyle = LINE_COLORS[1];
    this.outlined(`${q.labels[1]} ▶`, (FLOOR.x + FLOOR.w - 0.5) * TILE * s, y);
  }
}
