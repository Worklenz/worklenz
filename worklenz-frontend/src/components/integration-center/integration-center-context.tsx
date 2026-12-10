import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { IntegrationCenterScope, IntegrationSourceState } from './integration-center.types';

export interface IntegrationCenterContextValue {
  scope: IntegrationCenterScope;
  projectId?: string;
  projectName?: string;
  /** Closes the surrounding modal, if any. */
  close: () => void;
  select: (id: string | null) => void;
  publish: (sourceId: string, state: IntegrationSourceState | null) => void;
  registerHost: (id: string, host: HTMLElement) => () => void;
}

export const IntegrationCenterContext = createContext<IntegrationCenterContextValue | null>(null);
const IntegrationDetailContext = createContext(false);

export function useIntegrationCenter() {
  const context = useContext(IntegrationCenterContext);
  if (!context) throw new Error('useIntegrationCenter must be used inside an IntegrationCenter');
  return context;
}

/** True when rendered inside an integration's detail panel. */
export function useIsInIntegrationDetail() {
  return useContext(IntegrationDetailContext);
}

/**
 * Publishes a source's list entries to the Integration Center.
 * Call it on every render with the source's current state.
 */
export function useIntegrationSource(sourceId: string, state: IntegrationSourceState) {
  const context = useContext(IntegrationCenterContext);
  useEffect(() => {
    context?.publish(sourceId, state);
  });
  useEffect(() => () => context?.publish(sourceId, null), [context, sourceId]);
}

/**
 * The detail panel content for one entry. It stays mounted, so dialogs and
 * OAuth callbacks keep working, and is shown in the panel when the entry is selected.
 */
export function IntegrationDetail({ id, children }: { id: string; children: ReactNode }) {
  const context = useContext(IntegrationCenterContext);
  const [host] = useState(() => document.createElement('div'));
  useLayoutEffect(
    () => (context ? context.registerHost(id, host) : undefined),
    [context, id, host]
  );
  if (!context) return null;
  return createPortal(
    <IntegrationDetailContext.Provider value>{children}</IntegrationDetailContext.Provider>,
    host
  );
}
