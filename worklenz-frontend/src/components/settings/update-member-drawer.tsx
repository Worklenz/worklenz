import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Avatar,
  Button,
  CalendarOutlined,
  Drawer,
  Flex,
  Form,
  Input,
  message,
  PlusOutlined,
  Select,
  Spin,
  Switch,
  theme,
  Tooltip,
  Typography,
} from '@/shared/antd-imports';
import CreateJobTitleModal from '@/components/common/create-job-title-modal/CreateJobTitleModal';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { colors } from '@/styles/colors';
import { jobTitlesApiService } from '@/api/settings/job-titles/job-titles.api.service';
import { departmentsApiService } from '@/api/settings/departments/departments.api.service';
import { practicesApiService } from '@/api/settings/practices/practices.api.service';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { teamManagementApiService } from '@/api/team-management/team-management.api.service';
import { setUpdateMemberDrawerOpen } from '../../features/settings/member/memberSlice';
import { formatDateTimeWithLocale } from '@/utils/format-date-time-with-locale';
import { calculateTimeDifference } from '@/utils/calculate-time-difference';
import { IJobTitle } from '@/types/job.types';
import { IDepartment } from '@/types/department.types';
import { IPractice } from '@/types/practice.types';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { ITeamMemberCreateRequest } from '@/types/teamMembers/team-member-create-request';
import logger from '@/utils/errorLogger';
import { authApiService } from '@/api/auth/auth.api.service';
import { setSession } from '@/utils/session-helper';
import { setUser } from '@/features/user/userSlice';
import { getRoleOptions, ROLE_NAMES } from '@/types/roles/role.types';
import { getAvailableRoleOptions, getSessionRoleName } from '@/utils/role-permissions.utils';
import { RolePermissionsPopover } from './role-permissions-popover';
import { useOrganizationPermission } from '@/hooks/useOrganizationPermission';
import { useTimeOffRole } from '@/hooks/useTimeOffRole';
import { ORGANIZATION_PERMISSIONS } from '@/types/admin-center/permission-schemes.types';
import {
  evaluateUpdateMemberPermissions,
  isManageUsersAssignableRole,
} from '@/utils/update-member-permissions';

type UpdateMemberDrawerProps = {
  selectedMemberId: string | null;
  selectedMemberName?: string | null;
  onNameUpdate?: (memberId: string, newName: string) => void;
  onRoleUpdate?: (memberId: string, newRoleName: string) => void;
  onJobTitleUpdate?: (memberId: string, newJobTitle: string) => void;
  // NEW: called after a team lead is assigned or removed so the table
  // row updates immediately without a full refetch
  onTeamLeadUpdate?: (
    memberId: string,
    teamLeadId: string | null,
    teamLeadName: string | null
  ) => void;
  onManageTimeOff?: (member: { id: string; name: string; email?: string }) => void;
  /** Called after a successful save, for fields without an inline update callback. */
  onSaved?: () => void;
  initialRoleName?: string;
  /** When editing from a project Members tab, scopes Manage members checks. */
  projectId?: string | null;
  /** Project "Manage members" — edit job title/details, not team role. */
  allowProjectMemberManage?: boolean;
};

const UpdateMemberDrawer = ({
  selectedMemberId,
  selectedMemberName,
  onNameUpdate,
  onRoleUpdate,
  onJobTitleUpdate,
  onTeamLeadUpdate,
  onManageTimeOff,
  onSaved,
  initialRoleName,
  projectId,
  allowProjectMemberManage = false,
}: UpdateMemberDrawerProps) => {
  const { t } = useTranslation('settings/team-members');
  const dispatch = useAppDispatch();
  const auth = useAuthService();
  const { isApprover: canManageTimeOff } = useTimeOffRole();
  const [form] = Form.useForm();

  const { token } = theme.useToken();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveRequestIdRef = useRef(0);
  const [resending, setResending] = useState(false);
  const [resentSuccess, setResentSuccess] = useState(false);
  const [jobTitles, setJobTitles] = useState<IJobTitle[]>([]);
  const [selectedJobTitle, setSelectedJobTitle] = useState<string | null>(null);
  const [isCreateJobTitleOpen, setIsCreateJobTitleOpen] = useState(false);
  const [jobTitleSearchText, setJobTitleSearchText] = useState('');
  const [departments, setDepartments] = useState<IDepartment[]>([]);
  const [practices, setPractices] = useState<IPractice[]>([]);
  const [teamMember, setTeamMember] = useState<ITeamMemberViewModel | null>(null);
  const [teamLeads, setTeamLeads] = useState<ITeamMemberViewModel[]>([]);
  const [loadingTeamLeads, setLoadingTeamLeads] = useState(false);

  // Job titles state
  const [jobTitlesLoading, setJobTitlesLoading] = useState(false);
  const [jobTitlesTotal, setJobTitlesTotal] = useState(0);
  const isMountedRef = useRef(true);

  const isDrawerOpen = useAppSelector(state => state.memberReducer.isUpdateMemberDrawerOpen);

  const displayName = teamMember?.name ?? selectedMemberName ?? '';

  const currentUser = auth.getCurrentSession();
  const currentUserRole = getSessionRoleName(currentUser);
  const { hasPermission: hasManageUsers } = useOrganizationPermission(
    ORGANIZATION_PERMISSIONS.MANAGE_USERS
  );
  const isOwnerOrAdmin =
    currentUserRole === ROLE_NAMES.OWNER || currentUserRole === ROLE_NAMES.ADMIN;

  const {
    isOwnAccount,
    canEditMemberDetails,
    canCreateJobTitle,
    canEditRole,
    canEditManager,
  } = useMemo(
    () =>
      evaluateUpdateMemberPermissions({
        currentUser,
        selectedMemberId,
        teamMember,
        hasManageUsers,
        allowProjectMemberManage,
      }),
    [
      currentUser,
      selectedMemberId,
      teamMember,
      hasManageUsers,
      allowProjectMemberManage,
      isManageUsersAssignableRole,
    ]
  );

  // An account name is shared across workspaces, so only its owner can change it.
  const isNameLocked = Boolean(teamMember?.has_account) && !isOwnAccount;

  const canEditOwnAccount = useMemo(() => {
    return isOwnAccount;
  }, [isOwnAccount]);

  const isOwnerEditingOwnDetails = useMemo(() => {
    return isOwnAccount && currentUserRole === ROLE_NAMES.OWNER;
  }, [isOwnAccount, currentUserRole]);

  const availableRoles = useMemo(() => {
    if (hasManageUsers && !isOwnerOrAdmin) {
      return getRoleOptions().filter(role => isManageUsersAssignableRole(role.value));
    }
    return getAvailableRoleOptions(currentUser?.role_name, currentUser?.owner);
  }, [currentUser?.role_name, currentUser?.owner, hasManageUsers, isOwnerOrAdmin]);

  const translatedRoleOptions = useMemo(
    () =>
      availableRoles.map(role => ({
        value:
          role.value === ROLE_NAMES.MEMBER
            ? 'member'
            : role.value === ROLE_NAMES.TEAM_LEAD
              ? 'team-lead'
              : role.value === ROLE_NAMES.ADMIN
                ? 'admin'
                : role.value.toLowerCase(),
        label: t(role.labelKey || 'memberText', {
          defaultValue: role.labelDefaultValue || role.label,
        }),
        description: role.descriptionKey
          ? t(role.descriptionKey, {
              defaultValue: role.descriptionDefaultValue || role.description,
            })
          : undefined,
      })),
    [availableRoles, t]
  );

  const isResendAvailable = useMemo(() => {
    return teamMember?.pending_invitation && selectedMemberId && !resentSuccess;
  }, [teamMember?.pending_invitation, selectedMemberId, resentSuccess]);

  const getJobTitles = async () => {
    try {
      setJobTitlesLoading(true);
      const res = await jobTitlesApiService.getJobTitles(1, 1000, 'name', 'asc', null);
      if (res.done) {
        setJobTitles(res.body.data || []);
        setJobTitlesTotal(res.body.total || 0);
      }
    } catch (error) {
      logger.error('Error fetching job titles:', error);
      message.error(t('jobTitlesFetchError', { defaultValue: 'Failed to fetch job titles' }));
    } finally {
      setJobTitlesLoading(false);
    }
  };

  const getDepartments = async () => {
    try {
      const res = await departmentsApiService.getDepartments(1, 100, null, null, null);
      if (res.done) {
        setDepartments(res.body.data || []);
      }
    } catch (error) {
      logger.error('Error fetching departments:', error);
      message.error(t('departmentsFetchError', { defaultValue: 'Failed to fetch departments' }));
    }
  };

  const getPractices = async () => {
    try {
      const res = await practicesApiService.getPractices(1, 100, null, null, null);
      if (res.done) {
        setPractices(res.body.data || []);
      }
    } catch (error) {
      logger.error('Error fetching practices:', error);
      message.error(t('practicesFetchError', { defaultValue: 'Failed to fetch practices' }));
    }
  };

  const getTeamLeads = async () => {
    try {
      setLoadingTeamLeads(true);
      const res = await teamMembersApiService.get(1, 1000, 'name', 'asc', '', true);
      if (res.done) {
        const leads =
          res.body.data?.filter(m => m.id !== selectedMemberId && m.role_name === 'Team Lead') ||
          [];
        setTeamLeads(leads);
      }
    } catch (error) {
      logger.error('Error fetching team leads:', error);
    } finally {
      setLoadingTeamLeads(false);
    }
  };


  const getTeamMember = useCallback(async () => {
    if (!selectedMemberId) return;

    try {
      setLoading(true);
      const res = await teamMembersApiService.getById(selectedMemberId, projectId);
      if (!isMountedRef.current) return;
      if (res.done) {
        setTeamMember(res.body);
      }
    } catch (error) {
      logger.error('Error fetching team member:', error);
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [selectedMemberId, projectId]);

 const handleFormSubmit = async (values: any) => {
  if (!selectedMemberId || !teamMember?.email || saving) return;

  const accessValue = form.getFieldValue('access') ?? values.access;
  const trimmedName = (values.name || '').trim();

  const departmentId: string | null =
    form.getFieldValue('departmentId') ?? null;

  const practiceId: string | null =
    form.getFieldValue('practiceId') ?? null;

  const submittedValues = {
    name: trimmedName,
    jobTitle: values.jobTitle ?? form.getFieldValue('jobTitle') ?? null,
    departmentId: values.departmentId ?? departmentId,
    practiceId: values.practiceId ?? practiceId,
    access: accessValue,
    manager: values.manager ?? form.getFieldValue('manager') ?? null,
  };

  const requestId = ++saveRequestIdRef.current;

  try {
    setSaving(true);

      if (!isNameLocked && submittedValues.name && submittedValues.name !== teamMember.name) {
        const nameResponse = await teamMembersApiService.updateMemberName(
          selectedMemberId,
          submittedValues.name,
          projectId
        );

        if (!nameResponse.done) {
          throw new Error(nameResponse.message || t('updateMemberNameErrorMessage'));
        }
      }

      // For any user editing their own details, protect role/admin fields
      // and only update basic details (job title, department, practice).
      // Project Manage members also cannot elevate team roles.
     if (isOwnAccount || (allowProjectMemberManage && !canEditRole)) {
  const currentJobTitle = teamMember?.job_title;

  const newJobTitle = submittedValues.jobTitle;
  const newDepartmentId = submittedValues.departmentId;
  const newPracticeId = submittedValues.practiceId;

  const basicInfoChanged =
    newJobTitle !== currentJobTitle ||
    newDepartmentId !== (teamMember?.department_id ?? null) ||
    newPracticeId !== (teamMember?.practice_id ?? null);
        if (basicInfoChanged) {
          const body: ITeamMemberCreateRequest = {
            job_title: newJobTitle,
            department_id: departmentId,
            practice_id: practiceId,
            emails: [teamMember.email],
            is_admin: Boolean(teamMember.is_admin || teamMember.role_name === ROLE_NAMES.ADMIN),
            role_name: teamMember.role_name || ROLE_NAMES.MEMBER,
          };
          const res = await teamMembersApiService.update(selectedMemberId, body, projectId);
          if (!res.done) {
            throw new Error(res.message || t('updateError'));
          }
        }
      } else {
       const body: ITeamMemberCreateRequest = {
  job_title: submittedValues.jobTitle,
  department_id: submittedValues.departmentId,
  practice_id: submittedValues.practiceId,
  emails: [teamMember.email],
  is_admin: accessValue === 'admin' || accessValue === 'owner',
  role_name:
    accessValue === 'owner'
      ? ROLE_NAMES.OWNER
      : accessValue === 'team-lead'
        ? ROLE_NAMES.TEAM_LEAD
        : accessValue === 'admin'
          ? ROLE_NAMES.ADMIN
          : ROLE_NAMES.MEMBER,
};

        const res = await teamMembersApiService.update(selectedMemberId, body, projectId);
        if (!res.done) {
          throw new Error(res.message || t('updateError'));
        }
      }

      const currentManagerId = teamMember?.reports_to_member_id;
      const newManagerId = submittedValues.manager;

      // Handle team lead assignment changes only when managing another member
      if (!isOwnAccount && currentManagerId !== newManagerId) {
        if (newManagerId) {
          await teamManagementApiService.assignManager(selectedMemberId, newManagerId);
          // Find the selected team lead's name so the table cell updates right away
          const assignedLead = teamLeads.find(lead => lead.id === newManagerId);
          onTeamLeadUpdate?.(selectedMemberId, newManagerId, assignedLead?.name ?? null);
        } else if (currentManagerId) {
          await teamManagementApiService.removeManagerAssignment(selectedMemberId);
          onTeamLeadUpdate?.(selectedMemberId, null, null);
        }
      }

      const selectedJobTitleId = submittedValues.jobTitle;
      const resolvedJobTitle =
        jobTitles.find(j => j.id === selectedJobTitleId)?.name ?? selectedJobTitleId ?? '';

      const resolvedName = submittedValues.name || teamMember.name || '';

      const newRoleName =
        accessValue === 'owner'
          ? 'Owner'
          : accessValue === 'team-lead'
            ? 'Team Lead'
            : accessValue === 'admin'
              ? 'Admin'
              : 'Member';

      const savedJobTitle = submittedValues.jobTitle;
      const savedDepartmentId = submittedValues.departmentId;
      const savedPracticeId = submittedValues.practiceId;
      const savedManager = submittedValues.manager;
      form.setFieldsValue({
        name: resolvedName,
        jobTitle: savedJobTitle,
        departmentId: savedDepartmentId,
        practiceId: savedPracticeId,
        ...(accessValue != null && { access: accessValue }),
        manager: savedManager,
      });

      onNameUpdate?.(selectedMemberId, resolvedName);
      if (!isOwnAccount) {
        onRoleUpdate?.(selectedMemberId, newRoleName);
      }
      onJobTitleUpdate?.(selectedMemberId, resolvedJobTitle);
      onSaved?.();
      setTeamMember(prev =>
        prev
          ? {
            ...prev,
            name: resolvedName,
            job_title: savedJobTitle ?? undefined,
            department_id: savedDepartmentId ?? undefined,
            practice_id: savedPracticeId ?? undefined,
            role_name: isOwnAccount ? prev.role_name : newRoleName,
            reports_to_member_id: isOwnAccount
              ? prev.reports_to_member_id
              : savedManager ?? undefined,
          }
          : prev
      );
      setSelectedJobTitle(null);
      dispatch(setUpdateMemberDrawerOpen(false));

      const authorizeResponse = await authApiService.verify();

      if (requestId === saveRequestIdRef.current && authorizeResponse.authenticated) {
        setSession(authorizeResponse.user);
        dispatch(setUser(authorizeResponse.user));
      }
    } catch (error) {
      logger.error('Error updating member:', error);
      message.error(t('updateError'));
    } finally {
      if (requestId === saveRequestIdRef.current) {
        setSaving(false);
      }
    }
  };

  const resendInvitation = async () => {
    if (!selectedMemberId) return;

    try {
      setResending(true);
      const res = await teamMembersApiService.resendInvitation(selectedMemberId);
      if (res.done) {
        setResentSuccess(true);
        message.success(t('invitationResent'));
      }
    } catch (error) {
      logger.error('Error resending invitation:', error);
    } finally {
      setResending(false);
    }
  };

  const afterOpenChange = async (visible: boolean) => {
    if (!visible) {
      // When drawer closes, clean up
      setTeamMember(null);
      setResentSuccess(false);
      form.resetFields();
      setJobTitles([]);
      setJobTitlesTotal(0);
    }
  };

  useEffect(() => {
    if (teamMember && isDrawerOpen) {
      const roleNameToUse = teamMember.role_name || initialRoleName;
      const roleName = (roleNameToUse || '').toLowerCase().trim();
      let accessLevel = 'member';

      if (roleName === 'owner') {
        accessLevel = 'owner';
      } else if (roleName === 'admin') {
        accessLevel = 'admin';
      } else if (roleName === 'team lead' || roleName === 'teamlead') {
        accessLevel = 'team-lead';
      }

      form.setFieldsValue({
        name: teamMember.name,
        jobTitle: teamMember.job_title,
        departmentId: teamMember.department_id || null,
        practiceId: teamMember.practice_id || null,
        access: accessLevel,
        manager: teamMember.reports_to_member_id || null,
      });
    }
  }, [teamMember, isDrawerOpen, initialRoleName, form]);

  // Load team member data when drawer opens or selectedMemberId changes
  useEffect(() => {
    isMountedRef.current = true;

    if (isDrawerOpen) {
      // Load job titles, departments, practices, and team leads in parallel immediately
      getJobTitles();
      getDepartments();
      getPractices();
      getTeamLeads();

      if (selectedMemberId) {
        getTeamMember();
      }
    }

    return () => {
      isMountedRef.current = false;
    };
  }, [selectedMemberId, isDrawerOpen, getTeamMember]);

  const canBeAssignedToManager = useMemo(() => {
    const roleName = teamMember?.role_name || '';
    return !['Owner', 'Admin', 'Team Lead'].includes(roleName);
  }, [teamMember?.role_name]);

  return (
    <Drawer
      title={
        <Flex gap={8} align="center">
          <Avatar src={teamMember?.avatar_url}>{displayName?.charAt(0).toUpperCase()}</Avatar>
          <Flex vertical gap={4}>
            <Typography.Text
              style={{
                fontSize: 16,
                fontWeight: 500,
                textTransform: 'capitalize',
              }}
            >
              {displayName}
            </Typography.Text>
            <Typography.Text
              type="secondary"
              style={{
                fontSize: 12.8,
                fontWeight: 400,
              }}
            >
              {teamMember?.email}
            </Typography.Text>
          </Flex>
        </Flex>
      }
      open={isDrawerOpen}
      onClose={() => {
        dispatch(setUpdateMemberDrawerOpen(false));
        setTeamMember(null);
        form.resetFields();
        setResentSuccess(false);
      }}
      afterOpenChange={afterOpenChange}
      width={400}
      loading={loading}
      destroyOnHidden
    >
      <Form form={form} onFinish={handleFormSubmit} layout="vertical" disabled={saving}>
        <Form.Item
          label={t('nameColumn', { defaultValue: 'Name' })}
          name="name"
          initialValue=""
          extra={
            isNameLocked
              ? t('memberNameLockedHint', {
                  defaultValue: 'Only this person can change their name, from their profile settings.',
                })
              : undefined
          }
          rules={[
            {
              required: true,
              whitespace: true,
              message: t('memberNameRequiredError', {
                defaultValue: 'Please enter a member name.',
              }),
            },
          ]}
        >
          <Input
            placeholder={t('memberNamePlaceholder', {
              defaultValue: 'Enter member name',
            })}
            disabled={saving || !canEditMemberDetails || isNameLocked}
          />
        </Form.Item>

        <Form.Item
          label={t('jobTitleLabel', { defaultValue: 'Job Title' })}
          name="jobTitle"
          initialValue={null}
        >
          <Select
            allowClear
            size="middle"
            placeholder={t('jobTitlePlaceholder', {
              defaultValue: 'Select or search job title (Optional)',
            })}
            showSearch
            disabled={saving || !canEditMemberDetails}
            filterOption={(input, option) =>
              String(option?.children || option?.label || '')
                .toLowerCase()
                .includes(input.toLowerCase())
            }
            onSearch={val => setJobTitleSearchText(val)}
            onChange={value => {
              form.setFieldsValue({ jobTitle: value || null });
            }}
            loading={jobTitlesLoading}
            popupRender={menu => (
              <div>
                {canCreateJobTitle && (
                  <div
                    style={{
                      padding: '4px 8px',
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Button
                      type="text"
                      icon={<PlusOutlined />}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        display: 'flex',
                        alignItems: 'center',
                        color: token.colorPrimary,
                        fontWeight: 500,
                        height: 32,
                      }}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => setIsCreateJobTitleOpen(true)}
                    >
                      {t('createJobTitleButtonText', { defaultValue: 'Create a Job Title' })}
                    </Button>
                  </div>
                )}
                {menu}
              </div>
            )}
          >
            {jobTitles.map(job => (
              <Select.Option key={job.id} value={job.name!} label={job.name}>
                {job.name}
              </Select.Option>
            ))}
          </Select>
        </Form.Item>

        <CreateJobTitleModal
          open={isCreateJobTitleOpen && canCreateJobTitle}
          initialName={jobTitleSearchText}
          onClose={() => setIsCreateJobTitleOpen(false)}
          onSuccess={newJobTitle => {
            if (!newJobTitle?.id) return;
            setJobTitles(prev => {
              if (
                prev.some(
                  j =>
                    j.id === newJobTitle.id ||
                    j.name?.trim().toLowerCase() === newJobTitle.name?.trim().toLowerCase()
                )
              ) {
                return prev;
              }
              return [newJobTitle, ...prev];
            });
            form.setFieldsValue({ jobTitle: newJobTitle.name });
            setJobTitleSearchText('');
          }}
        />

        <Form.Item
          label={t('departmentLabel', { defaultValue: 'Department' })}
          name="departmentId"
          initialValue={null}
        >
          <Select
            allowClear
            optionLabelProp="label"
            size="middle"
            placeholder={t('departmentPlaceholder', { defaultValue: 'Select department' })}
            showSearch
            disabled={saving || !canEditMemberDetails}
            filterOption={(input, option) =>
              (option?.label as string)?.toLowerCase().includes(input.toLowerCase())
            }
            options={departments.map(department => ({
              label: department.name,
              value: department.id,
            }))}
          />
        </Form.Item>

        <Form.Item
          label={t('practiceLabel', { defaultValue: 'Practice' })}
          name="practiceId"
          initialValue={null}
        >
          <Select
            allowClear
            optionLabelProp="label"
            size="middle"
            placeholder={t('practicePlaceholder', { defaultValue: 'Select practice' })}
            showSearch
            disabled={saving || !canEditMemberDetails}
            filterOption={(input, option) =>
              (option?.label as string)?.toLowerCase().includes(input.toLowerCase())
            }
            options={practices.map(practice => ({
              label: practice.name,
              value: practice.id,
            }))}
          />
        </Form.Item>

        {!isOwnerEditingOwnDetails && (
          <Form.Item
            label={
              <Flex align="center" gap={6}>
                <span>{t('memberAccessLabel', { defaultValue: 'Access Level' })}</span>
                <RolePermissionsPopover />
              </Flex>
            }
            name="access"
            rules={[{ required: true }]}
          >
            <Select
              disabled={saving || !canEditRole}
              options={translatedRoleOptions}
              optionRender={option => (
                <Flex vertical gap={2} style={{ whiteSpace: 'normal', lineHeight: 1.4 }}>
                  <Typography.Text>{String(option.data.label)}</Typography.Text>
                  {option.data.description && (
                    <Typography.Text
                      type="secondary"
                      style={{ fontSize: 12, whiteSpace: 'normal', lineHeight: 1.4 }}
                    >
                      {option.data.description}
                    </Typography.Text>
                  )}
                </Flex>
              )}
            />
          </Form.Item>
        )}

        {!isOwnerEditingOwnDetails && (
          <Form.Item
            label={
              <Flex align="center" gap={4}>
                <span>{t('managerLabel', { defaultValue: 'Manager' })}</span>
                <Tooltip title={t('managerTooltip', { defaultValue: 'Assign a Team Lead to manage this member. Only Members can be assigned to managers.' })}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('optionalFieldLabel', { defaultValue: '(Optional)' })}
                  </Typography.Text>
                </Tooltip>
              </Flex>
            }
            name="manager"
            style={canBeAssignedToManager ? {} : { display: 'none' }}
          >
            <Select
              allowClear
              placeholder={t('selectManagerPlaceholder', { defaultValue: 'Select a Team Lead as manager' })}
              loading={loadingTeamLeads}
              disabled={saving || !canEditManager}
              showSearch
              filterOption={(input, option) =>
                (option?.label as string)?.toLowerCase().includes(input.toLowerCase())
              }
              options={teamLeads.map(lead => ({
                value: lead.id,
                label: lead.name,
              }))}
              notFoundContent={
                loadingTeamLeads ? (
                  <Spin size="small" />
                ) : (
                  <Typography.Text type="secondary" style={{ padding: 8, display: 'block' }}>
                    {t('noTeamLeadsAvailable', { defaultValue: 'No team leads available' })}
                  </Typography.Text>
                )
              }
            />
          </Form.Item>
        )}

        <Form.Item>
          <Flex vertical gap={8}>
            <Button
              type="primary"
              style={{ width: '100%' }}
              htmlType="submit"
              loading={saving}
              disabled={saving || !canEditMemberDetails}
            >
              {t('updateButton', { defaultValue: 'Save Changes' })}
            </Button>
            <Button
              type="dashed"
              loading={resending}
              style={{ width: '100%' }}
              onClick={resendInvitation}
              disabled={!isResendAvailable}
            >
              {t('resendInvitationButton', { defaultValue: 'Resend Invitation Email' })}
            </Button>
            {canManageTimeOff && (
              <Button
                icon={<CalendarOutlined />}
                style={{ width: '100%' }}
                onClick={() => {
                  if (teamMember?.id) {
                    onManageTimeOff?.({
                      id: teamMember.id,
                      name: teamMember.name || '',
                      email: teamMember.email,
                    });
                  }
                }}
              >
                {t('manageTimeOff', { defaultValue: 'Manage Time Off' })}
              </Button>
            )}
            <Flex vertical style={{ marginBlockStart: 8 }}>
              <Typography.Text style={{ fontSize: 12, color: colors.lightGray }}>
                {t('addedText', { defaultValue: 'Added ' })}
                {''}
                <Tooltip title={formatDateTimeWithLocale(teamMember?.created_at || '')}>
                  {calculateTimeDifference(teamMember?.created_at || '', t('justNow', { defaultValue: 'Just now' }))}
                </Tooltip>
              </Typography.Text>
              <Typography.Text style={{ fontSize: 12, color: colors.lightGray }}>
                {t('updatedText', { defaultValue: 'Updated ' })}
                {''}
                <Tooltip title={formatDateTimeWithLocale(teamMember?.updated_at || '')}>
                  {calculateTimeDifference(teamMember?.updated_at || '', t('justNow', { defaultValue: 'Just now' }))}
                </Tooltip>
              </Typography.Text>
            </Flex>
          </Flex>
        </Form.Item>
      </Form>
    </Drawer>
  );
};

export default UpdateMemberDrawer;
