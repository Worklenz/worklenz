import React, { memo, useCallback, useState } from 'react';
import { Button, CrownOutlined, Drawer, Flex, Modal, Result, Select, theme } from '@/shared/antd-imports';
import { LayoutOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useAuthService } from '@/hooks/useAuth';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { openUpgradeModal } from '@/features/admin-center/admin-center.slice';
import {
  getRoadmapTabKey,
  selectPreviewTaskColor,
  setPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import { canUseFeature } from '@/utils/subscription-utils';
import { TASK_COLOR_RULES, TaskColorRule } from '../../utils/task-bar-color';

interface RoadmapLayoutControlProps {
  projectId: string;
  /** Roadmap tab the preview belongs to; defaults to the project's own tab. */
  tabId?: string;
}

/**
 * "Layout" toolbar button. On plans with roadmap_layout it opens the right-hand
 * "Layout options" panel; below that plan it opens an upgrade prompt instead.
 * Changes made here are an unsaved preview held in Redux (saving comes in P7).
 */
const RoadmapLayoutControl: React.FC<RoadmapLayoutControlProps> = memo(({ projectId, tabId }) => {
  const { t } = useTranslation('gantt');
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const session = useAuthService().getCurrentSession();
  const canUseLayout = canUseFeature(session, 'roadmap_layout');
  const [open, setOpen] = useState(false);

  const tabKey = getRoadmapTabKey(projectId, tabId);
  const taskColor = useAppSelector(state => selectPreviewTaskColor(state, tabKey));

  const handleChange = useCallback(
    (rule: TaskColorRule) => dispatch(setPreviewTaskColor({ tabKey, rule })),
    [dispatch, tabKey]
  );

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
            {/* Reserved for P7: Save, Undo last save, Save as new tab. */}
            <div data-testid="roadmap-layout-actions" style={{ minHeight: 40 }} />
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
    </>
  );
});

RoadmapLayoutControl.displayName = 'RoadmapLayoutControl';

export default RoadmapLayoutControl;
