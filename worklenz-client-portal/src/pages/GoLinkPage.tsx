import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Flex, Spin, Typography, theme } from '@/shared/antd-imports';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import AuthPageHeader from '@/components/AuthPageHeader';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { clientPortalAPI } from '@/services/api';
import { clientPortalApi } from '@/store/api';
import { logoutUser, setAuthSession } from '@/store/slices/authSlice';
import { setOrgBranding } from '@/store/slices/uiSlice';
import { clearReturnTo, saveReturnOrganization, saveReturnTo } from '@/utils/returnTo';
import { linkTargetPath } from '@/utils/targets';
import { readErrorBodyCode } from '@/utils/stepUp';
import type { LinkInspectResponse, LinkTargetType } from '@/types';

type GoLinkState =
  | 'loading'
  | 'ready'
  | 'sign_in_required'
  | 'expired'
  | 'rate_limited'
  | 'error';

interface LinkMeta {
  firstName: string;
  workspaceName: string;
  organizationId: string | null;
  targetType: LinkTargetType | null;
  targetId: string | null;
  targetProjectId: string | null;
}

const EMPTY_META: LinkMeta = {
  firstName: '',
  workspaceName: '',
  organizationId: null,
  targetType: null,
  targetId: null,
  targetProjectId: null,
};

const readFragmentToken = (): string | null => {
  const hash = window.location.hash;
  if (!hash) return null;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded || null;
  } catch {
    const trimmed = raw.trim();
    return trimmed || null;
  }
};

const clearFragmentFromAddressBar = (): void => {
  if (window.location.hash) {
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }
};

const readAxiosStatus = (error: unknown): number | null => {
  const status = (error as { response?: { status?: unknown } })?.response?.status;
  return typeof status === 'number' ? status : null;
};

const readAxiosCode = (error: unknown): string | null =>
  readErrorBodyCode((error as { response?: { data?: unknown } })?.response?.data);

/**
 * Public shared-link landing page (`/go#<token>`).
 * Reads the token once, removes it from the address bar immediately, never stores or logs it,
 * inspects it safely, and consumes it ONLY when the user explicitly taps the button.
 */
export const GoLinkPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const isAuthenticated = useAppSelector(state => state.auth.isAuthenticated);
  const {
    token: { colorBgLayout },
  } = theme.useToken();

  const [state, setState] = useState<GoLinkState>('loading');
  const [meta, setMeta] = useState<LinkMeta>(EMPTY_META);
  const [consuming, setConsuming] = useState(false);
  const [consumeError, setConsumeError] = useState<string | null>(null);

  // Kept only in memory so StrictMode double effects keep the token after replaceState clears the URL.
  const tokenRef = useRef<string | null>(null);
  const hasReadRef = useRef(false);
  const consumingRef = useRef(false);
  /** A link opened while another one was being used; it is shown once that attempt ends. */
  const queuedTokenRef = useRef<string | null>(null);
  const inspectSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyInspect = useCallback((body: LinkInspectResponse) => {
    const nextMeta: LinkMeta = {
      firstName: body.firstName ?? '',
      workspaceName: body.workspaceName ?? '',
      organizationId: body.organizationId ?? null,
      targetType: body.targetType ?? null,
      targetId: body.targetId ?? null,
      targetProjectId: body.targetProjectId ?? null,
    };
    setMeta(nextMeta);
    if (body.status === 'ready') {
      setState('ready');
    } else if (body.status === 'sign_in_required') {
      setState('sign_in_required');
    } else {
      setState('expired');
    }
  }, []);

  const inspectCurrentToken = useCallback(async () => {
    const linkToken = tokenRef.current;
    const seq = ++inspectSeqRef.current;
    if (!linkToken) {
      setState('expired');
      return;
    }

    setState('loading');
    setConsumeError(null);

    try {
      const response = await clientPortalAPI.inspectLink(linkToken);
      if (!mountedRef.current || seq !== inspectSeqRef.current || tokenRef.current !== linkToken) return;
      if (response.done && response.body) {
        applyInspect(response.body);
      } else {
        setState('error');
      }
    } catch (error) {
      if (!mountedRef.current || seq !== inspectSeqRef.current || tokenRef.current !== linkToken) return;
      const status = readAxiosStatus(error);
      if (status === 429) {
        setState('rate_limited');
      } else if (status === 410) {
        setState('expired');
      } else {
        setState('error');
      }
    }
  }, [applyInspect]);

  useEffect(() => {
    if (hasReadRef.current) return;
    hasReadRef.current = true;
    tokenRef.current = readFragmentToken();
    clearFragmentFromAddressBar();
    void inspectCurrentToken();
  }, [inspectCurrentToken]);

  // Opening another link while this page is still open changes only the fragment, so nothing reloads.
  useEffect(() => {
    const openNewLink = () => {
      const next = readFragmentToken();
      if (!next) return;
      clearFragmentFromAddressBar();
      if (consumingRef.current) {
        queuedTokenRef.current = next;
        return;
      }
      tokenRef.current = next;
      void inspectCurrentToken();
    };
    window.addEventListener('hashchange', openNewLink);
    return () => window.removeEventListener('hashchange', openNewLink);
  }, [inspectCurrentToken]);

  const handleContinue = async () => {
    const linkToken = tokenRef.current;
    if (consumingRef.current || state !== 'ready' || !linkToken) return;

    consumingRef.current = true;
    setConsuming(true);
    setConsumeError(null);

    try {
      const response = await clientPortalAPI.consumeLink(linkToken);
      if (!response.done || !response.body) {
        setConsumeError(
          t('goLink.consumeError', {
            defaultValue: 'We could not sign you in. Please try again.',
          })
        );
        return;
      }

      const body = response.body;
      inspectSeqRef.current += 1;
      tokenRef.current = null;
      clearReturnTo();

      // Clear any previous person's cached data and branding before applying the new session.
      dispatch(clientPortalApi.util.resetApiState());
      dispatch(setOrgBranding({ primaryColor: null, portalTitle: null }));
      clientPortalAPI.setToken(body.token);
      dispatch(
        setAuthSession({
          user: body.user,
          token: body.token,
          expiresAt: body.expiresAt,
        })
      );

      // They have since opened another link: stay here and show that one.
      if (queuedTokenRef.current) return;
      const destination = linkTargetPath(
        body.targetType ?? meta.targetType,
        body.targetId ?? meta.targetId,
        body.targetProjectId ?? meta.targetProjectId
      );
      navigate(destination, { replace: true });
    } catch (error) {
      const status = readAxiosStatus(error);
      const code = readAxiosCode(error);
      if (status === 410 || code === 'LINK_EXPIRED') {
        tokenRef.current = null;
        setState('expired');
      } else if (status === 403 && code === 'SIGN_IN_REQUIRED') {
        setState('sign_in_required');
      } else if (status === 429) {
        setConsumeError(
          t('goLink.rateLimitedDescription', {
            defaultValue: 'Too many attempts. Please wait a moment and try again.',
          })
        );
      } else {
        setConsumeError(
          t('goLink.consumeError', {
            defaultValue: 'We could not sign you in. Please try again.',
          })
        );
      }
    } finally {
      consumingRef.current = false;
      if (mountedRef.current) {
        setConsuming(false);
        if (queuedTokenRef.current) {
          tokenRef.current = queuedTokenRef.current;
          queuedTokenRef.current = null;
          void inspectCurrentToken();
        }
      }
    }
  };

  const handleSignInWithReturn = async () => {
    const target = linkTargetPath(meta.targetType, meta.targetId, meta.targetProjectId);
    saveReturnTo(target);
    saveReturnOrganization(meta.organizationId);
    if (isAuthenticated) {
      await dispatch(logoutUser());
      dispatch(clientPortalApi.util.resetApiState());
    }
    navigate('/auth/login', { replace: true });
  };

  const handleExpiredSignIn = async () => {
    clearReturnTo();
    if (isAuthenticated) {
      await dispatch(logoutUser());
      dispatch(clientPortalApi.util.resetApiState());
    }
    navigate('/auth/login', { replace: true });
  };

  const firstName = meta.firstName || t('goLink.fallbackName', { defaultValue: 'you' });
  const workspaceName = meta.workspaceName || t('goLink.fallbackWorkspace', { defaultValue: 'your project team' });

  return (
    <div
      style={{
        minHeight: '100vh',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: colorBgLayout,
        padding: 16,
      }}
    >
      <Card style={{ width: 420, maxWidth: '100%' }} styles={{ body: { padding: 24 } }}>
        <AuthPageHeader />

        {state === 'loading' && (
          <Flex
            vertical
            align="center"
            gap={12}
            style={{ padding: '24px 0' }}
            role="status"
            aria-live="polite"
          >
            <Spin size="large" />
            <Typography.Text type="secondary">
              {t('goLink.loading', { defaultValue: 'Checking your link...' })}
            </Typography.Text>
          </Flex>
        )}

        {state === 'ready' && (
          <Flex vertical gap={16}>
            <Typography.Title level={4} style={{ margin: 0, textAlign: 'center' }}>
              {t('goLink.readyTitle', {
                workspace: workspaceName,
                defaultValue: 'Shared from {{workspace}}',
              })}
            </Typography.Title>

            <Typography.Paragraph type="secondary" style={{ marginBottom: 0, textAlign: 'center' }}>
              {t('goLink.deviceNote', {
                defaultValue: 'This device stays signed in for 30 days. You can sign it out anytime in Account.',
              })}
            </Typography.Paragraph>

            {consumeError && (
              <Alert
                type="error"
                showIcon
                message={consumeError}
                action={
                  <Button size="small" onClick={() => void handleContinue()} disabled={consuming}>
                    {t('common.retry', { defaultValue: 'Retry' })}
                  </Button>
                }
              />
            )}

            <Button
              type="primary"
              size="large"
              block
              loading={consuming}
              disabled={consuming}
              onClick={() => void handleContinue()}
            >
              {t('goLink.continueAs', {
                name: firstName,
                defaultValue: 'Continue as {{name}}',
              })}
            </Button>
          </Flex>
        )}

        {state === 'sign_in_required' && (
          <Flex vertical gap={16}>
            <Alert
              type="info"
              showIcon
              message={t('goLink.signInRequiredTitle', {
                defaultValue: 'One-time code needed',
              })}
              description={t('goLink.signInRequiredDescription', {
                workspace: workspaceName,
                defaultValue:
                  'Your first sign-in to {{workspace}} needs a one-time email code. After signing in, you will go straight to this item.',
              })}
            />
            <Button type="primary" size="large" block onClick={() => void handleSignInWithReturn()}>
              {t('goLink.signInButton', { defaultValue: 'Sign in with email code' })}
            </Button>
          </Flex>
        )}

        {state === 'expired' && (
          <Flex vertical gap={16}>
            <Alert
              type="warning"
              showIcon
              message={t('goLink.expiredTitle', {
                defaultValue: 'This link has expired',
              })}
              description={t('goLink.expiredDescription', {
                defaultValue: 'It may have been used, replaced or revoked. Sign in with your email address or ask your team for a new link.',
              })}
            />
            <Button type="primary" size="large" block onClick={() => void handleExpiredSignIn()}>
              {t('goLink.goToSignIn', { defaultValue: 'Go to sign in' })}
            </Button>
          </Flex>
        )}

        {state === 'rate_limited' && (
          <Flex vertical gap={16}>
            <Alert
              type="warning"
              showIcon
              message={t('goLink.rateLimitedTitle', {
                defaultValue: 'Too many attempts',
              })}
              description={t('goLink.rateLimitedDescription', {
                defaultValue: 'Too many attempts. Please wait a moment and try again.',
              })}
            />
            <Button type="primary" size="large" block onClick={() => void inspectCurrentToken()}>
              {t('common.retry', { defaultValue: 'Retry' })}
            </Button>
          </Flex>
        )}

        {state === 'error' && (
          <Flex vertical gap={16}>
            <Alert
              type="error"
              showIcon
              message={t('goLink.errorTitle', {
                defaultValue: 'Could not open this link',
              })}
              description={t('goLink.errorDescription', {
                defaultValue: 'There was a network problem while checking your link. Please try again.',
              })}
            />
            <Button type="primary" size="large" block onClick={() => void inspectCurrentToken()}>
              {t('common.retry', { defaultValue: 'Retry' })}
            </Button>
          </Flex>
        )}
      </Card>
    </div>
  );
};

export default GoLinkPage;
