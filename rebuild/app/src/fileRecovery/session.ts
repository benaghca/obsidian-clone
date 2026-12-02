// Which snapshot is on screen, and which text the buttons may use.
// A selection change drops the previous text before the next read finishes,
// so Restore cannot write one note's snapshot into another. It does not
// drop a restore that has already started. One restore runs at a time, and
// it stays bound to the vault that opened the dialog.

export interface LoadedRecovery {
  path: string;
  id: number;
  text: string;
  preview: string;
  vault: string;
}

export interface RecoverySession {
  path: string | null;
  id: number | null;
  vault: string;
  loaded: LoadedRecovery | null;
  restoring: boolean;
  /** Non-zero while this session owns the single in-flight restore. */
  flight: number;
  generation: number;
}

let nextFlight = 1;
let activeFlight = 0;
let flightListener: { id: object; fn: () => void } | null = null;

/** The open dialog hears when the in-flight restore releases the guard. */
export function watchFlight(listener: () => void): () => void {
  const id = {};
  flightListener = { id, fn: listener };
  return () => {
    if (flightListener?.id === id) flightListener = null;
  };
}

function releaseFlight(flight: number): void {
  if (flight === 0 || flight !== activeFlight) return;
  activeFlight = 0;
  flightListener?.fn();
}

export function createSession(vault = ""): RecoverySession {
  return { path: null, id: null, vault, loaded: null, restoring: false, flight: 0, generation: 0 };
}

export function selectPath(session: RecoverySession, path: string, firstId: number | null): RecoverySession {
  return {
    path,
    id: firstId,
    vault: session.vault,
    loaded: null,
    restoring: session.restoring,
    flight: session.flight,
    generation: session.generation + 1,
  };
}

export function selectSnapshot(session: RecoverySession, id: number): RecoverySession {
  return { ...session, id, loaded: null, generation: session.generation + 1 };
}

/** Publish a read only when it is still the selection that asked for it. */
export function publish(session: RecoverySession, generation: number, text: string, preview: string): RecoverySession {
  if (generation !== session.generation || session.path === null || session.id === null) return session;
  return {
    ...session,
    loaded: { path: session.path, id: session.id, text, preview, vault: session.vault },
  };
}

export function beginRestore(session: RecoverySession): { session: RecoverySession; loaded: LoadedRecovery | null; flight: number } {
  const loaded = session.loaded;
  if (
    activeFlight !== 0
    || session.restoring
    || !loaded
    || loaded.path !== session.path
    || loaded.id !== session.id
    || loaded.vault !== session.vault
  ) {
    return { session, loaded: null, flight: 0 };
  }
  const flight = nextFlight++;
  activeFlight = flight;
  return { session: { ...session, restoring: true, flight }, loaded, flight };
}

export function endRestore(session: RecoverySession): RecoverySession {
  const flight = session.flight;
  const next = { ...session, restoring: false, flight: 0 };
  releaseFlight(flight);
  return next;
}

/**
 * The dialog that started `flight` has finished, even when that dialog's
 * session was already replaced. A flight of 0 is not a restore.
 * A second release of the same flight does not notify again.
 */
export function finishFlight(flight: number): void {
  releaseFlight(flight);
}

/** Copy may run while a restore flight is active. Restore uses {@link actionsReady}. */
export function copyReady(session: RecoverySession): boolean {
  const loaded = session.loaded;
  return !!loaded && loaded.path === session.path && loaded.id === session.id && loaded.vault === session.vault;
}

export function actionsReady(session: RecoverySession): boolean {
  const loaded = session.loaded;
  return !session.restoring && activeFlight === 0 && !!loaded && loaded.path === session.path && loaded.id === session.id && loaded.vault === session.vault;
}
