import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DeleteOutlined,
  LinkOutlined,
  MailOutlined,
  UserAddOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import {
  Alert,
  Button,
  Divider,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import {
  useAddPortalClientMutation,
  useGetPortalClientUsersQuery,
  useGetPortalSettingsQuery,
  useRemovePortalUserMutation,
  useResendPortalInvitationMutation,
  useUpdatePortalClientUserMutation,
} from '@/api/client-portal/portal-access-api';
import { useGetPortalProjectsQuery } from '@/api/client-portal/portal-projects-api';
import { getPortalErrorCode, getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import { useCreateShareLinkMutation } from '@/api/client-portal/portal-share-api';
import {
  ConfirmEffectModal,
  InvitationLinkModal,
  PortalAvatar,
  PortalLoader,
  UserStatusTag,
  isValidEmailAddress,
} from '@/components/client-portal/v2';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import type { ClientUser } from '@/types/client-portal/v2/access';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { ClientAccessControl, OwnerAdminOnlyNote, SHARE_NS } from './ClientAccessControl';
import { SendWhatsAppDialog } from './SendWhatsAppDialog';
import {
  DEFAULT_NEW_PERSON_ACCESS,
  effectiveAccessFlags,
  isWhatsAppEventEnabled,
  type AccessFlagsValue,
} from './share-helpers';

type WarningCode = 'LAST_CLIENT_ADMIN' | 'PENDING_APPROVALS';

interface PendingWarning {
  kind: 'update' | 'remove';
  userId: string;
  userName: string;
  code: WarningCode;
  message: string;
  confirmedCodes: WarningCode[];
}

interface AddPersonFormValues {
  name: string;
  email: string;
  phone?: string;
  project_ids?: string[];
}

interface ShareClientDialogProps {
  open: boolean;
  onClose: () => void;
  organizationId: string;
  organizationName: string;
}

const splitName = (fullName: string): { first_name: string; last_name?: string } => {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const first_name = parts[0] ?? '';
  const last_name = parts.slice(1).join(' ');
  return last_name ? { first_name, last_name } : { first_name };
};

const copyText = async (value: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
};

interface InviteFallback {
  link: string;
  email: string;
  reason: 'emailFailed' | 'shared';
  isFirstSignIn?: boolean;
}

type SaveErrorEntry = { userId: string; name: string; error: string };

const mergeSaveErrors = (
  prev: SaveErrorEntry[],
  succeededIds: string[],
  failures: SaveErrorEntry[]
): SaveErrorEntry[] => {
  const succeededSet = new Set(succeededIds);
  const failureIds = new Set(failures.map(item => item.userId));
  return [
    ...prev.filter(item => !succeededSet.has(item.userId) && !failureIds.has(item.userId)),
    ...failures,
  ];
};

const accessEquals = (a: AccessFlagsValue, b: AccessFlagsValue) =>
  a.role === b.role && a.can_approve === b.can_approve && a.sees_billing === b.sees_billing;

const toAccessValue = (user: ClientUser): AccessFlagsValue =>
  effectiveAccessFlags(user.role, Boolean(user.can_approve), Boolean(user.sees_billing));

/**
 * Unified "Share with client" dialog: manage existing people and their permissions, add a new
 * person (defaulting to both extra flags off), and share via email invite, WhatsApp, or copy link.
 */
export const ShareClientDialog = ({
  open,
  onClose,
  organizationId,
  organizationName,
}: ShareClientDialogProps) => {
  const { t } = useTranslation(SHARE_NS);
  const { token } = theme.useToken();
  // An account owner manages people, but not roles, permissions or links that sign in as the client.
  const { isAdmin } = useAuthStatus();
  const [form] = Form.useForm<AddPersonFormValues>();

  const usersQuery = useGetPortalClientUsersQuery(
    { organization_id: organizationId, page: 1, limit: 100 },
    { skip: !open || !organizationId }
  );
  const projectsQuery = useGetPortalProjectsQuery(
    { organization_id: organizationId, portal: 'on', limit: 100 },
    { skip: !open || !organizationId }
  );
  const settingsQuery = useGetPortalSettingsQuery(undefined, { skip: !open });

  const [updateUser] = useUpdatePortalClientUserMutation();
  const [removeUser, { isLoading: isRemoving }] = useRemovePortalUserMutation();
  const [addPortalClient, { isLoading: isAdding }] = useAddPortalClientMutation();
  const [resendInvitation] = useResendPortalInvitationMutation();
  const [createShareLink] = useCreateShareLinkMutation();

  const users = usersQuery.currentData?.body?.items ?? [];
  const projects = projectsQuery.data?.body?.items ?? [];
  const isWhatsAppEnabled = isWhatsAppEventEnabled(
    settingsQuery.data?.body?.settings?.client_whatsapp_events,
    null,
    'access_changes'
  );

  // Local drafts keyed by user id so partial save failures preserve unsaved changes.
  const [drafts, setDrafts] = useState<Record<string, AccessFlagsValue>>({});
  const [isSavingChanges, setIsSavingChanges] = useState(false);
  const [saveErrors, setSaveErrors] = useState<SaveErrorEntry[]>([]);
  const saveErrorsRef = useRef<SaveErrorEntry[]>([]);

  const applySaveErrors = (next: SaveErrorEntry[]) => {
    saveErrorsRef.current = next;
    setSaveErrors(next);
  };

  const [newAccess, setNewAccess] = useState<AccessFlagsValue>(DEFAULT_NEW_PERSON_ACCESS);
  const [pendingWarning, setPendingWarning] = useState<PendingWarning | null>(null);
  const [confirmRemoveUser, setConfirmRemoveUser] = useState<ClientUser | null>(null);
  const [whatsAppContactId, setWhatsAppContactId] = useState<string | null>(null);
  const [inviteFallback, setInviteFallback] = useState<InviteFallback | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const linkSeqRef = useRef(0);
  const sessionSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      linkSeqRef.current += 1;
      sessionSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    sessionSeqRef.current += 1;
    linkSeqRef.current += 1;
    setBusyUserId(null);
    if (!open) {
      setInviteFallback(null);
      return;
    }
    setDrafts({});
    applySaveErrors([]);
    setNewAccess(DEFAULT_NEW_PERSON_ACCESS);
    setPendingWarning(null);
    setConfirmRemoveUser(null);
    setWhatsAppContactId(null);
    setInviteFallback(null);
    form.resetFields();
  }, [open, organizationId, form]);

  const activeUsers = users.filter(user => user.status !== 'deleted');
  const dirtyUsers = activeUsers.filter(user => {
    const draft = drafts[user.id];
    if (!draft) return false;
    return !accessEquals(draft, toAccessValue(user));
  });

  const handleDraftChange = (userId: string, next: AccessFlagsValue) => {
    setDrafts(prev => ({ ...prev, [userId]: next }));
    applySaveErrors(saveErrorsRef.current.filter(item => item.userId !== userId));
  };

  /** Saves all dirty existing users independently so one failure does not lose the others. */
  const saveUserChanges = async (
    targets: ClientUser[],
    override?: { userId: string; confirmedCodes: WarningCode[] }
  ) => {
    if (targets.length === 0) return;
    setIsSavingChanges(true);
    const failures: SaveErrorEntry[] = [];
    const succeededIds: string[] = [];

    for (const user of targets) {
      const draft = drafts[user.id] ?? toAccessValue(user);
      const confirmed = override?.userId === user.id ? override.confirmedCodes : [];
      try {
        await updateUser({
          userId: user.id,
          body: {
            role: draft.role,
            can_approve: draft.can_approve,
            sees_billing: draft.sees_billing,
            confirm_last_admin: confirmed.includes('LAST_CLIENT_ADMIN') || undefined,
            confirm_pending_approvals: confirmed.includes('PENDING_APPROVALS') || undefined,
          },
        }).unwrap();
        succeededIds.push(user.id);
      } catch (error) {
        const code = getPortalErrorCode(error);
        if (code === 'LAST_CLIENT_ADMIN' || code === 'PENDING_APPROVALS') {
          setPendingWarning({
            kind: 'update',
            userId: user.id,
            userName: user.name,
            code,
            message: getPortalErrorMessage(error, ''),
            confirmedCodes: Array.from(new Set<WarningCode>([...confirmed, code])),
          });
          // Clear drafts for already-saved rows, keep failed/pending/later rows as drafts,
          // and keep earlier save failures visible while asking confirmation for this user.
          if (succeededIds.length > 0) {
            setDrafts(prev => {
              const next = { ...prev };
              succeededIds.forEach(id => delete next[id]);
              return next;
            });
          }
          const nextErrors = mergeSaveErrors(saveErrorsRef.current, succeededIds, failures);
          applySaveErrors(nextErrors);
          setIsSavingChanges(false);
          return;
        }
        failures.push({
          userId: user.id,
          name: user.name,
          error: getPortalErrorMessage(
            error,
            t('share.updateFailed', {
              name: user.name,
              defaultValue: 'Could not save changes for {{name}}.',
            })
          ),
        });
      }
    }

    const nextErrors = mergeSaveErrors(saveErrorsRef.current, succeededIds, failures);
    const succeededSet = new Set(succeededIds);
    const remainingDirtyCount = dirtyUsers.filter(item => !succeededSet.has(item.id)).length;

    if (succeededIds.length > 0) {
      setDrafts(prev => {
        const next = { ...prev };
        succeededIds.forEach(id => delete next[id]);
        return next;
      });
      if (nextErrors.length === 0 && remainingDirtyCount === 0) {
        message.success(t('share.changesSaved', { defaultValue: 'Access changes saved.' }));
      }
    }
    applySaveErrors(nextErrors);
    if (failures.length > 0) {
      message.warning(
        t('share.partialFailure', {
          names: failures.map(item => item.name).join(', '),
          defaultValue: 'Some changes could not be saved: {{names}}.',
        })
      );
    }
    setIsSavingChanges(false);
  };

  const runRemove = async (user: ClientUser, confirmedCodes: WarningCode[]) => {
    try {
      await removeUser({
        userId: user.id,
        confirmLastAdmin:
          confirmedCodes.includes('LAST_CLIENT_ADMIN') ||
          confirmedCodes.includes('PENDING_APPROVALS'),
      }).unwrap();
      setDrafts(prev => {
        const next = { ...prev };
        delete next[user.id];
        return next;
      });
      applySaveErrors(saveErrorsRef.current.filter(item => item.userId !== user.id));
      setConfirmRemoveUser(null);
      setPendingWarning(null);
      message.success(
        t('share.removed', {
          name: user.name,
          defaultValue: '{{name}} was removed from the portal.',
        })
      );
    } catch (error) {
      const code = getPortalErrorCode(error);
      if (code === 'LAST_CLIENT_ADMIN' || code === 'PENDING_APPROVALS') {
        setConfirmRemoveUser(null);
        setPendingWarning({
          kind: 'remove',
          userId: user.id,
          userName: user.name,
          code,
          message: getPortalErrorMessage(error, ''),
          confirmedCodes: Array.from(new Set<WarningCode>([...confirmedCodes, code])),
        });
        return;
      }
      setConfirmRemoveUser(null);
      setPendingWarning(null);
      message.error(
        getPortalErrorMessage(
          error,
          t('share.removeFailed', { defaultValue: 'Could not remove this person.' })
        )
      );
    }
  };

  const handleConfirmWarning = async () => {
    if (!pendingWarning) return;
    const { kind, userId, confirmedCodes } = pendingWarning;
    const targetUser = activeUsers.find(item => item.id === userId);
    setPendingWarning(null);
    if (!targetUser) return;
    if (kind === 'remove') {
      await runRemove(targetUser, confirmedCodes);
    } else {
      await saveUserChanges([targetUser], { userId, confirmedCodes });
    }
  };

  const handleAddPerson = async (sendInvite: boolean) => {
    const values = await form.validateFields();
    const sessionId = sessionSeqRef.current;
    const isSessionStale = () => !mountedRef.current || sessionSeqRef.current !== sessionId;
    const { first_name, last_name } = splitName(values.name);
    const effective = effectiveAccessFlags(
      newAccess.role,
      newAccess.can_approve,
      newAccess.sees_billing
    );
    try {
      const result = (
        await addPortalClient({
          method: 'existing_organization',
          organization_id: organizationId,
          first_name,
          ...(last_name ? { last_name } : {}),
          email: values.email.trim(),
          ...(values.phone?.trim() ? { phone: values.phone.trim() } : {}),
          role: effective.role,
          can_approve: effective.can_approve,
          sees_billing: effective.sees_billing,
          project_ids: values.project_ids ?? [],
          send_invitation: sendInvite,
        }).unwrap()
      ).body;

      if (isSessionStale()) return;

      form.resetFields();
      setNewAccess(DEFAULT_NEW_PERSON_ACCESS);

      if (result?.invite?.requested && !result.invite.email_sent) {
        if (result.invite.link) {
          message.warning(
            t('share.inviteEmailFailed', {
              email: result.user.email,
              defaultValue: 'Added {{email}}, but the email could not be sent. Share this link instead.',
            })
          );
          setInviteFallback({
            link: result.invite.link,
            email: result.user.email,
            reason: 'emailFailed',
          });
        } else {
          message.warning(
            t('share.inviteNotSentNoLink', {
              email: result.user.email,
              defaultValue:
                'Added {{email}}, but the invitation could not be sent. You can resend it from the list above.',
            })
          );
        }
        return;
      }

      message.success(
        sendInvite
          ? t('share.personInvited', {
              name: values.name.trim(),
              defaultValue: 'Invitation sent to {{name}}.',
            })
          : t('share.personAdded', {
              name: values.name.trim(),
              defaultValue: '{{name}} was added.',
            })
      );
    } catch (error) {
      if (isSessionStale()) return;
      message.error(
        getPortalErrorMessage(
          error,
          t('share.addFailed', { defaultValue: 'Could not add this person.' })
        )
      );
    }
  };

  const handleResendInvite = async (user: ClientUser) => {
    // Unlike a copy, this result still matters after another row's action: only closing the dialog drops it.
    const sessionId = sessionSeqRef.current;
    const isStale = () => !mountedRef.current || sessionSeqRef.current !== sessionId;
    setBusyUserId(user.id);
    try {
      const result = (await resendInvitation({ userId: user.id }).unwrap()).body;
      if (isStale()) return;
      if (result && !result.emailSent && result.link) {
        setInviteFallback({ link: result.link, email: user.email, reason: 'emailFailed' });
        return;
      }
      if (result && !result.emailSent) {
        message.error(t('share.resendFailed', { defaultValue: 'Could not resend the invitation.' }));
        return;
      }
      message.success(
        t('share.inviteResent', {
          email: user.email,
          defaultValue: 'Invitation resent to {{email}}.',
        })
      );
    } catch (error) {
      if (isStale()) return;
      message.error(
        getPortalErrorMessage(
          error,
          t('share.resendFailed', { defaultValue: 'Could not resend the invitation.' })
        )
      );
    } finally {
      if (!isStale()) setBusyUserId(prev => (prev === user.id ? null : prev));
    }
  };

  const handleCopyUserLink = async (user: ClientUser) => {
    const requestId = ++linkSeqRef.current;
    const isStale = () => !mountedRef.current || linkSeqRef.current !== requestId;
    setBusyUserId(user.id);
    try {
      const response = (
        await createShareLink({
          contact_id: user.id,
          channel: 'copy',
          include_link: true,
        }).unwrap()
      ).body;
      if (isStale()) return;
      if (!response?.url) {
        message.error(t('share.linkFailed', { defaultValue: 'Could not create a sign-in link.' }));
        return;
      }
      const copied = await copyText(response.url);
      if (isStale()) return;
      if (copied) {
        message.success(
          response.sign_in_required
            ? t('share.linkCopiedSignInRequired', {
                defaultValue:
                  'Link copied. This person has not signed in yet, so their first sign-in needs an email code.',
              })
            : t('share.linkCopied', { defaultValue: 'Sign-in link copied.' })
        );
      } else {
        setInviteFallback({
          link: response.url,
          email: user.email,
          reason: 'shared',
          isFirstSignIn: response.sign_in_required,
        });
      }
    } catch (error) {
      if (isStale()) return;
      message.error(
        getPortalErrorMessage(
          error,
          t('share.linkFailed', { defaultValue: 'Could not create a sign-in link.' })
        )
      );
    } finally {
      if (!isStale()) setBusyUserId(null);
    }
  };

  const cleanOrgName = decodeHtmlEntities(organizationName);

  return (
    <>
      <Modal
        open={open}
        width={680}
        destroyOnHidden
        onCancel={isSavingChanges || isAdding ? undefined : onClose}
        title={
          <div>
            <div>
              {t('share.title', {
                client: cleanOrgName,
                defaultValue: 'Share with {{client}}',
              })}
            </div>
            <Typography.Text type="secondary" style={{ fontSize: 12.5, fontWeight: 400 }}>
              {t('share.subtitle', {
                defaultValue: 'Manage who has access, add people, and send a link.',
              })}
            </Typography.Text>
          </div>
        }
        footer={
          <Flex justify="space-between" gap={8} wrap="wrap">
            <Button onClick={onClose} disabled={isSavingChanges || isAdding}>
              {t('common.close', { defaultValue: 'Close' })}
            </Button>
            {dirtyUsers.length > 0 && (
              <Button
                type="primary"
                loading={isSavingChanges}
                onClick={() => void saveUserChanges(dirtyUsers)}
              >
                {t('share.saveChanges', {
                  count: dirtyUsers.length,
                  defaultValue: 'Save changes ({{count}})',
                })}
              </Button>
            )}
          </Flex>
        }
      >
        <Flex vertical gap={16} style={{ width: '100%', minWidth: 0 }}>
          {saveErrors.length > 0 && (
            <Alert
              type="error"
              showIcon
              message={t('share.saveErrorsTitle', {
                defaultValue: 'Some changes could not be saved',
              })}
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {saveErrors.map(item => (
                    <li key={item.userId}>
                      <strong>{item.name}:</strong> {item.error}
                    </li>
                  ))}
                </ul>
              }
            />
          )}

          {/* People with access */}
          <section aria-label={t('share.peopleTitle', { defaultValue: 'People with access' })}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              {t('share.peopleTitle', { defaultValue: 'People with access' })}
            </Typography.Text>
            {!isAdmin && (
              <div style={{ marginBottom: 8 }}>
                <OwnerAdminOnlyNote />
              </div>
            )}

            {usersQuery.isLoading ? (
              <PortalLoader />
            ) : usersQuery.isError ? (
              <Alert
                type="error"
                showIcon
                message={t('share.loadPeopleError', {
                  defaultValue: 'Could not load people for this client.',
                })}
                action={
                  <Button size="small" onClick={() => usersQuery.refetch()}>
                    {t('common.retry', { defaultValue: 'Retry' })}
                  </Button>
                }
              />
            ) : activeUsers.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('share.noPeople', {
                  defaultValue: 'No one has access yet. Add a person below to share the portal.',
                })}
              />
            ) : (
              <Flex vertical gap={10}>
                {activeUsers.map(user => {
                  const access = drafts[user.id] ?? toAccessValue(user);
                  const isDeactivated = user.status === 'deactivated';
                  const needsFirstSignIn = !user.email_verified && !isDeactivated;
                  const isBusy = busyUserId === user.id;

                  return (
                    <div
                      key={user.id}
                      style={{
                        padding: 12,
                        border: `1px solid ${token.colorBorderSecondary}`,
                        borderRadius: 8,
                        background: token.colorBgContainer,
                      }}
                    >
                      <Flex justify="space-between" align="flex-start" gap={8} wrap="wrap">
                        <Flex gap={10} align="center" style={{ minWidth: 0, flex: '1 1 200px' }}>
                          <PortalAvatar name={decodeHtmlEntities(user.name)} />
                          <div style={{ minWidth: 0 }}>
                            <Flex gap={6} align="center" wrap="wrap">
                              <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
                                {decodeHtmlEntities(user.name)}
                              </Typography.Text>
                              <UserStatusTag user={user} />
                            </Flex>
                            <Typography.Text
                              type="secondary"
                              style={{ display: 'block', fontSize: 12, overflowWrap: 'anywhere' }}
                            >
                              {user.email}
                            </Typography.Text>
                          </div>
                        </Flex>

                        <Flex gap={4} wrap="wrap" align="center">
                          {user.status === 'invited' && (
                            <Button
                              size="small"
                              icon={<MailOutlined />}
                              loading={isBusy}
                              onClick={() => void handleResendInvite(user)}
                              aria-label={t('share.resendInviteAria', {
                                name: user.name,
                                defaultValue: 'Resend email invite to {{name}}',
                              })}
                            >
                              {t('share.emailInvite', { defaultValue: 'Email invite' })}
                            </Button>
                          )}
                          {!isDeactivated && (
                            <>
                              {isAdmin && (
                                <Button
                                  size="small"
                                  icon={<LinkOutlined />}
                                  loading={isBusy}
                                  onClick={() => void handleCopyUserLink(user)}
                                  aria-label={t('share.copyLinkAria', {
                                    name: user.name,
                                    defaultValue: 'Copy link for {{name}}',
                                  })}
                                >
                                  {t('share.copyLink', { defaultValue: 'Copy link' })}
                                </Button>
                              )}
                              {isWhatsAppEnabled && (
                                <Button
                                  size="small"
                                  icon={<WhatsAppOutlined />}
                                  onClick={() => setWhatsAppContactId(user.id)}
                                  aria-label={t('share.whatsAppAria', {
                                    name: user.name,
                                    defaultValue: 'Send on WhatsApp to {{name}}',
                                  })}
                                >
                                  {t('share.whatsApp', { defaultValue: 'WhatsApp' })}
                                </Button>
                              )}
                            </>
                          )}
                          <Button
                            size="small"
                            danger
                            type="text"
                            icon={<DeleteOutlined />}
                            onClick={() => setConfirmRemoveUser(user)}
                            aria-label={t('share.removeAria', {
                              name: user.name,
                              defaultValue: 'Remove {{name}}',
                            })}
                          />
                        </Flex>
                      </Flex>

                      <div style={{ marginTop: 10 }}>
                        <ClientAccessControl
                          variant="compact"
                          value={access}
                          disabled={isSavingChanges || isDeactivated}
                          lockRole={!isAdmin}
                          lockPermissions={!isAdmin}
                          onChange={next => handleDraftChange(user.id, next)}
                          ariaLabel={t('share.accessForAria', {
                            name: user.name,
                            defaultValue: 'Access level for {{name}}',
                          })}
                        />
                      </div>

                      {needsFirstSignIn && (
                        <Typography.Text
                          type="secondary"
                          style={{ display: 'block', fontSize: 12, marginTop: 8 }}
                        >
                          {t('share.notSignedInNote', {
                            defaultValue:
                              'Has not signed in yet. Their first sign-in needs an email code.',
                          })}
                        </Typography.Text>
                      )}
                    </div>
                  );
                })}
              </Flex>
            )}
          </section>

          <Divider style={{ margin: '4px 0' }} />

          {/* Add a person */}
          <section aria-label={t('share.addPersonTitle', { defaultValue: 'Add a person' })}>
            <Typography.Text strong style={{ display: 'block', marginBottom: 8 }}>
              <UserAddOutlined aria-hidden /> {t('share.addPersonTitle', { defaultValue: 'Add a person' })}
            </Typography.Text>

            <Form<AddPersonFormValues> form={form} layout="vertical" requiredMark disabled={isAdding}>
              <Flex gap={12} wrap="wrap">
                <Form.Item
                  name="name"
                  label={t('share.nameLabel', { defaultValue: 'Full name' })}
                  style={{ flex: '1 1 200px', minWidth: 0, marginBottom: 12 }}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: t('share.nameRequired', { defaultValue: 'Enter a name.' }),
                    },
                  ]}
                >
                  <Input maxLength={150} autoComplete="off" />
                </Form.Item>
                <Form.Item
                  name="email"
                  label={t('share.emailLabel', { defaultValue: 'Email' })}
                  style={{ flex: '1 1 200px', minWidth: 0, marginBottom: 12 }}
                  rules={[
                    {
                      validator: (_rule, value?: string) =>
                        isValidEmailAddress(value?.trim() ?? '')
                          ? Promise.resolve()
                          : Promise.reject(
                              new Error(
                                t('share.emailInvalid', {
                                  defaultValue: 'Enter a valid email address.',
                                })
                              )
                            ),
                    },
                  ]}
                >
                  <Input type="email" maxLength={255} autoComplete="off" />
                </Form.Item>
              </Flex>

              <Flex gap={12} wrap="wrap">
                <Form.Item
                  name="phone"
                  label={t('share.phoneLabel', { defaultValue: 'Phone (optional)' })}
                  style={{ flex: '1 1 180px', minWidth: 0, marginBottom: 12 }}
                >
                  <Input type="tel" maxLength={40} autoComplete="off" />
                </Form.Item>
                <Form.Item
                  name="project_ids"
                  label={t('share.projectsLabel', { defaultValue: 'Projects' })}
                  style={{ flex: '1 1 220px', minWidth: 0, marginBottom: 12 }}
                >
                  <Select<string[]>
                    mode="multiple"
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    loading={projectsQuery.isLoading}
                    placeholder={t('share.projectsPlaceholder', {
                      defaultValue: 'Choose shared projects',
                    })}
                    options={projects.map(project => ({
                      value: project.id,
                      label: decodeHtmlEntities(project.name),
                    }))}
                  />
                </Form.Item>
              </Flex>

              <div style={{ marginBottom: 12 }}>
                <Typography.Text style={{ display: 'block', marginBottom: 6 }}>
                  {t('access.roleLabel', { defaultValue: 'Access level' })}
                </Typography.Text>
                <ClientAccessControl
                  variant="compact"
                  value={newAccess}
                  onChange={setNewAccess}
                  disabled={isAdding}
                  lockPermissions={!isAdmin}
                />
              </div>

              <Typography.Text
                type="secondary"
                style={{ display: 'block', fontSize: 12, marginBottom: 12 }}
              >
                {t('share.newPersonSignInNote', {
                  defaultValue: 'First sign-in needs an email code. No password is needed.',
                })}
              </Typography.Text>

              <Flex gap={8} wrap="wrap">
                <Button
                  type="primary"
                  icon={<MailOutlined />}
                  loading={isAdding}
                  onClick={() => void handleAddPerson(true)}
                >
                  {t('share.addAndInvite', { defaultValue: 'Add and send email invite' })}
                </Button>
                <Button loading={isAdding} onClick={() => void handleAddPerson(false)}>
                  {t('share.addOnly', { defaultValue: 'Add without sending' })}
                </Button>
              </Flex>
            </Form>
          </section>
        </Flex>
      </Modal>

      <ConfirmEffectModal
        open={confirmRemoveUser !== null}
        danger
        title={t('share.removeTitle', { defaultValue: 'Remove access?' })}
        confirmLabel={t('share.removeConfirm', { defaultValue: 'Remove access' })}
        loading={isRemoving}
        onClose={() => setConfirmRemoveUser(null)}
        onConfirm={() => confirmRemoveUser && void runRemove(confirmRemoveUser, [])}
      >
        {confirmRemoveUser &&
          t('share.removeBody', {
            name: confirmRemoveUser.name,
            defaultValue:
              '{{name}} loses access to the portal right away, and any unused links are revoked.',
          })}
      </ConfirmEffectModal>

      <ConfirmEffectModal
        open={pendingWarning !== null}
        danger
        title={
          pendingWarning?.code === 'PENDING_APPROVALS'
            ? t('share.pendingApprovalsTitle', {
                defaultValue: 'This leaves an approval without an approver',
              })
            : t('share.lastAdminTitle', { defaultValue: 'This is the last Client Admin' })
        }
        confirmLabel={t('share.continueAnyway', { defaultValue: 'Continue anyway' })}
        loading={isSavingChanges || isRemoving}
        onClose={() => setPendingWarning(null)}
        onConfirm={() => void handleConfirmWarning()}
      >
        {pendingWarning?.message}
      </ConfirmEffectModal>

      {whatsAppContactId && (
        <SendWhatsAppDialog
          open
          onClose={() => setWhatsAppContactId(null)}
          clientId={organizationId}
          initialContactId={whatsAppContactId}
          preferInviteTemplate
          clientName={cleanOrgName}
        />
      )}

      {inviteFallback && (
        <InvitationLinkModal
          open
          link={inviteFallback.link}
          email={inviteFallback.email}
          reason={inviteFallback.reason}
          isFirstSignIn={inviteFallback.isFirstSignIn}
          onClose={() => setInviteFallback(null)}
        />
      )}
    </>
  );
};
