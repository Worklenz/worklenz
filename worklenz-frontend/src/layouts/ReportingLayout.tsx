import { ConfigProvider } from '@/shared/antd-imports';
import { useEffect } from 'react';
import { useAppDispatch } from '../hooks/useAppDispatch';
import ReportingSider from '../pages/reporting/sidebar/reporting-sider';
import { Outlet } from 'react-router-dom';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { setCurrentOrganization } from '@/features/reporting/reporting.slice';
import { fetchOrganizationDetails } from '@/features/admin-center/admin-center.slice';
import GlobalUpgradeModal from '@/components/upgrade/GlobalUpgradeModal';
import logger from '@/utils/errorLogger';

/**
 * Classic reporting layout — list-style sidebar matching analytics reporting chrome.
 * Other app surfaces (Home, Planner, etc.) keep using NavRail unchanged.
 */
const ReportingLayout = () => {
  const dispatch = useAppDispatch();

  const fetchCurrentOrganization = async () => {
    try {
      const response = await reportingApiService.getInfo();
      if (response.done) {
        dispatch(setCurrentOrganization(response.body?.organization_name));
      }
    } catch (error) {
      logger.error('Error fetching current organization', error);
    }
  };

  useEffect(() => {
    fetchCurrentOrganization();
    dispatch(fetchOrganizationDetails());
  }, [dispatch]);

  return (
    <ConfigProvider wave={{ disabled: true }}>
      <div className="wl-frame">
        <ReportingSider />

        <div className="wl-frame-pane wl-frame-pane-padded">
          <Outlet />
        </div>
      </div>

      <GlobalUpgradeModal />
    </ConfigProvider>
  );
};

export default ReportingLayout;
