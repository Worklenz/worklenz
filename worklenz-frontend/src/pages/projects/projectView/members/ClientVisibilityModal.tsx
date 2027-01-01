import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { Alert, Input, Modal, Tabs, Typography, message } from '@/shared/antd-imports';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import {
  useGetProjectFilesQuery,
  useGetProjectMilestonesQuery,
  useGetProjectTasksQuery,
  useUpdateMilestoneMutation,
  useUpdatePortalFileMutation,
  useUpdatePortalTaskMutation,
} from '@/api/client-portal/portal-projects-api';
import {
  PortalPagedTable,
  VisibilitySwitch,
  VisibilityTag,
  formatPortalDate,
  useDebouncedValue,
  usePortalPaging,
  useVisibilityToast,
  type PortalPaging,
  type SharedItemKind,
} from '@/components/client-portal/v2';
import type { Milestone, PortalFile, PortalTask, PortalVisibility, ProjectSections } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';

const PORTAL_NS = 'client-portal-v2-projects';
// A project manager gets no live portal updates, so what others changed is read again on opening.
const ALWAYS_FRESH = { refetchOnMountOrArgChange: true };

interface ListProps {
  projectId: string;
  /** Called after something was made visible to the client. */
  onShared: () => void;
}

/** Saves one switch and says what happened. */
const useSwitchVisibility = (kind: SharedItemKind, onShared: () => void) => {
  const { t } = useTranslation(PORTAL_NS);
  const showVisibilityToast = useVisibilityToast();
  return async (name: string, visibility: PortalVisibility, save: () => Promise<unknown>) => {
    try {
      await save();
      showVisibilityToast(kind, name, visibility);
      if (visibility === 'client') onShared();
    } catch (error) {
      message.error(
        getPortalErrorMessage(
          error,
          t('tasks.visibilityFailed', { defaultValue: 'The visibility could not be changed.' })
        )
      );
    }
  };
};

/** One page of a list the server sends whole. */
const pageOf = <T,>(rows: T[], { page, limit }: PortalPaging): T[] => {
  const lastPage = Math.max(1, Math.ceil(rows.length / limit));
  const start = (Math.min(page, lastPage) - 1) * limit;
  return rows.slice(start, start + limit);
};

const TaskList = ({ projectId, onShared }: ListProps) => {
  const { t, i18n } = useTranslation(PORTAL_NS);
  const paging = usePortalPaging();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search).trim();
  const switchVisibility = useSwitchVisibility('task', onShared);
  const [updateTask, { isLoading: isUpdating }] = useUpdatePortalTaskMutation();
  const query = useGetProjectTasksQuery(
    {
      projectId,
      params: { page: paging.page, limit: paging.limit, search: debouncedSearch || undefined },
    },
    ALWAYS_FRESH
  );

  const { reset } = paging;
  useEffect(() => reset(), [debouncedSearch, reset]);

  const columns: ColumnsType<PortalTask> = [
    {
      key: 'task',
      title: t('tasks.columns.task', { defaultValue: 'Task' }),
      render: (_value, task) => (
        <>
          <div>{decodeHtmlEntities(task.title)}</div>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {task.key}
          </Typography.Text>
        </>
      ),
    },
    {
      key: 'due',
      title: t('tasks.columns.due', { defaultValue: 'Due' }),
      render: (_value, task) => formatPortalDate(task.due_date, i18n.language) ?? '—',
    },
    {
      key: 'visible',
      title: t('tasks.columns.visible', { defaultValue: 'Client visible' }),
      render: (_value, task) => {
        const name = decodeHtmlEntities(task.title);
        return (
          <VisibilitySwitch
            visibility={task.visibility}
            itemLabel={name}
            disabled={isUpdating}
            onChange={visibility =>
              void switchVisibility(name, visibility, () =>
                updateTask({ projectId, taskId: task.id, body: { visibility } }).unwrap()
              )
            }
          />
        );
      },
    },
  ];

  const searchLabel = t('tasks.search', { defaultValue: 'Search tasks…' });
  return (
    <>
      <Input
        allowClear
        style={{ maxWidth: 260, marginBottom: 12 }}
        prefix={<SearchOutlined />}
        value={search}
        onChange={event => setSearch(event.target.value)}
        placeholder={searchLabel}
        aria-label={searchLabel}
      />
      <PortalPagedTable<PortalTask>
        ariaLabel={t('tasks.tableLabel', { defaultValue: 'Tasks' })}
        columns={columns}
        rows={query.data?.body?.items ?? []}
        rowKey={task => task.id}
        total={query.data?.body?.total ?? 0}
        paging={paging}
        loading={query.isLoading}
        isError={query.isError}
        onRetry={() => query.refetch()}
        emptyText={t('tasks.empty', { defaultValue: 'No tasks in this view.' })}
      />
    </>
  );
};

const MilestoneList = ({ projectId, onShared }: ListProps) => {
  const { t, i18n } = useTranslation(PORTAL_NS);
  const { t: tMembers } = useTranslation('project-view-members');
  const paging = usePortalPaging();
  const switchVisibility = useSwitchVisibility('milestone', onShared);
  const [updateMilestone, { isLoading: isUpdating }] = useUpdateMilestoneMutation();
  const query = useGetProjectMilestonesQuery(projectId, ALWAYS_FRESH);
  const milestones = query.data?.body ?? [];

  const columns: ColumnsType<Milestone> = [
    {
      key: 'milestone',
      title: t('milestones.columns.milestone', { defaultValue: 'Milestone' }),
      render: (_value, milestone) => milestone.name,
    },
    {
      key: 'target',
      title: t('milestones.columns.target', { defaultValue: 'Target' }),
      render: (_value, milestone) => formatPortalDate(milestone.target_date, i18n.language) ?? '—',
    },
    {
      key: 'visible',
      title: t('milestones.columns.visible', { defaultValue: 'Client visible' }),
      render: (_value, milestone) =>
        milestone.read_only ? (
          <VisibilityTag visibility="client" />
        ) : (
          <VisibilitySwitch
            visibility={milestone.visibility}
            itemLabel={milestone.name}
            disabled={isUpdating}
            onChange={visibility =>
              void switchVisibility(milestone.name, visibility, () =>
                updateMilestone({
                  projectId,
                  milestoneId: milestone.id,
                  body: { visibility },
                }).unwrap()
              )
            }
          />
        ),
    },
  ];

  return (
    <>
      {milestones.some(milestone => milestone.read_only) && (
        <Typography.Paragraph type="secondary">
          {tMembers('clientPortal.visibility.phasesHint', {
            defaultValue:
              'These are the phases of the project. The client sees all of them while the project is visible.',
          })}
        </Typography.Paragraph>
      )}
      <PortalPagedTable<Milestone>
        ariaLabel={t('workspace.tabs.milestones', { defaultValue: 'Milestones' })}
        columns={columns}
        rows={pageOf(milestones, paging)}
        rowKey={milestone => milestone.id}
        total={milestones.length}
        paging={paging}
        loading={query.isLoading}
        isError={query.isError}
        onRetry={() => query.refetch()}
        emptyText={tMembers('clientPortal.visibility.noMilestones', {
          defaultValue: 'This project has no milestones for the client yet.',
        })}
      />
    </>
  );
};

const FileList = ({ projectId, onShared }: ListProps) => {
  const { t, i18n } = useTranslation(PORTAL_NS);
  const paging = usePortalPaging();
  const switchVisibility = useSwitchVisibility('file', onShared);
  const [updateFile, { isLoading: isUpdating }] = useUpdatePortalFileMutation();
  const query = useGetProjectFilesQuery({ projectId }, ALWAYS_FRESH);
  const files = query.data?.body ?? [];

  const columns: ColumnsType<PortalFile> = [
    {
      key: 'file',
      title: t('files.columns.file', { defaultValue: 'File' }),
      render: (_value, file) => (
        <>
          <div>{file.name}</div>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {file.size_label}
          </Typography.Text>
        </>
      ),
    },
    {
      key: 'uploaded',
      title: t('files.columns.uploaded', { defaultValue: 'Uploaded' }),
      render: (_value, file) => (
        <>
          <div>{file.uploaded_by}</div>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {formatPortalDate(file.uploaded_at, i18n.language)}
          </Typography.Text>
        </>
      ),
    },
    {
      key: 'visible',
      title: t('files.columns.visible', { defaultValue: 'Client visible' }),
      render: (_value, file) => (
        <VisibilitySwitch
          visibility={file.visibility}
          itemLabel={file.name}
          disabled={isUpdating}
          onChange={visibility =>
            void switchVisibility(file.name, visibility, () =>
              updateFile({ projectId, fileId: file.id, body: { visibility } }).unwrap()
            )
          }
        />
      ),
    },
  ];

  return (
    <PortalPagedTable<PortalFile>
      ariaLabel={t('files.tableLabel', { defaultValue: 'Files' })}
      columns={columns}
      rows={pageOf(files, paging)}
      rowKey={file => file.id}
      total={files.length}
      paging={paging}
      loading={query.isLoading}
      isError={query.isError}
      onRetry={() => query.refetch()}
      emptyText={t('files.empty', { defaultValue: 'No files in this view.' })}
    />
  );
};

interface ClientVisibilityModalProps extends ListProps {
  /** The project itself is visible to the client. */
  isProjectVisible: boolean;
  /** The parts of the project this client gets. */
  sections?: ProjectSections;
  open: boolean;
  onClose: () => void;
}

/** Which tasks, milestones and files of a project its client sees. It has switches only; wording, dates and uploads stay in the Client Portal area. */
export const ClientVisibilityModal = ({
  projectId,
  onShared,
  isProjectVisible,
  sections,
  open,
  onClose,
}: ClientVisibilityModalProps) => {
  const { t } = useTranslation(PORTAL_NS);
  const { t: tMembers } = useTranslation('project-view-members');
  const list = { projectId, onShared };
  const offNotice = (section: keyof ProjectSections) =>
    sections?.[section] === false && (
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        message={tMembers('clientPortal.visibility.sectionOff', {
          defaultValue:
            'This part is turned off for this client. What you choose here applies once an Owner or Admin turns it on.',
        })}
      />
    );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      width="min(820px, 96vw)"
      title={tMembers('clientPortal.visibility.title', { defaultValue: 'What the client sees' })}
    >
      {!isProjectVisible && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={tMembers('clientPortal.visibility.hiddenNotice', {
            defaultValue:
              'This project is hidden from the client. What you choose here applies once you set it to View.',
          })}
        />
      )}
      <Tabs
        destroyOnHidden
        items={[
          {
            key: 'tasks',
            label: t('workspace.tabs.tasks', { defaultValue: 'Tasks' }),
            children: <>{offNotice('tasks')}<TaskList {...list} /></>,
          },
          {
            key: 'milestones',
            label: t('workspace.tabs.milestones', { defaultValue: 'Milestones' }),
            children: <>{offNotice('progress')}<MilestoneList {...list} /></>,
          },
          {
            key: 'files',
            label: t('workspace.tabs.files', { defaultValue: 'Files' }),
            children: <>{offNotice('files')}<FileList {...list} /></>,
          },
        ]}
      />
    </Modal>
  );
};
