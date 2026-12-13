// Unit tests for shared pure chess rules (legal moves, check, checkmate, stalemate, castling, en passant, promotion).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialChess, legalMoves, allLegalMoves, inCheck, applyChessMove } from '../public/js/shared/chess.js';

const play = (state, moves) => moves.reduce((s, [from, to, promo]) => applyChessMove(s, from, to, promo), state);

test('initial chess setup has 20 opening moves and Scholar’s Mate ends in checkmate', () => {
  const start = initialChess();
  assert.equal(allLegalMoves(start, 'w').length, 20);
  // 1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7#
  const mated = play(start, [
    [[6, 4], [4, 4]],
    [[1, 4], [3, 4]],
    [[7, 5], [4, 2]],
    [[0, 1], [2, 2]],
    [[7, 3], [3, 7]],
    [[0, 6], [2, 5]],
    [[3, 7], [1, 5]],
  ]);
  assert.equal(mated.status, 'checkmate');
  assert.equal(mated.winner, 'w');
  assert.equal(inCheck(mated.board, 'b'), true);
  assert.throws(() => applyChessMove(mated, [0, 4], [1, 5]), /over/);
});

test('en passant removes the passed pawn and castling checks attacked squares', () => {
  // White pawn e2-e4-e5, black plays d7-d5, white captures en passant e5xd6
  const ep = play(initialChess(), [
    [[6, 4], [4, 4]],
    [[1, 0], [2, 0]],
    [[4, 4], [3, 4]],
    [[1, 3], [3, 3]],
    [[3, 4], [2, 3]],
  ]);
  assert.equal(ep.board[2][3], 'wP');
  assert.equal(ep.board[3][3], null, 'captured pawn removed from rank 5');
  assert.deepEqual(ep.captured.w, ['bP']);

  // Castling kingside works when clear and safe, and is blocked if f1 is attacked.
  const castleBoard = Array.from({ length: 8 }, () => Array(8).fill(null));
  castleBoard[7][4] = 'wK';
  castleBoard[7][7] = 'wR';
  castleBoard[0][4] = 'bK';
  const safe = { ...initialChess(), board: castleBoard };
  const after = applyChessMove(safe, [7, 4], [7, 6]);
  assert.equal(after.board[7][6], 'wK');
  assert.equal(after.board[7][5], 'wR');
  assert.equal(after.castling.wK, false);

  const attackedBoard = castleBoard.map((r) => r.slice());
  attackedBoard[0][5] = 'bR'; // attacks f1 (passing square)
  const blocked = { ...initialChess(), board: attackedBoard };
  assert.throws(() => applyChessMove(blocked, [7, 4], [7, 6]), /Illegal/);
});

test('pawn promotion, pinned pieces, stalemate and insufficient material draw work', () => {
  const board = Array.from({ length: 8 }, () => Array(8).fill(null));
  board[1][0] = 'wP';
  board[7][4] = 'wK';
  board[0][7] = 'bK';
  const promoState = { ...initialChess(), board, castling: { wK: false, wQ: false, bK: false, bQ: false } };
  const promoted = applyChessMove(promoState, [1, 0], [0, 0], 'N');
  assert.equal(promoted.board[0][0], 'wN');

  // Pinned rook cannot move off the file exposing its king
  const pinBoard = Array.from({ length: 8 }, () => Array(8).fill(null));
  pinBoard[7][4] = 'wK';
  pinBoard[5][4] = 'wR';
  pinBoard[0][4] = 'bR';
  pinBoard[0][0] = 'bK';
  const pinState = { ...initialChess(), board: pinBoard, castling: { wK: false, wQ: false, bK: false, bQ: false } };
  assert.ok(legalMoves(pinState, 5, 4).every((m) => m.to[1] === 4), 'pinned rook stays on e-file');

  // Stalemate: bK at a8, wK at c6, wQ moves e5 -> c7 leaving no legal moves without check
  const staleBoard = Array.from({ length: 8 }, () => Array(8).fill(null));
  staleBoard[0][0] = 'bK';
  staleBoard[2][2] = 'wK';
  staleBoard[3][4] = 'wQ';
  const stale = applyChessMove(
    { ...initialChess(), board: staleBoard, castling: { wK: false, wQ: false, bK: false, bQ: false } },
    [3, 4],
    [1, 2],
  );
  assert.equal(stale.status, 'stalemate');
  assert.equal(stale.winner, null);

  // Insufficient material: K vs K after last pawn is captured
  const insBoard = Array.from({ length: 8 }, () => Array(8).fill(null));
  insBoard[4][4] = 'wK';
  insBoard[4][5] = 'bP';
  insBoard[0][0] = 'bK';
  const draw = applyChessMove(
    { ...initialChess(), board: insBoard, castling: { wK: false, wQ: false, bK: false, bQ: false } },
    [4, 4],
    [4, 5],
  );
  assert.equal(draw.status, 'draw');
});
