import { useCallback, useEffect, useRef, useState } from 'react';

import { publicDocumentsApiService } from '@/api/projects/docs/public-documents.api.service';
import { mentionStore } from '@/pages/projects/project-view-1/docs/mention-store';
import { DocsSaveState } from '@/pages/projects/project-view-1/docs/use-docs-autosave';
import { IPublicDocument, ISectionDocument } from '@/types/project/project-documents.types';

const SAVE_DELAY = 800;

export type PublicLoadState = 'loading' | 'ready' | 'unavailable' | 'error';

/** Loads a shared page and, for an edit link, saves anonymous changes one at a time. */
export const usePublicDocument = (token: string) => {
  const [loadState, setLoadState] = useState<PublicLoadState>('loading');
  const [document, setDocument] = useState<IPublicDocument | null>(null);
  const [title, setTitle] = useState('');
  const [saveState, setSaveState] = useState<DocsSaveState>('saved');
  /** The link stopped allowing edits while the page was open. */
  const [revoked, setRevoked] = useState(false);
  const [version, setVersion] = useState(0);

  const draftRef = useRef<{ title: string; content: ISectionDocument } | null>(null);
  const updatedAtRef = useRef('');
  const dirtyRef = useRef(false);
  const blockedRef = useRef(false);
  const savingRef = useRef(false);
  const timerRef = useRef<number | undefined>(undefined);
  const generationRef = useRef(0);

  const show = useCallback((next: IPublicDocument) => {
    mentionStore.set(next.mentions);
    draftRef.current = { title: next.title, content: next.content };
    updatedAtRef.current = next.updated_at;
    dirtyRef.current = false;
    blockedRef.current = false;
    setDocument(next);
    setTitle(next.title);
    setSaveState('saved');
    setRevoked(false);
    setVersion(value => value + 1);
    setLoadState('ready');
  }, []);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    window.clearTimeout(timerRef.current);
    setLoadState('loading');
    const result = await publicDocumentsApiService.get(token);
    if (generation !== generationRef.current) return;
    if (result.status === 'ok') show(result.document);
    else setLoadState(result.status === 'unavailable' ? 'unavailable' : 'error');
  }, [token, show]);

  useEffect(() => {
    void load();
    return () => {
      generationRef.current += 1;
      window.clearTimeout(timerRef.current);
    };
  }, [load]);

  const save = useCallback(async () => {
    window.clearTimeout(timerRef.current);
    const draft = draftRef.current;
    if (savingRef.current || blockedRef.current || !dirtyRef.current || !draft) return;
    // An empty title is not saved, and says so; the next keystroke schedules another attempt.
    if (!draft.title.trim()) {
      setSaveState('titleRequired');
      return;
    }
    const generation = generationRef.current;
    savingRef.current = true;
    dirtyRef.current = false;
    setSaveState('saving');
    const result = await publicDocumentsApiService.update(token, {
      expected_updated_at: updatedAtRef.current,
      title: draft.title.trim(),
      content: draft.content,
    });
    savingRef.current = false;
    if (generation !== generationRef.current) return;

    if (result.status === 'ok') {
      updatedAtRef.current = result.document.updated_at;
      if (dirtyRef.current) void save();
      else setSaveState('saved');
      return;
    }
    // Unsaved text stays in the editor in every failure case.
    dirtyRef.current = true;
    if (result.status === 'error') {
      setSaveState('error');
      return;
    }
    blockedRef.current = true;
    if (result.status === 'unavailable') {
      setRevoked(true);
      setSaveState('error');
    } else {
      setSaveState('conflict');
    }
  }, [token]);

  const change = useCallback(
    (next: Partial<{ title: string; content: ISectionDocument }>) => {
      if (!draftRef.current || blockedRef.current) return;
      draftRef.current = { ...draftRef.current, ...next };
      dirtyRef.current = true;
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => void save(), SAVE_DELAY);
    },
    [save]
  );

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || savingRef.current) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  return {
    loadState,
    document,
    title,
    saveState,
    revoked,
    version,
    reload: load,
    retry: () => void save(),
    changeTitle: (value: string) => {
      setTitle(value);
      change({ title: value });
    },
    changeContent: (content: ISectionDocument) => change({ content }),
  };
};
