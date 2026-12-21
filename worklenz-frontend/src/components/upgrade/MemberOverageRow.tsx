import React from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar, Checkbox, Flex, Tag, Typography, theme } from '@/shared/antd-imports';
import { UserOutlined } from '@/shared/antd-imports';
import type { IMemberOverageMember } from '@/api/admin-center/billing.api.service';

interface MemberOverageRowProps {
  member: IMemberOverageMember;
  isSelected: boolean;
  isLimitReached: boolean;
  onToggle: (email: string) => void;
}

export const MemberOverageRow: React.FC<MemberOverageRowProps> = ({
  member,
  isSelected,
  isLimitReached,
  onToggle,
}) => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const isProtectedRole = Boolean(member.is_owner || member.is_admin);
  const isDisabled = isProtectedRole || (!isSelected && isLimitReached);

  return (
    <Flex
      align="center"
      justify="space-between"
      gap={12}
      style={{
        padding: `${token.paddingXS}px ${token.paddingSM}px`,
        borderRadius: token.borderRadius,
        border: `1px solid ${isSelected ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
        background: isSelected ? token.colorPrimaryBg : token.colorBgContainer,
      }}
    >
      <Flex align="center" gap={10} style={{ minWidth: 0, flex: 1 }}>
        <Checkbox
          checked={isProtectedRole || isSelected}
          disabled={isDisabled}
          aria-label={member.name || member.email}
          onChange={() => onToggle(member.email)}
        />
        <Avatar
          size="small"
          src={member.avatar_url || undefined}
          icon={!member.avatar_url ? <UserOutlined /> : undefined}
        />
        <Flex vertical style={{ minWidth: 0 }}>
          <Typography.Text strong ellipsis>
            {member.name || member.email}
          </Typography.Text>
          {member.name && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }} ellipsis>
              {member.email}
            </Typography.Text>
          )}
        </Flex>
      </Flex>

      {isProtectedRole && (
        <Tag color="blue" style={{ marginInlineEnd: 0 }}>
          {member.is_owner
            ? t('memberOverage.ownerTag', { defaultValue: 'Owner' })
            : t('memberOverage.adminTag', { defaultValue: 'Admin' })}
        </Tag>
      )}
    </Flex>
  );
};
