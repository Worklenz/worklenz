import { useGetMeQuery } from '@/store/api-v2';
import type { ClientAuthMethod, ClientCapabilities, ClientMe, ClientRole } from '@/types/v2';

const NO_CAPABILITIES: ClientCapabilities = {
  comment: false,
  upload: false,
  submitChangeRequest: false,
  approve: false,
  manageUsers: false,
  viewBilling: false,
};

export interface ClientAccess {
  me: ClientMe | undefined;
  isLoading: boolean;
  role: ClientRole | undefined;
  authMethod: ClientAuthMethod | undefined;
  can: ClientCapabilities;
  invoicesVisible: boolean;
  adminsCanInvite: boolean;
  adminsCanRemove: boolean;
}

/**
 * Who the signed-in client is and what they may do. The role and capabilities are resolved on the
 * server on every request; this is only for choosing what to render.
 */
export const useClientAccess = (): ClientAccess => {
  const { data, isLoading } = useGetMeQuery();
  const viewBilling = data?.capabilities?.viewBilling ?? data?.invoicesVisible ?? false;
  const can: ClientCapabilities = data?.capabilities
    ? {
        ...data.capabilities,
        viewBilling,
      }
    : NO_CAPABILITIES;
  const invoicesVisible = Boolean(data?.invoicesVisible && viewBilling);

  return {
    me: data,
    isLoading,
    role: data?.role,
    authMethod: data?.authMethod,
    can,
    invoicesVisible,
    adminsCanInvite: data?.adminsCanInvite ?? false,
    adminsCanRemove: data?.adminsCanRemove ?? false,
  };
};
