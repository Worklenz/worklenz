import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Button,
  Checkbox,
  Col,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Row,
  Select,
  Typography,
  message,
} from '@/shared/antd-imports';
import { clientsApiService } from '@/api/clients/clients.api.service';
import { clientPortalApi } from '@/api/client-portal/client-portal-api';
import {
  useAddPortalClientMutation,
  useGetPortalStaffQuery,
} from '@/api/client-portal/portal-access-api';
import { useSetAccountOwnerMutation } from '@/api/client-portal/portal-board-api';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import { InvitationLinkModal, isValidEmailAddress } from '@/components/client-portal/v2';
import { toggleAddClientDrawer } from '@/features/clients-portal/clients/clients-slice';
import { showUpgradePrompt } from '@/features/admin-center/admin-center.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAuthService } from '@/hooks/useAuth';
import { canUseFeature } from '@/utils/subscription-utils';
import type { AddClientRequest } from '@/types/client-portal/v2';
import { portalPaths } from '../../portal-paths';
import { SHARE_NS } from '../../share/ClientAccessControl';
import { clientHubPath, splitContactName } from './board-helpers';

/** The server's limit on a client's name. */
const CLIENT_NAME_MAX_LENGTH = 60;

type StartWith = 'nothing' | 'quote';

interface AddClientFormValues {
  companyName: string;
  accountOwnerId?: string;
  contactName?: string;
  email?: string;
  phone?: string;
  startWith: StartWith;
  invite: boolean;
}

interface AddClientDialogProps {
  open: boolean;
  onClose: () => void;
}

const INITIAL_VALUES: Partial<AddClientFormValues> = { startWith: 'nothing', invite: false };

/** Anything about the contact means one has to be saved, and a contact needs a name and an email. */
const needsContact = (values: Partial<AddClientFormValues>) =>
  Boolean(
    values.contactName?.trim() || values.email?.trim() || values.phone?.trim() || values.invite
  );

/**
 * Add a client with as little as a company name. With a main contact it goes through the portal's
 * add-client endpoint (organization and first user in one transaction); that endpoint cannot create
 * an organization without a person, so a name on its own uses the plain client endpoint.
 */
export const AddClientDialog = ({ open, onClose }: AddClientDialogProps) => {
  const { t } = useTranslation('client-portal-v2-board');
  const { t: tShare } = useTranslation(SHARE_NS);
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const authService = useAuthService();
  const [form] = Form.useForm<AddClientFormValues>();
  const [isSaving, setIsSaving] = useState(false);
  const [shareLink, setShareLink] = useState<{ link: string; email: string; next: string } | null>(
    null
  );

  const staffQuery = useGetPortalStaffQuery(undefined, { skip: !open });
  const [addPortalClient] = useAddPortalClientMutation();
  const [setAccountOwner] = useSetAccountOwnerMutation();

  const failedMessage = t('add.failed', { defaultValue: 'The client could not be added.' });

  const nextPath = (clientId: string, startWith: StartWith) =>
    startWith === 'quote'
      ? `${portalPaths.newQuote()}?clientId=${clientId}`
      : clientHubPath(clientId);

  const refreshClientLists = () =>
    dispatch(
      clientPortalApi.util.invalidateTags([
        'Clients',
        'PortalBoard',
        'PortalOrganizations',
        'PortalCounts',
      ])
    );

  const createWithContact = async (values: AddClientFormValues) => {
    const request: AddClientRequest & { account_owner_id?: string } = {
      method: 'new_organization',
      organization_name: values.companyName.trim(),
      ...splitContactName(values.contactName ?? ''),
      email: (values.email ?? '').trim(),
      phone: values.phone?.trim() || undefined,
      project_ids: [],
      send_invitation: values.invite,
      account_owner_id: values.accountOwnerId,
    };
    const result = (await addPortalClient(request).unwrap()).body;
    if (!result) throw new Error(failedMessage);

    refreshClientLists();
    const next = nextPath(result.organization.id, values.startWith);
    onClose();

    if (result.invite.requested && !result.invite.email_sent) {
      message.warning(
        t('add.inviteNotSent', {
          name: values.companyName.trim(),
          defaultValue: '{{name}} was added, but the invitation email could not be sent.',
        })
      );
      // Moving on would unmount the link, so wait until it has been copied.
      if (result.invite.link) {
        setShareLink({ link: result.invite.link, email: result.user.email, next });
        return;
      }
    } else {
      message.success(
        t('add.added', { name: values.companyName.trim(), defaultValue: '{{name}} was added.' })
      );
    }
    navigate(next);
  };

  const createNameOnly = async (values: AddClientFormValues) => {
    const name = values.companyName.trim();
    const response = await clientsApiService.createClient({ name });
    const clientId = response.body?.id;
    if (!response.done || !clientId) throw new Error(response.message || failedMessage);

    // The client exists from here on, so a failure to set the owner is a warning, not a retry.
    let isOwnerSaved = true;
    if (values.accountOwnerId) {
      try {
        await setAccountOwner({
          organizationId: clientId,
          team_member_id: values.accountOwnerId,
        }).unwrap();
      } catch {
        isOwnerSaved = false;
      }
    }

    refreshClientLists();
    if (isOwnerSaved) {
      message.success(t('add.added', { name, defaultValue: '{{name}} was added.' }));
    } else {
      message.warning(
        t('add.ownerNotSaved', {
          name,
          defaultValue: '{{name}} was added, but the account owner could not be saved.',
        })
      );
    }
    onClose();
    navigate(nextPath(clientId, values.startWith));
  };

  const handleFinish = async (values: AddClientFormValues) => {
    if (!canUseFeature(authService.getCurrentSession(), 'client_portal')) {
      dispatch(
        showUpgradePrompt({
          title: t('add.upgradeTitle', { defaultValue: 'Clients' }),
          description: t('add.upgradeDescription', {
            defaultValue:
              'Give clients a branded portal to track project progress. Available on the Business plan.',
          }),
        })
      );
      return;
    }

    setIsSaving(true);
    try {
      if (needsContact(values)) await createWithContact(values);
      else await createNameOnly(values);
    } catch (error) {
      const fallback = error instanceof Error && error.message ? error.message : failedMessage;
      message.error(getPortalErrorMessage(error, fallback));
    } finally {
      setIsSaving(false);
    }
  };

  const openFullSetup = () => {
    onClose();
    dispatch(toggleAddClientDrawer());
  };

  const optional = (label: string) => (
    <span>
      {label}{' '}
      <Typography.Text type="secondary">
        {t('add.optional', { defaultValue: '(optional)' })}
      </Typography.Text>
    </span>
  );

  return (
    <>
      <Modal
        open={open}
        width={640}
        title={t('add.title', { defaultValue: 'Add a client' })}
        okText={t('add.submit', { defaultValue: 'Create client' })}
        cancelText={t('add.cancel', { defaultValue: 'Cancel' })}
        onOk={() => form.submit()}
        onCancel={isSaving ? undefined : onClose}
        confirmLoading={isSaving}
        cancelButtonProps={{ disabled: isSaving }}
        maskClosable={false}
        destroyOnHidden
        afterClose={() => form.resetFields()}
      >
        <Typography.Paragraph type="secondary">
          {t('add.subtitle', {
            defaultValue: 'Only the company name is required. Everything else can wait.',
          })}
        </Typography.Paragraph>

        <Form<AddClientFormValues>
          form={form}
          layout="vertical"
          requiredMark
          initialValues={INITIAL_VALUES}
          onFinish={values => void handleFinish(values)}
          disabled={isSaving}
        >
          <Row gutter={16}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="companyName"
                label={t('add.companyName', { defaultValue: 'Company name' })}
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: t('add.companyNameRequired', {
                      defaultValue: 'Enter the company name.',
                    }),
                  },
                ]}
              >
                <Input maxLength={CLIENT_NAME_MAX_LENGTH} autoFocus autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="accountOwnerId"
                label={t('add.accountOwner', { defaultValue: 'Account owner' })}
              >
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  loading={staffQuery.isLoading}
                  placeholder={t('add.accountOwnerPlaceholder', { defaultValue: 'No owner yet' })}
                  options={(staffQuery.data?.body ?? []).map(person => ({
                    value: person.id,
                    label: person.name,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="contactName"
                label={t('add.contactName', { defaultValue: 'Main contact' })}
                dependencies={['email', 'phone', 'invite']}
                rules={[
                  ({ getFieldsValue }) => ({
                    validator: (_, value?: string) =>
                      !value?.trim() && needsContact(getFieldsValue())
                        ? Promise.reject(
                            new Error(
                              t('add.contactNameRequired', {
                                defaultValue: 'Enter the contact’s name.',
                              })
                            )
                          )
                        : Promise.resolve(),
                  }),
                ]}
              >
                <Input maxLength={100} autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="email"
                label={t('add.email', { defaultValue: 'Email' })}
                dependencies={['contactName', 'phone', 'invite']}
                rules={[
                  ({ getFieldsValue }) => ({
                    validator: (_, value?: string) => {
                      const email = value?.trim() ?? '';
                      if (!email && !needsContact(getFieldsValue())) return Promise.resolve();
                      return isValidEmailAddress(email)
                        ? Promise.resolve()
                        : Promise.reject(
                            new Error(
                              t('add.emailInvalid', {
                                defaultValue: 'Enter a valid email address.',
                              })
                            )
                          );
                    },
                  }),
                ]}
              >
                <Input type="email" maxLength={255} autoComplete="off" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="phone"
                label={optional(t('add.whatsapp', { defaultValue: 'WhatsApp number' }))}
              >
                <Input type="tel" maxLength={50} autoComplete="off" />
              </Form.Item>
            </Col>
          </Row>

          <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
            {t('add.contactHint', {
              defaultValue:
                'To save a contact or send an invitation, enter both their name and email.',
            })}{' '}
            {tShare('access.firstPersonAdminNote', {
              defaultValue:
                'The contact added while creating a new client is always a Client admin who can approve and see billing.',
            })}
          </Typography.Paragraph>

          <Form.Item name="startWith" label={t('add.startWith', { defaultValue: 'Start with' })}>
            <Radio.Group>
              <Flex vertical gap={8}>
                <Radio value="nothing">
                  <Typography.Text strong>
                    {t('add.startNothing', { defaultValue: 'Nothing yet' })}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
                    {t('add.startNothingHint', {
                      defaultValue: 'Open the client and add work later.',
                    })}
                  </Typography.Text>
                </Radio>
                <Radio value="quote">
                  <Typography.Text strong>
                    {t('add.startQuote', { defaultValue: 'A quote' })}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ display: 'block', fontSize: 12 }}>
                    {t('add.startQuoteHint', {
                      defaultValue: 'Write a quote for this client right away.',
                    })}
                  </Typography.Text>
                </Radio>
              </Flex>
            </Radio.Group>
          </Form.Item>

          <Form.Item name="invite" valuePropName="checked" style={{ marginBottom: 8 }}>
            <Checkbox>
              {t('add.invite', {
                defaultValue: 'Invite the main contact to the client portal now',
              })}
            </Checkbox>
          </Form.Item>
        </Form>

        <Button type="link" onClick={openFullSetup} disabled={isSaving} style={{ padding: 0 }}>
          {t('add.fullSetup', {
            defaultValue: 'Assign projects or add a user to an existing client',
          })}
        </Button>
      </Modal>

      {shareLink && (
        <InvitationLinkModal
          open
          link={shareLink.link}
          email={shareLink.email}
          onClose={() => {
            setShareLink(null);
            navigate(shareLink.next);
          }}
        />
      )}
    </>
  );
};
