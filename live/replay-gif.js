import { GIFEncoder, applyPalette, quantize } from './vendor/gifenc-1.0.3.js';
import { drawShareBoard, parseFenBoard, parseUciSquares, prepareShareBoards } from '../analysis/share-card.js?v=20261130-i18n-r2';

export async function encodeReplayGif({ snapshot, orientation, players, openingLabel, isCurrent }) {
  const pieces = await prepareShareBoards();
  const canvas = document.createElement('canvas');
  canvas.width = 336;
  canvas.height = 384;
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('GIF canvas unavailable');
  const gif = GIFEncoder();
  const { initialFen, moves, result } = snapshot;

  for (let ply = 0; ply <= moves.length; ply++) {
    if (!isCurrent()) return null;
    const move = moves[ply - 1];
    const last = ply === moves.length;
    const played = move ? parseUciSquares(move.uci) : null;
    ctx.fillStyle = '#f4f7ef';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#172b25';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(players, width / 2, 17, width - 18);
    const label = move ? move.moveNumber + (move.turn === 'b' ? '… ' : '. ') + move.san : openingLabel;
    ctx.fillText(last ? label + '  ·  ' + result : label, width / 2, 369, width - 18);
    drawShareBoard(ctx, {
      board: parseFenBoard(move?.fen ?? initialFen), orientation, arrows: played ? [{ ...played, role: 'played' }] : []
    }, pieces, 8, 32, 320);
    const { data } = ctx.getImageData(0, 0, width, height);
    const palette = quantize(data, 64);
    gif.writeFrame(applyPalette(data, palette), width, height, {
      palette, delay: last ? 2000 : ply === 0 ? 950 : 450
    });
    if (ply % 6 === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }

  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}
