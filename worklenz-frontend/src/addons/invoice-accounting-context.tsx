import { Suspense, createContext, useContext } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { getAddonSlotItems } from './addon-slots';

export type InvoiceAccountingSyncStatus = 'pending' | 'synced' | 'failed' | 'conflict';

export interface InvoiceAccountingStatus {
  invoiceId: string;
  mappingId: string;
  connectionId: string;
  connectorId: string;
  connectorName: string;
  syncStatus: InvoiceAccountingSyncStatus;
  reason: string | null;
  externalId: string | null;
  externalUrl: string | null;
  hasExternalCopy: boolean;
  updatedAt: string;
}

export interface InvoiceAccountingContextValue {
  statuses: Record<string, InvoiceAccountingStatus>;
  isLoading: boolean;
  isEnabled: boolean;
  retryingMappingId: string | null;
  retry: (status: InvoiceAccountingStatus) => Promise<void>;
  refresh: () => void;
}

const DEFAULT_VALUE: InvoiceAccountingContextValue = {
  statuses: {},
  isLoading: false,
  isEnabled: false,
  retryingMappingId: null,
  retry: async () => undefined,
  refresh: () => undefined,
};

export const InvoiceAccountingContext = createContext<InvoiceAccountingContextValue>(DEFAULT_VALUE);

export function useInvoiceAccounting(): InvoiceAccountingContextValue {
  return useContext(InvoiceAccountingContext);
}

export function useInvoiceAccountingStatus(
  invoiceId: string | undefined
): InvoiceAccountingStatus | undefined {
  const { statuses } = useInvoiceAccounting();
  return invoiceId ? statuses[invoiceId] : undefined;
}

export function safeHttpsExternalUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

interface ProviderComponentProps {
  invoiceIds: string[];
  children: ReactNode;
}

interface StatusComponentProps {
  invoiceId: string;
  mode: 'compact' | 'tag' | 'detail';
}

export function InvoiceAccountingProvider({
  invoiceIds,
  children,
}: ProviderComponentProps) {
  const item = getAddonSlotItems('invoiceAccountingProvider')[0];
  const Provider = item?.component as ComponentType<ProviderComponentProps> | undefined;
  if (!Provider) {
    return <>{children}</>;
  }
  return (
    <Suspense fallback={<>{children}</>}>
      <Provider invoiceIds={invoiceIds}>{children}</Provider>
    </Suspense>
  );
}

export function InvoiceAccountingStatusSlot({
  invoiceId,
  mode,
}: StatusComponentProps) {
  const item = getAddonSlotItems('invoiceAccountingStatus')[0];
  const StatusComponent = item?.component as ComponentType<StatusComponentProps> | undefined;
  if (!StatusComponent) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <StatusComponent invoiceId={invoiceId} mode={mode} />
    </Suspense>
  );
}
