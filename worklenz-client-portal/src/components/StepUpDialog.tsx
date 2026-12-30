import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Typography } from '@/shared/antd-imports';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { logoutUser } from '@/store/slices/authSlice';
import { clientPortalApi } from '@/store/api';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';
import { savePrefillEmail, saveReturnOrganization, saveReturnTo } from '@/utils/returnTo';
import { clearStepUpDrafts } from '@/utils/approvalDraft';

/**
 * Single global dialog raised when a shared-link session gets `403 { body: { code: 'STEP_UP_REQUIRED' } }`
 * from either RTK Query or the axios client. Deduplicated so concurrent failing requests open only one modal.
 */
export const StepUpDialog: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const userEmail = useAppSelector(state => state.auth.user?.email);
  const currentOrganizationId = useAppSelector(
    state => state.auth.currentOrganizationId ?? state.auth.user?.organizationId
  );

  const [open, setOpen] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const continuingRef = useRef(false);

  useEffect(() => {
    const handleStepUp = () => {
      setOpen(true);
    };

    window.addEventListener(STEP_UP_REQUIRED_EVENT, handleStepUp);
    return () => window.removeEventListener(STEP_UP_REQUIRED_EVENT, handleStepUp);
  }, []);

  const handleCancel = useCallback(() => {
    if (continuingRef.current) return;
    clearStepUpDrafts();
    setOpen(false);
  }, []);

  const handleContinue = useCallback(async () => {
    if (continuingRef.current) return;
    continuingRef.current = true;
    setContinuing(true);

    const currentPath = `${window.location.pathname}${window.location.search}`;
    saveReturnTo(currentPath);
    saveReturnOrganization(currentOrganizationId);
    savePrefillEmail(userEmail);

    try {
      await dispatch(logoutUser({ preservePaymentDraft: true }));
      dispatch(clientPortalApi.util.resetApiState());
    } finally {
      setOpen(false);
      setContinuing(false);
      continuingRef.current = false;
      navigate('/auth/login', { replace: true });
    }
  }, [currentOrganizationId, dispatch, navigate, userEmail]);

  return (
    <Modal
      open={open}
      title={t('stepUp.title', { defaultValue: 'Verify your identity' })}
      onCancel={handleCancel}
      onOk={() => void handleContinue()}
      okText={t('stepUp.continue', { defaultValue: 'Continue' })}
      cancelText={t('stepUp.cancel', { defaultValue: 'Cancel' })}
      confirmLoading={continuing}
      cancelButtonProps={{ disabled: continuing }}
      closable={!continuing}
      maskClosable={!continuing}
      keyboard={!continuing}
      destroyOnClose
    >
      <Typography.Paragraph style={{ marginBottom: 0 }}>
        {t('stepUp.description', {
          defaultValue:
            'This action needs a one-time email code because you signed in from a shared link. Continue to sign in with an email code and return to this page.',
        })}
      </Typography.Paragraph>
    </Modal>
  );
};

export default StepUpDialog;
