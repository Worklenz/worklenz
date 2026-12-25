import React from 'react';
import { HomeOutlined } from '@ant-design/icons';
import {
  AuditOutlined,
  FileDoneOutlined,
  MessageOutlined,
  ProjectOutlined,
  SwapOutlined,
} from '@/shared/antd-imports';

export type NavBadgeKey = 'discussions' | 'approvals' | 'changeRequests';

export interface ClientPortalMenuItems {
  key: string;
  /** i18n key; the English label is the default value. */
  name: string;
  defaultLabel: string;
  icon: React.ReactNode;
  /** Route segment under `/`. */
  endpoint: string;
  badge?: NavBadgeKey;
  /** Shown only when the operator turned Invoices on (GET /v2/me). */
  requiresInvoices?: boolean;
  /** Placement on phone (< 768px): fixed bottom bar or inside the More bottom sheet. */
  phonePlacement: 'bar' | 'more';
}

/**
 * Single navigation definition shared by desktop rail and phone bottom bar / More sheet.
 * Order matches spec/02-sharing-portal-phone.md Section A.
 */
export const clientPortalItems: ClientPortalMenuItems[] = [
  { key: 'dashboard', name: 'navigation.dashboard', defaultLabel: 'Home', icon: React.createElement(HomeOutlined), endpoint: 'dashboard', phonePlacement: 'bar' },
  { key: 'projects', name: 'navigation.projects', defaultLabel: 'Projects', icon: React.createElement(ProjectOutlined), endpoint: 'projects', phonePlacement: 'bar' },
  { key: 'approvals', name: 'navigation.approvals', defaultLabel: 'Approvals', icon: React.createElement(AuditOutlined), endpoint: 'approvals', badge: 'approvals', phonePlacement: 'bar' },
  { key: 'change-requests', name: 'navigation.changeRequests', defaultLabel: 'Requests', icon: React.createElement(SwapOutlined), endpoint: 'change-requests', badge: 'changeRequests', phonePlacement: 'more' },
  { key: 'discussions', name: 'navigation.discussions', defaultLabel: 'Messages', icon: React.createElement(MessageOutlined), endpoint: 'discussions', badge: 'discussions', phonePlacement: 'bar' },
  { key: 'invoices', name: 'navigation.invoices', defaultLabel: 'Invoices', icon: React.createElement(FileDoneOutlined), endpoint: 'invoices', requiresInvoices: true, phonePlacement: 'more' },
];
