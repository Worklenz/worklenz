import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  PlusOutlined,
  UserOutlined,
  ProjectOutlined,
  CheckSquareOutlined,
  DollarOutlined,
  ClockCircleOutlined,
  UserAddOutlined,
  UsergroupAddOutlined,
  CalendarOutlined,
} from '@/shared/icons';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useTranslation } from 'react-i18next';
import { toggleInviteMemberDrawer } from '../../settings/member/memberSlice';
import { toggleAddClientDrawer } from '@/features/clients-portal/clients/clients-slice';
import { evt_projects_create_click } from '@/shared/worklenz-analytics-events';
import { LogTimeModal } from '@/components/time-entries/LogTimeModal';
import { AddExpenseModal } from '@/components/expenses/AddExpenseModal';
import { CreateProjectModal } from '@/components/projects/create-project-modal/create-project-modal';
import HomeAddTaskModal from '@/pages/home/task-list/HomeAddTaskModal';
import AddGuestModal from '@/components/common/add-guest/AddGuestModal';
import TimeOffCalendar from '@/components/schedule/task-timeline/TimeOffCalendar';
import { IMyTask } from '@/types/home/my-tasks.types';
import {
  setSelectedTaskId,
  setShowTaskDrawer,
  fetchTask,
} from '@/features/task-drawer/task-drawer.slice';
import { setProjectId } from '@/features/project/project.slice';
import useIsProjectManager from '@/hooks/useIsProjectManager';

interface QuickActionItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
}

interface QuickActionButtonProps {
  canInviteMembers?: boolean;
  isInviteRestricted?: boolean;
  isGuest?: boolean;
}

const QuickActionButton: React.FC<QuickActionButtonProps> = ({
  canInviteMembers = false,
  isInviteRestricted = false,
  isGuest = false,
}) => {
  const { t } = useTranslation('navbar');
  const dispatch = useAppDispatch();
  const authService = useAuthService();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();
  const isProjectManager = useIsProjectManager();

  const [open, setOpen] = useState(false);
  const [logTimeOpen, setLogTimeOpen] = useState(false);
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [guestModalOpen, setGuestModalOpen] = useState(false);
  const [timeOffOpen, setTimeOffOpen] = useState(false);
  const currentSession = authService.getCurrentSession();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const ALL_ITEMS = useMemo<QuickActionItem[]>(() => [
    { key: 'new-task',      label: t('quickActions.task', { defaultValue: 'New Task' }),        icon: <CheckSquareOutlined /> },
    { key: 'log-time',      label: t('quickActions.logTime', { defaultValue: 'Log Time' }),    icon: <ClockCircleOutlined /> },
    { key: 'mark-time-off', label: t('quickActions.markTimeOff', { defaultValue: 'Mark Time Off' }), icon: <CalendarOutlined /> },
    { key: 'new-project',   label: t('quickActions.project', { defaultValue: 'New Project' }),     icon: <ProjectOutlined /> },
    { key: 'new-client',    label: t('quickActions.client', { defaultValue: 'New Client' }),      icon: <UserOutlined /> },
    { key: 'add-expense',   label: t('quickActions.addExpense', { defaultValue: 'Add Expense' }), icon: <DollarOutlined /> },
    { key: 'add-guest',     label: t('quickActions.addGuest', { defaultValue: 'Add Guest' }), icon: <UsergroupAddOutlined /> },
  ], [t]);

  const MEMBER_ITEMS = useMemo<QuickActionItem[]>(() => [
    { key: 'new-task',      label: t('quickActions.task', { defaultValue: 'New Task' }),    icon: <CheckSquareOutlined /> },
    { key: 'log-time',      label: t('quickActions.logTime', { defaultValue: 'Log Time' }), icon: <ClockCircleOutlined /> },
    { key: 'mark-time-off', label: t('quickActions.requestTimeOff', { defaultValue: 'Request Time Off' }), icon: <CalendarOutlined /> },
  ], [t]);

  const PM_ITEMS = useMemo<QuickActionItem[]>(
    () => [
      ...MEMBER_ITEMS,
      {
        key: 'add-guest',
        label: t('quickActions.addGuest', { defaultValue: 'Add Guest' }),
        icon: <UsergroupAddOutlined />,
      },
    ],
    [MEMBER_ITEMS, t]
  );

  // Hide the New button for guest users after all hooks have run.
  if (isGuest) {
    return null;
  }

  const handleAction = (key: string) => {
    setOpen(false);
    switch (key) {
      case 'new-project':
        trackMixpanelEvent(evt_projects_create_click);
        setCreateProjectOpen(true);
        break;
      case 'new-task':
        setTaskModalOpen(true);
        break;
      case 'new-client':
        dispatch(toggleAddClientDrawer());
        break;
      case 'log-time':
        setLogTimeOpen(true);
        break;
      case 'mark-time-off':
        setTimeOffOpen(true);
        break;
      case 'add-expense':
        setExpenseOpen(true);
        break;
      case 'add-guest':
        setGuestModalOpen(true);
        break;
      case 'invite-member':
        if (isInviteRestricted) return;
        dispatch(toggleInviteMemberDrawer());
        break;
    }
  };

  // Mirrors TasksList.tsx's handleTaskCreated — after the modal creates a task, open the drawer for it
  const handleTaskCreated = (task: IMyTask) => {
    if (!task?.id) return;
    dispatch(setSelectedTaskId(task.id));
    dispatch(fetchTask({ taskId: task.id, projectId: task.project_id || '' }));
    dispatch(setProjectId(task.project_id || ''));
    dispatch(setShowTaskDrawer(true));
  };

  const items = isOwnerOrAdmin ? ALL_ITEMS : isProjectManager ? PM_ITEMS : MEMBER_ITEMS;
  const allItems = canInviteMembers
    ? [
        ...items,
        {
          key: 'invite-member',
          label: t('quickActions.inviteMember', { defaultValue: 'Invite Member' }),
          icon: <UserAddOutlined />,
          disabled: isInviteRestricted,
        },
      ]
    : items;

  return (
    <div ref={ref} style={{ position: 'relative', display: 'flex' }}>
      <button
        type="button"
        className="wl-new-button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <PlusOutlined style={{ fontSize: 15 }} />
        {t('quickActions.new', { defaultValue: 'New' })}
      </button>

      {open && (
        <div
          className="wl-menu-panel"
          style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, minWidth: 196, zIndex: 9999 }}
        >
          {allItems.map(item => (
            <React.Fragment key={item.key}>
              {item.key === 'invite-member' && <div className="wl-menu-divider" />}
              <button
                type="button"
                className="wl-menu-item"
                disabled={item.disabled}
                onClick={() => handleAction(item.key)}
              >
                {item.icon}
                {t(item.label)}
              </button>
            </React.Fragment>
          ))}
        </div>
      )}

      <LogTimeModal
        open={logTimeOpen}
        onClose={() => setLogTimeOpen(false)}
        onSuccess={() => {}}
      />

      <AddExpenseModal
        open={expenseOpen}
        onClose={() => setExpenseOpen(false)}
        onSuccess={() => {}}
      />

      <CreateProjectModal
        open={createProjectOpen}
        onClose={() => setCreateProjectOpen(false)}
      />

      <HomeAddTaskModal
        open={taskModalOpen}
        defaultDate={null}
        onClose={() => setTaskModalOpen(false)}
        onTaskCreated={handleTaskCreated}
      />

      <AddGuestModal
        open={guestModalOpen}
        onClose={() => setGuestModalOpen(false)}
        source="quick_actions"
      />

      <TimeOffCalendar
        members={[
          {
            id: currentSession?.team_member_id || '',
            name: currentSession?.name || '',
            email: currentSession?.email,
          },
        ].filter(m => !!m.id)}
        visible={timeOffOpen}
        onClose={() => setTimeOffOpen(false)}
        preselectedMemberId={currentSession?.team_member_id || null}
        source="quick_actions"
      />
    </div>
  );
};

export default QuickActionButton;
