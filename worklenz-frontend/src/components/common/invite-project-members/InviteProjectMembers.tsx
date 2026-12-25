import { Button, Flex, Form, message, Modal, Select, Typography } from '@/shared/antd-imports';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import {
  toggleProjectMemberDrawer,
  markProjectMembersUpdated,
} from '@/features/projects/singleProject/members/projectMembersSlice';
import { useTranslation } from 'react-i18next';
import { useMemo, useState, useEffect } from 'react';
import { CopyOutlined, CheckOutlined } from '@ant-design/icons';
import { ROLE_NAMES } from '@/types/roles/role.types';
import { projectMembersApiService } from '@/api/project-members/project-members.api.service';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { SeatLimitModal } from '@/components/common/seat-limit-modal';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { useNavigate } from 'react-router-dom';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_guest_invite_sent } from '@/shared/worklenz-analytics-events';
import { parkInvite, PENDING_PROJECT_INVITE_KEY } from '@/utils/pending-invite-storage';

interface FormValues {
  emails: string[];
  access: 'member' | 'team-lead' | 'admin' | 'guest';
}

interface InviteProjectMembersProps {
  projectId: string;
  projectName: string;
  /** Pre-fills the email tags field when the modal opens — used by callers (e.g. the
   * Planner "New Task" assignee search) that already know the email/name the user
   * typed before triggering the invite flow. */
  prefillEmail?: string;
}

const InviteProjectMembers = ({ projectId, projectName, prefillEmail }: InviteProjectMembersProps) => {
  // Email invitation states
  const [loading, setLoading] = useState(false);

  // Team member options for the dropdown
  const [teamMemberOptions, setTeamMemberOptions] = useState<{ value: string; label: string }[]>(
    []
  );

  // Link invitation states
  const [linkLoading, setLinkLoading] = useState(false);
  const [invitationLink, setInvitationLink] = useState<string>('');
  const [linkExpiry, setLinkExpiry] = useState<string>('');
  const [hasActiveLink, setHasActiveLink] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  // Seat limit modal states
  const [seatLimitModalOpen, setSeatLimitModalOpen] = useState(false);
  const [seatLimitData, setSeatLimitData] = useState<any>(null);
  const [guestLimitData, setGuestLimitData] = useState<any>(null);
  const [pendingInvite, setPendingInvite] = useState<any>(null);

  const [form] = Form.useForm<FormValues>();
  const navigate = useNavigate();
  const authService = useAuthService();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();

  const { t } = useTranslation('settings/team-members');
  const isDrawerOpen = useAppSelector(state => state.projectMemberReducer.isDrawerOpen);
  const dispatch = useAppDispatch();

  // Owner/Admin can invite elevated team roles; PMs may only invite Member or Guest.
  const accessOptions = useMemo(
    () =>
      isOwnerOrAdmin
        ? [
            { value: 'member' as const, label: t('memberText') },
            { value: 'team-lead' as const, label: t('teamLeadText', { defaultValue: 'Team Lead' }) },
            { value: 'admin' as const, label: t('adminText') },
            { value: 'guest' as const, label: t('guestText', { defaultValue: 'Guest' }) },
          ]
        : [
            { value: 'member' as const, label: t('memberText') },
            { value: 'guest' as const, label: t('guestText', { defaultValue: 'Guest' }) },
          ],
    [isOwnerOrAdmin, t]
  );

  // Fetch team members when modal opens. prefillEmail is deliberately excluded from the
  // deps below — it's meant to be captured once, at the moment the drawer opens (it's
  // already current by then, since callers set it before dispatching the open action),
  // not re-applied on every keystroke of the live search field it's sourced from.
  useEffect(() => {
    if (isDrawerOpen && projectId) {
      fetchTeamMembers();
      checkExistingInvitationLink();
      if (prefillEmail?.trim()) {
        form.setFieldsValue({ emails: [prefillEmail.trim()] });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDrawerOpen, projectId]);

  // Check if link is expired based on expires_at date
  const isLinkExpired = (expiresAt: string): boolean => {
    try {
      const expiryDate = new Date(expiresAt);
      const now = new Date();
      return expiryDate <= now;
    } catch {
      return true;
    }
  };

  // Check existing invitation link status
  const checkExistingInvitationLink = async () => {
    try {
      const res = await projectMembersApiService.getInvitationLinkStatus(projectId);
      if (res.done && res.body.has_active_link && res.body.expires_at) {
        // Check if the link is actually expired
        if (isLinkExpired(res.body.expires_at)) {
          setHasActiveLink(false);
          setInvitationLink('');
          setLinkExpiry('');
        } else {
          setHasActiveLink(true);
          setInvitationLink(res.body.invitation_url || '');
          setLinkExpiry(res.body.expires_at);
        }
      } else {
        setHasActiveLink(false);
        setInvitationLink('');
        setLinkExpiry('');
      }
    } catch (error) {
      console.error('Error checking project invitation link status:', error);
    }
  };

  // Fetch all team members and build options for the Select dropdown
  const fetchTeamMembers = async () => {
    try {
      const res = await teamMembersApiService.getAll(projectId);
      if (res.done && res.body) {
        const options = res.body
          .filter(member => member.email)
          .map(member => ({
            value: member.email!,
            label: `${member.name} (${member.email})`,
          }));
        setTeamMemberOptions(options);
      }
    } catch (error) {
      console.error('Error fetching team members:', error);
    }
  };

  const handleFormSubmit = async (values: FormValues) => {
    try {
      setLoading(true);

      const emailList = values.emails || [];

      if (emailList.length === 0) {
        message.error(t('projectInvite_emailRequired', { defaultValue: 'Please enter at least one email address' }));
        setLoading(false);
        return;
      }

      const invitePromises = emailList.map(async email => {
        try {
          const body = {
            email: email.trim(),
            project_id: projectId,
            role_name:
              values.access === 'team-lead'
                ? ROLE_NAMES.TEAM_LEAD
                : values.access === 'admin'
                  ? ROLE_NAMES.ADMIN
                  : ROLE_NAMES.MEMBER,
            is_admin: values.access === 'admin',
            access_level: values.access === 'guest' ? 'GUEST' : undefined,
          };
          const result = await projectMembersApiService.inviteByEmail(body);
          
          // Check for seat limit exceeded error
          if (!result.done && result.body?.error_code === 'SEAT_LIMIT_EXCEEDED') {
            return { email, success: false, error: result.message, seatLimitError: result.body };
          }

          // Check for guest limit exceeded error
          if (!result.done && result.body?.error_code === 'GUEST_LIMIT_EXCEEDED') {
            return { email, success: false, error: result.message, guestLimitError: result.body };
          }
          
          return { email, success: result.done, error: result.message };
        } catch (error: any) {
          return { email, success: false, error: error.message || 'Unknown error' };
        }
      });

      const results = await Promise.all(invitePromises);
      
      const successResults = results.filter(r => r.success);
      const isGuestInvite = values.access === 'guest';

      // Before the limit checks, so a partly successful batch is still counted.
      if (isGuestInvite && successResults.length > 0) {
        trackMixpanelEvent(evt_guest_invite_sent, {
          invite_method: 'email',
          invite_count: successResults.length,
          project_id: projectId,
        });
      }

      // Check if any result has a seat limit error
      const seatLimitError = results.find(r => (r as any).seatLimitError);
      if (seatLimitError) {
        setSeatLimitData((seatLimitError as any).seatLimitError);
        // Park only what the seat limit blocked. Anyone already added would fail every retry.
        const blockedEmails = results.filter(r => (r as any).seatLimitError).map(r => r.email);
        setPendingInvite({ emails: blockedEmails, access: values.access, projectId, projectName });
        setSeatLimitModalOpen(true);
        setLoading(false);
        return;
      }

      // Check if any result has a guest limit error
      const guestLimitError = results.find(r => (r as any).guestLimitError);
      if (guestLimitError) {
        setGuestLimitData((guestLimitError as any).guestLimitError);
        setPendingInvite({ emails: emailList, access: values.access, projectId, projectName });
        message.error(
          t('projectInvite_guestLimitExceeded', { 
            defaultValue: 'Guest limit exceeded for this plan. Please upgrade to add more guests.' 
          })
        );
        setLoading(false);
        return;
      }
      
      const failedResults = results.filter(r => !r.success);

      const successCount = successResults.length;
      const failCount = failedResults.length;

      if (successCount > 0 && failCount > 0) {
        const failedEmails = failedResults.map(r => r.email).join(', ');
        message.warning(
          isGuestInvite
            ? t('partialSuccess', {
                defaultValue: `${successCount} guest(s) invited successfully. Failed: ${failedEmails}`,
                count: successCount,
                emails: failedEmails,
              })
            : t('projectInvite_partialSuccess', {
                defaultValue: `${successCount} project member(s) invited successfully. Failed: ${failedEmails}`,
                count: successCount,
                emails: failedEmails,
              })
        );
        form.resetFields();
        dispatch(markProjectMembersUpdated());
        dispatch(toggleProjectMemberDrawer());
      } else if (successCount > 0) {
        message.success(
          isGuestInvite
            ? t('guestInviteSuccess', {
                defaultValue: `${successCount} guest(s) invited successfully`,
                count: successCount,
              })
            : t('projectInvite_inviteSuccess', {
                defaultValue: `${successCount} project member(s) invited successfully`,
                count: successCount,
              })
        );
        form.resetFields();
        dispatch(markProjectMembersUpdated());
        dispatch(toggleProjectMemberDrawer());
      } else {
        const failedEmails = failedResults.map(r => r.email).join(', ');
        // message.error(`Failed to invite: ${failedEmails}`);
      }
    } catch (error) {
      console.error('Error inviting project members:', error);
    } finally {
      setLoading(false);
    }
  };

  // Generate invitation link (separate from copying)
  const handleGenerateLink = async () => {
    try {
      setLinkLoading(true);
      const linkData = {
        project_id: projectId,
        access_level: 'MEMBER',
        role_name: ROLE_NAMES.MEMBER,
        is_admin: false,
        max_usage: null,
      };

      const res = await projectMembersApiService.generateInvitationLink(linkData);
      
      // Check for seat limit exceeded error
      if (!res.done && res.body?.error_code === 'SEAT_LIMIT_EXCEEDED') {
        setSeatLimitData(res.body);
        setPendingInvite({ 
          emails: [], 
          access: 'member', 
          projectId, 
          projectName,
          isLinkGeneration: true 
        });
        setSeatLimitModalOpen(true);
        return;
      }
      
      if (res.done && res.body.invitation_url) {
        setInvitationLink(res.body.invitation_url);
        setLinkExpiry(res.body.expires_at);
        setHasActiveLink(true);
        
      }
    } catch (error) {
      console.error('Error generating invitation link:', error);
      
    } finally {
      setLinkLoading(false);
    }
  };

  // Copy existing link to clipboard (synchronous user action)
  const handleCopyLink = async () => {
    if (!invitationLink) return;
    
    try {
      // This works in all browsers because it's called directly from user click
      await navigator.clipboard.writeText(invitationLink);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch (error) {
      console.error('Error copying to clipboard:', error);
    }
  };

  // Clear team member options on close
  const handleClose = () => {
    form.resetFields();
    setLinkCopied(false);
    setTeamMemberOptions([]);
    dispatch(toggleProjectMemberDrawer());
  };

  const handleSeatLimitUpgrade = () => {
    setSeatLimitModalOpen(false);
    dispatch(toggleUpgradeModal('invite_project_members'));
  };

  const handleSeatLimitDeactivate = () => {
    setSeatLimitModalOpen(false);
    // Store pending invite in localStorage for auto-send after deactivation
    if (pendingInvite) {
      parkInvite(
        PENDING_PROJECT_INVITE_KEY,
        pendingInvite,
        authService.getCurrentSession()?.team_id
      );
    }
    // Navigate to Settings > Members
    navigate('/worklenz/settings/team-members');
  };

  const handleSeatLimitModalClose = () => {
    setSeatLimitModalOpen(false);
    setPendingInvite(null);
    setSeatLimitData(null);
  };

  return (
    <>
      <Modal
        title={
          <Typography.Text strong style={{ fontSize: 16 }}>
            {t('projectInvite_shareTitle', { defaultValue: 'Share' })}{' '}
            "{decodeHtmlEntities(projectName)}"
          </Typography.Text>
        }
        open={isDrawerOpen}
        onCancel={handleClose}
        destroyOnHidden={false}
        width={500}
        loading={loading}
        footer={
          <Flex justify="space-between" align="center" gap={8}>
            {hasActiveLink && !isLinkExpired(linkExpiry) ? (
              <>
                <Button onClick={handleGenerateLink} loading={linkLoading}>
                  {t('projectInvite_regenerateLink', { defaultValue: 'Regenerate Link' })}
                </Button>
                <Button
                  type="primary"
                  onClick={handleCopyLink}
                  icon={linkCopied ? <CheckOutlined /> : <CopyOutlined />}
                >
                  {linkCopied
                    ? t('projectInvite_copiedShort', { defaultValue: 'Copied!' })
                    : t('projectInvite_copyLinkButton', { defaultValue: 'Copy project link' })}
                </Button>
              </>
            ) : (
              <Button
                type="primary"
                loading={linkLoading}
                onClick={handleGenerateLink}
                icon={<CopyOutlined />}
              >
                {t('projectInvite_generateLink', { defaultValue: 'Generate Link' })}
              </Button>
            )}
          </Flex>
        }
      >
        <Flex vertical gap={2}>
          {/* Email Invitation Section */}
          <Form
            form={form}
            onFinish={handleFormSubmit}
            layout="vertical"
            initialValues={{ access: 'member' }}
          >
            <Flex gap={16} align="flex-start" wrap>
              <Form.Item
                name="emails"
                label={t('projectInvite_emailLabel', { defaultValue: 'Invite with email' })}
                style={{ flex: 1, minWidth: 0, marginBottom: 16 }}
                rules={[
                  {
                    validator: (_, value) => {
                      if (!value || !Array.isArray(value) || value.length === 0) {
                        return Promise.reject(new Error(t('projectInvite_emailRequired', { defaultValue: 'Please enter at least one email address' })));
                      }

                      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                      const invalidEmails = value.filter(
                        (email: string) => !emailRegex.test(email.trim())
                      );

                      if (invalidEmails.length > 0) {
                        return Promise.reject(new Error(t('projectInvite_emailInvalid', { defaultValue: 'Please enter valid email addresses' })));
                      }

                      return Promise.resolve();
                    },
                  },
                ]}
              >
                {/* Shows all team members immediately on open */}
                <Select
                  mode="tags"
                  style={{ width: '100%' }}
                  placeholder={t('projectInvite_emailPlaceholder', { defaultValue: 'Add people or Email' })}
                  options={teamMemberOptions}
                  filterOption={(input, option) => {
                    if (!option) return false;
                    return (
                      option.value.toLowerCase().includes(input.toLowerCase()) ||
                      option.label.toLowerCase().includes(input.toLowerCase())
                    );
                  }}
                  notFoundContent={
                    <Typography.Text type="secondary">{t('projectInvite_emailHelp', { defaultValue: 'Type email and press Enter' })}</Typography.Text>
                  }
                  tokenSeparators={[',', ' ', ';']}
                />
              </Form.Item>
              <Button htmlType="submit" type="primary" loading={loading} style={{ marginTop: 30 }}>
                {t('projectInvite_inviteButton', { defaultValue: 'Invite' })}
              </Button>
            </Flex>

            <Form.Item
              label={t('projectInvite_teamRoleLabel', { defaultValue: 'Team role' })}
              name="access"
              tooltip={t('projectInvite_teamRoleTooltip', { defaultValue: 'Team role determines team-wide permissions. Project access level defaults to Member and can be changed later.' })}
            >
              <Select options={accessOptions} />
            </Form.Item>
          </Form>
        </Flex>
      </Modal>

      {/* Seat Limit Modal */}
      {seatLimitData && (
        <SeatLimitModal
          open={seatLimitModalOpen}
          onClose={handleSeatLimitModalClose}
          currentMembers={seatLimitData.current_members}
          planLimit={seatLimitData.plan_seat_limit}
          businessLimit={seatLimitData.business_plan_limit}
          isAppSumoUser={seatLimitData.is_appsumo_user}
          onUpgrade={handleSeatLimitUpgrade}
          onDeactivate={handleSeatLimitDeactivate}
        />
      )}
    </>
  );
};

export default InviteProjectMembers;
