import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router-dom';
import SettingsSidebar from '../pages/settings/sidebar/settings-sidebar';

const SettingsLayout = () => {
  const { t } = useTranslation('settings/sidebar');

  return (
    <div className="wl-frame wl-frame-stacked">
      <aside className="wl-frame-side">
        <h1 className="wl-frame-side-title">{t('pageTitle', { defaultValue: 'Settings' })}</h1>
        <SettingsSidebar />
      </aside>
      <div className="wl-frame-pane wl-frame-pane-padded">
        <Outlet />
      </div>
    </div>
  );
};

export default SettingsLayout;
