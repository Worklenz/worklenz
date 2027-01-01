import { ConfigProvider } from '@/shared/antd-imports';
import { Outlet, useLocation } from 'react-router-dom';
import { AnalyticsSidebar } from '@/components/reporting/analytics/AnalyticsSidebar';
import GlobalUpgradeModal from '@/components/upgrade/GlobalUpgradeModal';
import { ANALYTICS_BASE_PATH } from '@/lib/reporting/analytics-nav';
import './analytics-reporting-layout.css';

/**
 * Dedicated layout for Reporting & Analytics — uses the prototype list sidebar,
 * not the shared NavRail used by classic reporting.
 */
const AnalyticsReportingLayout = () => {
  const location = useLocation();
  const isHubIndex =
    location.pathname === ANALYTICS_BASE_PATH ||
    location.pathname === `${ANALYTICS_BASE_PATH}/`;

  return (
    <ConfigProvider wave={{ disabled: true }}>
      <div className="wl-frame">
        <AnalyticsSidebar />

        <div
          className="wl-frame-pane wl-frame-pane-padded"
          style={isHubIndex ? { background: 'var(--wl-canvas)' } : undefined}
        >
          <Outlet />
        </div>
      </div>

      <GlobalUpgradeModal />
    </ConfigProvider>
  );
};

export default AnalyticsReportingLayout;
