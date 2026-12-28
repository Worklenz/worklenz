import { Editor as TiptapEditor } from '@tiptap/core';
import {
  Button,
  Dropdown,
  Flex,
  Input,
  Popover,
  Tooltip,
  Typography,
  theme,
} from '@/shared/antd-imports';
import {
  CheckOutlined,
  ColumnWidthOutlined,
  MoreOutlined,
  ProfileOutlined,
  ReloadOutlined,
  StarFilled,
  StarOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import type { MenuProps } from 'antd';
import { ComponentRef, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { IProjectDocumentSummary, ISectionDocument } from '@/types/project/project-documents.types';

import './docs-editor.css';
import { DocsBreadcrumbs, DocsOutline } from './docs-page-navigation';
import { ToolbarButton } from './docs-toolbar-button';
import { DocsSaveState } from './use-docs-autosave';
import { DocsLinkControl } from './DocsLinkControl';
import { DocsDocumentEditor } from './DocsDocumentEditor';
import { DocsFormatButtons } from './DocsFormatButtons';
import { docsSurfaceVars } from './docs-surface-vars';
import { DocsSuggestionMenu, DocsSuggestionMenuHandle } from './DocsSuggestionMenu';
import { insertMention, loadMentionItems, MentionHandlers } from './docs-mentions';

interface DocsEditorProps {
  documentId: string;
  projectId: string | null;
  title: string;
  content: ISectionDocument;
  saveState: DocsSaveState;
  updatedByName: string | null;
  conflictByName: string | null;
  onTitleChange: (title: string) => void;
  onContentChange: (content: ISectionDocument) => void;
  onReload: () => void;
  onRetry: () => void;
  pages?: IProjectDocumentSummary[];
  onSelectPage?: (id: string) => void;
  isFavorite?: boolean;
  isFavoriteDisabled?: boolean;
  onToggleFavorite?: () => void;
  headerLeading?: ReactNode;
  headerActions?: ReactNode;
  extraMenuItems?: MenuProps['items'];
  readOnly?: boolean;
  mentionsEnabled?: boolean;
}

const DocsEditor = ({
  documentId,
  projectId,
  title,
  content,
  saveState,
  updatedByName,
  conflictByName,
  onTitleChange,
  onContentChange,
  onReload,
  onRetry,
  pages = [],
  onSelectPage,
  isFavorite = false,
  isFavoriteDisabled = false,
  onToggleFavorite,
  headerLeading,
  headerActions,
  extraMenuItems,
  readOnly = false,
  mentionsEnabled = true,
}: DocsEditorProps) => {
  const { t } = useTranslation('project-view-docs');
  const { token } = theme.useToken();
  const mentionMenuRef = useRef<DocsSuggestionMenuHandle>(null);
  const membersRef = useRef<Array<{ id: string; name: string }>>([]);
  const activeEditorRef = useRef<TiptapEditor | null>(null);
  const [, setFormatTick] = useState(0);
  const documentEditorRef = useRef<TiptapEditor | null>(null);
  const [readyEditor, setReadyEditor] = useState<TiptapEditor | null>(null);
  const handleReady = useCallback((next: TiptapEditor | null) => {
    documentEditorRef.current = next;
    setReadyEditor(next);
  }, []);
  const [isFullWidth, setIsFullWidth] = useState(() => {
    try {
      return localStorage.getItem('worklenz.docs.fullWidth') === 'true';
    } catch {
      return false;
    }
  });
  const moreButtonRef = useRef<ComponentRef<typeof Button>>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isOutlineOpen, setIsOutlineOpen] = useState(false);

  useEffect(() => {
    if (!isOutlineOpen) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (moreButtonRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.docs-outline-popover')) return;
      setIsOutlineOpen(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [isOutlineOpen]);
  const toggleFullWidth = () => {
    const next = !isFullWidth;
    setIsFullWidth(next);
    try {
      localStorage.setItem('worklenz.docs.fullWidth', String(next));
    } catch {
      /* Device preferences are optional. */
    }
  };
  const navigateHeading = (id: string) => {
    const current = documentEditorRef.current;
    if (!current || current.isDestroyed) return;
    let target: number | undefined;
    current.state.doc.descendants((node, position) => {
      if (node.type.name === 'heading' && node.attrs.id === id) target = position;
    });
    if (target === undefined) return;
    setIsOutlineOpen(false);
    current
      .chain()
      .focus()
      .setTextSelection(target + 1)
      .run();
    const element = current.view.nodeDOM(target);
    if (element instanceof HTMLElement)
      element.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  };
  const handlersRef = useRef<MentionHandlers>({
    mentionItems: async () => [],
    applyMention: () => undefined,
    mentionMenu: null,
  });

  useEffect(() => {
    handlersRef.current.mentionMenu = mentionMenuRef.current;
  });
  handlersRef.current.mentionItems = (query, kind) =>
    loadMentionItems(
      projectId,
      query,
      membersRef,
      t('members', { defaultValue: 'Members' }),
      t('tasks', { defaultValue: 'Tasks' }),
      kind
    );
  handlersRef.current.applyMention = insertMention;

  const editor = activeEditorRef.current?.isDestroyed ? null : activeEditorRef.current;

  const handleActivity = (next: TiptapEditor) => {
    if (!next.isFocused && activeEditorRef.current !== next) return;
    activeEditorRef.current = next;
    setFormatTick(tick => tick + 1);
  };

  const saveLabel =
    saveState === 'saving'
      ? t('saving', { defaultValue: 'Saving…' })
      : saveState === 'error'
        ? t('saveFailed', { defaultValue: "Couldn't save" })
        : saveState === 'conflict'
          ? t('conflictShort', { defaultValue: 'Needs reload' })
          : saveState === 'titleRequired'
            ? t('titleRequiredToSave', { defaultValue: 'Add a title to save' })
            : t('saved', { defaultValue: 'Saved' });

  const saveTone =
    saveState === 'error' || saveState === 'conflict'
      ? token.colorError
      : saveState === 'saving'
        ? token.colorPrimary
        : saveState === 'titleRequired'
          ? token.colorWarning
          : token.colorSuccess;

  const surfaceVars = docsSurfaceVars(token);

  const fullWidthMenuItem = {
    key: 'fullWidth',
    // @rc-component/menu forwards role and aria-checked to the DOM item, though Ant Design's MenuItemType omits them.
    role: 'menuitemcheckbox',
    'aria-checked': isFullWidth,
    icon: <ColumnWidthOutlined aria-hidden="true" />,
    label: (
      <Flex align="center" justify="space-between" gap={16} className="min-w-[140px]">
        <span>{t('fullWidth', { defaultValue: 'Full width' })}</span>
        {isFullWidth ? (
          <CheckOutlined aria-hidden="true" style={{ color: token.colorPrimary, fontSize: 12 }} />
        ) : null}
      </Flex>
    ),
    onClick: () => {
      toggleFullWidth();
    },
  } as NonNullable<MenuProps['items']>[number];

  const moreMenuItems: MenuProps['items'] = [
    {
      key: 'outline',
      icon: <ProfileOutlined aria-hidden="true" />,
      label: t('onThisPage', { defaultValue: 'On this page' }),
      onClick: () => {
        setIsMenuOpen(false);
        setIsOutlineOpen(true);
      },
    },
    fullWidthMenuItem,
    ...(extraMenuItems && extraMenuItems.length > 0
      ? [{ type: 'divider' as const }, ...extraMenuItems]
      : []),
  ];

  return (
    <Flex
      vertical
      className="docs-prose min-h-0 min-w-0 flex-1"
      style={surfaceVars}
      data-document-id={documentId}
    >
      <Flex
        align="center"
        justify="space-between"
        gap={8}
        wrap
        className="docs-page-header shrink-0 px-4 py-2"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Flex align="center" gap={8} wrap className="min-w-0 flex-1">
          <DocsBreadcrumbs
            pages={pages}
            documentId={documentId}
            title={title}
            onSelect={onSelectPage}
          />
          {headerLeading}
        </Flex>
        <Flex align="center" gap={4} className="docs-page-header-actions">
          {readOnly ? null : (
            <Tooltip
              title={
                updatedByName
                  ? t('updatedBy', { name: updatedByName, defaultValue: 'Edited by {{name}}' })
                  : t('edited', { defaultValue: 'Edited' })
              }
            >
              <span
                role="status"
                className="inline-flex items-center gap-1.5 text-xs mr-2"
                style={{
                  color:
                    saveState === 'error' || saveState === 'conflict'
                      ? token.colorError
                      : token.colorTextSecondary,
                }}
              >
                <span
                  className={saveState === 'saving' ? 'docs-save-dot is-saving' : 'docs-save-dot'}
                  style={{ background: saveTone }}
                />
                {saveLabel}
              </span>
            </Tooltip>
          )}
          {saveState === 'error' ? (
            <Button size="small" onClick={onRetry}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          ) : null}
          {onToggleFavorite ? (
            <Tooltip
              title={
                isFavorite
                  ? t('removeFavorite', { defaultValue: 'Remove from favorites' })
                  : t('addFavorite', { defaultValue: 'Add to favorites' })
              }
            >
              <Button
                type="text"
                size="small"
                aria-label={
                  isFavorite
                    ? t('removeFavorite', { defaultValue: 'Remove from favorites' })
                    : t('addFavorite', { defaultValue: 'Add to favorites' })
                }
                aria-pressed={isFavorite}
                disabled={isFavoriteDisabled}
                icon={
                  isFavorite ? (
                    <StarFilled style={{ color: token.colorPrimary }} />
                  ) : (
                    <StarOutlined />
                  )
                }
                onClick={onToggleFavorite}
              />
            </Tooltip>
          ) : null}
          {headerActions}
          <Dropdown
            trigger={['click']}
            placement="bottomRight"
            open={isMenuOpen}
            onOpenChange={open => {
              setIsMenuOpen(open);
              if (open) setIsOutlineOpen(false);
            }}
            menu={{ items: moreMenuItems }}
          >
            <Popover
              trigger={[]}
              placement="bottomRight"
              destroyOnHidden
              classNames={{ root: 'docs-outline-popover' }}
              open={isOutlineOpen}
              onOpenChange={setIsOutlineOpen}
              content={
                <DocsOutline
                  content={content}
                  onSelect={navigateHeading}
                  onClose={() => {
                    setIsOutlineOpen(false);
                    moreButtonRef.current?.focus();
                  }}
                />
              }
            >
              <Tooltip
                title={t('pageOptions', { defaultValue: 'Page options' })}
                open={isMenuOpen || isOutlineOpen ? false : undefined}
              >
                <Button
                  ref={moreButtonRef}
                  type="text"
                  size="small"
                  aria-label={t('pageOptions', { defaultValue: 'Page options' })}
                  aria-expanded={isMenuOpen || isOutlineOpen}
                  icon={<MoreOutlined aria-hidden="true" />}
                />
              </Tooltip>
            </Popover>
          </Dropdown>
        </Flex>
      </Flex>

      {saveState === 'conflict' ? (
        <div className="px-6 pt-3">
          <Flex
            role="alert"
            align="center"
            justify="space-between"
            wrap="wrap"
            gap={12}
            style={{
              padding: '12px 16px',
              borderRadius: token.borderRadiusLG,
              background: token.colorBgElevated,
              border: `1px solid ${token.colorWarningBorder}`,
              boxShadow: token.boxShadowTertiary,
            }}
          >
            <Flex align="center" gap={12} style={{ minWidth: 0, flex: 1 }}>
              <Flex
                align="center"
                justify="center"
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: token.borderRadius,
                  background: token.colorWarningBg,
                  color: token.colorWarning,
                  flexShrink: 0,
                }}
              >
                <SyncOutlined style={{ fontSize: 16 }} />
              </Flex>
              <Flex vertical gap={2} style={{ minWidth: 0 }}>
                <Typography.Text strong style={{ fontSize: 13 }}>
                  {t('conflictTitle', { defaultValue: 'This page was updated' })}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('conflictDescription', {
                    name: conflictByName || t('someoneElse', { defaultValue: 'someone else' }),
                    defaultValue:
                      '{{name}} saved a newer version. Reload to see it. Your unsaved changes stay in this tab until you reload.',
                  })}
                </Typography.Text>
              </Flex>
            </Flex>
            <Button size="small" type="primary" icon={<ReloadOutlined />} onClick={onReload}>
              {t('reload', { defaultValue: 'Reload' })}
            </Button>
          </Flex>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        <div
          className={`docs-page-content mx-auto w-full px-8 pb-24 pt-8${isFullWidth ? ' is-full-width' : ''}`}
        >
          <Input
            className="docs-title-input"
            variant="borderless"
            value={title}
            aria-label={t('pageTitle', { defaultValue: 'Page title' })}
            placeholder={t('untitled', { defaultValue: 'Untitled' })}
            readOnly={readOnly}
            onChange={event => onTitleChange(event.target.value)}
            style={{ color: token.colorText }}
          />

          {readOnly ? null : (
            <div
              className="docs-toolbar flex flex-wrap items-center gap-0.5"
              role="toolbar"
              aria-label={t('formatting', { defaultValue: 'Formatting' })}
            >
              <DocsFormatButtons
                editor={editor}
                linkControl={<DocsLinkControl editor={readyEditor} />}
              />
            </div>
          )}

          <DocsDocumentEditor
            content={content}
            handlersRef={handlersRef}
            onChange={onContentChange}
            onActivity={handleActivity}
            onReady={handleReady}
            readOnly={readOnly}
            mentionsEnabled={mentionsEnabled}
          />
        </div>
      </div>

      <DocsSuggestionMenu
        ref={mentionMenuRef}
        ariaLabel={t('mentionMenu', { defaultValue: 'Mention a person or task' })}
      />
    </Flex>
  );
};

export default DocsEditor;
