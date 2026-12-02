// Unit and HTTP integration tests for break-time minigames, free cat adoption,
// beverages, and chill hearts / pillow-bonk / respawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../server.js';
import { Game } from '../lib/game.js';
import { loadLesson } from '../lib/manifest.js';
import { loadTerm } from '../lib/term.js';
import { findConnect4Win } from '../lib/minigames.js';
import { MAX_HEARTS } from '../public/js/shared/fun.js';
import { ROOMS } from '../public/js/shared/rooms.js';

const DECK = fileURLToPath(new URL('../example/slides/sample-deck.html', import.meta.url));

async function withServer(fn) {
  const dataDir = await mkdtemp(join(tmpdir(), 'lhc-mg-'));
  const srv = await start({ port: 0, host: '127.0.0.1', ai: 'mock', lesson: DECK, data: dataDir, quiet: true });
  const base = `http://127.0.0.1:${srv.port}`;
  const post = async (path, body = {}) => {
    const r = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status, data });
    return data;
  };
  const teacher = (action, body = {}) => post(`/api/teacher/${action}?key=${srv.key}`, body);
  const students = [];
  for (const name of ['Ada', 'Bo', 'Cy']) {
    const joined = await post('/api/join', { name, avatar: students.length });
    srv.game.setOnline(srv.game.players.get(joined.id), +1);
    students.push({ ...joined, name });
  }
  try {
    await fn({ srv, game: srv.game, base, post, teacher, students, dataDir });
  } finally {
    await srv.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}

test('ping pong supports bot practice, 1v1 join, scoring to 5, rematch and auto-closes outside free roam', () =>
  withServer(async ({ game, post, teacher, students }) => {
    const [ada, bo, cy] = students;
    // Server rejects joining from across the room
    await assert.rejects(post('/api/minigame', { token: ada.token, kind: 'pong', op: 'join' }), /Walk up/);

    for (const s of students) game.place(game.players.get(s.id), ROOMS.base.pongSpot.x, 15.2, 'down');
    await post('/api/minigame', { token: ada.token, kind: 'pong', op: 'join' });
    assert.equal(game.minigames.pong.status, 'bot');
    assert.equal(game.studentView(game.players.get(ada.id)).minigame.role, 'left');

    // Second student joins -> live 1v1; third student watches.
    await post('/api/minigame', { token: bo.token, kind: 'pong', op: 'join' });
    await post('/api/minigame', { token: cy.token, kind: 'pong', op: 'join' });
    assert.equal(game.minigames.pong.status, 'live');
    assert.equal(game.studentView(game.players.get(bo.id)).minigame.role, 'right');
    assert.equal(game.studentView(game.players.get(cy.id)).minigame.role, 'watch');

    // Paddle clamping
    await post('/api/minigame', { token: ada.token, kind: 'pong', op: 'paddle', y: 99 });
    assert.ok(game.minigames.pong.paddles.left <= 0.88);

    // Simulate a winning point for left
    game.minigames.pong.score.left = 4;
    game.minigames.pong.serveWait = 0;
    game.minigames.pong.ball = { x: 0.99, y: 0.5, vx: 1, vy: 0 };
    game.minigames.stepPong(0.05);
    assert.equal(game.minigames.pong.status, 'over');
    assert.equal(game.minigames.pong.winner, 'left');
    assert.equal(game.players.get(ada.id).points, 0, 'minigames never award class points');

    // Rematch starts fresh, and leaving free roam closes the match immediately
    await post('/api/minigame', { token: ada.token, kind: 'pong', op: 'rematch' });
    assert.equal(game.minigames.pong.status, 'live');
    await teacher('mode', { mode: 'present', force: true });
    assert.equal(game.minigames.pong.status, 'idle');
    assert.equal(game.studentView(game.players.get(ada.id)).minigame, null);
    await assert.rejects(post('/api/minigame', { token: ada.token, kind: 'pong', op: 'join' }), /break time/);
  }));

test('chess enforces turns and legal moves, supports draw offers, resign, rematch colour swap and spectating', () =>
  withServer(async ({ game, post, students }) => {
    const [ada, bo, cy] = students;
    for (const s of students) game.place(game.players.get(s.id), ROOMS.base.chessSpot.x, 15.9, 'down');
    await post('/api/minigame', { token: ada.token, kind: 'chess', op: 'join' });
    assert.equal(game.minigames.chess.status, 'waiting');
    await post('/api/minigame', { token: bo.token, kind: 'chess', op: 'join' });
    await post('/api/minigame', { token: cy.token, kind: 'chess', op: 'join' });
    assert.equal(game.minigames.chess.status, 'live');

    // Spectator cannot move; Black cannot move first
    await assert.rejects(post('/api/minigame', { token: cy.token, kind: 'chess', op: 'move', from: [6, 4], to: [4, 4] }), /watching/);
    await assert.rejects(post('/api/minigame', { token: bo.token, kind: 'chess', op: 'move', from: [1, 4], to: [3, 4] }), /turn/);

    // Legal opening moves
    await post('/api/minigame', { token: ada.token, kind: 'chess', op: 'move', from: [6, 4], to: [4, 4] });
    await post('/api/minigame', { token: bo.token, kind: 'chess', op: 'move', from: [1, 4], to: [3, 4] });
    assert.equal(game.minigames.chess.state.moveCount, 2);

    // Draw offer + accept
    await post('/api/minigame', { token: ada.token, kind: 'chess', op: 'offer-draw' });
    assert.equal(game.minigames.chess.drawOffer, 'w');
    await post('/api/minigame', { token: bo.token, kind: 'chess', op: 'offer-draw' });
    assert.equal(game.minigames.chess.status, 'over');
    assert.equal(game.minigames.chess.reason, 'draw');

    // Rematch swaps White & Black
    await post('/api/minigame', { token: ada.token, kind: 'chess', op: 'rematch' });
    assert.equal(game.minigames.chess.seats.w, bo.id);
    assert.equal(game.minigames.chess.seats.b, ada.id);
    await post('/api/minigame', { token: bo.token, kind: 'chess', op: 'resign' });
    assert.equal(game.minigames.chess.winner, 'b');
    assert.equal(game.minigames.chess.reason, 'resign');
  }));

test('connect four detects 4-in-a-row wins and arcade snake requires games corner unlock', () =>
  withServer(async ({ game, post, students }) => {
    const [ada, bo] = students;
    for (const s of [ada, bo]) game.place(game.players.get(s.id), ROOMS.base.connect4Spot.x, 15.9, 'down');
    await post('/api/minigame', { token: ada.token, kind: 'connect4', op: 'join' });
    await post('/api/minigame', { token: bo.token, kind: 'connect4', op: 'join' });
    // Ada drops 4 in column 0, Bo drops 3 in column 1 -> Ada wins vertically
    for (let i = 0; i < 3; i++) {
      await post('/api/minigame', { token: ada.token, kind: 'connect4', op: 'drop', col: 0 });
      await post('/api/minigame', { token: bo.token, kind: 'connect4', op: 'drop', col: 1 });
    }
    await post('/api/minigame', { token: ada.token, kind: 'connect4', op: 'drop', col: 0 });
    assert.equal(game.minigames.connect4.status, 'over');
    assert.equal(game.minigames.connect4.winner, 'r');
    assert.equal(game.minigames.connect4.winCells.length, 4);
    assert.ok(findConnect4Win(game.minigames.connect4.grid, 'r'));

    // Arcade Snake locked until Class Lv 3 ('games'), requires standing at cabinet & joining first
    game.place(game.players.get(ada.id), ROOMS.base.arcadeSpot.x, 15.6, 'down');
    await assert.rejects(post('/api/minigame', { token: ada.token, kind: 'arcade', op: 'join' }), /games corner/);
    game.classLevel = 3;
    await assert.rejects(post('/api/minigame', { token: ada.token, kind: 'arcade', op: 'score', score: 19 }), /Step up/);
    await post('/api/minigame', { token: ada.token, kind: 'arcade', op: 'join' });
    await post('/api/minigame', { token: ada.token, kind: 'arcade', op: 'score', score: 19 });
    assert.deepEqual(game.minigames.publicView().arcade.top, [{ name: 'Ada', score: 19 }]);
    assert.equal(game.players.get(ada.id).points, 0);
  }));

test('cats can be adopted for free, petted, and persist across sessions and term files', () =>
  withServer(async ({ game, post, teacher, students, dataDir }) => {
    const [ada] = students;
    const seen = [];
    game.onFx((e) => seen.push(e));

    await post('/api/cat', { token: ada.token, coat: 'tuxedo', name: '  Oreo  ' });
    assert.deepEqual(game.players.get(ada.id).cat, { coat: 'tuxedo', name: 'Oreo' });
    assert.deepEqual(game.studentView(game.players.get(ada.id)).me.cat, { coat: 'tuxedo', name: 'Oreo' });
    await assert.rejects(post('/api/cat', { token: ada.token, coat: 'dragon' }), /Unknown/);

    assert.equal((await post('/api/pet', { token: ada.token, name: 'Oreo' })).ok, true);
    assert.ok(seen.some((e) => e.t === 'pet' && e.id === ada.id && e.name === 'Oreo'));

    // Save + restore session AND term carry-over
    await game.save();
    const restored = new Game({ lesson: await loadLesson(DECK), dataDir, aiMode: 'mock', termFile: null, log: () => {} });
    restored.restore(JSON.parse(await readFile(game.sessionFile, 'utf8')));
    assert.deepEqual(restored.players.get(ada.id).cat, { coat: 'tuxedo', name: 'Oreo' });
    restored.dispose();

    const term = await loadTerm(game.termFile);
    const nextWeek = new Game({ lesson: await loadLesson(DECK), dataDir, aiMode: 'mock', term, termFile: null, log: () => {} });
    const adaNext = nextWeek.join('Ada', 0);
    assert.deepEqual(adaNext.cat, { coat: 'tuxedo', name: 'Oreo' });
    nextWeek.dispose();

    // Petting stays quiet in present mode; unequip works
    await teacher('mode', { mode: 'present', force: true });
    assert.equal((await post('/api/pet', { token: ada.token, name: 'Oreo' })).ok, false);
    await post('/api/cat', { token: ada.token, coat: '' });
    assert.equal(game.players.get(ada.id).cat, null);
  }));

test('beverages heal chill hearts, pillow-bonk triggers KO/respawn and resets cleanly when class resumes', () =>
  withServer(async ({ game, post, teacher, students }) => {
    const [ada, bo, cy] = students;
    const pAda = game.players.get(ada.id);
    const pBo = game.players.get(bo.id);
    const pCy = game.players.get(cy.id);
    const seen = [];
    game.onFx((e) => seen.push(e));

    // Place Ada and Bo next to each other, with Cy across the room
    game.place(pAda, 16, 7.2, 'right');
    game.place(pBo, 16.6, 7.2, 'left');
    game.place(pCy, 4, 7.2, 'down');
    assert.equal(pBo.hearts, MAX_HEARTS);

    // First bonk drops Bo to 2 hearts and grants brief immunity
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, true);
    assert.equal(pBo.hearts, 2);
    assert.ok(seen.some((e) => e.t === 'bonk' && e.id === bo.id && e.hearts === 2 && !e.ko));
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, false, 'cooldown blocks spam');

    // Sipping a beverage requires walking to the break bar, and restores Bo back to 3 hearts
    await assert.rejects(post('/api/drink', { token: bo.token, drink: 'lava' }), /Unknown/);
    await assert.rejects(post('/api/drink', { token: bo.token, drink: 'matcha' }), /break bar/);
    game.place(pBo, ROOMS.base.coffeeSpot.x, 15.8, 'down');
    assert.equal((await post('/api/drink', { token: bo.token, drink: 'matcha' })).ok, true);
    assert.equal(pBo.hearts, 3);
    assert.ok(seen.some((e) => e.t === 'drink' && e.id === bo.id && e.drink === 'matcha' && e.healed));

    // Protected while playing a minigame
    pAda.bonkAt = 0;
    pBo.immuneUntil = 0;
    game.place(pAda, ROOMS.base.chessSpot.x - 0.5, 15.9, 'right');
    game.place(pBo, ROOMS.base.chessSpot.x, 15.9, 'left');
    await post('/api/minigame', { token: bo.token, kind: 'chess', op: 'join' });
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, false, 'cannot bonk someone playing a minigame');
    await post('/api/minigame', { token: bo.token, kind: 'chess', op: 'leave' });

    // Dropping to 0 hearts triggers KO (blocks movement), then respawn restores hearts
    pBo.hearts = 1;
    pAda.bonkAt = 0;
    pBo.immuneUntil = 0;
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, true);
    assert.equal(pBo.hearts, 0);
    assert.equal(game.isKo(pBo), true);
    assert.equal((await post('/api/move', { token: bo.token, x: 15, y: 7.2, dir: 'left', moving: true, warp: pBo.warp })).ok, false, 'cannot walk while KO');

    // Leaving free roam immediately cancels KO and restores full hearts
    await teacher('mode', { mode: 'present', force: true });
    assert.equal(game.isKo(pBo), false);
    assert.equal(pBo.hearts, MAX_HEARTS);
    assert.equal((await post('/api/drink', { token: bo.token, drink: 'coffee' })).ok, false, 'no drinks in present mode');
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, false, 'no bonking in present mode');

    // Direct respawn helper restores hearts and grants spawn shield
    await teacher('mode', { mode: 'free', force: true });
    pBo.hearts = 0;
    pBo.koUntil = Date.now() + 3000;
    game.respawn(pBo);
    assert.equal(pBo.hearts, MAX_HEARTS);
    assert.equal(game.isKo(pBo), false);
    assert.ok(seen.some((e) => e.t === 'respawn' && e.id === bo.id));
  }));

test('break-time toy weapons support melee (2-heart mallet), ranged paper plane, splash water balloon and persistence', () =>
  withServer(async ({ game, post, students, dataDir }) => {
    const [ada, bo, cy] = students;
    const pAda = game.players.get(ada.id);
    const pBo = game.players.get(bo.id);
    const pCy = game.players.get(cy.id);
    const seen = [];
    game.onFx((e) => seen.push(e));

    await assert.rejects(post('/api/weapon', { token: ada.token, weapon: 'laser' }), /Unknown/);

    // Toy mallet deals 2 hearts of damage
    await post('/api/weapon', { token: ada.token, weapon: 'mallet' });
    assert.equal(pAda.weapon, 'mallet');
    game.place(pAda, 16, 7.2, 'right');
    game.place(pBo, 16.6, 7.2, 'left');
    game.place(pCy, 4, 7.2, 'down');
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, true);
    assert.equal(pBo.hearts, 1, 'toy mallet deals 2 hearts');

    // Paper plane hits a classmate 3 tiles away in facing direction
    pAda.bonkAt = 0;
    pBo.hearts = MAX_HEARTS;
    pBo.immuneUntil = 0;
    await post('/api/weapon', { token: ada.token, weapon: 'plane' });
    game.place(pAda, 14, 7.2, 'right');
    game.place(pBo, 17, 7.2, 'left');
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, true);
    assert.equal(pBo.hearts, 2, 'paper plane hits at range');
    assert.ok(seen.some((e) => e.t === 'shot' && e.weapon === 'plane' && e.by === ada.id));

    // Water balloon splashes two nearby classmates at once
    pAda.bonkAt = 0;
    pBo.hearts = MAX_HEARTS;
    pBo.immuneUntil = 0;
    pCy.hearts = MAX_HEARTS;
    pCy.immuneUntil = 0;
    await post('/api/weapon', { token: ada.token, weapon: 'balloon' });
    game.place(pAda, 14, 7.2, 'right');
    game.place(pBo, 16.5, 7.2, 'left');
    game.place(pCy, 16.9, 7.4, 'left');
    assert.equal((await post('/api/bonk', { token: ada.token })).ok, true);
    assert.equal(pBo.hearts, 2);
    assert.equal(pCy.hearts, 2);
    assert.ok(seen.some((e) => e.t === 'shot' && e.weapon === 'balloon' && e.splash > 0));

    // Weapon persists in session + term file
    await game.save();
    const term = await loadTerm(game.termFile);
    const nextWeek = new Game({ lesson: await loadLesson(DECK), dataDir, aiMode: 'mock', term, termFile: null, log: () => {} });
    assert.equal(nextWeek.join('Ada', 0).weapon, 'balloon');
    nextWeek.dispose();
  }));
