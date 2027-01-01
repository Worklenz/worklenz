import { useGetMeQuery } from '@/store/api-v2';
import type { ClientAuthMethod, ClientCapabilities, ClientMe, ClientRole, ClientSections } from '@/types/v2';

const NO_CAPABILITIES: ClientCapabilities = {
  comment: false,
  upload: false,
  submitChangeRequest: false,
  approve: false,
  manageUsers: false,
  viewBilling: false,
};

const ALL_SECTIONS: ClientSections = { progress: true, tasks: true, files: true };

export interface ClientAccess {
  me: ClientMe | undefined;
  isLoading: boolean;
  role: ClientRole | undefined;
  authMethod: ClientAuthMethod | undefined;
  can: ClientCapabilities;
  invoicesVisible: boolean;
  /** The parts of a project to show: tabs, columns and widgets. */
  sections: ClientSections;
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
    sections: data?.sections ?? ALL_SECTIONS,
    adminsCanInvite: data?.adminsCanInvite ?? false,
    adminsCanRemove: data?.adminsCanRemove ?? false,
  };
};
