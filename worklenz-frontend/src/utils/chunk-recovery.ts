const RELOAD_KEY = 'chunk_error_reload_attempted';

export function isChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const name = error instanceof Error ? error.name : '';
  return name === 'ChunkLoadError' ||
    message.includes('Failed to fetch dynamically imported module') ||
    message.includes('Importing a module script failed') ||
    message.includes('Unable to preload CSS') ||
    message.includes('ChunkLoadError') ||
    message.includes('Loading chunk') ||
    message.includes('Loading CSS chunk') ||
    (name === 'TypeError' && message.includes('fetch'));
}

/** Reload once after a failed lazy import; leave persistent failures visible to the user. */
export function recoverChunkError(error: unknown, reload: () => void = () => window.location.reload()): boolean {
  if (!isChunkError(error)) return false;

  try {
    if (sessionStorage.getItem(RELOAD_KEY)) return false;
    sessionStorage.setItem(RELOAD_KEY, '1');
    if (sessionStorage.getItem(RELOAD_KEY) !== '1') return false;
  } catch {
    // Without persistent storage a reload could loop indefinitely.
    return false;
  }

  reload();
  return true;
}
