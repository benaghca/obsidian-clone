import { createSurfaceSaves } from "../surfaceSaves";
import { applyFileMoves, filePathMoves } from "./document";

export const {
  attach: attachCanvas, track: trackCanvas, load: loadCanvas, holdWrite: holdCanvasWrite,
  hold: holdCanvases, release: releaseCanvases, retarget: retargetCanvases, discard: discardCanvases,
  pending: canvasesPending, snapshot: snapshotCanvases, save: saveCanvases,
  useCopies: useCanvasCopies, reconcile: boardChanged, check: checkBoard, read: readBoard,
  moveAll: moveOpenCanvases, move: retargetOpenCanvas, stageLinks: stageCanvasLinks,
} = createSurfaceSaves((before, after) => {
  const moved = filePathMoves(before, after);
  return moved && ((text) => applyFileMoves(text, moved));
});
