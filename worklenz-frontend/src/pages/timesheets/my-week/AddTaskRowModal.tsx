import { useEffect, useState } from 'react';
import { Form, Modal, Select, Spin } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { projectsApiService } from '@/api/projects/projects.api.service';
import { taskTimeLogsApiService, type ITaskInProject } from '@/api/tasks/task-time-logs.api.service';
import { decodeHtmlEntities } from '@/utils/html-entities';
import type { LocalRow } from '@/features/timesheets/local-rows';

interface ProjectOption {
  id: string;
  name: string;
  color: string | null;
}

interface AddTaskRowModalProps {
  open: boolean;
  onCancel: () => void;
  onAdd: (row: LocalRow) => void;
}

/** Project > task picker for "+ Add task row". It only picks; the row starts empty. */
export const AddTaskRowModal = ({ open, onCancel, onAdd }: AddTaskRowModalProps) => {
  const { t } = useTranslation('timesheets');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [project, setProject] = useState<ProjectOption | null>(null);
  const [tasks, setTasks] = useState<ITaskInProject[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // Each opening starts clean. Adjusted while rendering, not in an effect.
  const [wasOpen, setWasOpen] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setProject(null);
      setTaskId(null);
      setTasks([]);
      setSearch('');
      setProjectsFailed(false);
      setProjectsLoading(true);
    }
  }

  useEffect(() => {
    if (!open) return;
    projectsApiService
      .getMyProjectsToTasks()
      .then(response => {
        const list = response.done && Array.isArray(response.body) ? response.body : [];
        setProjects(
          list
            .filter(item => Boolean(item.id && item.name))
            .map(item => ({ id: item.id as string, name: item.name as string, color: item.color_code || null }))
        );
      })
      .catch(() => {
        setProjects([]);
        setProjectsFailed(true);
      })
      .finally(() => setProjectsLoading(false));
  }, [open]);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    const run = () => {
      setTasksLoading(true);
      taskTimeLogsApiService
        .getMyTasksInProject(project.id, search || undefined)
        .then(response => {
          if (!cancelled) setTasks(response.done ? response.body : []);
        })
        .catch(() => {
          if (!cancelled) setTasks([]);
        })
        .finally(() => {
          if (!cancelled) setTasksLoading(false);
        });
    };
    const handle = setTimeout(run, search ? 200 : 0);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [project, search]);

  const chosen = tasks.find(task => task.id === taskId);

  return (
    <Modal
      open={open}
      title={t('grid.addRow.title', { defaultValue: 'Add task row' })}
      okText={t('grid.addRow.add', { defaultValue: 'Add row' })}
      cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
      okButtonProps={{ disabled: !project || !chosen }}
      onCancel={onCancel}
      onOk={() => {
        if (!project || !chosen) return;
        onAdd({
          taskId: chosen.id,
          taskName: decodeHtmlEntities(chosen.name),
          projectId: project.id,
          projectName: decodeHtmlEntities(project.name),
          projectColor: project.color,
        });
      }}
      destroyOnHidden
    >
      <Form layout="vertical">
        <Form.Item label={t('grid.addRow.project', { defaultValue: 'Project' })}>
          <Select
            aria-label={t('grid.addRow.project', { defaultValue: 'Project' })}
            showSearch
            optionFilterProp="label"
            loading={projectsLoading}
            notFoundContent={
              projectsLoading ? (
                <Spin size="small" />
              ) : projectsFailed ? (
                t('grid.addRow.projectsFailed', { defaultValue: 'Could not load projects.' })
              ) : (
                t('grid.addRow.noProjects', { defaultValue: 'No projects with tasks assigned to you.' })
              )
            }
            placeholder={t('grid.addRow.projectPlaceholder', { defaultValue: 'Select project...' })}
            options={projects.map(item => ({ value: item.id, label: decodeHtmlEntities(item.name) }))}
            value={project?.id}
            onChange={id => {
              setProject(projects.find(item => item.id === id) ?? null);
              setTaskId(null);
              setTasks([]);
              setSearch('');
            }}
          />
        </Form.Item>
        <Form.Item label={t('grid.addRow.task', { defaultValue: 'Task' })}>
          <Select
            aria-label={t('grid.addRow.task', { defaultValue: 'Task' })}
            showSearch
            filterOption={false}
            disabled={!project}
            loading={tasksLoading}
            notFoundContent={tasksLoading ? <Spin size="small" /> : t('grid.addRow.noTasks', { defaultValue: 'No tasks found.' })}
            placeholder={t('grid.addRow.taskPlaceholder', { defaultValue: 'Select task...' })}
            options={tasks.map(task => ({ value: task.id, label: decodeHtmlEntities(task.name) }))}
            value={taskId ?? undefined}
            onSearch={setSearch}
            onChange={value => setTaskId(value ?? null)}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
};
