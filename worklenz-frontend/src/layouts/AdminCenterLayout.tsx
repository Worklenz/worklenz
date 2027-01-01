import React from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router-dom';
import AdminCenterSidebar from '@/pages/admin-center/sidebar/sidebar';

const AdminCenterLayout: React.FC = () => {
  const { t } = useTranslation('admin-center/sidebar');

  return (
    <div className="wl-frame wl-frame-stacked">
      <aside className="wl-frame-side">
        <h1 className="wl-frame-side-title">{t('adminCenter', { defaultValue: 'Admin Center' })}</h1>
        <AdminCenterSidebar />
      </aside>
      <div className="wl-frame-pane wl-frame-pane-padded">
        <Outlet />
      </div>
    </div>
  );
};

export default AdminCenterLayout;
