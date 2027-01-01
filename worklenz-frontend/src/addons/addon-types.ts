import { ComponentType, ReactNode } from 'react';
import type { RouteObject } from 'react-router-dom';
import type { Middleware, Reducer } from '@reduxjs/toolkit';

export interface AddonManifest {
  id: string;
  name: string;
  version: string;
  requiresCore?: string;
  license?: string;
  migrationsTable?: string;
  apiPrefix?: string;
  dbPrefix?: string;
}

export interface AddonSlotItem {
  key: string;
  labelKey?: string;
  defaultLabel?: string;
  icon?: ReactNode;
  order?: number;
  dataIndex?: string;
  width?: number;
  align?: 'left' | 'center' | 'right';
  sorter?: boolean;
  component?: ComponentType<any>;
  path?: string;
  adminOnly?: boolean;
  freePlanFeature?: boolean;
  guestExcluded?: boolean;
  /** Settings pages: sidebar group (defaults to Financial & Billing). */
  groupKey?: string;
  groupDefaultLabel?: string;
  /**
   * Navigation items: a hook deciding whether the item is shown. When provided it
   * replaces the `adminOnly` check, so access can be granted per member.
   * Must follow the rules of hooks (it is called on every navbar render).
   */
  useIsVisible?: () => boolean;
}

export interface AddonSlots {
  projectSettingsTabs?: AddonSlotItem[];
  projectListColumns?: AddonSlotItem[];
  navigationItems?: AddonSlotItem[];
  settingsPages?: AddonSlotItem[];
  integrationSettings?: AddonSlotItem[];
  invoiceAccountingProvider?: AddonSlotItem[];
  invoiceAccountingStatus?: AddonSlotItem[];
  [customSlotName: string]: AddonSlotItem[] | undefined;
}

export interface AddonStoreConfig {
  reducers?: Record<string, Reducer<any, any>>;
  middlewares?: Middleware[];
}

export interface AddonRegistry {
  addonRoutes: RouteObject[];
  addonSlots: AddonSlots;
  addonReducers: Record<string, Reducer<any, any>>;
  addonMiddlewares: Middleware[];
  /** Translation bundles keyed by add-on id (the i18n namespace), then by language. */
  addonLocales: Record<string, Record<string, Record<string, unknown>>>;
}
