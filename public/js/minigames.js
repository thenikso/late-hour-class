// Break-time minigame modals on the student page: Ping Pong, Chess, Connect Four,
// and Arcade Snake. All state is authoritative on the server (except Snake's local
// canvas loop, which only posts its break-time high score). Everything closes
// automatically the moment the room leaves free roam.

import { $, h, clock, sound, toast } from './common.js';
import { legalMoves } from './shared/chess.js';

const CHESS_GLYPHS = {
  wK: '♔', wQ: '♕', wR: '♖', wB: '♗', wN: '♘', wP: '♙',
  bK: '♚', bQ: '♛', bR: '♜', bB: '♝', bN: '♞', bP: '♟',
};
const PROMO_PIECES = ['Q', 'R', 'B', 'N'];

export function createMinigames({ send, room }) {
  const modal = $('#minigame');
  const body = $('#minigame-body');
  let state = null; // full student state
  let current = null; // state.minigame
  let renderedKind = null;

  // Ping pong local state
  let pongCanvas = null;
  let pongLatest = null;
  let pongY = 0.5;
  let pongKeys = { up: false, down: false };
  let pongLastSent = 0;
  let pongSentY = 0.5;
  let pongRaf = null;

  // Chess local state
  let chessSelected = null; // [r, c]
  let chessPromo = null; // { from: [r, c], to: [r, c] }
  let chessClockTimer = null;

  // Snake local state
  let snake = null;
  let snakeTimer = null;

  const act = (kind, op, extra = {}) =>
    send('minigame', { kind, op, ...extra }).catch((e) => toast(e.message));

  function open(kind) {
    act(kind, 'join');
  }

  function leave() {
    if (!current) {
      modal.hidden = true;
      return;
    }
    const kind = current.kind;
    stopLoops();
    current = null;
    renderedKind = null;
    modal.hidden = true;
    send('minigame', { kind, op: 'leave' }).catch(() => {});
  }

  function isOpen() {
    return !modal.hidden && !!current;
  }

  function stopLoops() {
    cancelAnimationFrame(pongRaf);
    pongRaf = null;
    pongKeys.up = false;
    pongKeys.down = false;
    clearInterval(chessClockTimer);
    chessClockTimer = null;
    clearInterval(snakeTimer);
    snakeTimer = null;
    chessSelected = null;
    chessPromo = null;
  }

  // Backdrop click leaves cleanly
  modal.addEventListener('click', (e) => {
    if (e.target === modal) leave();
  });

  // Keyboard controls while a minigame modal is open
  addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    const k = e.key.toLowerCase();
    if (current.kind === 'pong') {
      if (k === 'arrowup' || k === 'w') {
        pongKeys.up = true;
        e.preventDefault();
      }
      if (k === 'arrowdown' || k === 's') {
        pongKeys.down = true;
        e.preventDefault();
      }
    } else if (current.kind === 'connect4' && k >= '1' && k <= '7') {
      act('connect4', 'drop', { col: Number(k) - 1 });
    } else if (current.kind === 'arcade' && snake?.alive) {
      const map = { arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1], arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0] };
      const next = map[k];
      if (next) {
        e.preventDefault();
        setSnakeDir(next);
      }
    }
  });
  addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'arrowup' || k === 'w') pongKeys.up = false;
    if (k === 'arrowdown' || k === 's') pongKeys.down = false;
  });

  // ---- Ping Pong --------------------------------------------------------------------

  function pongFrame(frame) {
    pongLatest = frame;
    if (current?.kind === 'pong') {
      drawPong();
      updatePongHeader();
    }
  }

  function updatePongHeader() {
    const el = $('#pong-score');
    if (!el || !current || current.kind !== 'pong') return;
    const sc = pongLatest?.score || current.score;
    el.textContent = `${current.leftName || '…'} ${sc.left} — ${sc.right} ${current.rightName || 'Bot'}`;
  }

  function drawPong() {
    if (!pongCanvas || !current || current.kind !== 'pong') return;
    const g = pongCanvas.getContext('2d');
    const W = pongCanvas.width;
    const H = pongCanvas.height;
    const f = pongLatest || current;
    const leftY = current.role === 'left' ? pongY : f.paddles.left;
    const rightY = current.role === 'right' ? pongY : f.paddles.right;

    g.fillStyle = '#120d22';
    g.fillRect(0, 0, W, H);
    // Dashed centre line
    g.fillStyle = '#3b2e6b';
    for (let y = 8; y < H; y += 16) g.fillRect(W / 2 - 2, y, 4, 8);
    // Paddles
    const padH = H * 0.24;
    const padW = 10;
    const padX = W * 0.06;
    g.fillStyle = '#ffcf4a';
    g.fillRect(Math.round(padX - padW / 2), Math.round(leftY * H - padH / 2), padW, Math.round(padH));
    g.fillStyle = '#4cb3ff';
    g.fillRect(Math.round(W - padX - padW / 2), Math.round(rightY * H - padH / 2), padW, Math.round(padH));
    // Ball
    const [bx, by] = f.ball || [0.5, 0.5];
    g.fillStyle = '#f6f0ff';
    g.fillRect(Math.round(bx * W - 5), Math.round(by * H - 5), 10, 10);
  }

  let pongLastT = performance.now();
  function pongTick(t) {
    const dt = Math.min(0.05, (t - pongLastT) / 1000);
    pongLastT = t;
    if (current?.kind === 'pong' && (current.role === 'left' || current.role === 'right')) {
      const dir = (pongKeys.down ? 1 : 0) - (pongKeys.up ? 1 : 0);
      if (dir) pongY = Math.max(0.12, Math.min(0.88, pongY + dir * 1.15 * dt));
      if (Math.abs(pongY - pongSentY) > 0.008 && t - pongLastSent > 55) {
        pongLastSent = t;
        pongSentY = pongY;
        send('minigame', { kind: 'pong', op: 'paddle', y: pongY }).catch(() => {});
      }
      drawPong();
    }
    if (isOpen() && current?.kind === 'pong') pongRaf = requestAnimationFrame(pongTick);
  }

  function renderPong(mg) {
    pongLatest = { paddles: mg.paddles, ball: mg.ball, score: mg.score, status: mg.status, winner: mg.winner };
    if (renderedKind !== 'pong') {
      renderedKind = 'pong';
      pongY = mg.role === 'right' ? mg.paddles.right : mg.paddles.left;
      pongSentY = pongY;
      body.innerHTML = '';
      pongCanvas = h('canvas', { class: 'pong-canvas', width: 480, height: 260 });
      const movePointer = (e) => {
        if (current?.role !== 'left' && current?.role !== 'right') return;
        const r = pongCanvas.getBoundingClientRect();
        pongY = Math.max(0.12, Math.min(0.88, (e.clientY - r.top) / r.height));
      };
      pongCanvas.addEventListener('pointerdown', (e) => {
        pongCanvas.setPointerCapture(e.pointerId);
        movePointer(e);
      });
      pongCanvas.addEventListener('pointermove', (e) => {
        if (e.buttons || e.pointerType === 'touch') movePointer(e);
      });

      const holdBtn = (label, key) => {
        const b = h('button', { type: 'button', class: 'btn small' }, label);
        b.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          pongKeys[key] = true;
        });
        for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
          b.addEventListener(ev, () => {
            pongKeys[key] = false;
          });
        }
        return b;
      };

      body.append(
        h('div', { class: 'mg-head' }, h('h2', {}, 'Ping Pong'), h('span', { class: 'mg-score', id: 'pong-score' })),
        h('p', { class: 'quiet small', id: 'pong-status' }),
        pongCanvas,
        h(
          'div',
          { class: 'mg-controls' },
          holdBtn('▲ Up', 'up'),
          holdBtn('▼ Down', 'down'),
          h('span', { class: 'grow' }),
          h('button', { type: 'button', class: 'btn go small', id: 'pong-rematch', hidden: true, onclick: () => act('pong', 'rematch') }, 'Rematch'),
          h('button', { type: 'button', class: 'btn small', onclick: leave }, 'Leave table'),
        ),
      );
      pongLastT = performance.now();
      cancelAnimationFrame(pongRaf);
      pongRaf = requestAnimationFrame(pongTick);
    }

    updatePongHeader();
    const status = $('#pong-status');
    const rematch = $('#pong-rematch');
    if (mg.status === 'over') {
      const winName = mg.winner === 'left' ? mg.leftName : mg.rightName;
      status.textContent = `${winName} wins! (First to ${mg.winAt})`;
      rematch.hidden = mg.role === 'watch';
    } else if (mg.status === 'bot') {
      status.textContent = mg.role === 'watch'
        ? 'Watching solo rally vs Bot.'
        : 'Rally vs Bot — W/S, ↑/↓ or drag the court. A classmate can join for 1v1!';
      rematch.hidden = true;
    } else {
      status.textContent = mg.role === 'watch'
        ? 'Watching 1v1 match.'
        : `You are ${mg.role === 'left' ? 'Left (Gold)' : 'Right (Blue)'} — first to ${mg.winAt}. W/S, ↑/↓ or drag.`;
      rematch.hidden = true;
    }
    drawPong();
  }

  // ---- Chess ------------------------------------------------------------------------

  function chessClockMs(mg, side) {
    if (mg.status !== 'live' || mg.state.turn !== side || !mg.turnAt) return mg.clocks[side];
    return Math.max(0, mg.clocks[side] - (Date.now() + room.skew - mg.turnAt));
  }

  function updateChessClocks() {
    if (!current || current.kind !== 'chess') return;
    const wEl = $('#chess-clock-w');
    const bEl = $('#chess-clock-b');
    if (wEl) wEl.textContent = clock(chessClockMs(current, 'w'));
    if (bEl) bEl.textContent = clock(chessClockMs(current, 'b'));
  }

  function renderChess(mg) {
    renderedKind = 'chess';
    clearInterval(chessClockTimer);
    if (mg.status === 'live') chessClockTimer = setInterval(updateChessClocks, 250);

    const flipped = mg.role === 'b';
    const myTurn = mg.status === 'live' && mg.state.turn === mg.role;
    const st = mg.state;

    // Clear stale selection if board changed or not our turn
    if (!myTurn || (chessSelected && st.board[chessSelected[0]]?.[chessSelected[1]]?.[0] !== mg.role)) {
      chessSelected = null;
      chessPromo = null;
    }
    const moves = chessSelected ? legalMoves(st, chessSelected[0], chessSelected[1]) : [];
    const moveTargets = new Map(moves.map((m) => [`${m.to[0]},${m.to[1]}`, m]));

    let msg = '';
    if (mg.status === 'waiting') msg = 'Waiting for a classmate to sit across the table…';
    else if (mg.status === 'over') {
      const winnerName = mg.winner === 'w' ? mg.wName : mg.winner === 'b' ? mg.bName : null;
      const why = { checkmate: 'Checkmate!', stalemate: 'Stalemate — draw.', draw: 'Draw.', timeout: 'Time is up!', resign: 'Resigned.', left: 'Opponent left the table.' }[mg.reason] || 'Game over.';
      msg = winnerName ? `${why} ${winnerName} wins!` : why;
    } else if (st.status === 'check') {
      msg = myTurn ? 'Check! Your move.' : `Check on ${st.turn === 'w' ? mg.wName : mg.bName}.`;
    } else {
      msg = myTurn ? 'Your turn — click a piece to move.' : mg.role === 'watch' ? `${st.turn === 'w' ? mg.wName : mg.bName} to move.` : `Waiting for ${st.turn === 'w' ? mg.wName : mg.bName}…`;
    }

    const boardEl = h('div', { class: 'chess-board' });
    for (let vr = 0; vr < 8; vr++) {
      for (let vc = 0; vc < 8; vc++) {
        const r = flipped ? 7 - vr : vr;
        const c = flipped ? 7 - vc : vc;
        const piece = st.board[r][c];
        const key = `${r},${c}`;
        const hit = moveTargets.get(key);
        const isLight = (r + c) % 2 === 0;
        const isSel = chessSelected && chessSelected[0] === r && chessSelected[1] === c;
        const isLast =
          st.lastMove &&
          ((st.lastMove.from[0] === r && st.lastMove.from[1] === c) ||
            (st.lastMove.to[0] === r && st.lastMove.to[1] === c));
        const inCheckKing = st.status === 'check' && piece === `${st.turn}K`;
        const cls = [
          'chess-sq',
          isLight ? 'light' : 'dark',
          isSel ? 'sel' : '',
          isLast ? 'last' : '',
          hit ? (piece || hit.special === 'ep' ? 'cap' : 'dot') : '',
          inCheckKing ? 'check' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const btn = h(
          'button',
          {
            type: 'button',
            class: cls,
            'aria-label': `${String.fromCharCode(97 + c)}${8 - r}`,
            onclick: () => onChessClick(mg, r, c, hit),
          },
          piece ? h('span', { class: `piece ${piece[0]}` }, CHESS_GLYPHS[piece]) : '',
        );
        boardEl.append(btn);
      }
    }

    const capLine = (side) =>
      h('span', { class: 'chess-caps' }, (st.captured?.[side] || []).map((p) => CHESS_GLYPHS[p]).join(''));

    const topSide = flipped ? 'w' : 'b';
    const botSide = flipped ? 'b' : 'w';
    const playerBar = (side) =>
      h(
        'div',
        { class: `chess-bar ${mg.status === 'live' && st.turn === side ? 'turn' : ''}` },
        h('span', { class: `swatch ${side}` }),
        h('b', {}, (side === 'w' ? mg.wName : mg.bName) || 'Open seat'),
        capLine(side),
        h('span', { class: 'grow' }),
        h('span', { class: 'chess-clock', id: `chess-clock-${side}` }, clock(chessClockMs(mg, side))),
      );

    const promoBar = chessPromo
      ? h(
          'div',
          { class: 'mg-controls promo-bar' },
          h('span', {}, 'Promote pawn to: '),
          ...PROMO_PIECES.map((pr) =>
            h(
              'button',
              {
                type: 'button',
                class: 'btn go small',
                onclick: () => {
                  const p = chessPromo;
                  chessPromo = null;
                  chessSelected = null;
                  act('chess', 'move', { from: p.from, to: p.to, promo: pr });
                },
              },
              CHESS_GLYPHS[`${mg.role}${pr}`],
            ),
          ),
        )
      : '';

    const isPlayer = mg.role === 'w' || mg.role === 'b';
    const drawOfferedByOther = isPlayer && mg.drawOffer && mg.drawOffer !== mg.role;
    const drawOfferedByMe = isPlayer && mg.drawOffer === mg.role;

    body.innerHTML = '';
    body.append(
      h('div', { class: 'mg-head' }, h('h2', {}, 'Chess'), h('span', { class: 'quiet small' }, '5 min chill blitz')),
      h('p', { class: 'quiet small' }, msg),
      playerBar(topSide),
      boardEl,
      playerBar(botSide),
      promoBar,
      h(
        'div',
        { class: 'mg-controls' },
        isPlayer && mg.status === 'live'
          ? h(
              'button',
              { type: 'button', class: `btn small ${drawOfferedByOther ? 'go' : ''}`, disabled: drawOfferedByMe, onclick: () => act('chess', 'offer-draw') },
              drawOfferedByOther ? 'Accept draw' : drawOfferedByMe ? 'Draw offered' : 'Offer draw',
            )
          : '',
        isPlayer && mg.status === 'live'
          ? h('button', { type: 'button', class: 'btn small', onclick: () => act('chess', 'resign') }, 'Resign')
          : '',
        isPlayer && mg.status === 'over' && mg.wName && mg.bName
          ? h('button', { type: 'button', class: 'btn go small', onclick: () => act('chess', 'rematch') }, 'Rematch (swap sides)')
          : '',
        h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'btn small', onclick: leave }, 'Leave table'),
      ),
    );
  }

  function onChessClick(mg, r, c, hit) {
    if (mg.status !== 'live' || mg.state.turn !== mg.role) return;
    if (hit && chessSelected) {
      if (hit.special === 'promo') {
        chessPromo = { from: chessSelected, to: [r, c] };
        renderChess(mg);
        return;
      }
      const from = chessSelected;
      chessSelected = null;
      chessPromo = null;
      sound.blip(6);
      act('chess', 'move', { from, to: [r, c] });
      return;
    }
    const piece = mg.state.board[r][c];
    if (piece && piece[0] === mg.role) {
      chessSelected = chessSelected && chessSelected[0] === r && chessSelected[1] === c ? null : [r, c];
      chessPromo = null;
      renderChess(mg);
    } else if (chessSelected) {
      chessSelected = null;
      chessPromo = null;
      renderChess(mg);
    }
  }

  // ---- Connect Four -----------------------------------------------------------------

  function renderConnect4(mg) {
    renderedKind = 'connect4';
    const isPlayer = mg.role === 'r' || mg.role === 'y';
    const myTurn = mg.status === 'live' && mg.turn === mg.role;
    const winSet = new Set((mg.winCells || []).map(([r, c]) => `${r},${c}`));

    let msg = '';
    if (mg.status === 'waiting') msg = 'Waiting for a classmate to join…';
    else if (mg.status === 'over') {
      const winnerName = mg.winner === 'r' ? mg.rName : mg.winner === 'y' ? mg.yName : null;
      msg = mg.reason === 'draw' ? 'Board full — draw!' : mg.reason === 'left' ? `${winnerName} wins (opponent left).` : `${winnerName} connects four!`;
    } else {
      msg = myTurn ? 'Your turn — pick a column (or press 1–7).' : `Waiting for ${mg.turn === 'r' ? mg.rName : mg.yName}…`;
    }

    const board = h('div', { class: 'c4-board' });
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 7; c++) {
        const v = mg.grid[r][c];
        const win = winSet.has(`${r},${c}`);
        const last = mg.last && mg.last[0] === r && mg.last[1] === c;
        const cell = h('button', {
          type: 'button',
          class: `c4-cell ${v || ''} ${win ? 'win' : ''} ${last ? 'last' : ''}`,
          disabled: !myTurn || !!mg.grid[0][c],
          title: `Drop in column ${c + 1}`,
          onclick: () => {
            sound.blip(4 + c);
            act('connect4', 'drop', { col: c });
          },
        });
        board.append(cell);
      }
    }

    body.innerHTML = '';
    body.append(
      h('div', { class: 'mg-head' }, h('h2', {}, 'Connect Four'), h('span', { class: 'quiet small' }, `${mg.rName || 'Red'} vs ${mg.yName || 'Gold'}`)),
      h('p', { class: 'quiet small' }, msg),
      board,
      h(
        'div',
        { class: 'mg-controls' },
        isPlayer && mg.status === 'over' && mg.rName && mg.yName
          ? h('button', { type: 'button', class: 'btn go small', onclick: () => act('connect4', 'rematch') }, 'Rematch')
          : '',
        h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'btn small', onclick: leave }, 'Leave table'),
      ),
    );
  }

  // ---- Arcade Snake -----------------------------------------------------------------

  const SNAKE_W = 20;
  const SNAKE_H = 15;

  function setSnakeDir(next) {
    if (!snake) return;
    const [dx, dy] = snake.dir;
    if (next[0] === -dx && next[1] === -dy) return; // no 180-degree reversal
    snake.nextDir = next;
  }

  function placeApple(segs) {
    const taken = new Set(segs.map(([x, y]) => `${x},${y}`));
    const free = [];
    for (let y = 0; y < SNAKE_H; y++) {
      for (let x = 0; x < SNAKE_W; x++) {
        if (!taken.has(`${x},${y}`)) free.push([x, y]);
      }
    }
    return free.length ? free[Math.floor(Math.random() * free.length)] : null;
  }

  function startSnake() {
    clearInterval(snakeTimer);
    const bodySegs = [[10, 7], [9, 7], [8, 7]];
    snake = { body: bodySegs, dir: [1, 0], nextDir: [1, 0], apple: placeApple(bodySegs), score: 0, alive: true };
    drawSnake();
    updateSnakeHud();
    snakeTimer = setInterval(stepSnake, 115);
  }

  function stepSnake() {
    if (!snake?.alive || !isOpen() || current?.kind !== 'arcade') {
      clearInterval(snakeTimer);
      return;
    }
    snake.dir = snake.nextDir;
    const [hx, hy] = snake.body[0];
    const nx = hx + snake.dir[0];
    const ny = hy + snake.dir[1];
    const eating = snake.apple && nx === snake.apple[0] && ny === snake.apple[1];
    const hitBody = snake.body.slice(0, eating ? undefined : -1).some(([x, y]) => x === nx && y === ny);
    if (nx < 0 || nx >= SNAKE_W || ny < 0 || ny >= SNAKE_H || hitBody) {
      snake.alive = false;
      clearInterval(snakeTimer);
      sound.tune('ko');
      if (snake.score > 0) act('arcade', 'score', { score: snake.score });
      updateSnakeHud();
      drawSnake();
      return;
    }
    snake.body.unshift([nx, ny]);
    if (eating) {
      snake.score += 1;
      sound.blip(5 + (snake.score % 10));
      snake.apple = placeApple(snake.body);
      if (!snake.apple) {
        snake.alive = false;
        clearInterval(snakeTimer);
        act('arcade', 'score', { score: snake.score });
      }
    } else {
      snake.body.pop();
    }
    updateSnakeHud();
    drawSnake();
  }

  function drawSnake() {
    const c = $('#snake-canvas');
    if (!c || !snake) return;
    const g = c.getContext('2d');
    const S = 18;
    g.fillStyle = '#120d22';
    g.fillRect(0, 0, c.width, c.height);
    // Subtle pixel grid
    g.fillStyle = '#1b1433';
    for (let y = 0; y < SNAKE_H; y++) {
      for (let x = 0; x < SNAKE_W; x++) {
        if ((x + y) % 2 === 0) g.fillRect(x * S, y * S, S, S);
      }
    }
    if (snake.apple) {
      g.fillStyle = '#ff8ad8';
      g.fillRect(snake.apple[0] * S + 3, snake.apple[1] * S + 3, S - 6, S - 6);
    }
    snake.body.forEach(([x, y], i) => {
      g.fillStyle = i === 0 ? '#ffcf4a' : '#5ee08a';
      g.fillRect(x * S + 2, y * S + 2, S - 4, S - 4);
    });
  }

  function updateSnakeHud() {
    const el = $('#snake-score');
    const btn = $('#snake-start');
    if (el && snake) el.textContent = snake.alive ? `Score: ${snake.score}` : `Game over! Score: ${snake.score}`;
    if (btn && snake) btn.textContent = snake.alive ? 'Restart' : 'Play again';
  }

  function renderArcade(mg) {
    if (renderedKind !== 'arcade') {
      renderedKind = 'arcade';
      body.innerHTML = '';
      const c = h('canvas', { id: 'snake-canvas', class: 'pong-canvas', width: SNAKE_W * 18, height: SNAKE_H * 18 });
      const pad = h(
        'div',
        { class: 'snake-pad' },
        h('button', { type: 'button', class: 'btn small', onclick: () => setSnakeDir([0, -1]) }, '▲'),
        h(
          'div',
          { class: 'snake-pad-mid' },
          h('button', { type: 'button', class: 'btn small', onclick: () => setSnakeDir([-1, 0]) }, '◀'),
          h('button', { type: 'button', class: 'btn small', onclick: () => setSnakeDir([0, 1]) }, '▼'),
          h('button', { type: 'button', class: 'btn small', onclick: () => setSnakeDir([1, 0]) }, '▶'),
        ),
      );
      body.append(
        h('div', { class: 'mg-head' }, h('h2', {}, 'Arcade Snake'), h('span', { class: 'mg-score', id: 'snake-score' }, 'Score: 0')),
        h('p', { class: 'quiet small' }, 'Arrow keys / WASD to steer. Break-time high scores are just for bragging rights!'),
        c,
        pad,
        h('div', { id: 'snake-top', class: 'snake-top' }),
        h(
          'div',
          { class: 'mg-controls' },
          h('button', { type: 'button', class: 'btn go small', id: 'snake-start', onclick: startSnake }, 'Play'),
          h('span', { class: 'grow' }),
          h('button', { type: 'button', class: 'btn small', onclick: leave }, 'Leave arcade'),
        ),
      );
      startSnake();
    }
    const topEl = $('#snake-top');
    if (topEl) {
      topEl.innerHTML = '';
      if (mg.top?.length) {
        topEl.append(
          h('span', { class: 'quiet small' }, 'Today’s best: '),
          ...mg.top.map((s, i) => h('span', { class: 'chip info' }, `${i + 1}. ${s.name} (${s.score})`)),
        );
      }
    }
  }

  // ---- Main render hook -------------------------------------------------------------

  function render(s) {
    state = s;
    const mg = s.mode === 'free' ? s.minigame : null;
    if (!mg) {
      if (current) stopLoops();
      current = null;
      renderedKind = null;
      modal.hidden = true;
      return;
    }
    const prevKind = current?.kind;
    if (prevKind && prevKind !== mg.kind) stopLoops();
    current = mg;
    modal.hidden = false;

    if (mg.kind === 'pong') renderPong(mg);
    else if (mg.kind === 'chess') renderChess(mg);
    else if (mg.kind === 'connect4') renderConnect4(mg);
    else if (mg.kind === 'arcade') renderArcade(mg);
  }

  return { open, leave, isOpen, render, pongFrame };
}
