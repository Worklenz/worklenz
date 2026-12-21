import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { message } from '@/shared/antd-imports';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAuthService } from '@/hooks/useAuth';
import { openUpgradeModal, type UpgradeModalVariant } from '@/features/admin-center/admin-center.slice';
import { billingApiService } from '@/api/admin-center/billing.api.service';

/**
 * Opens the upgrade modal for owners/admins, or sends an upgrade request to
 * the workspace admin for regular members.
 */
export const useUpgradeForCurrentUser = () => {
  const dispatch = useAppDispatch();
  const authService = useAuthService();
  const { t } = useTranslation('common');

  const openUpgradeForCurrentUser = useCallback(
    async (source: string, variant: UpgradeModalVariant = 'default') => {
      if (authService.isOwnerOrAdmin()) {
        dispatch(openUpgradeModal(variant, source));
        return;
      }

      try {
        const response = await billingApiService.requestUpgrade();
        if (response.done) {
          message.success(
            t('askAdminToUpgradeSuccess', {
              defaultValue: 'Upgrade request sent to your workspace admin',
            })
          );
        } else {
          message.error(
            response.message ||
              t('askAdminToUpgradeError', {
                defaultValue: 'Failed to send upgrade request',
              })
          );
        }
      } catch {
        message.error(
          t('askAdminToUpgradeError', {
            defaultValue: 'Failed to send upgrade request',
          })
        );
      }
    },
    [authService, dispatch, t]
  );

  return { openUpgradeForCurrentUser };
};
