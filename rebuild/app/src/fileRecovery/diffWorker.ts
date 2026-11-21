import { lineDiff, type DiffLine } from "./diff";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; snapshot: string; current: string }>) => void) | null;
  postMessage: (data: { id: number; diff: DiffLine[] | null }) => void;
};

scope.onmessage = (event) => {
  const { id, snapshot, current } = event.data;
  scope.postMessage({ id, diff: lineDiff(snapshot, current) });
};
