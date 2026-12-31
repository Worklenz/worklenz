import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  CrownOutlined,
  Drawer,
  Flex,
  Modal,
  PlusOutlined,
  Result,
  SaveOutlined,
  Select,
  message,
  theme,
} from '@/shared/antd-imports';
import { LayoutOutlined, UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useAuthService } from '@/hooks/useAuth';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { openUpgradeModal } from '@/features/admin-center/admin-center.slice';
import {
  getRoadmapTabKey,
  resetRoadmapLayoutPreview,
  selectEffectiveTaskColor,
  selectSavedTaskColor,
  setPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import {
  saveRoadmapLayout,
  undoRoadmapLayout,
} from '@/features/roadmap/roadmap-layout.slice';
import { useRoadmapTabId } from '@/features/roadmap/roadmap-tab-context';
import {
  createRoadmapView,
  selectRoadmapViews,
  undoRoadmapView,
  updateRoadmapView,
} from '@/features/projects/singleProject/saved-views/saved-views.slice';
import {
  SAVED_VIEW_CONFIG_VERSION,
} from '@/types/project/project-saved-views.types';
import { toRoadmapViewTabKey } from '@/features/projects/singleProject/saved-views/saved-view-config';
import {
  RoadmapActor,
  canCreateRoadmapTab,
  canEditRoadmapTab,
  isSaveEnabled,
  isUndoEnabled,
  newRoadmapTabVisibility,
} from '@/utils/roadmap-layout-permissions';
import { canUseFeature } from '@/utils/subscription-utils';
import { TASK_COLOR_RULES, TaskColorRule } from '../../utils/task-bar-color';
import SaveRoadmapTabModal from './SaveRoadmapTabModal';

interface RoadmapLayoutControlProps {
  projectId: string;
  /** Roadmap tab the preview belongs to; defaults to the project's own tab. */
  tabId?: string;
}

/**
 * "Layout" toolbar button. On plans with roadmap_layout it opens the right-hand
 * "Layout options" panel; below that plan it opens an upgrade prompt instead.
 * Changes made here are an unsaved preview held in Redux until Save writes them to the server.
 * Save / Undo last save act on the open tab (the built-in Roadmap tab or a Roadmap tab);
 * "Save as new tab" creates another tab and leaves this one untouched.
 */
const RoadmapLayoutControl: React.FC<RoadmapLayoutControlProps> = memo(
  ({ projectId, tabId: tabIdProp }) => {
  const { t } = useTranslation('gantt');
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const session = useAuthService().getCurrentSession();
  const canUseLayout = canUseFeature(session, 'roadmap_layout');
  const [open, setOpen] = useState(false);

  const [, setSearchParams] = useSearchParams();
  const contextTabId = useRoadmapTabId();
  const tabId = tabIdProp ?? contextTabId;
  const [busy, setBusy] = useState(false);
  const [newTabOpen, setNewTabOpen] = useState(false);

  const tabKey = getRoadmapTabKey(projectId, tabId);
  const taskColor = useAppSelector(state => selectEffectiveTaskColor(state, projectId, tabId));
  const savedColor = useAppSelector(state => selectSavedTaskColor(state, projectId, tabId));
  const roadmapViews = useAppSelector(selectRoadmapViews);
  const view = tabId ? roadmapViews.find(item => item.id === tabId) : undefined;
  const layoutCanUndo = useAppSelector(state => state.roadmapLayoutReducer.canUndo);

  const { isProjectManager } = useProjectPermissions(projectId);
  const isGuest = useAppSelector(state => state.projectReducer.project?.is_guest === true);
  const authService = useAuthService();
  const actor: RoadmapActor = {
    userId: session?.id,
    isGuest,
    isOwnerOrAdmin: authService.isOwnerOrAdmin(),
    isProjectManager,
  };
  const canSave = canEditRoadmapTab(actor, view);
  const canUndo = view ? view.can_undo : layoutCanUndo;
  const newTabVisibility = newRoadmapTabVisibility(actor);

  // Someone who cannot save keeps a preview only while they stay on the tab.
  const discardOnLeaveRef = useRef(false);
  discardOnLeaveRef.current = !canSave;
  useEffect(
    () => () => {
      if (discardOnLeaveRef.current) dispatch(resetRoadmapLayoutPreview({ tabKey }));
    },
    [dispatch, tabKey]
  );

  const handleChange = useCallback(
    (rule: TaskColorRule) => dispatch(setPreviewTaskColor({ tabKey, rule })),
    [dispatch, tabKey]
  );

  const reportError = useCallback(
    (error: unknown, fallback: string) =>
      message.error(typeof error === 'string' && error ? error : fallback),
    []
  );

  const handleSave = useCallback(async () => {
    setBusy(true);
    try {
      if (view) {
        await dispatch(
          updateRoadmapView({
            projectId,
            viewId: view.id,
            body: { config: { version: SAVED_VIEW_CONFIG_VERSION, task_color: taskColor } },
          })
        ).unwrap();
      } else {
        await dispatch(saveRoadmapLayout({ projectId, taskColor })).unwrap();
      }
      dispatch(resetRoadmapLayoutPreview({ tabKey }));
      message.success(t('layout.saved', { defaultValue: 'Layout saved' }));
    } catch (error) {
      reportError(error, t('layout.saveFailed', { defaultValue: 'Could not save the layout' }));
    } finally {
      setBusy(false);
    }
  }, [dispatch, projectId, reportError, t, tabKey, taskColor, view]);

  const handleUndo = useCallback(async () => {
    setBusy(true);
    try {
      if (view) {
        await dispatch(undoRoadmapView({ projectId, viewId: view.id })).unwrap();
      } else {
        await dispatch(undoRoadmapLayout({ projectId })).unwrap();
      }
      dispatch(resetRoadmapLayoutPreview({ tabKey }));
      message.success(t('layout.undone', { defaultValue: 'Last save undone' }));
    } catch (error) {
      reportError(error, t('layout.undoFailed', { defaultValue: 'Could not undo the last save' }));
    } finally {
      setBusy(false);
    }
  }, [dispatch, projectId, reportError, t, tabKey, view]);

  const visibleTabNames = [
    t('layout.builtInTabName', { defaultValue: 'Roadmap' }),
    ...roadmapViews.map(item => item.name),
  ];

  const handleCreateTab = useCallback(
    async (name: string) => {
      const created = await dispatch(
        createRoadmapView({ projectId, name, taskColor, visibility: newTabVisibility })
      ).unwrap();
      setNewTabOpen(false);
      message.success(t('layout.saveAsNew.created', { defaultValue: 'Tab created' }));
      // The tab we came from keeps whatever it had; open the new one.
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev);
          next.set('tab', toRoadmapViewTabKey(created.id));
          return next;
        },
        { replace: true }
      );
    },
    [dispatch, newTabVisibility, projectId, setSearchParams, t, taskColor]
  );

  const saveEnabled = isSaveEnabled({ canSave, previewRule: taskColor, savedRule: savedColor, busy });
  const undoEnabled = isUndoEnabled({ canSave, canUndo, busy });

  const labels: Record<TaskColorRule, string> = {
    default: t('layout.taskColor.default', { defaultValue: 'Worklenz default' }),
    phase: t('layout.taskColor.phase', { defaultValue: 'Phase' }),
    status: t('layout.taskColor.status', { defaultValue: 'Status' }),
    priority: t('layout.taskColor.priority', { defaultValue: 'Priority' }),
    none: t('layout.taskColor.none', { defaultValue: 'No colour' }),
  };

  return (
    <>
      <Button
        size="small"
        icon={<LayoutOutlined />}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        title={t('layout.buttonHint', { defaultValue: 'Change how this roadmap looks' })}
      >
        {t('layout.button', { defaultValue: 'Layout' })}
      </Button>

      {canUseLayout ? (
        <Drawer
          open={open}
          onClose={() => setOpen(false)}
          placement="right"
          width={320}
          mask={false}
          title={t('layout.title', { defaultValue: 'Layout options' })}
          destroyOnClose={false}
        >
          <Flex vertical gap={8}>
            <label
              htmlFor="roadmap-task-colour"
              style={{ fontSize: 12, fontWeight: 500, color: token.colorTextSecondary }}
            >
              {t('layout.taskColor.label', { defaultValue: 'Task colour' })}
            </label>
            <Select<TaskColorRule>
              id="roadmap-task-colour"
              value={taskColor}
              onChange={handleChange}
              options={TASK_COLOR_RULES.map(rule => ({ value: rule, label: labels[rule] }))}
              style={{ width: '100%' }}
            />
            <span style={{ fontSize: 12, color: token.colorTextTertiary }}>
              {t('layout.previewNote', {
                defaultValue: 'Changes are a preview until you save them.',
              })}
            </span>
            {!canSave && (
              <span style={{ fontSize: 12, color: token.colorTextTertiary }}>
                {t('layout.previewOnly', {
                  defaultValue:
                    'You can preview changes here, but only the tab owner or a project manager can save them. Your preview is discarded when you leave this tab.',
                })}
              </span>
            )}
            <Flex vertical gap={8} data-testid="roadmap-layout-actions" style={{ marginTop: 8 }}>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                disabled={!saveEnabled}
                loading={busy}
                onClick={handleSave}
                block
              >
                {t('layout.save', { defaultValue: 'Save' })}
              </Button>
              <Button
                icon={<UndoOutlined />}
                disabled={!undoEnabled}
                onClick={handleUndo}
                block
                title={t('layout.undoHint', {
                  defaultValue: 'Restore the previous saved layout for everyone',
                })}
              >
                {t('layout.undo', { defaultValue: 'Undo last save' })}
              </Button>
              <Button
                icon={<PlusOutlined />}
                disabled={busy || !canCreateRoadmapTab(actor)}
                onClick={() => setNewTabOpen(true)}
                block
              >
                {t('layout.saveAsNew.button', { defaultValue: 'Save as new tab' })}
              </Button>
            </Flex>
          </Flex>
        </Drawer>
      ) : (
        <Modal
          open={open}
          onCancel={() => setOpen(false)}
          footer={null}
          title={t('layout.title', { defaultValue: 'Layout options' })}
        >
          <Result
            icon={<CrownOutlined style={{ color: token.colorWarning }} />}
            title={t('layout.lockedTitle', { defaultValue: 'Business plan required' })}
            subTitle={t('layout.lockedDescription', {
              defaultValue: 'Roadmap layout options are available on the Business plan.',
            })}
            extra={
              <Button
                type="primary"
                icon={<CrownOutlined />}
                onClick={() => {
                  setOpen(false);
                  dispatch(openUpgradeModal('default', 'roadmap_layout_gate'));
                }}
              >
                {t('layout.upgradeToBusiness', { defaultValue: 'Upgrade to Business' })}
              </Button>
            }
          />
        </Modal>
      )}
      <SaveRoadmapTabModal
        open={newTabOpen}
        visibility={newTabVisibility}
        visibleTabNames={visibleTabNames}
        onSubmit={handleCreateTab}
        onCancel={() => setNewTabOpen(false)}
      />
    </>
  );
  }
);

RoadmapLayoutControl.displayName = 'RoadmapLayoutControl';

export default RoadmapLayoutControl;
