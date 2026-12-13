// Pure chess rules shared by the server (authoritative validation) and the browser
// (legal-move highlights). Board[0] is rank 8 (Black's back rank), Board[7] is rank 1.
// Pieces are 2-char strings: 'wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'bP', ... or null.

const BACK = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
const PROMOS = ['Q', 'R', 'B', 'N'];
const inBounds = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
const oppOf = (color) => (color === 'w' ? 'b' : 'w');

function cloneBoard(board) {
  return board.map((row) => row.slice());
}

/** Starting chess position. */
export function initialChess() {
  const board = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (let c = 0; c < 8; c++) {
    board[0][c] = `b${BACK[c]}`;
    board[1][c] = 'bP';
    board[6][c] = 'wP';
    board[7][c] = `w${BACK[c]}`;
  }
  return {
    board,
    turn: 'w',
    castling: { wK: true, wQ: true, bK: true, bQ: true },
    ep: null, // [r, c] square skipped by a 2-step pawn push on the previous turn
    halfmove: 0,
    moveCount: 0,
    lastMove: null,
    status: 'playing', // 'playing' | 'check' | 'checkmate' | 'stalemate' | 'draw'
    winner: null,
    captured: { w: [], b: [] },
  };
}

/** True if square (r, c) is attacked by any piece of `byColor`. */
export function isAttacked(board, r, c, byColor) {
  // Pawn attacks (coming from the direction opposite to byColor's advance)
  const pawnRow = byColor === 'w' ? r + 1 : r - 1;
  for (const dc of [-1, 1]) {
    if (inBounds(pawnRow, c + dc) && board[pawnRow][c + dc] === `${byColor}P`) return true;
  }
  // Knight attacks
  for (const [dr, dc] of [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]]) {
    if (inBounds(r + dr, c + dc) && board[r + dr][c + dc] === `${byColor}N`) return true;
  }
  // King attacks
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if ((dr || dc) && inBounds(r + dr, c + dc) && board[r + dr][c + dc] === `${byColor}K`) return true;
    }
  }
  // Orthogonal sliders (rook, queen)
  for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    for (let k = 1; k < 8; k++) {
      const nr = r + dr * k;
      const nc = c + dc * k;
      if (!inBounds(nr, nc)) break;
      const p = board[nr][nc];
      if (!p) continue;
      if (p === `${byColor}R` || p === `${byColor}Q`) return true;
      break;
    }
  }
  // Diagonal sliders (bishop, queen)
  for (const [dr, dc] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    for (let k = 1; k < 8; k++) {
      const nr = r + dr * k;
      const nc = c + dc * k;
      if (!inBounds(nr, nc)) break;
      const p = board[nr][nc];
      if (!p) continue;
      if (p === `${byColor}B` || p === `${byColor}Q`) return true;
      break;
    }
  }
  return false;
}

/** True if `color`'s king is currently in check. */
export function inCheck(board, color) {
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (board[r][c] === `${color}K`) return isAttacked(board, r, c, oppOf(color));
    }
  }
  return false;
}

function pseudoMoves(state, r, c) {
  const { board, castling, ep } = state;
  const piece = board[r]?.[c];
  if (!piece) return [];
  const color = piece[0];
  const type = piece[1];
  const opp = oppOf(color);
  const moves = [];

  if (type === 'P') {
    const dir = color === 'w' ? -1 : 1;
    const startRow = color === 'w' ? 6 : 1;
    const promoRow = color === 'w' ? 0 : 7;
    const one = r + dir;
    if (inBounds(one, c) && !board[one][c]) {
      moves.push({ to: [one, c], special: one === promoRow ? 'promo' : null });
      const two = r + dir * 2;
      if (r === startRow && !board[two][c]) moves.push({ to: [two, c], special: 'double' });
    }
    for (const dc of [-1, 1]) {
      const nc = c + dc;
      if (!inBounds(one, nc)) continue;
      if (board[one][nc]?.[0] === opp) {
        moves.push({ to: [one, nc], special: one === promoRow ? 'promo' : null });
      } else if (ep && ep[0] === one && ep[1] === nc) {
        moves.push({ to: [one, nc], special: 'ep' });
      }
    }
    return moves;
  }

  if (type === 'N') {
    for (const [dr, dc] of [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]]) {
      const nr = r + dr;
      const nc = c + dc;
      if (inBounds(nr, nc) && board[nr][nc]?.[0] !== color) moves.push({ to: [nr, nc], special: null });
    }
    return moves;
  }

  if (type === 'K') {
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (inBounds(nr, nc) && board[nr][nc]?.[0] !== color) moves.push({ to: [nr, nc], special: null });
      }
    }
    // Castling
    const home = color === 'w' ? 7 : 0;
    if (r === home && c === 4 && !isAttacked(board, home, 4, opp)) {
      if (
        castling[`${color}K`] &&
        board[home][7] === `${color}R` &&
        !board[home][5] &&
        !board[home][6] &&
        !isAttacked(board, home, 5, opp) &&
        !isAttacked(board, home, 6, opp)
      ) {
        moves.push({ to: [home, 6], special: 'castleK' });
      }
      if (
        castling[`${color}Q`] &&
        board[home][0] === `${color}R` &&
        !board[home][1] &&
        !board[home][2] &&
        !board[home][3] &&
        !isAttacked(board, home, 3, opp) &&
        !isAttacked(board, home, 2, opp)
      ) {
        moves.push({ to: [home, 2], special: 'castleQ' });
      }
    }
    return moves;
  }

  const dirs = [];
  if (type === 'R' || type === 'Q') dirs.push([-1, 0], [1, 0], [0, -1], [0, 1]);
  if (type === 'B' || type === 'Q') dirs.push([-1, -1], [-1, 1], [1, -1], [1, 1]);
  for (const [dr, dc] of dirs) {
    for (let k = 1; k < 8; k++) {
      const nr = r + dr * k;
      const nc = c + dc * k;
      if (!inBounds(nr, nc)) break;
      const target = board[nr][nc];
      if (!target) {
        moves.push({ to: [nr, nc], special: null });
      } else {
        if (target[0] === opp) moves.push({ to: [nr, nc], special: null });
        break;
      }
    }
  }
  return moves;
}

function stepBoard(board, from, move, promo = 'Q') {
  const next = cloneBoard(board);
  const [fr, fc] = from;
  const [tr, tc] = move.to;
  const piece = next[fr][fc];
  const color = piece[0];
  next[fr][fc] = null;
  next[tr][tc] = move.special === 'promo' ? `${color}${promo}` : piece;
  if (move.special === 'ep') next[fr][tc] = null;
  if (move.special === 'castleK') {
    next[tr][5] = next[tr][7];
    next[tr][7] = null;
  }
  if (move.special === 'castleQ') {
    next[tr][3] = next[tr][0];
    next[tr][0] = null;
  }
  return next;
}

/** Legal moves for the piece at (r, c), filtering out any move that leaves own king in check. */
export function legalMoves(state, r, c) {
  if (!inBounds(r, c)) return [];
  const piece = state.board[r][c];
  if (!piece) return [];
  const color = piece[0];
  return pseudoMoves(state, r, c).filter((m) => !inCheck(stepBoard(state.board, [r, c], m), color));
}

/** All legal moves for `color`. */
export function allLegalMoves(state, color = state.turn) {
  const out = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (state.board[r][c]?.[0] === color) {
        for (const m of legalMoves(state, r, c)) out.push({ from: [r, c], ...m });
      }
    }
  }
  return out;
}

/** True when neither side has enough pieces to ever deliver checkmate. */
function insufficientMaterial(board) {
  const pieces = [];
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (p && p[1] !== 'K') pieces.push({ type: p[1], square: (r + c) % 2 });
    }
  }
  if (pieces.length === 0) return true;
  if (pieces.length === 1 && (pieces[0].type === 'B' || pieces[0].type === 'N')) return true;
  if (pieces.length === 2 && pieces.every((p) => p.type === 'B') && pieces[0].square === pieces[1].square) return true;
  return false;
}

/** Apply a validated move and return the new chess state, or throw on illegal input. */
export function applyChessMove(state, from, to, promo = 'Q') {
  if (state.status !== 'playing' && state.status !== 'check') throw new Error('Game is already over');
  if (!Array.isArray(from) || !Array.isArray(to)) throw new Error('Invalid move');
  const [fr, fc] = from.map(Number);
  const [tr, tc] = to.map(Number);
  if (![fr, fc, tr, tc].every(Number.isInteger) || !inBounds(fr, fc) || !inBounds(tr, tc)) {
    throw new Error('Square out of bounds');
  }
  const piece = state.board[fr][fc];
  if (!piece || piece[0] !== state.turn) throw new Error('Not your piece');

  const move = legalMoves(state, fr, fc).find((m) => m.to[0] === tr && m.to[1] === tc);
  if (!move) throw new Error('Illegal move');

  const promoType = PROMOS.includes(promo) ? promo : 'Q';
  const board = stepBoard(state.board, [fr, fc], move, promoType);
  const captured = { w: state.captured.w.slice(), b: state.captured.b.slice() };
  const taken = move.special === 'ep' ? state.board[fr][tc] : state.board[tr][tc];
  if (taken) captured[state.turn].push(taken);

  const castling = { ...state.castling };
  if (piece === 'wK') {
    castling.wK = false;
    castling.wQ = false;
  }
  if (piece === 'bK') {
    castling.bK = false;
    castling.bQ = false;
  }
  if ((fr === 7 && fc === 0) || (tr === 7 && tc === 0)) castling.wQ = false;
  if ((fr === 7 && fc === 7) || (tr === 7 && tc === 7)) castling.wK = false;
  if ((fr === 0 && fc === 0) || (tr === 0 && tc === 0)) castling.bQ = false;
  if ((fr === 0 && fc === 7) || (tr === 0 && tc === 7)) castling.bK = false;

  const ep = move.special === 'double' ? [(fr + tr) / 2, fc] : null;
  const halfmove = piece[1] === 'P' || taken ? 0 : state.halfmove + 1;
  const nextTurn = oppOf(state.turn);

  const next = {
    board,
    turn: nextTurn,
    castling,
    ep,
    halfmove,
    moveCount: state.moveCount + 1,
    lastMove: { from: [fr, fc], to: [tr, tc] },
    status: 'playing',
    winner: null,
    captured,
  };

  const oppHasMoves = allLegalMoves(next, nextTurn).length > 0;
  const oppChecked = inCheck(board, nextTurn);
  if (!oppHasMoves) {
    next.status = oppChecked ? 'checkmate' : 'stalemate';
    next.winner = oppChecked ? state.turn : null;
  } else if (halfmove >= 100 || insufficientMaterial(board)) {
    next.status = 'draw';
  } else if (oppChecked) {
    next.status = 'check';
  }
  return next;
}
