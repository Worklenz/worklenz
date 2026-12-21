import { Alert, Button, Empty, Flex, Modal, message, theme } from '@/shared/antd-imports';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import { projectDocumentsApiService } from '@/api/projects/docs/project-documents.api.service';
import { teamDocumentsApiService } from '@/api/projects/docs/team-documents.api.service';
import TaskDrawer from '@/components/task-drawer/task-drawer';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAuthService } from '@/hooks/useAuth';
import { canUseFeature } from '@/utils/subscription-utils';
import FeatureUpgradePreview from '@/components/upgrade/FeatureUpgradePreview';
import DocsPreviewMockup from '@/components/upgrade/mockups/DocsPreviewMockup';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { fetchTask, setSelectedTaskId, setShowTaskDrawer } from '@/features/task-drawer/task-drawer.slice';
import { ITaskListStatusChangeResponse } from '@/types/tasks/task-list-status.types';
import {
  EMPTY_DOCUMENT,
  EMPTY_MENTIONS,
  ISectionDocument,
  IProjectDocument,
  ITeamDocumentSearchResult,
  ITeamDocumentSummary,
} from '@/types/project/project-documents.types';

import DocsEditor from '@/pages/projects/project-view-1/docs/DocsEditor';
import { useDocsPageActions } from '@/pages/projects/project-view-1/docs/DocsPageActions';
import DocsSidebar from '@/pages/projects/project-view-1/docs/docs-sidebar';
import { mentionStore } from '@/pages/projects/project-view-1/docs/mention-store';
import { useDocsFavorites } from '@/pages/projects/project-view-1/docs/use-docs-favorites';
import { useDocsAutosave } from '@/pages/projects/project-view-1/docs/use-docs-autosave';
import { useDocsSearchReplace } from '@/pages/projects/project-view-1/docs/docs-search-guard';
import { useDocumentRealtimeUpdates } from '@/pages/projects/project-view-1/docs/use-document-realtime-updates';

const TeamDocsContent = () => {
  const { t } = useTranslation('project-view-docs');
  const { token } = theme.useToken();
  const [searchParams, setSearchParams] = useSearchParams();
  const replaceDocsSearch = useDocsSearchReplace(setSearchParams);
  const dispatch = useAppDispatch();
  const { socket } = useSocket();

  const session = useAuthService().getCurrentSession();
  // Guests cannot hold pages outside a project; the server enforces the same rule.
  const canCreate = !session?.is_guest || !!session?.owner || !!session?.is_admin;

  const favorites = useDocsFavorites('', 'team');
  const handleToggleFavorite = (id: string) => {
    void favorites.toggle(id).then(success => {
      if (success === false) {
        message.error(t('favoriteFailed', { defaultValue: "Couldn't update your favorites. Try again." }));
      }
    });
  };

  const [pages, setPages] = useState<ITeamDocumentSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [active, setActive] = useState<IProjectDocument | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState<ISectionDocument>(EMPTY_DOCUMENT);
  const [conflictDocument, setConflictDocument] = useState<IProjectDocument | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ITeamDocumentSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);

  const activeRef = useRef<IProjectDocument | null>(null);
  const pagesRef = useRef(pages);
  const contentRef = useRef(content);
  const titleRef = useRef(title);
  const searchParamsRef = useRef(searchParams);
  const selectionRequestRef = useRef(0);
  const listRequestRef = useRef(0);
  const listLoadingRef = useRef(listLoading);
  const isMountedRef = useRef(true);
  activeRef.current = active;
  pagesRef.current = pages;
  listLoadingRef.current = listLoading;
  contentRef.current = content;
  titleRef.current = title;
  searchParamsRef.current = searchParams;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      selectionRequestRef.current += 1;
    };
  }, []);

  const isCurrentSelection = (generation: number) =>
    isMountedRef.current && generation === selectionRequestRef.current;

  const isLatestList = (requestId: number) =>
    isMountedRef.current && requestId === listRequestRef.current;

  const applyDocument = useCallback((document: IProjectDocument, mark: (document: IProjectDocument) => void) => {
    setActive(document);
    setTitle(document.title);
    setContent(document.content || EMPTY_DOCUMENT);
    setConflictDocument(null);
    mentionStore.set(document.mentions || EMPTY_MENTIONS);
    mark(document);
    setPages(current =>
      current.map(page =>
        page.id === document.id
          ? {
              ...page,
              title: document.title,
              updated_at: document.updated_at,
              updated_by_name: document.updated_by_name,
            }
          : page
      )
    );
  }, []);

  const handleSaved = useCallback((document: IProjectDocument) => {
    const currentActive = activeRef.current;
    if (currentActive && currentActive.id === document.id) {
      const next = { ...currentActive, ...document };
      activeRef.current = next;
      setActive(next);
    }
    mentionStore.merge(document.mentions || EMPTY_MENTIONS);
    setPages(current =>
      current.some(page => page.id === document.id)
        ? current.map(page =>
            page.id === document.id
              ? { ...page, title: document.title, updated_at: document.updated_at, updated_by_name: document.updated_by_name }
              : page
          )
        : current
    );
  }, []);

  const handleConflict = useCallback((document: IProjectDocument) => {
    setConflictDocument(document);
  }, []);

  const { saveState, schedule, flush, retry, markClean, touchSaved, hasUnsaved, settled } = useDocsAutosave(handleSaved, handleConflict);
  const markCleanRef = useRef(markClean);
  markCleanRef.current = markClean;

  useEffect(() => () => {
    void flush();
  }, [flush]);

  const writeDocParam = useCallback(
    (documentId: string | null) => {
      const next = new URLSearchParams(searchParams);
      if (documentId) next.set('doc', documentId);
      else next.delete('doc');
      replaceDocsSearch(next);
    },
    [searchParams, replaceDocsSearch]
  );

  const openDocument = useCallback(
    async (documentId: string) => {
      if (documentId === activeRef.current?.id) return;
      const generation = ++selectionRequestRef.current;
      const flushed = await flush();
      if (!isCurrentSelection(generation)) return;
      if (flushed === 'error' || flushed === 'conflict') return;
      try {
        const response = await projectDocumentsApiService.getById(documentId);
        if (!isCurrentSelection(generation)) return;
        if (!response.done || !response.body) {
          message.error(t('loadError', { defaultValue: "Couldn't load this page" }));
          return;
        }
        applyDocument(response.body, markCleanRef.current);
        setReloadToken(token => token + 1);
        writeDocParam(response.body.id);
      } catch {
        if (!isCurrentSelection(generation)) return;
        message.error(t('loadError', { defaultValue: "Couldn't load this page" }));
      }
    },
    [applyDocument, flush, t, writeDocParam]
  );

  const loadPages = useCallback(async () => {
    const requestId = ++listRequestRef.current;
    const generation = selectionRequestRef.current;
    setListLoading(true);
    setListError(false);
    try {
      const response = await teamDocumentsApiService.list();
      if (!isLatestList(requestId)) return;
      if (!response.done) {
        setListError(true);
        return;
      }
      const nextPages = response.body || [];
      setPages(nextPages);
      if (!isCurrentSelection(generation)) return;
      const requested = searchParamsRef.current.get('doc');
      const currentId = activeRef.current?.id;
      const target =
        (requested && nextPages.some(page => page.id === requested) && requested) ||
        (currentId && nextPages.some(page => page.id === currentId) && currentId) ||
        nextPages[0]?.id ||
        null;
      if (!target) {
        setActive(null);
        mentionStore.set(EMPTY_MENTIONS);
        const next = new URLSearchParams(searchParamsRef.current);
        if (next.has('doc')) {
          next.delete('doc');
          replaceDocsSearch(next);
        }
        return;
      }
      if (target !== currentId) {
        const documentResponse = await projectDocumentsApiService.getById(target);
        if (!isCurrentSelection(generation)) return;
        if (documentResponse.done && documentResponse.body) {
          applyDocument(documentResponse.body, markCleanRef.current);
          setReloadToken(value => value + 1);
          const next = new URLSearchParams(searchParamsRef.current);
          next.set('doc', documentResponse.body.id);
          replaceDocsSearch(next);
        }
      }
    } catch {
      if (isLatestList(requestId)) setListError(true);
    } finally {
      if (isLatestList(requestId)) setListLoading(false);
    }
  }, [applyDocument, replaceDocsSearch]);

  useEffect(() => {
    void loadPages();
  }, [loadPages]);

  useEffect(() => {
    mentionStore.openTask = taskId => {
      // A page without a project can mention tasks from several projects.
      const projectId = activeRef.current?.project_id || mentionStore.get().tasks[taskId]?.project_id;
      if (!projectId) return;
      dispatch(setSelectedTaskId(taskId));
      dispatch(setShowTaskDrawer(true));
      dispatch(fetchTask({ taskId, projectId }));
    };
  }, [dispatch]);

  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 2) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setSearching(true);
      void teamDocumentsApiService
        .search(query)
        .then(response => {
          setSearchResults(response.done ? response.body || [] : []);
        })
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (!socket) return;
    const handleStatus = (response: ITaskListStatusChangeResponse) => {
      if (!response?.id || response.completed_deps === false || response.phase_guard_blocked) return;
      const current = mentionStore.get();
      const task = current.tasks[response.id];
      if (!task) return;
      mentionStore.set({
        ...current,
        tasks: {
          ...current.tasks,
          [response.id]: {
            ...task,
            status_name: response.status_name || task.status_name,
            status_color: response.color_code || task.status_color,
            unavailable: false,
          },
        },
      });
    };
    socket.on(SocketEvents.TASK_STATUS_CHANGE.toString(), handleStatus);
    return () => {
      socket.off(SocketEvents.TASK_STATUS_CHANGE.toString(), handleStatus);
    };
  }, [socket]);

  useDocumentRealtimeUpdates(active?.id || null, {
    getKnownUpdatedAt: () => activeRef.current?.updated_at,
    settled,
    isClean: () => !hasUnsaved(),
    onApply: document => {
      applyDocument(document, markCleanRef.current);
      // The editor only reads `content` on mount, so remount it to show the remote body.
      setReloadToken(value => value + 1);
    },
    onConflict: setConflictDocument,
    onDeleted: () => message.warning(t('pageDeletedByOther', { defaultValue: 'This page was deleted by someone else' })),
  });

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (!active || conflictDocument) return;
    schedule(active.id, value, contentRef.current);
  };

  const handleContentChange = (value: ISectionDocument) => {
    setContent(value);
    if (!active || conflictDocument) return;
    schedule(active.id, titleRef.current, value);
  };

  const handleRename = async (id: string, nextTitle: string) => {
    const flushed = await flush();
    if (flushed === 'conflict' || flushed === 'error') return;
    const page = pagesRef.current.find(item => item.id === id);
    const expected = activeRef.current?.id === id ? activeRef.current.updated_at : page?.updated_at;
    if (!expected) return;
    try {
      const result = await projectDocumentsApiService.update(id, {
        expected_updated_at: expected,
        title: nextTitle,
      });
      if (result.status === 'conflict') {
        setConflictDocument(result.document);
        return;
      }
      setPages(current =>
        current.map(item =>
          item.id === id
            ? { ...item, title: result.document.title, updated_at: result.document.updated_at, updated_by_name: result.document.updated_by_name }
            : item
        )
      );
      if (activeRef.current?.id === id) {
        setActive(current =>
          current
            ? { ...current, title: result.document.title, updated_at: result.document.updated_at, updated_by_name: result.document.updated_by_name }
            : current
        );
        setTitle(result.document.title);
        touchSaved(result.document.updated_at, result.document.title);
      }
    } catch {
      message.error(t('actionFailed', { defaultValue: "Couldn't rename the page" }));
    }
  };

  const handleCreate = async (parentId: string | null) => {
    const generation = ++selectionRequestRef.current;
    const flushed = await flush();
    if (flushed === 'conflict' || flushed === 'error') return;
    try {
      const response = await teamDocumentsApiService.create(
        t('untitled', { defaultValue: 'Untitled' }),
        parentId
      );
      if (!response.done || !response.body) throw new Error('Create failed');
      await showNewPage(response.body, generation);
    } catch {
      message.error(t('actionFailed', { defaultValue: "Couldn't create the page" }));
    }
  };

  const handleDuplicate = async (id: string) => {
    const generation = ++selectionRequestRef.current;
    const flushed = await flush();
    if (flushed === 'conflict' || flushed === 'error') return;
    const page = pagesRef.current.find(item => item.id === id);
    if (!page) return;
    const copyTitle = `${page.title} ${t('copySuffix', { defaultValue: 'copy' })}`.slice(0, 500);
    try {
      const response = await projectDocumentsApiService.duplicate(id, copyTitle);
      if (!response.done || !response.body) throw new Error('Duplicate failed');
      await showNewPage(response.body, generation);
    } catch {
      message.error(t('actionFailed', { defaultValue: "Couldn't duplicate the page" }));
    }
  };

  /**
   * Adds a created or duplicated page to the sidebar, then opens it. Edits typed while the
   * request was pending are saved to the page they were made on first; if that save fails,
   * or another page was opened meanwhile, the current page stays open.
   */
  const showNewPage = async (document: IProjectDocument, generation: number) => {
    addPageToList(document);
    // A list request still in flight was sent before this page existed and would drop it.
    if (listLoadingRef.current) void loadPages();
    if (!isCurrentSelection(generation)) return;
    const flushed = await flush();
    if (!isCurrentSelection(generation)) return;
    if (flushed === 'conflict' || flushed === 'error') return;
    applyDocument(document, markClean);
    setReloadToken(value => value + 1);
    writeDocParam(document.id);
  };

  const addPageToList = (document: IProjectDocument) => {
    setPages(current => [
      ...current.filter(page => page.id !== document.id),
      {
        id: document.id,
        project_id: document.project_id,
        parent_id: document.parent_id,
        title: document.title,
        position: document.position,
        updated_at: document.updated_at,
        updated_by_name: document.updated_by_name,
        project_name: null,
        project_color: null,
      },
    ]);
  };

  const beforeMove = async () => {
    const flushed = await flush();
    if (flushed === 'titleRequired') {
      message.warning(t('titleRequiredToSave', { defaultValue: 'Add a title to save' }));
    }
    return flushed === 'saved' || flushed === 'idle';
  };

  const handleMoved = (document: IProjectDocument) => {
    applyDocument(document, markClean);
    setReloadToken(value => value + 1);
    void loadPages();
  };

  const handleSharedChange = (documentId: string, shared: boolean) => {
    setActive(current => (current?.id === documentId ? { ...current, is_shared: shared } : current));
  };

  const handleDelete = (id: string) => {
    Modal.confirm({
      title: t('deleteConfirm', { defaultValue: 'Delete this page?' }),
      content: t('deleteConfirmDescription', { defaultValue: 'Subpages are deleted with it.' }),
      okText: t('delete', { defaultValue: 'Delete' }),
      cancelText: t('cancel', { defaultValue: 'Cancel' }),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const response = await projectDocumentsApiService.remove(id);
          if (!response.done || !response.body) {
            message.error(t('actionFailed', { defaultValue: "Couldn't delete the page" }));
            return;
          }
          const deleted = new Set(response.body.deleted_ids || [id]);
          const remaining = pagesRef.current.filter(page => !deleted.has(page.id));
          setPages(remaining);
          if (activeRef.current && deleted.has(activeRef.current.id)) {
            markClean(activeRef.current);
            const next = remaining[0];
            if (next) {
              await openDocument(next.id);
            } else {
              setActive(null);
              mentionStore.set(EMPTY_MENTIONS);
              writeDocParam(null);
            }
          }
        } catch {
          message.error(t('actionFailed', { defaultValue: "Couldn't delete the page" }));
        }
      },
    });
  };

  const handleReloadConflict = () => {
    if (!conflictDocument) return;
    applyDocument(conflictDocument, markClean);
    setReloadToken(value => value + 1);
  };

  const pageActions = useDocsPageActions({
    document: active,
    pages,
    reloadToken,
    beforeMove,
    onMoved: handleMoved,
    onSharedChange: handleSharedChange,
    onRestored: document => {
      applyDocument(document, markClean);
      setReloadToken(value => value + 1);
    },
  });

  return (
    <>
      <Flex
        className="min-h-[480px] flex-col md:h-[calc(100vh-100px)] md:flex-row md:overflow-hidden"
        style={{ background: token.colorBgContainer, color: token.colorText }}
      >
        <DocsSidebar
          pages={pages}
          favoriteIds={favorites.ids}
          favoriteLoading={favorites.loading}
          favoriteError={favorites.hasError}
          onRetryFavorites={favorites.retry}
          onToggleFavorite={handleToggleFavorite}
          favoritePending={favorites.pending}
          activeId={active?.id || null}
          loading={listLoading}
          searchQuery={searchQuery}
          searchResults={searchResults}
          searching={searching}
          onSearch={setSearchQuery}
          onSelect={id => {
            setSearchQuery('');
            void openDocument(id);
          }}
          groupByProject
          canCreate={canCreate}
          onCreate={parentId => {
            void handleCreate(parentId);
          }}
          onRename={(id, nextTitle) => {
            void handleRename(id, nextTitle);
          }}
          onDuplicate={id => {
            void handleDuplicate(id);
          }}
          onDelete={handleDelete}
          onReorder={items => {
            const moved = pagesRef.current.find(page => page.id === items[0]?.id);
            if (!moved) return;
            const projectId = moved.project_id;
            const previous = pagesRef.current;
            const moves = new Map(items.map(item => [item.id, item]));
            setPages(current =>
              current.map(page => {
                const move = moves.get(page.id);
                return move ? { ...page, parent_id: move.parent_id, position: move.position } : page;
              })
            );
            void (projectId
              ? projectDocumentsApiService.reorder(projectId, items)
              : teamDocumentsApiService.reorder(items))
              .then(response => {
                if (response.done && response.body) {
                  const byId = new Map(response.body.map(page => [page.id, page]));
                  setPages(current =>
                    current.map(page => {
                      const next = byId.get(page.id);
                      if (!next) return page;
                      return {
                        ...page,
                        ...next,
                        project_name: page.project_name,
                        project_color: page.project_color,
                      };
                    })
                  );
                } else {
                  setPages(previous);
                }
              })
              .catch(() => {
                setPages(previous);
                message.error(t('actionFailed', { defaultValue: "Couldn't reorder pages" }));
              });
          }}
        />
        <Flex vertical flex={1} className="min-h-0 min-w-0">
          {listError ? (
            <div className="p-6">
              <Alert
                type="error"
                showIcon
                message={t('loadError', { defaultValue: "Couldn't load pages" })}
                action={
                  <Button size="small" onClick={() => void loadPages()}>
                    {t('retry', { defaultValue: 'Retry' })}
                  </Button>
                }
              />
            </div>
          ) : !listLoading && !active ? (
            <Flex align="center" justify="center" className="flex-1 p-8">
              <Empty
                description={t('teamEmptyDescription', {
                  defaultValue: 'Create a page, or add pages inside your projects.',
                })}
              >
                {canCreate ? (
                  <Button type="primary" onClick={() => void handleCreate(null)}>
                    {t('createPage', { defaultValue: 'Create page' })}
                  </Button>
                ) : null}
              </Empty>
            </Flex>
          ) : active ? (
            <DocsEditor
              key={`${active.id}:${reloadToken}`}
              documentId={active.id}
              pages={pages}
              onSelectPage={id => {
                void openDocument(id);
              }}
              isFavorite={favorites.ids.has(active.id)}
              isFavoriteDisabled={favorites.loading || favorites.hasError || favorites.pending.has(active.id)}
              onToggleFavorite={() => handleToggleFavorite(active.id)}
              projectId={active.project_id}
              headerLeading={pageActions.projectControl}
              headerActions={pageActions.shareButton}
              extraMenuItems={pageActions.menuItems}
              title={title}
              content={content}
              saveState={conflictDocument ? 'conflict' : saveState}
              updatedByName={active.updated_by_name}
              conflictByName={conflictDocument?.updated_by_name || null}
              onTitleChange={handleTitleChange}
              onContentChange={handleContentChange}
              onReload={handleReloadConflict}
              onRetry={retry}
            />
          ) : null}
        </Flex>
      </Flex>
      {pageActions.modals}
      {createPortal(<TaskDrawer />, document.body, 'team-docs-task-drawer')}
    </>
  );
};

const TeamDocsPage = () => {
  const { t } = useTranslation('upgrade-preview');
  const session = useAuthService().getCurrentSession();
  if (session?.entitlements && canUseFeature(session, 'project_docs')) return <TeamDocsContent />;
  const rawFeatures = t('cards.docs.features', {
    returnObjects: true,
    defaultValue: [
      'Rich-text pages & nested sub-pages',
      'Project & team-wide knowledge base',
      'Link tasks directly inside documents',
      'Shareable public & team doc links',
    ],
  });
  const features = Array.isArray(rawFeatures) ? (rawFeatures as string[]) : [];

  return (
    <div className="min-h-[480px] md:h-[calc(100vh-100px)] md:overflow-hidden">
      <FeatureUpgradePreview
        title={t('cards.docs.title', { defaultValue: 'Docs' })}
        description={t('cards.docs.description', {
          defaultValue: 'Collaborate on project specs, meeting notes, and team wikis right beside your tasks.',
        })}
        features={features}
        mockup={<DocsPreviewMockup />}
      />
    </div>
  );
};

export default TeamDocsPage;
