import { createSurfaceSaves } from "../surfaceSaves";
import { applyFileMoves, canApplyFileMoves, filePathMoves } from "./document";

export const {
  attach: attachCanvas, track: trackCanvas, load: loadCanvas, holdWrite: holdCanvasWrite,
  hold: holdCanvases, release: releaseCanvases, retarget: retargetCanvases, discard: discardCanvases,
  pending: canvasesPending, snapshot: snapshotCanvases, save: saveCanvases,
  useCopies: useCanvasCopies, reconcile: boardChanged, check: checkBoard, read: readBoard,
  onCopy: onCanvasCopy, sending: sendingCanvas, keepCopy: preserveCanvasInput,
  cardsUnchanged: fileCardsUnchanged, cardsWritten: fileCardsWritten,
  moveAll: moveOpenCanvases, move: retargetOpenCanvas, stageLinks: stageCanvasLinks, expectLinks: expectCanvasLinks,
} = createSurfaceSaves((before, after, models) => {
  const moved = filePathMoves(before, after);
  if (!moved || !models.length || !models.every(text => canApplyFileMoves(text, moved))) return null;
  return (text) => applyFileMoves(text, moved);
});
