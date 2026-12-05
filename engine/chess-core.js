/**
 * Maia 3 - Ultra-lightweight Chess Rules & State Engine
 * Handles FEN parsing, legal move generation, SAN/UCI formatting, and board state tracking.
 * Zero external dependencies.
 */

const PIECES = {
  P: { color: 'w', type: 'p' },
  N: { color: 'w', type: 'n' },
  B: { color: 'w', type: 'b' },
  R: { color: 'w', type: 'r' },
  Q: { color: 'w', type: 'q' },
  K: { color: 'w', type: 'k' },
  p: { color: 'b', type: 'p' },
  n: { color: 'b', type: 'n' },
  b: { color: 'b', type: 'b' },
  r: { color: 'b', type: 'r' },
  q: { color: 'b', type: 'q' },
  k: { color: 'b', type: 'k' }
};

const PIECE_BY_COLOR = {
  w: { p: PIECES.P, n: PIECES.N, b: PIECES.B, r: PIECES.R, q: PIECES.Q, k: PIECES.K },
  b: { p: PIECES.p, n: PIECES.n, b: PIECES.b, r: PIECES.r, q: PIECES.q, k: PIECES.k }
};

const KNIGHT_DELTAS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_DELTAS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const DIAG_DELTAS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const STRAIGHT_DELTAS = [[-1, 0], [0, -1], [0, 1], [1, 0]];
const PROMO_TYPES = ['q', 'r', 'b', 'n'];

const KNIGHT_TARGETS = Array.from({ length: 64 }, (_, sq) => {
  const r = sq >> 3, f = sq & 7;
  const targets = [];
  for (const [dr, df] of KNIGHT_DELTAS) {
    const nr = r + dr, nf = f + df;
    if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) targets.push((nr << 3) | nf);
  }
  return Uint8Array.from(targets);
});

const KING_TARGETS = Array.from({ length: 64 }, (_, sq) => {
  const r = sq >> 3, f = sq & 7;
  const targets = [];
  for (const [dr, df] of KING_DELTAS) {
    const nr = r + dr, nf = f + df;
    if (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) targets.push((nr << 3) | nf);
  }
  return Uint8Array.from(targets);
});

export class ChessBoard {
  static SQUARES = [
    'a1', 'b1', 'c1', 'd1', 'e1', 'f1', 'g1', 'h1',
    'a2', 'b2', 'c2', 'd2', 'e2', 'f2', 'g2', 'h2',
    'a3', 'b3', 'c3', 'd3', 'e3', 'f3', 'g3', 'h3',
    'a4', 'b4', 'c4', 'd4', 'e4', 'f4', 'g4', 'h4',
    'a5', 'b5', 'c5', 'd5', 'e5', 'f5', 'g5', 'h5',
    'a6', 'b6', 'c6', 'd6', 'e6', 'f6', 'g6', 'h6',
    'a7', 'b7', 'c7', 'd7', 'e7', 'f7', 'g7', 'h7',
    'a8', 'b8', 'c8', 'd8', 'e8', 'f8', 'g8', 'h8'
  ];

  static INITIAL_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  constructor(fen = ChessBoard.INITIAL_FEN) {
    this.board = new Array(64).fill(null);
    this.turn = 'w';
    this.castling = { K: true, Q: true, k: true, q: true };
    this.epSquare = null;
    this.halfMoves = 0;
    this.fullMoves = 1;
    this.whiteKingIdx = -1;
    this.blackKingIdx = -1;
    this.history = [];
    this.isValid = this.load(fen);
  }

  static squareToIndex(sq) {
    if (typeof sq === 'number') return sq;
    const file = sq.charCodeAt(0) - 97; // 'a' -> 0
    const rank = parseInt(sq[1], 10) - 1; // '1' -> 0
    return rank * 8 + file;
  }

  static indexToSquare(idx) {
    return ChessBoard.SQUARES[idx];
  }

  load(fen) {
    if (!fen || typeof fen !== 'string') return false;
    let clean = fen;
    if (clean.includes('%')) {
      try {
        clean = decodeURIComponent(clean);
      } catch (e) {}
    }
    clean = clean.replace(/_/g, ' ').trim();
    let tokens = clean.split(/\s+/);
    if (tokens.length === 1 && tokens[0].split('/').length === 8) {
      tokens = [tokens[0], 'w', '-', '-', '0', '1'];
    }
    if (tokens.length < 2) return false;

    const rows = tokens[0].split('/');
    if (rows.length !== 8) return false;

    const tempBoard = new Array(64).fill(null);
    let whiteKings = 0;
    let blackKings = 0;
    let whiteKingIdx = -1;
    let blackKingIdx = -1;

    for (let r = 7; r >= 0; r--) {
      const row = rows[7 - r];
      let f = 0;
      for (let ci = 0; ci < row.length; ci++) {
        const code = row.charCodeAt(ci);
        if (code >= 49 && code <= 56) {
          f += code - 48;
          if (f > 8) return false; // Rank exceeds 8 squares!
        } else {
          const piece = PIECES[row[ci]];
          if (!piece) return false;
          if (f >= 8) return false; // Rank exceeds 8 squares!
          const idx = (r << 3) | f;
          if (piece.type === 'k') {
            if (piece.color === 'w') {
              whiteKings++;
              whiteKingIdx = idx;
            } else {
              blackKings++;
              blackKingIdx = idx;
            }
          }
          if (piece.type === 'p' && (r === 0 || r === 7)) {
            return false; // Pawns cannot be on rank 1 or 8
          }
          tempBoard[idx] = piece;
          f++;
        }
      }
      if (f !== 8) {
        return false; // Rank must sum up to exactly 8 squares
      }
    }

    // Exactly 1 white king and 1 black king
    if (whiteKings !== 1 || blackKings !== 1) {
      return false;
    }

    // Kings cannot be adjacent to each other
    const wkRank = Math.floor(whiteKingIdx / 8);
    const wkFile = whiteKingIdx % 8;
    const bkRank = Math.floor(blackKingIdx / 8);
    const bkFile = blackKingIdx % 8;
    if (Math.abs(wkRank - bkRank) <= 1 && Math.abs(wkFile - bkFile) <= 1) {
      return false;
    }

    // Turn
    const turnToken = tokens[1];
    if (turnToken !== 'w' && turnToken !== 'b') {
      return false;
    }
    const turn = turnToken;

    // Castling flags
    const castlingStr = tokens[2] || '-';
    if (!/^(-|[KQkq]{1,4})$/.test(castlingStr)) {
      return false;
    }

    const whiteKingAtE1 = tempBoard[4]?.color === 'w' && tempBoard[4]?.type === 'k';
    const blackKingAtE8 = tempBoard[60]?.color === 'b' && tempBoard[60]?.type === 'k';
    const whiteRookAtH1 = tempBoard[7]?.color === 'w' && tempBoard[7]?.type === 'r';
    const whiteRookAtA1 = tempBoard[0]?.color === 'w' && tempBoard[0]?.type === 'r';
    const blackRookAtH8 = tempBoard[63]?.color === 'b' && tempBoard[63]?.type === 'r';
    const blackRookAtA8 = tempBoard[56]?.color === 'b' && tempBoard[56]?.type === 'r';

    const castling = {
      K: castlingStr.includes('K') && whiteKingAtE1 && whiteRookAtH1,
      Q: castlingStr.includes('Q') && whiteKingAtE1 && whiteRookAtA1,
      k: castlingStr.includes('k') && blackKingAtE8 && blackRookAtH8,
      q: castlingStr.includes('q') && blackKingAtE8 && blackRookAtA8
    };

    // En passant square
    let epSquare = null;
    const epStr = tokens[3] || '-';
    if (epStr !== '-') {
      if (!/^[a-h][36]$/.test(epStr)) {
        return false;
      }
      const epIdx = ChessBoard.squareToIndex(epStr);
      const epRank = Math.floor(epIdx / 8);
      if (turn === 'w' && epRank !== 5) return false; // Rank 6 (0-indexed 5) for black pawn double step
      if (turn === 'b' && epRank !== 2) return false; // Rank 3 (0-indexed 2) for white pawn double step
      epSquare = epIdx;
    }

    const halfMoves = tokens[4] ? parseInt(tokens[4], 10) : 0;
    const fullMoves = tokens[5] ? parseInt(tokens[5], 10) : 1;
    if (isNaN(halfMoves) || halfMoves < 0) return false;
    if (isNaN(fullMoves) || fullMoves < 1) return false;

    // Check if the side not to move is currently in check (impossible position)
    const prevBoard = this.board;
    this.board = tempBoard;
    const inactiveColor = turn === 'w' ? 'b' : 'w';
    const inactiveKingIdx = inactiveColor === 'w' ? whiteKingIdx : blackKingIdx;
    const isInactiveKingInCheck = this.isSquareAttacked(inactiveKingIdx, turn);
    this.board = prevBoard;

    if (isInactiveKingInCheck) {
      return false;
    }

    // All validations succeeded -> Commit transactional update
    this.board = tempBoard;
    this.turn = turn;
    this.castling = castling;
    this.epSquare = epSquare;
    this.halfMoves = halfMoves;
    this.fullMoves = fullMoves;
    this.whiteKingIdx = whiteKingIdx;
    this.blackKingIdx = blackKingIdx;
    return true;
  }

  getFen() {
    let fen = '';
    for (let r = 7; r >= 0; r--) {
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const piece = this.board[r * 8 + f];
        if (!piece) {
          empty++;
        } else {
          if (empty > 0) {
            fen += empty;
            empty = 0;
          }
          const char = piece.type;
          fen += piece.color === 'w' ? char.toUpperCase() : char.toLowerCase();
        }
      }
      if (empty > 0) fen += empty;
      if (r > 0) fen += '/';
    }

    fen += ` ${this.turn} `;
    let castling = '';
    const whiteKingAtE1 = this.board[4]?.color === 'w' && this.board[4]?.type === 'k';
    const blackKingAtE8 = this.board[60]?.color === 'b' && this.board[60]?.type === 'k';
    if (this.castling.K && whiteKingAtE1 && this.board[7]?.color === 'w' && this.board[7]?.type === 'r') castling += 'K';
    if (this.castling.Q && whiteKingAtE1 && this.board[0]?.color === 'w' && this.board[0]?.type === 'r') castling += 'Q';
    if (this.castling.k && blackKingAtE8 && this.board[63]?.color === 'b' && this.board[63]?.type === 'r') castling += 'k';
    if (this.castling.q && blackKingAtE8 && this.board[56]?.color === 'b' && this.board[56]?.type === 'r') castling += 'q';
    fen += (castling || '-') + ' ';
    fen += (this.epSquare !== null ? ChessBoard.indexToSquare(this.epSquare) : '-') + ' ';
    fen += `${this.halfMoves} ${this.fullMoves}`;
    return fen;
  }

  getPiece(sq) {
    const idx = ChessBoard.squareToIndex(sq);
    return this.board[idx];
  }

  isSquareAttacked(sqIdx, attackerColor) {
    const board = this.board;
    const f = sqIdx & 7;
    const r = sqIdx >> 3;

    // Pawns
    const pawnRank = r + (attackerColor === 'w' ? -1 : 1);
    if (pawnRank >= 0 && pawnRank < 8) {
      const base = pawnRank << 3;
      if (f > 0) {
        const p = board[base + f - 1];
        if (p && p.color === attackerColor && p.type === 'p') return true;
      }
      if (f < 7) {
        const p = board[base + f + 1];
        if (p && p.color === attackerColor && p.type === 'p') return true;
      }
    }

    // Knights
    const nTargets = KNIGHT_TARGETS[sqIdx];
    for (let i = 0; i < nTargets.length; i++) {
      const p = board[nTargets[i]];
      if (p && p.color === attackerColor && p.type === 'n') return true;
    }

    // Kings
    const kTargets = KING_TARGETS[sqIdx];
    for (let i = 0; i < kTargets.length; i++) {
      const p = board[kTargets[i]];
      if (p && p.color === attackerColor && p.type === 'k') return true;
    }

    // Sliders: Bishops/Queens (diagonals)
    for (let d = 0; d < 4; d++) {
      const dr = DIAG_DELTAS[d][0], df = DIAG_DELTAS[d][1];
      let cr = r + dr, cf = f + df;
      while (cr >= 0 && cr < 8 && cf >= 0 && cf < 8) {
        const p = board[(cr << 3) | cf];
        if (p) {
          if (p.color === attackerColor && (p.type === 'b' || p.type === 'q')) return true;
          break;
        }
        cr += dr;
        cf += df;
      }
    }

    // Sliders: Rooks/Queens (straights)
    for (let d = 0; d < 4; d++) {
      const dr = STRAIGHT_DELTAS[d][0], df = STRAIGHT_DELTAS[d][1];
      let cr = r + dr, cf = f + df;
      while (cr >= 0 && cr < 8 && cf >= 0 && cf < 8) {
        const p = board[(cr << 3) | cf];
        if (p) {
          if (p.color === attackerColor && (p.type === 'r' || p.type === 'q')) return true;
          break;
        }
        cr += dr;
        cf += df;
      }
    }

    return false;
  }

  inCheck(color = this.turn) {
    let kingIdx = color === 'w' ? this.whiteKingIdx : this.blackKingIdx;
    const kPiece = kingIdx >= 0 && kingIdx < 64 ? this.board[kingIdx] : null;
    if (!kPiece || kPiece.color !== color || kPiece.type !== 'k') {
      kingIdx = -1;
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (p && p.color === color && p.type === 'k') {
          kingIdx = i;
          break;
        }
      }
      if (color === 'w') this.whiteKingIdx = kingIdx;
      else this.blackKingIdx = kingIdx;
    }
    if (kingIdx === -1) return false;
    return this.isSquareAttacked(kingIdx, color === 'w' ? 'b' : 'w');
  }

  isCheck(color = this.turn) {
    return this.inCheck(color);
  }

  generatePseudoLegalMoves() {
    const moves = [];
    const color = this.turn;
    const enemyColor = color === 'w' ? 'b' : 'w';

    for (let idx = 0; idx < 64; idx++) {
      const p = this.board[idx];
      if (!p || p.color !== color) continue;

      const f = idx % 8;
      const r = Math.floor(idx / 8);

      if (p.type === 'p') {
        const forward = color === 'w' ? 8 : -8;
        const startRank = color === 'w' ? 1 : 6;
        const promoRank = color === 'w' ? 7 : 0;

        // 1 step forward
        const target1 = idx + forward;
        if (target1 >= 0 && target1 < 64 && !this.board[target1]) {
          const targetRank = Math.floor(target1 / 8);
          if (targetRank === promoRank) {
            for (const promo of ['q', 'r', 'b', 'n']) {
              moves.push({ from: idx, to: target1, piece: p, promo });
            }
          } else {
            moves.push({ from: idx, to: target1, piece: p });
            // 2 steps forward
            if (r === startRank) {
              const target2 = idx + forward * 2;
              if (!this.board[target2]) {
                moves.push({ from: idx, to: target2, piece: p });
              }
            }
          }
        }

        // Captures
        for (const df of [-1, 1]) {
          const tf = f + df;
          if (tf >= 0 && tf < 8) {
            const target = idx + forward + df;
            if (target >= 0 && target < 64) {
              const destPiece = this.board[target];
              const isPromo = Math.floor(target / 8) === promoRank;
              if (destPiece && destPiece.color === enemyColor) {
                if (isPromo) {
                  for (const promo of ['q', 'r', 'b', 'n']) {
                    moves.push({ from: idx, to: target, piece: p, captured: destPiece, promo });
                  }
                } else {
                  moves.push({ from: idx, to: target, piece: p, captured: destPiece });
                }
              } else if (target === this.epSquare) {
                // En passant
                moves.push({ from: idx, to: target, piece: p, enPassant: true });
              }
            }
          }
        }
      } else if (p.type === 'n') {
        const nTargets = KNIGHT_TARGETS[idx];
        for (let i = 0; i < nTargets.length; i++) {
          const target = nTargets[i];
          const destPiece = this.board[target];
          if (!destPiece || destPiece.color === enemyColor) {
            moves.push({ from: idx, to: target, piece: p, captured: destPiece || null });
          }
        }
      } else if (p.type === 'k') {
        const kTargets = KING_TARGETS[idx];
        for (let i = 0; i < kTargets.length; i++) {
          const target = kTargets[i];
          const destPiece = this.board[target];
          if (!destPiece || destPiece.color === enemyColor) {
            moves.push({ from: idx, to: target, piece: p, captured: destPiece || null });
          }
        }

        // Castling (requiring corresponding rook on starting square)
        if (color === 'w' && r === 0 && f === 4) {
          const rH1 = this.board[7];
          if (this.castling.K && rH1 && rH1.color === 'w' && rH1.type === 'r' && !this.board[5] && !this.board[6]) {
            if (!this.isSquareAttacked(4, 'b') && !this.isSquareAttacked(5, 'b') && !this.isSquareAttacked(6, 'b')) {
              moves.push({ from: 4, to: 6, piece: p, castling: 'K' });
            }
          }
          const rA1 = this.board[0];
          if (this.castling.Q && rA1 && rA1.color === 'w' && rA1.type === 'r' && !this.board[1] && !this.board[2] && !this.board[3]) {
            if (!this.isSquareAttacked(4, 'b') && !this.isSquareAttacked(3, 'b') && !this.isSquareAttacked(2, 'b')) {
              moves.push({ from: 4, to: 2, piece: p, castling: 'Q' });
            }
          }
        } else if (color === 'b' && r === 7 && f === 4) {
          const rH8 = this.board[63];
          if (this.castling.k && rH8 && rH8.color === 'b' && rH8.type === 'r' && !this.board[61] && !this.board[62]) {
            if (!this.isSquareAttacked(60, 'w') && !this.isSquareAttacked(61, 'w') && !this.isSquareAttacked(62, 'w')) {
              moves.push({ from: 60, to: 62, piece: p, castling: 'k' });
            }
          }
          const rA8 = this.board[56];
          if (this.castling.q && rA8 && rA8.color === 'b' && rA8.type === 'r' && !this.board[57] && !this.board[58] && !this.board[59]) {
            if (!this.isSquareAttacked(60, 'w') && !this.isSquareAttacked(59, 'w') && !this.isSquareAttacked(58, 'w')) {
              moves.push({ from: 60, to: 58, piece: p, castling: 'q' });
            }
          }
        }
      } else {
        // Rays for Bishop, Rook, Queen
        if (p.type === 'b' || p.type === 'q') {
          for (let d = 0; d < 4; d++) {
            const dr = DIAG_DELTAS[d][0], df = DIAG_DELTAS[d][1];
            let cr = r + dr, cf = f + df;
            while (cr >= 0 && cr < 8 && cf >= 0 && cf < 8) {
              const cur = (cr << 3) | cf;
              const destPiece = this.board[cur];
              if (!destPiece) {
                moves.push({ from: idx, to: cur, piece: p });
              } else {
                if (destPiece.color === enemyColor) {
                  moves.push({ from: idx, to: cur, piece: p, captured: destPiece });
                }
                break;
              }
              cr += dr;
              cf += df;
            }
          }
        }
        if (p.type === 'r' || p.type === 'q') {
          for (let d = 0; d < 4; d++) {
            const dr = STRAIGHT_DELTAS[d][0], df = STRAIGHT_DELTAS[d][1];
            let cr = r + dr, cf = f + df;
            while (cr >= 0 && cr < 8 && cf >= 0 && cf < 8) {
              const cur = (cr << 3) | cf;
              const destPiece = this.board[cur];
              if (!destPiece) {
                moves.push({ from: idx, to: cur, piece: p });
              } else {
                if (destPiece.color === enemyColor) {
                  moves.push({ from: idx, to: cur, piece: p, captured: destPiece });
                }
                break;
              }
              cr += dr;
              cf += df;
            }
          }
        }
      }
    }

    return moves;
  }

  makeMove(move) {
    const p = this.board[move.from];
    const capturedPiece = this.board[move.to];
    let epCaptureIdx = -1;
    let epCapturedPiece = null;
    if (move.enPassant) {
      epCaptureIdx = this.turn === 'w' ? move.to - 8 : move.to + 8;
      epCapturedPiece = this.board[epCaptureIdx];
      this.board[epCaptureIdx] = null;
    }

    const savedState = {
      from: move.from,
      to: move.to,
      movedPiece: p,
      capturedPiece,
      epCaptureIdx,
      epCapturedPiece,
      castling: move.castling || null,
      castlingK: this.castling.K,
      castlingQ: this.castling.Q,
      castlingk: this.castling.k,
      castlingq: this.castling.q,
      epSquare: this.epSquare,
      halfMoves: this.halfMoves,
      fullMoves: this.fullMoves,
      turn: this.turn,
      whiteKingIdx: this.whiteKingIdx,
      blackKingIdx: this.blackKingIdx
    };

    const isCapture = !!move.capture || !!capturedPiece || !!move.enPassant;
    this.board[move.from] = null;

    // Update 50-move half-move clock (reset on pawn moves and captures)
    if (p.type === 'p' || isCapture) {
      this.halfMoves = 0;
    } else {
      this.halfMoves++;
    }

    // Set piece on target square (with promotion if applicable)
    if (move.promo) {
      this.board[move.to] = PIECE_BY_COLOR[this.turn][move.promo];
    } else {
      this.board[move.to] = p;
    }

    // Handle castling rook movement
    if (move.castling === 'K') {
      this.board[7] = null;
      this.board[5] = PIECES.R;
    } else if (move.castling === 'Q') {
      this.board[0] = null;
      this.board[3] = PIECES.R;
    } else if (move.castling === 'k') {
      this.board[63] = null;
      this.board[61] = PIECES.r;
    } else if (move.castling === 'q') {
      this.board[56] = null;
      this.board[59] = PIECES.r;
    }

    // Update En Passant square
    if (p.type === 'p' && Math.abs(move.to - move.from) === 16) {
      this.epSquare = (move.from + move.to) >> 1;
    } else {
      this.epSquare = null;
    }

    // Update King index & Castling rights
    if (p.type === 'k') {
      if (this.turn === 'w') {
        this.whiteKingIdx = move.to;
        this.castling.K = false;
        this.castling.Q = false;
      } else {
        this.blackKingIdx = move.to;
        this.castling.k = false;
        this.castling.q = false;
      }
    }
    if (p.type === 'r') {
      if (move.from === 0) this.castling.Q = false;
      if (move.from === 7) this.castling.K = false;
      if (move.from === 56) this.castling.q = false;
      if (move.from === 63) this.castling.k = false;
    }
    if (move.to === 0) this.castling.Q = false;
    if (move.to === 7) this.castling.K = false;
    if (move.to === 56) this.castling.q = false;
    if (move.to === 63) this.castling.k = false;

    // Turn switch
    this.turn = this.turn === 'w' ? 'b' : 'w';
    if (this.turn === 'w') this.fullMoves++;
    return savedState;
  }

  undoMove(savedState) {
    const board = this.board;
    board[savedState.from] = savedState.movedPiece;
    board[savedState.to] = savedState.capturedPiece;
    if (savedState.epCaptureIdx !== -1) {
      board[savedState.epCaptureIdx] = savedState.epCapturedPiece;
    }
    if (savedState.castling === 'K') {
      board[5] = null;
      board[7] = PIECES.R;
    } else if (savedState.castling === 'Q') {
      board[3] = null;
      board[0] = PIECES.R;
    } else if (savedState.castling === 'k') {
      board[61] = null;
      board[63] = PIECES.r;
    } else if (savedState.castling === 'q') {
      board[59] = null;
      board[56] = PIECES.r;
    }
    this.turn = savedState.turn;
    this.castling.K = savedState.castlingK;
    this.castling.Q = savedState.castlingQ;
    this.castling.k = savedState.castlingk;
    this.castling.q = savedState.castlingq;
    this.epSquare = savedState.epSquare;
    this.halfMoves = savedState.halfMoves;
    this.fullMoves = savedState.fullMoves;
    this.whiteKingIdx = savedState.whiteKingIdx;
    this.blackKingIdx = savedState.blackKingIdx;
  }

  hasAnyLegalMove() {
    const pseudo = this.generatePseudoLegalMoves();
    const movingColor = this.turn;
    for (let i = 0; i < pseudo.length; i++) {
      const state = this.makeMove(pseudo[i]);
      const ok = !this.inCheck(movingColor);
      this.undoMove(state);
      if (ok) return true;
    }
    return false;
  }

  getLegalMoves({ includeSan = true } = {}) {
    const pseudo = this.generatePseudoLegalMoves();
    const legal = [];
    const movingColor = this.turn;

    for (let i = 0; i < pseudo.length; i++) {
      const move = pseudo[i];
      const state = this.makeMove(move);
      if (!this.inCheck(movingColor)) {
        legal.push(move);
      }
      this.undoMove(state);
    }

    // Attach UCI, SAN, and algebraic squares
    for (let i = 0; i < legal.length; i++) {
      const move = legal[i];
      move.fromSq = ChessBoard.SQUARES[move.from];
      move.toSq = ChessBoard.SQUARES[move.to];
      move.uci = move.fromSq + move.toSq + (move.promo || '');
      if (includeSan) {
        move.san = this.moveToSan(move, legal);
      }
    }
    return legal;
  }

  moveToSan(move, legalMoves = null, { includeCheck = true } = {}) {
    if (move.castling === 'K' || move.castling === 'k') return 'O-O';
    if (move.castling === 'Q' || move.castling === 'q') return 'O-O-O';

    const p = this.board[move.from];
    let san = '';
    const fromSq = ChessBoard.indexToSquare(move.from);
    const toSq = ChessBoard.indexToSquare(move.to);

    if (p.type !== 'p') {
      san += p.type.toUpperCase();
      // Disambiguation
      if (legalMoves) {
        const ambiguities = legalMoves.filter(
          m => m.to === move.to && m.from !== move.from && this.board[m.from]?.type === p.type
        );
        if (ambiguities.length > 0) {
          const sameFile = ambiguities.some(m => m.from % 8 === move.from % 8);
          const sameRank = ambiguities.some(m => Math.floor(m.from / 8) === Math.floor(move.from / 8));
          if (!sameFile) {
            san += fromSq[0];
          } else if (!sameRank) {
            san += fromSq[1];
          } else {
            san += fromSq;
          }
        }
      }
    } else {
      if (move.captured || move.enPassant) {
        san += fromSq[0];
      }
    }

    if (move.captured || move.enPassant) san += 'x';
    san += toSq;
    if (move.promo) san += `=${move.promo.toUpperCase()}`;

    if (includeCheck) {
      const state = this.makeMove(move);
      if (this.inCheck(this.turn)) {
        san += this.hasAnyLegalMove() ? '+' : '#';
      }
      this.undoMove(state);
    }

    return san;
  }

  // Quick evaluation to contrast human intuition against tactical/engine baseline
  evaluateSimple() {
    const weights = { p: 100, n: 310, b: 330, r: 500, q: 900, k: 0 };
    let score = 0;
    for (let i = 0; i < 64; i++) {
      const p = this.board[i];
      if (!p) continue;
      const v = weights[p.type] || 0;
      score += p.color === 'w' ? v : -v;
    }
    return this.turn === 'w' ? score : -score;
  }
}
