// Which snapshot is on screen, and which text the buttons may use.
// A selection change drops the previous text before the next read finishes,
// so Restore cannot write one note's snapshot into another.

export interface LoadedRecovery {
  path: string;
  id: number;
  text: string;
  preview: string;
}

export interface RecoverySession {
  path: string | null;
  id: number | null;
  loaded: LoadedRecovery | null;
  restoring: boolean;
  generation: number;
}

export function createSession(): RecoverySession {
  return { path: null, id: null, loaded: null, restoring: false, generation: 0 };
}

export function selectPath(session: RecoverySession, path: string, firstId: number | null): RecoverySession {
  return { path, id: firstId, loaded: null, restoring: false, generation: session.generation + 1 };
}

export function selectSnapshot(session: RecoverySession, id: number): RecoverySession {
  return { ...session, id, loaded: null, restoring: false, generation: session.generation + 1 };
}

/** Publish a read only when it is still the selection that asked for it. */
export function publish(session: RecoverySession, generation: number, text: string, preview: string): RecoverySession {
  if (generation !== session.generation || session.path === null || session.id === null) return session;
  return { ...session, loaded: { path: session.path, id: session.id, text, preview } };
}

export function beginRestore(session: RecoverySession): { session: RecoverySession; loaded: LoadedRecovery | null } {
  const loaded = session.loaded;
  if (session.restoring || !loaded || loaded.path !== session.path || loaded.id !== session.id) {
    return { session, loaded: null };
  }
  return { session: { ...session, restoring: true }, loaded };
}

export function endRestore(session: RecoverySession): RecoverySession {
  return { ...session, restoring: false };
}

export function actionsReady(session: RecoverySession): boolean {
  const loaded = session.loaded;
  return !session.restoring && !!loaded && loaded.path === session.path && loaded.id === session.id;
}
