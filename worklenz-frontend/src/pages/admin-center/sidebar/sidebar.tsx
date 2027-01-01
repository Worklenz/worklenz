import { Flex } from '@/shared/antd-imports';
import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { adminCenterItems } from '../../../lib/admin-center-constants';
import { useAuthService } from '@/hooks/useAuth';
import { isBusinessPlan } from '@/utils/subscription-utils';
import { ISUBSCRIPTION_TYPE } from '@/shared/constants';

const AdminCenterSidebar: React.FC = () => {
  const { t } = useTranslation('admin-center/sidebar');
  const location = useLocation();
  const authService = useAuthService();
  const currentSession = authService.getCurrentSession();

  const isSelfHosted = currentSession?.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED;
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();

  const menuItems = adminCenterItems.filter(item => {
    if (item.key === 'settings') {
      return isBusinessPlan(currentSession);
    }
    if (item.selfHostedExcluded && isSelfHosted) {
      return false;
    }
    if (item.ownerOrAdminOnly && !isOwnerOrAdmin) {
      return false;
    }
    return true;
  });

  const activeKey = location.pathname.split('/worklenz/admin-center/')[1] || '';

  return (
    <nav aria-label={t('adminCenter', { defaultValue: 'Admin Center' })}>
      <Flex vertical gap={2}>
        {menuItems.map(item => (
          <Link
            key={item.key}
            to={`/worklenz/admin-center/${item.endpoint}`}
            className="wl-side-link"
            aria-current={activeKey === item.key ? 'page' : undefined}
          >
            <span className="wl-side-link-icon" aria-hidden="true">
              {item.icon}
            </span>
            {t(item.name, { defaultValue: item.defaultValue })}
          </Link>
        ))}
      </Flex>
    </nav>
  );
};

export default AdminCenterSidebar;
