import {
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleFilled,
  MoreOutlined,
  SearchOutlined,
  UserSwitchOutlined,
} from '@/shared/antd-imports';
import {
  Avatar,
  Badge,
  Button,
  Card,
  Dropdown,
  Flex,
  Input,
  MenuProps,
  Popconfirm,
  Table,
  TableProps,
  Tooltip,
  Typography,
} from '@/shared/antd-imports';
import { useEffect, useState, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_guest_members_page_visit,
  evt_guest_member_remove,
} from '@/shared/worklenz-analytics-events';
import { ITeamMembersViewModel } from '@/types/teamMembers/teamMembersViewModel.types';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from '@/shared/constants';
import { projectMembersApiService } from '@/api/project-members/project-members.api.service';
import { colors } from '@/styles/colors';
import { ROLE_NAMES } from '@/types/roles/role.types';
import PinRouteToNavbarButton from '@components/PinRouteToNavbarButton';
import { message } from '@/shared/antd-imports';
import { fetchBillingInfo } from '@/features/admin-center/admin-center.slice';
import './guest-members-settings.css';
import RefreshButton from '@/components/common/refresh-button/RefreshButton';

interface IGuestMemberViewModel extends ITeamMemberViewModel {
  project_name?: string;
  project_names?: string;
  project_id?: string;
  is_online?: boolean;
}

const GuestMembersSettings = () => {
  const { t } = useTranslation('settings/guest-members');
  const dispatch = useAppDispatch();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const auth = useAuthService();
  const currentSession = auth.getCurrentSession();

  useDocumentTitle(t('title', { defaultValue: 'Guest Members' }));

  const getLocalizedAccessLevel = useCallback(
    (accessLevelKey?: string) => {
      if (!accessLevelKey) return null;
      const normalizedKey = accessLevelKey.trim().toUpperCase();
      return t(`accessLevels.${normalizedKey}`, { defaultValue: accessLevelKey });
    },
    [t]
  );

  const [model, setModel] = useState<ITeamMembersViewModel>({ total: 0, data: [] });
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState(false);
  const [pagination, setPagination] = useState({
    current: 1,
    pageSize: DEFAULT_PAGE_SIZE,
    field: 'name',
    order: 'asc',
  });

  const getGuestMembers = useCallback(async () => {
    try {
      setIsLoading(true);
      // This will fetch all guest members across projects
      // Backend endpoint: GET /api/v1/project-members/guests
      const res = await projectMembersApiService.getGuestMembers(
        pagination.current,
        pagination.pageSize,
        pagination.field,
        pagination.order,
        searchQuery
      );
      if (res.done) {
        setModel(res.body);
      } else {
        // Handle error response from API
        message.error(res.message || t('fetchFailed', { defaultValue: 'Failed to fetch guest members' }));
        setModel({ total: 0, data: [] });
      }
    } catch (error: unknown) {
      console.error('Error fetching guest members:', error);
      const errorMessage = error instanceof Error ? error.message : undefined;
      message.error(errorMessage || t('fetchFailed', { defaultValue: 'Failed to fetch guest members' }));
      setModel({ total: 0, data: [] });
    } finally {
      setIsLoading(false);
    }
  }, [pagination, searchQuery, t]);

  useEffect(() => {
    trackMixpanelEvent(evt_guest_members_page_visit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    dispatch(fetchBillingInfo());
  }, [dispatch]);

  const handleStatusChange = async (record: IGuestMemberViewModel) => {
    try {
      setIsLoading(true);
      
      // Toggle guest member status (deactivate/activate)
      const res = await projectMembersApiService.toggleGuestStatus(
        record.id || '',
        record.active as boolean,
        record.email || ''
      );

      // Success and failure toasts are emitted globally by the api-client
      // interceptor from the ServerResponse message; don't toast again here
      // (see issue 2176 — duplicate messages).
      if (res.done) {
        await getGuestMembers();
        dispatch(fetchBillingInfo());
      }
    } catch (error) {
      // Network/unexpected errors are surfaced by the api-client error interceptor.
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteMember = async (record: IGuestMemberViewModel) => {
    if (!record.id) return;
    try {
      setIsLoading(true);

      // Delete guest member. Toasts are handled globally by the api-client
      // interceptor (see issue 2176 — avoid duplicate messages).
      const res = await projectMembersApiService.deleteGuestMember(record.id);
      if (res.done) {
        trackMixpanelEvent(evt_guest_member_remove, { guest_member_id: record.id });
        await getGuestMembers();
        dispatch(fetchBillingInfo());
      }
    } catch (error) {
      // Network/unexpected errors are surfaced by the api-client error interceptor.
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefresh = useCallback(() => {
    setIsLoading(true);
    getGuestMembers().finally(() => setIsLoading(false));
  }, [getGuestMembers]);

  const handleTableChange = useCallback(
    (newPagination: any, filters: any, sorter: any) => {
      let field = 'name';
      if (sorter.field) {
        field = Array.isArray(sorter.field) ? sorter.field[0] : sorter.field;
      }

      const order = sorter.order ? (sorter.order === 'ascend' ? 'asc' : 'desc') : pagination.order;

      setPagination(prev => ({
        ...prev,
        current: newPagination.current,
        pageSize: newPagination.pageSize,
        field: field,
        order: order,
      }));
    },
    [pagination]
  );

  useEffect(() => {
    getGuestMembers();
  }, [getGuestMembers]);

  const effectiveRole = currentSession?.role_name || ROLE_NAMES.MEMBER;
  const isPrivilegedUser =
    effectiveRole === ROLE_NAMES.OWNER || effectiveRole === ROLE_NAMES.ADMIN;

  const getActionMenuItems = useCallback(
    (record: IGuestMemberViewModel): MenuProps['items'] => {
      const menuItems = [
        {
          key: 'status',
          label: record.active
            ? t('deactivateTooltip', { defaultValue: 'Deactivate' })
            : t('activateTooltip', { defaultValue: 'Activate' }),
          icon: <UserSwitchOutlined />,
          disabled: !isPrivilegedUser,
        },
        {
          key: 'delete',
          label: t('deleteTooltip', { defaultValue: 'Delete' }),
          icon: <DeleteOutlined />,
          disabled: !isPrivilegedUser,
          danger: true,
        },
      ];

      return menuItems;
    },
    [t, isPrivilegedUser]
  );

  const columns: TableProps['columns'] = useMemo(
    () => [
      {
        key: 'name',
        dataIndex: 'name',
        title: t('nameColumn', { defaultValue: 'Name' }),
        defaultSortOrder: 'ascend',
        sorter: true,
        render: (_, record: IGuestMemberViewModel) => (
          <Flex
            align="center"
            gap={8}
            style={{
              display: 'flex',
              width: '100%',
            }}
          >
            <Avatar
              size={28}
              src={record.avatar_url}
              style={{ backgroundColor: record.color_code }}
            >
              {record.name?.charAt(0)}
            </Avatar>

            <Flex vertical gap={2} style={{ minWidth: 0, flex: 1 }}>
              <span
                style={{
                  cursor: 'pointer',
                  textTransform: 'capitalize',
                  width: 'fit-content',
                }}
              >
                {record.name}
              </span>

              {!record.active && (
                <Typography.Text style={{ color: colors.vibrantOrange, fontWeight: 500 }}>
                  {t('deactivatedText', { defaultValue: 'Deactivated' })}
                </Typography.Text>
              )}
            </Flex>

            {record.is_online && <Badge color={colors.limeGreen} />}
          </Flex>
        ),
      },
      {
        key: 'email',
        dataIndex: 'email',
        title: t('emailColumn', { defaultValue: 'Email' }),
        sorter: true,
        render: (_, record: IGuestMemberViewModel) => (
          <div>
            <Typography.Text>{record.email}</Typography.Text>
          </div>
        ),
      },
      {
        key: 'projects_count',
        dataIndex: 'projects_count',
        title: t('projectsColumn', { defaultValue: 'Projects' }),
        sorter: true,
        render: (_, record: IGuestMemberViewModel) => {
          const projectCount = Number(record.projects_count ?? 0);
          const projectNames = record.project_names || record.project_name || '';

          return (
            <Tooltip title={projectNames || t('noneText', { defaultValue: 'None' })}>
              <Typography.Text>{projectCount > 0 ? projectCount : t('noneText', { defaultValue: 'None' })}</Typography.Text>
            </Tooltip>
          );
        },
      },
      {
        key: 'team_access',
        dataIndex: 'team_access',
        title: t('teamAccessColumn', { defaultValue: 'Team Access' }),
        sorter: true,
        render: (_, record: IGuestMemberViewModel) => {
          const accessLevelKey = record.team_access || '';
          const localizedAccess = getLocalizedAccessLevel(accessLevelKey);

          return (
            <Typography.Text type="secondary">
              {localizedAccess
                ? t('teamAccessValue', { access: localizedAccess, defaultValue: '{{access}} Access' })
                : t('teamAccessEmpty', { defaultValue: 'Guest Access' })}
            </Typography.Text>
          );
        },
      },
      {
        key: 'actionBtns',
        width: 60,
        render: (record: IGuestMemberViewModel) => {
          if (!isPrivilegedUser) return null;

          const menuItems = getActionMenuItems(record);

          const customMenuItems =
            menuItems?.map(item => {
              if (item?.key === 'status') {
                return {
                  ...item,
                  label: (
                    <Popconfirm
                      title={t('confirmToggleTitle', { defaultValue: 'Confirm Status Change' })}
                      icon={<ExclamationCircleFilled style={{ color: colors.vibrantOrange }} />}
                      okText={t('okText', { defaultValue: 'OK' })}
                      cancelText={t('cancelText', { defaultValue: 'Cancel' })}
                      onConfirm={() => handleStatusChange(record)}
                      disabled={!isPrivilegedUser}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                        {record.active
                          ? t('deactivateTooltip', { defaultValue: 'Deactivate' })
                          : t('activateTooltip', { defaultValue: 'Activate' })}
                      </div>
                    </Popconfirm>
                  ),
                  onClick: undefined,
                };
              }

              if (item?.key === 'delete') {
                return {
                  ...item,
                  label: (
                    <Popconfirm
                      title={t('confirmDeleteTitle', { defaultValue: 'Confirm Deletion' })}
                      description={t('confirmDeleteDescription', {
                        defaultValue: 'This action cannot be undone.',
                      })}
                      icon={<ExclamationCircleFilled />}
                      okText={t('okText', { defaultValue: 'OK' })}
                      cancelText={t('cancelText', { defaultValue: 'Cancel' })}
                      onConfirm={() => handleDeleteMember(record)}
                      disabled={!isPrivilegedUser}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                        {t('deleteTooltip', { defaultValue: 'Delete' })}
                      </div>
                    </Popconfirm>
                  ),
                  onClick: undefined,
                };
              }

              return item;
            }) || [];

          return (
            <Dropdown menu={{ items: customMenuItems }} trigger={['click']} placement="bottomRight">
              <Button size="small" icon={<MoreOutlined />} onClick={e => e.stopPropagation()} />
            </Dropdown>
          );
        },
      },
    ],
    [t, isPrivilegedUser, getActionMenuItems, handleStatusChange, handleDeleteMember]
  );

  return (
    <Flex vertical gap={16}>
      <PinRouteToNavbarButton
        name="guest-members"
        path="/worklenz/settings/guest-members"
        adminOnly={true}
      />

      <Card
        style={{ width: '100%' }}
        title={
          <Flex justify="space-between" align="center">
            <Typography.Title level={4} style={{ margin: 0 }}>
              {model.total} {model.total !== 1 ? t('guestCountPlural', { defaultValue: 'Guest Members' }) : t('guestCount', { defaultValue: 'Guest Member' })}
            </Typography.Title>
            <Flex
              gap={8}
              align="center"
              justify="flex-end"
              style={{ width: '100%', maxWidth: 500 }}
            >
              <RefreshButton
                label={t('refreshTooltip', { defaultValue: 'Refresh' })}
                isRefreshing={isLoading}
                onClick={handleRefresh}
              />
              <Input
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setPagination(prev => ({ ...prev, current: 1 }));
                }}
                placeholder={t('searchPlaceholder', {
                  defaultValue: 'Search by name or email...',
                })}
                style={{ maxWidth: 250 }}
                suffix={<SearchOutlined />}
              />
            </Flex>
          </Flex>
        }
      >
        <Table
          rowKey="id"
          dataSource={model.data || []}
          columns={columns}
          loading={isLoading}
          pagination={{
            current: pagination.current,
            pageSize: pagination.pageSize,
            total: model.total,
            showSizeChanger: true,
            showTotal: total => t('totalText', { count: total, defaultValue: 'Total {{count}} items' }),
            pageSizeOptions: PAGE_SIZE_OPTIONS,
          }}
          onChange={handleTableChange}
          scroll={{ x: 900 }}
        />
      </Card>
    </Flex>
  );
};

export default GuestMembersSettings;
