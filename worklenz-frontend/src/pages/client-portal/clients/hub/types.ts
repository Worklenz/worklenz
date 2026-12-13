import type { ServerEnvelope } from '@/api/client-portal/company-users-api';
import type { ClientBoardRow } from '@/types/client-portal/v2';

/** The part of the board-row query result that the header and the key figures need. */
export interface BoardRowQuery {
  currentData?: ServerEnvelope<ClientBoardRow>;
  isError: boolean;
  refetch: () => void;
}
