/** Shared handling for failed lazy imports and global chunk errors. */
import { isChunkError, recoverChunkError } from './chunk-recovery';

interface ChunkErrorHandlerOptions {
  maxRetries?: number;
  retryDelay?: number;
  onError?: (error: Error) => void;
}

export class ChunkErrorHandler {
  private static handlersRegistered = false;

  static isChunkError(error: unknown): boolean {
    return isChunkError(error);
  }

  static async handleChunkError(error: Error, options: ChunkErrorHandlerOptions = {}): Promise<void> {
    options.onError?.(error);
    recoverChunkError(error);
  }

  static async performHardReload(): Promise<void> {
    recoverChunkError(new Error('ChunkLoadError'));
  }

  static resetRetryCount(): void {
    // A successful app mount does not mean every lazy route can load. Keep the
    // per-tab guard until the tab is closed so persistent failures cannot loop.
  }

  static wrapLazyImport<T>(
    importFn: () => Promise<{ default: T }>,
    componentName = 'Component'
  ): () => Promise<{ default: T }> {
    return async () => {
      try {
        return await importFn();
      } catch (error: unknown) {
        if (isChunkError(error)) {
          console.error(`ChunkErrorHandler: Failed to load ${componentName}`, error);
          recoverChunkError(error);
        }
        throw error;
      }
    };
  }

  static setupGlobalHandlers(): void {
    if (this.handlersRegistered) return;
    this.handlersRegistered = true;
    window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
      recoverChunkError(event.reason);
    });
    window.addEventListener('error', (event: ErrorEvent) => {
      recoverChunkError(event.error ?? event.message);
    });
  }

  static removeGlobalHandlers(): void {
    // The handlers are registered once for the lifetime of the page.
  }
}

export default ChunkErrorHandler;
