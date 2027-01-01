import { useTranslation } from 'react-i18next';
import {
  AccountBookOutlined,
  FileDoneOutlined,
  FileTextOutlined,
  PlusOutlined,
  ProjectOutlined,
  UserAddOutlined,
} from '@ant-design/icons';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import { Button, Dropdown, theme } from '@/shared/antd-imports';
import type { MenuProps } from '@/shared/antd-imports';
import { HUB_NS } from './hub-helpers';

export type NewItemKind = 'project' | 'quote' | 'invoice' | 'approval' | 'person';

interface NewMenuProps {
  clientName: string;
  onSelect: (kind: NewItemKind) => void;
}

/**
 * Everything staff can create for this client. Change requests are not here: only the client can
 * submit one, from their portal. Projects, quotes and invoices are for Owners and Admins only.
 */
export const NewMenu = ({ clientName, onSelect }: NewMenuProps) => {
  const { t } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const isAdmin = useIsPortalAdmin();

  const item = (kind: NewItemKind, icon: React.ReactNode, title: string, description: string) => ({
    key: kind,
    icon,
    label: (
      <div style={{ padding: '2px 0' }}>
        <div style={{ fontWeight: 600 }}>{title}</div>
        <div style={{ fontSize: 12, color: token.colorTextSecondary, whiteSpace: 'normal' }}>
          {description}
        </div>
      </div>
    ),
    onClick: () => onSelect(kind),
  });

  const items: MenuProps['items'] = [
    {
      type: 'group',
      key: 'group',
      label: t('newMenu.heading', { name: clientName, defaultValue: 'New for {{name}}' }),
      children: [
        ...(isAdmin
          ? [
              item(
                'project',
                <ProjectOutlined />,
                t('newMenu.project', { defaultValue: 'Project' }),
                t('newMenu.projectHint', { defaultValue: 'Start a project for this client' })
              ),
              item(
                'quote',
                <FileTextOutlined />,
                t('newMenu.quote', { defaultValue: 'Quote' }),
                t('newMenu.quoteHint', { defaultValue: 'Price new work' })
              ),
              item(
                'invoice',
                <AccountBookOutlined />,
                t('newMenu.invoice', { defaultValue: 'Invoice' }),
                t('newMenu.invoiceHint', { defaultValue: 'Bill this client' })
              ),
            ]
          : []),
        item(
          'approval',
          <FileDoneOutlined />,
          t('newMenu.approval', { defaultValue: 'Approval request' }),
          t('newMenu.approvalHint', {
            defaultValue: 'Ask the client to sign off a file or milestone',
          })
        ),
        item(
          'person',
          <UserAddOutlined />,
          t('newMenu.person', { defaultValue: 'Person' }),
          t('newMenu.personHint', { defaultValue: 'Add someone and give them portal access' })
        ),
      ],
    },
  ];

  return (
    <Dropdown
      menu={{ items, style: { maxWidth: 320 } }}
      trigger={['click']}
      placement="bottomRight"
    >
      <Button type="primary" icon={<PlusOutlined />}>
        {t('newMenu.button', { defaultValue: 'New' })}
      </Button>
    </Dropdown>
  );
};
