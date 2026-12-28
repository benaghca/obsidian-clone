import { createSurfaceSaves } from "../surfaceSaves";

export const {
  attach: attachDrawing, track: trackDrawing, load: loadDrawing, holdWrite: holdDrawingWrite,
  hold: holdDrawings, release: releaseDrawings, retarget: retargetDrawings, discard: discardDrawings,
  pending: drawingsPending, snapshot: snapshotDrawings, save: saveDrawings,
  useCopies: useDrawingCopies, check: checkDrawing,
  onCopy: onDrawingCopy, liveTexts: liveDrawingTexts, sending: sendingDrawing,
  commitScene: commitDrawing, move: moveOpenDrawing, stageLinks: stageDrawingLinks, expectLinks: expectDrawingLinks,
} = createSurfaceSaves();
