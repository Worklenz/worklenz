/** The tabs of the client hub, in display order. */
export const HUB_TABS = [
  'overview',
  'projects',
  'approvals',
  'change-requests',
  'quotes',
  'people',
  'activity',
] as const;

export type HubTab = (typeof HUB_TABS)[number];

/** `?tab=` values of the old client workspace. Bookmarks and older links still use them. */
const LEGACY_TABS = { users: 'people', billing: 'quotes' } as const;

export type WorkspaceTab = HubTab | keyof typeof LEGACY_TABS;

export const DEFAULT_WORKSPACE_TAB: HubTab = 'overview';

const isHubTab = (value: string): value is HubTab =>
  (HUB_TABS as readonly string[]).includes(value);

const isLegacyTab = (value: string): value is keyof typeof LEGACY_TABS =>
  Object.prototype.hasOwnProperty.call(LEGACY_TABS, value);

/** Reads `?tab=`, translating old values. Anything unknown opens Overview. */
export const parseWorkspaceTab = (value: string | null | undefined): HubTab => {
  if (!value) return DEFAULT_WORKSPACE_TAB;
  if (isLegacyTab(value)) return LEGACY_TABS[value];
  return isHubTab(value) ? value : DEFAULT_WORKSPACE_TAB;
};

export const CLIENTS_PATH = '/worklenz/client-portal/clients';

/** The one URL every entry point uses to open a client, so they all land on the same page. */
export const clientWorkspacePath = (clientId: string, tab?: WorkspaceTab): string => {
  const target = parseWorkspaceTab(tab);
  return `${CLIENTS_PATH}/${clientId}${target !== DEFAULT_WORKSPACE_TAB ? `?tab=${target}` : ''}`;
};
