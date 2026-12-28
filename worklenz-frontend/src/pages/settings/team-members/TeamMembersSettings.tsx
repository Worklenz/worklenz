import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Flex, Table } from '@/shared/antd-imports';
import UpdateMemberDrawer from '@/components/settings/update-member-drawer';
import TimeOffCalendar from '@/components/schedule/task-timeline/TimeOffCalendar';
import { SeatLimitModal } from '@/components/common/seat-limit-modal/SeatLimitModal';
import { fetchBillingInfo } from '@/features/admin-center/admin-center.slice';
import { setUpdateMemberDrawerOpen } from '@features/settings/member/memberSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from '@/shared/constants';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { getSessionRoleName } from '@/utils/role-permissions.utils';
import BulkActions from './components/BulkActions';
import TeamMembersHeader from './components/TeamMembersHeader';
import TeamMembersToolbar from './components/TeamMembersToolbar';
import { useTeamMembersColumns } from './hooks/useTeamMembersColumns';
import { useMemberActions } from './hooks/useMemberActions';
import { useTeamMembersList } from './hooks/useTeamMembersList';
import { isLeadershipRole, isPrivilegedViewer, IViewer } from './utils/team-member-permissions';
import './TeamMembersSettings.css';

const TeamMembersSettings = () => {
  const { t } = useTranslation('settings/team-members');
  const dispatch = useAppDispatch();
  const session = useAuthService().getCurrentSession();
  const refreshSignal = useAppSelector(state => state.memberReducer.refreshTeamMembers);

  useDocumentTitle(t('title', { defaultValue: 'Team Members' }));

  const list = useTeamMembersList(refreshSignal);
  const actions = useMemberActions({
    reload: list.reload,
    onTeamLeadRemoved: list.updateTeamLead,
  });

  const [selectedMembers, setSelectedMembers] = useState<ITeamMemberViewModel[]>([]);
  const [editingMember, setEditingMember] = useState<ITeamMemberViewModel | null>(null);
  const [timeOffMember, setTimeOffMember] = useState<{
    id: string;
    name: string;
    email?: string;
  } | null>(null);

  useEffect(() => {
    dispatch(fetchBillingInfo());
  }, [dispatch, refreshSignal]);

  const viewer: IViewer = {
    roleName: getSessionRoleName(session),
    isOwner: session?.owner,
    teamMemberId: session?.team_member_id,
  };

  const openMember = (member: ITeamMemberViewModel) => {
    setEditingMember(member);
    dispatch(setUpdateMemberDrawerOpen(true));
  };

  const columns = useTeamMembersColumns({
    viewer,
    pagination: list.pagination,
    onOpenMember: openMember,
    onManageTimeOff: member => {
      if (member.id) {
        setTimeOffMember({ id: member.id, name: member.name || '', email: member.email });
      }
    },
    onToggleStatus: actions.toggleStatus,
    onDelete: actions.deleteMember,
    onRemoveTeamLead: actions.removeTeamLead,
  });

  // Bulk actions must not apply to members the new filters hide. Watching the
  // filters also covers URL changes such as browser Back and Forward.
  useEffect(() => {
    setSelectedMembers([]);
  }, [list.filters]);

  useEffect(() => {
    if (list.hasError) setSelectedMembers([]);
  }, [list.hasError]);

  const changeSearch = (value: string) => {
    setSelectedMembers([]);
    list.search(value);
  };

  // A saved change can move a selected member out of the filtered list.
  const reloadAndClearSelection = () => {
    setSelectedMembers([]);
    void list.reload();
  };

  const isLoading = list.isLoading || actions.isBusy;

  return (
    <Flex vertical gap={16}>
      <Card
        style={{ width: '100%' }}
        title={
          <TeamMembersHeader total={list.total} isLoading={isLoading} onRefresh={list.reload}>
            <TeamMembersToolbar
              searchQuery={list.searchQuery}
              onSearch={changeSearch}
              filters={list.filters}
              onApplyFilters={list.setFilters}
            />
          </TeamMembersHeader>
        }
      >
        {list.hasError ? (
          <Alert
            type="error"
            showIcon
            message={t('loadMembersError', {
              defaultValue: 'Failed to load team members. Please try again.',
            })}
            action={
              <Button size="small" onClick={() => void list.reload()}>
                {t('teamHierarchyRetry', { defaultValue: 'Retry' })}
              </Button>
            }
          />
        ) : (
          <Table<ITeamMemberViewModel>
            columns={columns}
            size="small"
            dataSource={list.members}
            rowKey={member => member.id || ''}
            rowClassName={() => 'team-member-row'}
            onChange={list.handleTableChange}
            loading={isLoading}
            rowSelection={{
              type: 'checkbox',
              selectedRowKeys: selectedMembers.flatMap(member => (member.id ? [member.id] : [])),
              onChange: (_, rows) => setSelectedMembers(rows),
              getCheckboxProps: member => ({
                disabled: isLeadershipRole(member.role_name),
                name: member.name,
              }),
            }}
            pagination={{
              current: list.pagination.current,
              pageSize: list.pagination.pageSize,
              showSizeChanger: true,
              defaultPageSize: DEFAULT_PAGE_SIZE,
              pageSizeOptions: PAGE_SIZE_OPTIONS,
              size: 'small',
              total: list.total,
              showTotal: (total, range) =>
                t('paginationTotal', {
                  defaultValue: '{{start}}-{{end}} of {{total}} items',
                  start: range[0],
                  end: range[1],
                  total,
                }),
            }}
            scroll={{ x: 1100 }}
          />
        )}
      </Card>

      <BulkActions
        selectedMembers={isPrivilegedViewer(viewer) ? selectedMembers : []}
        onComplete={reloadAndClearSelection}
      />

      {createPortal(
        <UpdateMemberDrawer
          selectedMemberId={editingMember?.id || null}
          selectedMemberName={editingMember?.name || null}
          initialRoleName={editingMember?.role_name}
          onNameUpdate={(memberId, name) => {
            list.updateName(memberId, name);
            setEditingMember(current =>
              current?.id === memberId ? { ...current, name } : current
            );
          }}
          onRoleUpdate={list.updateRole}
          onJobTitleUpdate={list.updateJobTitle}
          onTeamLeadUpdate={list.updateTeamLead}
          onSaved={reloadAndClearSelection}
          onManageTimeOff={setTimeOffMember}
        />,
        document.body
      )}

      <TimeOffCalendar
        members={timeOffMember ? [timeOffMember] : []}
        visible={Boolean(timeOffMember)}
        onClose={() => setTimeOffMember(null)}
        preselectedMemberId={timeOffMember?.id || null}
        showEntriesTable={true}
        source="team_members"
      />

      {actions.seatLimitData && (
        <SeatLimitModal
          open
          onClose={actions.closeSeatLimit}
          currentMembers={actions.seatLimitData.current_members}
          planLimit={actions.seatLimitData.plan_seat_limit}
          businessLimit={actions.seatLimitData.business_plan_limit}
          isAppSumoUser={actions.seatLimitData.is_appsumo_user}
          onUpgrade={actions.upgradeFromSeatLimit}
          onDeactivate={actions.deactivateFromSeatLimit}
        />
      )}
    </Flex>
  );
};

export default TeamMembersSettings;
