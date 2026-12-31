import {
  AppstoreOutlined,
  BankOutlined,
  FileZipOutlined,
  GlobalOutlined,
  GroupOutlined,
  IdcardOutlined,
  LockOutlined,
  NotificationOutlined,
  ProfileOutlined,
  SettingOutlined,
  TagsOutlined,
  TeamOutlined,
  UserOutlined,
  UserSwitchOutlined,
  BulbOutlined,
  DeleteOutlined,
  DollarCircleOutlined,
  ApiOutlined,
  UsergroupAddOutlined,
  QuestionCircleOutlined,
} from '@/shared/antd-imports';
import { KeyOutlined, MobileOutlined, RobotOutlined, SwapOutlined } from '@ant-design/icons';
import { getAddonSlotItems } from '@/addons/addon-slots';
import React, { ReactNode, lazy } from 'react';
import { ILocalSession } from '@/types/auth/local-session.types';
import { canUseFeature, isSelfHostedSession } from '@/utils/subscription-utils';
const ProfileSettings = lazy(() => import('../../pages/settings/profile/profile-settings'));
const NotificationsSettings = lazy(
  () => import('../../pages/settings/notifications/notifications-settings')
);
const ClientsSettings = lazy(() => import('../../pages/settings/clients/clients-settings'));
const DepartmentsSettings = lazy(
  () => import('@/pages/settings/departments/departments-settings')
);
const PracticesSettings = lazy(() => import('@/pages/settings/practices/practices-settings'));
const JobTitlesSettings = lazy(() => import('@/pages/settings/job-titles/job-titles-settings'));
const LabelsSettings = lazy(() => import('../../pages/settings/labels/LabelsSettings'));
const CategoriesSettings = lazy(
  () => import('../../pages/settings/categories/categories-settings')
);
const ProjectTemplatesSettings = lazy(
  () => import('@/pages/settings/project-templates/project-templates-settings')
);
const TaskTemplatesSettings = lazy(
  () => import('@/pages/settings/task-templates/task-templates-settings')
);
const TeamMembersSettings = lazy(
  () => import('@/pages/settings/team-members/TeamMembersSettings')
);
const GuestMembersSettings = lazy(
  () => import('@/pages/settings/guest-members/guest-members-settings')
);
const TeamHierarchy = lazy(() => import('@/components/settings/team-hierarchy/team-hierarchy'));
const TeamsSettings = lazy(() => import('../../pages/settings/teams/teams-settings'));
const ChangePassword = lazy(() => import('@/pages/settings/change-password/change-password'));
const LanguageAndRegionSettings = lazy(
  () => import('@/pages/settings/language-and-region/language-and-region-settings')
);
const AppearanceSettings = lazy(() => import('@/pages/settings/appearance/appearance-settings'));
const AccountDeletion = lazy(() => import('@/pages/settings/account-deletion/AccountDeletion'));
const IntegrationsSettings = lazy(
  () => import('@/pages/settings/integrations/IntegrationsSettings')
);
const MobileAppSettings = lazy(
  () => import('@/pages/settings/mobile-app/mobile-app-settings')
);
const AiAssistantsSettings = lazy(
  () => import('@/pages/settings/ai-assistants/AiAssistantsSettings')
);
const ApiKeysSettings = lazy(() => import('@/pages/settings/api-keys/ApiKeysSettings'));
const ConfigurationSettings = lazy(
  () => import('@/pages/settings/configuration/configuration-settings')
);
const OrganizationCurrencySettings = lazy(
  () => import('@/pages/settings/organization-currency/organization-currency-settings')
);

const HelpSettings = lazy(() => import('@/pages/settings/help/help-settings'));
const RateCardSettings = lazy(
  () => import('@/pages/settings/rate-card-settings/RateCardSettings')
);

// type of menu item in settings sidebar
type SettingMenuItem = {
  key: string;
  name: string;
  defaultValue: string;
  endpoint: string;
  groupKey?: string;
  groupDefaultValue?: string;
  icon: ReactNode;
  element: ReactNode;
  adminOnly?: boolean;
  isDangerous?: boolean;
  /** Registry feature the plan must grant for the item to be listed. */
  requiredFeature?: string;
  showInSidebar?: boolean;
  /** Hidden on self-hosted deployments, where the feature does not exist. */
  cloudOnly?: boolean;
};
// settings all element items use for sidebar and routes
const addonSettingsItems: SettingMenuItem[] = getAddonSlotItems('settingsPages').map(item => ({
  key: item.key,
  name: item.labelKey ?? item.key,
  defaultValue: item.defaultLabel ?? item.key,
  endpoint: item.path ?? item.key,
  groupKey: item.groupKey ?? 'financial-billing',
  groupDefaultValue: item.groupDefaultLabel ?? 'Financial & Billing',
  icon: item.icon,
  element: item.component ? React.createElement(item.component) : null,
  adminOnly: item.adminOnly ?? true,
}));

export const settingsItems: SettingMenuItem[] = [
  // Available for everyone
  {
    key: 'profile',
    name: 'profile',
    defaultValue: 'Profile',
    endpoint: 'profile',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(UserOutlined),
    element: React.createElement(ProfileSettings),
  },
  {
    key: 'notifications',
    name: 'notifications',
    defaultValue: 'Notifications',
    endpoint: 'notifications',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(NotificationOutlined),
    element: React.createElement(NotificationsSettings),
  },
  {
    key: 'appearance',
    name: 'appearance',
    defaultValue: 'Appearance',
    endpoint: 'appearance',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(BulbOutlined),
    element: React.createElement(AppearanceSettings),
  },
  {
    key: 'change-password',
    name: 'change-password',
    defaultValue: 'Change Password',
    endpoint: 'password',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(LockOutlined),
    element: React.createElement(ChangePassword),
  },
  {
    key: 'language-and-region',
    name: 'language-and-region',
    defaultValue: 'Language and Region',
    endpoint: 'language-and-region',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(GlobalOutlined),
    element: React.createElement(LanguageAndRegionSettings),
  },
  {
    key: 'mobile-app',
    name: 'mobile-app',
    defaultValue: 'Mobile App',
    endpoint: 'mobile-app',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(MobileOutlined),
    element: React.createElement(MobileAppSettings),
    // Not offered to self-hosted deployments.
    cloudOnly: true,
  },
  {
    key: 'ai-assistants',
    name: 'ai-assistants',
    defaultValue: 'AI Assistants',
    endpoint: 'ai-assistants',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(RobotOutlined),
    element: React.createElement(AiAssistantsSettings),
  },
  {
    key: 'api-keys',
    name: 'api-keys',
    defaultValue: 'API Keys',
    endpoint: 'api-keys',
    groupKey: 'account-personal',
    groupDefaultValue: 'Account & Personal',
    icon: React.createElement(KeyOutlined),
    element: React.createElement(ApiKeysSettings),
  },
  // Admin only items
  {
    key: 'clients',
    name: 'clients',
    defaultValue: 'Clients',
    endpoint: 'clients',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(UserSwitchOutlined),
    element: React.createElement(ClientsSettings),
    adminOnly: true,
  },
  {
    key: 'departments',
    name: 'departments',
    defaultValue: 'Departments',
    endpoint: 'departments',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(GroupOutlined),
    element: React.createElement(DepartmentsSettings),
    adminOnly: true,
  },
  {
    key: 'practices',
    name: 'practices',
    defaultValue: 'Practices',
    endpoint: 'practices',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(AppstoreOutlined),
    element: React.createElement(PracticesSettings),
    adminOnly: true,
  },
  {
    key: 'job-titles',
    name: 'job-titles',
    defaultValue: 'Job Titles',
    endpoint: 'job-titles',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(IdcardOutlined),
    element: React.createElement(JobTitlesSettings),
    adminOnly: true,
  },
  {
    key: 'labels',
    name: 'labels',
    defaultValue: 'Labels',
    endpoint: 'labels',
    groupKey: 'project-workflow',
    groupDefaultValue: 'Project & Workflow',
    icon: React.createElement(TagsOutlined),
    element: React.createElement(LabelsSettings),
    adminOnly: true,
  },
  {
    key: 'categories',
    name: 'categories',
    defaultValue: 'Categories',
    endpoint: 'categories',
    groupKey: 'project-workflow',
    groupDefaultValue: 'Project & Workflow',
    icon: React.createElement(GroupOutlined),
    element: React.createElement(CategoriesSettings),
    adminOnly: true,
  },
  {
    key: 'project-templates',
    name: 'project-templates',
    defaultValue: 'Project Templates',
    endpoint: 'project-templates',
    groupKey: 'project-workflow',
    groupDefaultValue: 'Project & Workflow',
    icon: React.createElement(FileZipOutlined),
    element: React.createElement(ProjectTemplatesSettings),
    adminOnly: true,
  },
  {
    key: 'task-templates',
    name: 'task-templates',
    defaultValue: 'Task Templates',
    endpoint: 'task-templates',
    groupKey: 'project-workflow',
    groupDefaultValue: 'Project & Workflow',
    icon: React.createElement(ProfileOutlined),
    element: React.createElement(TaskTemplatesSettings),
    adminOnly: true,
  },
  {
    key: 'team-members',
    name: 'team-members',
    defaultValue: 'Team Members',
    endpoint: 'team-members',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(TeamOutlined),
    element: React.createElement(TeamMembersSettings),
    adminOnly: true,
  },
  {
    key: 'guest-members',
    name: 'guest-members',
    defaultValue: 'Guest Members',
    endpoint: 'guest-members',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(UsergroupAddOutlined),
    element: React.createElement(GuestMembersSettings),
    adminOnly: true,
  },
  {
    key: 'team-hierarchy',
    name: 'team-hierarchy',
    defaultValue: 'Team Hierarchy',
    endpoint: 'team-hierarchy',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(TeamOutlined),
    element: React.createElement(TeamHierarchy),
    adminOnly: true,
  },
  {
    key: 'ratecard',
    name: 'ratecard',
    defaultValue: 'Rate Card',
    endpoint: 'ratecard',
    groupKey: 'financial-billing',
    groupDefaultValue: 'Financial & Billing',
    icon: React.createElement(DollarCircleOutlined),
    element: React.createElement(RateCardSettings),
    requiredFeature: 'finance_module',
    adminOnly: true,
  },
  {
    key: 'organization-currency',
    name: 'organization-currency',
    defaultValue: 'Currency',
    endpoint: 'organization-currency',
    groupKey: 'financial-billing',
    groupDefaultValue: 'Financial & Billing',
    icon: React.createElement(SwapOutlined),
    element: React.createElement(OrganizationCurrencySettings),
    adminOnly: true,
  },
  {
    key: 'teams',
    name: 'teams',
    defaultValue: 'Teams',
    endpoint: 'teams',
    groupKey: 'workspace-setup',
    groupDefaultValue: 'Workspace Setup',
    icon: React.createElement(BankOutlined),
    element: React.createElement(TeamsSettings),
    adminOnly: true,
  },
  {
    key: 'integrations',
    name: 'integrations',
    defaultValue: 'Integrations',
    endpoint: 'integrations',
    groupKey: 'system-integrations',
    groupDefaultValue: 'System & Integrations',
    icon: React.createElement(ApiOutlined),
    element: React.createElement(IntegrationsSettings),
    adminOnly: true,
  },
  {
    key: 'configuration',
    name: 'configuration',
    defaultValue: 'Configuration',
    endpoint: 'configuration',
    groupKey: 'system-integrations',
    groupDefaultValue: 'System & Integrations',
    icon: React.createElement(SettingOutlined),
    element: React.createElement(ConfigurationSettings),
    adminOnly: true,
  },
  {
    key: 'help',
    name: 'help',
    defaultValue: 'Help',
    endpoint: 'help',
    groupKey: 'help-support',
    groupDefaultValue: 'Help & Support',
    icon: React.createElement(QuestionCircleOutlined),
    element: React.createElement(HelpSettings),
  },
  ...addonSettingsItems,
  // Danger zone - always at the bottom
  {
    key: 'account-deletion',
    name: 'account-deletion',
    defaultValue: 'Account Deletion',
    endpoint: 'account-deletion',
    groupKey: 'danger-zone',
    groupDefaultValue: 'Danger Zone',
    icon: React.createElement(DeleteOutlined),
    element: React.createElement(AccountDeletion),
    isDangerous: true,
  },
];

export const getAccessibleSettings = (isAdmin: boolean, session: ILocalSession | null) => {
  const isSelfHosted = isSelfHostedSession(session);

  return settingsItems.filter(item => {
    if (item.cloudOnly && isSelfHosted) return false;

    // Check admin requirement
    if (item.adminOnly && !isAdmin) {
      return false;
    }

    // Check plan requirement
    if (item.requiredFeature && !canUseFeature(session, item.requiredFeature)) return false;

    return true;
  });
};
