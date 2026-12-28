import { Alert, Button, Flex, Result, Spin, Tooltip, Typography, theme } from '@/shared/antd-imports';
import { MoonOutlined, SunOutlined } from '@ant-design/icons';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';

import DocsEditor from '@/pages/projects/project-view-1/docs/DocsEditor';
import { mentionStore } from '@/pages/projects/project-view-1/docs/mention-store';
import { toggleThemeWithTransition } from '@/features/theme/themeSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';

import { usePublicDocument } from './use-public-document';

const useNoIndex = () => {
  useEffect(() => {
    const tags = [
      ['referrer', 'no-referrer'],
      ['robots', 'noindex, nofollow'],
    ].map(([name, content]) => {
      const tag = window.document.createElement('meta');
      tag.name = name;
      tag.content = content;
      window.document.head.appendChild(tag);
      return tag;
    });
    // Mentions are never openable from a public page.
    mentionStore.openTask = () => undefined;
    return () => tags.forEach(tag => tag.remove());
  }, []);
};

/** Visitors have no profile menu, so the page carries its own theme switch. */
const ThemeToggle = () => {
  const { t } = useTranslation('project-view-docs');
  const dispatch = useAppDispatch();
  const isDark = useAppSelector(state => state.themeReducer.mode) === 'dark';
  const label = isDark
    ? t('switchToLightMode', { defaultValue: 'Switch to light mode' })
    : t('switchToDarkMode', { defaultValue: 'Switch to dark mode' });
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        aria-label={label}
        icon={isDark ? <SunOutlined /> : <MoonOutlined />}
        onClick={() => toggleThemeWithTransition(dispatch)}
      />
    </Tooltip>
  );
};

const PublicDocPage = () => {
  const { token: shareToken = '' } = useParams();
  const { t } = useTranslation('project-view-docs');
  const { token } = theme.useToken();
  useNoIndex();
  const page = usePublicDocument(shareToken);
  const canEdit = page.document?.permission === 'edit';

  const surface = { background: token.colorBgContainer, color: token.colorText };

  if (page.loadState === 'loading') {
    return (
      <Flex align="center" justify="center" className="min-h-screen" style={surface}>
        <Spin aria-label={t('loadingPage', { defaultValue: 'Loading page' })} />
      </Flex>
    );
  }

  if (page.loadState !== 'ready' || !page.document) {
    const unavailable = page.loadState === 'unavailable';
    return (
      <Flex align="center" justify="center" className="min-h-screen" style={surface}>
        <Result
          status={unavailable ? '404' : 'warning'}
          title={unavailable
            ? t('linkUnavailable', { defaultValue: 'This link is not available' })
            : t('loadError', { defaultValue: "Couldn't load this page" })}
          subTitle={unavailable
            ? t('linkUnavailableHelp', { defaultValue: 'It may have expired or been turned off. Ask the owner for a new link.' })
            : undefined}
          extra={unavailable ? undefined : (
            <Button type="primary" onClick={() => void page.reload()}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          )}
        />
      </Flex>
    );
  }

  return (
    <Flex vertical className="h-screen" style={surface}>
      <Flex
        align="center"
        justify="space-between"
        gap={8}
        wrap
        className="shrink-0 px-4 py-2"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Typography.Text strong>Worklenz</Typography.Text>
        <Flex align="center" gap={8}>
          <Typography.Text type="secondary" className="text-xs">
            {canEdit
              ? t('publicEditing', { defaultValue: 'Shared document. Anyone with this link can edit it.' })
              : t('publicViewing', { defaultValue: 'Shared document. View only.' })}
          </Typography.Text>
          <ThemeToggle />
        </Flex>
      </Flex>
      {page.revoked ? (
        <Alert
          banner
          type="error"
          message={t('editRevoked', {
            defaultValue: 'This link no longer allows editing. Your latest changes were not saved; copy anything you need.',
          })}
        />
      ) : null}
      <DocsEditor
        key={`${page.version}:${page.document.permission}`}
        documentId="shared"
        projectId={null}
        title={page.title}
        content={page.document.content}
        saveState={page.saveState}
        updatedByName={null}
        conflictByName={null}
        readOnly={!canEdit}
        mentionsEnabled={false}
        onTitleChange={page.changeTitle}
        onContentChange={page.changeContent}
        onReload={() => void page.reload()}
        onRetry={page.retry}
      />
    </Flex>
  );
};

export default PublicDocPage;
