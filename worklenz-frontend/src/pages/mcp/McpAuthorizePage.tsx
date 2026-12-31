import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Flex,
  Radio,
  Result,
  Spin,
  Tag,
  Typography,
  theme,
} from '@/shared/antd-imports';
import { CheckCircleOutlined, LoadingOutlined, LockOutlined } from '@ant-design/icons';

import { mcpOAuthApiService } from '@/api/mcp/mcp-oauth.api.service';
import { verifyAuthentication } from '@/features/auth/authSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { postLoginRedirectService } from '@/services/post-login-redirect.service';
import {
  evt_mcp_authorize_approve,
  evt_mcp_authorize_billing_click,
  evt_mcp_authorize_deny,
  evt_mcp_authorize_page_visit,
} from '@/shared/worklenz-analytics-events';
import { IMcpAuthorizeParams, IMcpAuthorizePreview, McpScope } from '@/types/mcp/mcp-oauth.types';
import logo from '@/assets/images/worklenz-light-mode.png';
import logoDark from '@/assets/images/worklenz-dark-mode.png';

import '../invite/invite.css';

const { Title, Paragraph, Text } = Typography;

const REQUIRED_PARAMS = [
  'client_id',
  'redirect_uri',
  'response_type',
  'code_challenge',
  'code_challenge_method',
] as const;
const OPTIONAL_PARAMS = ['scope', 'state', 'resource'] as const;
const UNSAFE_LINK = /^\s*(javascript|data|vbscript):/i;

type PageState =
  | { kind: 'loading' }
  | { kind: 'invalid'; message?: string; loadFailed?: boolean }
  | { kind: 'blocked'; preview: IMcpAuthorizePreview; params: IMcpAuthorizeParams }
  | { kind: 'consent'; preview: IMcpAuthorizePreview; params: IMcpAuthorizeParams }
  | { kind: 'redirecting'; url: string; clientName: string };

const readParams = (search: URLSearchParams): IMcpAuthorizeParams | null => {
  const values: Record<string, string> = {};
  for (const key of REQUIRED_PARAMS) {
    const value = search.get(key);
    if (!value) return null;
    values[key] = value;
  }
  for (const key of OPTIONAL_PARAMS) {
    const value = search.get(key);
    if (value) values[key] = value;
  }
  return values as unknown as IMcpAuthorizeParams;
};

export const McpAuthorizePage: React.FC = () => {
  const { t } = useTranslation('mcp-authorize');
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const [searchParams] = useSearchParams();
  const { token } = theme.useToken();
  const isDarkMode = useAppSelector(state => state.themeReducer.mode) === 'dark';
  const currentUser = useAuthService().getCurrentSession();
  const { trackMixpanelEvent } = useMixpanelTracking();

  const params = useMemo(() => readParams(searchParams), [searchParams]);
  const [state, setState] = useState<PageState>(() => (params ? { kind: 'loading' } : { kind: 'invalid' }));
  const [access, setAccess] = useState<McpScope>('read');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useDocumentTitle('Connect AI assistant');

  useEffect(() => {
    if (!params) {
      setState({ kind: 'invalid' });
      return;
    }

    let active = true;
    setState({ kind: 'loading' });
    setAccess('read');
    setErrorMessage(null);

    const load = async () => {
      let hasSession = false;
      try {
        const session = await dispatch(verifyAuthentication(true)).unwrap();
        hasSession = !!session?.user;
      } catch {
        hasSession = false;
      }
      if (!active) return;
      if (!hasSession) {
        // Store only when redirecting to login so authenticated visits don't leave a stale return path.
        postLoginRedirectService.store(`${window.location.pathname}${window.location.search}`);
        navigate('/auth/login', { replace: true });
        return;
      }

      try {
        const response = await mcpOAuthApiService.preview(params);
        if (!active) return;
        if (!response.done) {
          setState({ kind: 'invalid', message: response.message });
          return;
        }
        setState({
          kind: response.body.allowed ? 'consent' : 'blocked',
          preview: response.body,
          params,
        });
      } catch {
        if (!active) return;
        setState({ kind: 'invalid', loadFailed: true });
      }
    };
    void load();
    return () => {
      active = false;
    };
    // `t` must stay out: verifying the session reapplies the user's language, which replaces `t`
    // and would verify again, endlessly.
  }, [params, dispatch, navigate]);

  // Once per checked request: what was asked for, and whether this user may approve it.
  useEffect(() => {
    if (state.kind !== 'consent' && state.kind !== 'blocked') return;
    trackMixpanelEvent(evt_mcp_authorize_page_visit, {
      client_name: state.preview.client_name,
      requested_scopes: state.preview.requested_scopes,
      status: state.kind,
      blocked_reason: state.preview.blocked_reason,
      is_lifetime_deal: state.preview.is_lifetime_deal,
    });
  }, [state, trackMixpanelEvent]);

  const finish = useCallback(
    (url: string, clientName: string) => {
      if (UNSAFE_LINK.test(url)) {
        setErrorMessage(t('approveFailed', { defaultValue: "We couldn't complete the connection. Please try again." }));
        return;
      }
      postLoginRedirectService.clear();
      setState({ kind: 'redirecting', url, clientName });
      window.location.assign(url);
    },
    [t]
  );

  const handleApprove = useCallback(async () => {
    if (state.kind !== 'consent') return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const grantWrite = access === 'write' && state.preview.requested_scopes.includes('write');
      const response = await mcpOAuthApiService.approve(
        state.params,
        grantWrite ? ['read', 'write'] : ['read'],
        state.preview.workspace_id
      );
      if (response.done) {
        trackMixpanelEvent(evt_mcp_authorize_approve, {
          client_name: state.preview.client_name,
          access: grantWrite ? 'read_write' : 'read_only',
        });
        finish(response.body.redirect_url, state.preview.client_name);
      } else {
        setErrorMessage(response.message || t('approveFailed', { defaultValue: "We couldn't complete the connection. Please try again." }));
      }
    } catch {
      setErrorMessage(t('approveFailed', { defaultValue: "We couldn't complete the connection. Please try again." }));
    } finally {
      setIsSubmitting(false);
    }
  }, [access, state, finish, t, trackMixpanelEvent]);

  const handleCancel = useCallback(async () => {
    if (state.kind !== 'consent' && state.kind !== 'blocked') return;
    setIsSubmitting(true);
    trackMixpanelEvent(evt_mcp_authorize_deny, {
      client_name: state.preview.client_name,
      status: state.kind,
    });
    try {
      const response = await mcpOAuthApiService.deny(state.params);
      if (response.done) {
        finish(response.body.redirect_url, state.preview.client_name);
        return;
      }
    } catch {
      // fall through to the home page below
    }
    postLoginRedirectService.clear();
    navigate('/worklenz/home');
  }, [params, state, finish, navigate, trackMixpanelEvent]);

  const renderContent = () => {
    switch (state.kind) {
      case 'loading':
        return (
          <Result
            icon={<Spin indicator={<LoadingOutlined style={{ fontSize: 48 }} spin />} />}
            title={t('loadingTitle', { defaultValue: 'Checking your connection request' })}
          />
        );

      case 'invalid':
        return (
          <Result
            status="warning"
            title={t('invalidTitle', { defaultValue: "This connection request isn't valid" })}
            subTitle={
              state.loadFailed
                ? t('loadFailed', { defaultValue: "We couldn't check this request. Please try again." })
                : state.message ||
                  t('invalidSubtitle', { defaultValue: 'Go back to your AI app and try connecting again.' })
            }
            extra={
              <Button type="primary" onClick={() => navigate('/worklenz/home')}>
                {t('goHome', { defaultValue: 'Go to Worklenz' })}
              </Button>
            }
          />
        );

      case 'blocked':
        return (
          <BlockedView
            preview={state.preview}
            canManageBilling={!!(currentUser?.owner || currentUser?.is_admin)}
            isSubmitting={isSubmitting}
            onCancel={handleCancel}
            onBilling={() => {
              trackMixpanelEvent(evt_mcp_authorize_billing_click, {
                client_name: state.preview.client_name,
              });
              navigate('/worklenz/admin-center/billing');
            }}
          />
        );

      case 'consent':
        return (
          <ConsentView
            preview={state.preview}
            access={access}
            errorMessage={errorMessage}
            isSubmitting={isSubmitting}
            onAccessChange={setAccess}
            onApprove={handleApprove}
            onCancel={handleCancel}
          />
        );

      case 'redirecting':
        return (
          <Result
            icon={<CheckCircleOutlined style={{ color: token.colorSuccess, fontSize: 48 }} />}
            title={t('redirectingTitle', {
              client: state.clientName,
              defaultValue: 'Returning you to {{client}}',
            })}
            subTitle={t('redirectingSubtitle', {
              defaultValue: 'If nothing happens, close this tab and go back to your AI app.',
            })}
            extra={
              UNSAFE_LINK.test(state.url) ? null : (
                <Button href={state.url}>
                  {t('openApp', { client: state.clientName, defaultValue: 'Open {{client}}' })}
                </Button>
              )
            }
          />
        );
    }
  };

  return (
    <div className="invite-shell" style={{ backgroundColor: token.colorBgLayout, color: token.colorText }}>
      <div className="invite-header">
        <div className="invite-logo">
          <img src={isDarkMode ? logoDark : logo} alt="Worklenz" style={{ height: 26 }} />
        </div>
      </div>
      <div className="invite-body">
        <div className="invite-page-wrap invite-body-inner">{renderContent()}</div>
      </div>
    </div>
  );
};

interface ConsentViewProps {
  preview: IMcpAuthorizePreview;
  access: McpScope;
  errorMessage: string | null;
  isSubmitting: boolean;
  onAccessChange: (scope: McpScope) => void;
  onApprove: () => void;
  onCancel: () => void;
}

const ConsentView: React.FC<ConsentViewProps> = ({
  preview,
  access,
  errorMessage,
  isSubmitting,
  onAccessChange,
  onApprove,
  onCancel,
}) => {
  const { t } = useTranslation('mcp-authorize');
  const canWrite = preview.requested_scopes.includes('write');

  return (
    <Card style={{ width: '100%', maxWidth: 520, textAlign: 'left' }}>
      <Flex vertical gap={16}>
        <div>
          <Title level={4} style={{ marginBottom: 4 }}>
            {t('title', { client: preview.client_name, defaultValue: 'Connect {{client}} to Worklenz' })}
          </Title>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {t('subtitle', {
              client: preview.client_name,
              defaultValue: '{{client}} is asking to use your Worklenz account.',
            })}
          </Paragraph>
        </div>

        <Flex vertical gap={4}>
          <Text type="secondary">{t('workspaceLabel', { defaultValue: 'Workspace' })}</Text>
          <Text strong>{preview.workspace_name}</Text>
          <Text type="secondary" style={{ marginTop: 8 }}>
            {t('returnLabel', { defaultValue: "After you approve, you'll be sent back to" })}
          </Text>
          <div>
            <Tag icon={<LockOutlined />}>{preview.redirect_host}</Tag>
          </div>
        </Flex>

        {canWrite ? (
          <Radio.Group
            value={access}
            onChange={event => onAccessChange(event.target.value as McpScope)}
            aria-label={t('accessLabel', { defaultValue: 'Access level' })}
          >
            <Flex vertical gap={12}>
              <Radio value="read">
                <Text strong>{t('readOnlyTitle', { defaultValue: 'Read only' })}</Text>
                <br />
                <Text type="secondary">
                  {t('readOnlyDescription', {
                    defaultValue:
                      'See the projects, tasks, comments, to-dos, and notifications you have access to (plus time logs and budgets where included in your plan). Nothing can be changed.',
                  })}
                </Text>
              </Radio>
              <Radio value="write">
                <Text strong>{t('readWriteTitle', { defaultValue: 'Read and write' })}</Text>
                <br />
                <Text type="secondary">
                  {t('readWriteDescription', {
                    defaultValue:
                      'Everything in Read only. Also create projects; create, edit and delete tasks, phases and sprints; start and complete sprints; log time; add comments; and manage your to-dos.',
                  })}
                </Text>
              </Radio>
            </Flex>
          </Radio.Group>
        ) : (
          <Alert
            type="info"
            showIcon
            message={t('readOnlyFixed', {
              defaultValue: 'This app is asking for read-only access. It can see what you can see, but cannot change anything.',
            })}
          />
        )}

        {canWrite && access === 'write' && (
          <Alert
            type="warning"
            showIcon
            message={t('writeWarning', {
              defaultValue: 'This lets the assistant permanently delete tasks, phases and sprints.',
            })}
          />
        )}

        <Paragraph type="secondary" style={{ marginBottom: 0, fontSize: 12 }}>
          {t('trustNotice', {
            defaultValue:
              'Only approve apps you trust. It can only see what you can see in Worklenz, and you can disconnect it at any time.',
          })}
        </Paragraph>

        {errorMessage && <Alert type="error" showIcon message={errorMessage} />}

        <Flex justify="flex-end" gap={8}>
          <Button onClick={onCancel} disabled={isSubmitting}>
            {t('cancel', { defaultValue: 'Cancel' })}
          </Button>
          <Button type="primary" onClick={onApprove} loading={isSubmitting}>
            {t('approve', { defaultValue: 'Approve' })}
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
};

interface BlockedViewProps {
  preview: IMcpAuthorizePreview;
  canManageBilling: boolean;
  isSubmitting: boolean;
  onCancel: () => void;
  onBilling: () => void;
}

const BlockedView: React.FC<BlockedViewProps> = ({
  preview,
  canManageBilling,
  isSubmitting,
  onCancel,
  onBilling,
}) => {
  const { t } = useTranslation('mcp-authorize');
  const isGuest = preview.blocked_reason === 'guest';

  return (
    <Result
      status="info"
      title={
        isGuest
          ? t('guestTitle', { defaultValue: "Guests can't connect AI assistants" })
          : t('planTitle', { defaultValue: "Connecting an AI assistant isn't available for this workspace" })
      }
      subTitle={
        isGuest
          ? t('guestSubtitle', { defaultValue: 'Ask a workspace member to connect it for you.' })
          : t('planSubtitle', {
              defaultValue:
                'Core Hosted MCP is available on Free, Pro, and Business cloud plans (with tiered daily call limits), while project budget tools require Business. Ask a workspace owner or administrator for help with your plan or deployment.',
            })
      }
      extra={[
        !isGuest && canManageBilling ? (
          <Button key="billing" type="primary" onClick={onBilling}>
            {t('viewBilling', { defaultValue: 'View billing options' })}
          </Button>
        ) : null,
        <Button key="cancel" onClick={onCancel} loading={isSubmitting}>
          {t('cancel', { defaultValue: 'Cancel' })}
        </Button>,
      ]}
    />
  );
};

export default McpAuthorizePage;
