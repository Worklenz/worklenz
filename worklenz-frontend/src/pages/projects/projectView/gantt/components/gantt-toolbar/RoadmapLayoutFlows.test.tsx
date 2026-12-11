import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import roadmapLayoutPreviewReducer, {
  getRoadmapTabKey,
  selectEffectiveTaskColor,
  selectSavedTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import roadmapLayoutReducer, { fetchRoadmapLayout } from '@/features/roadmap/roadmap-layout.slice';
import savedViewsReducer, { fetchSavedViews } from '@/features/projects/singleProject/saved-views/saved-views.slice';
import RoadmapLayoutControl from './RoadmapLayoutControl';

// A small in-memory stand-in for the P2 endpoints, with the same save / undo semantics.
const server = vi.hoisted(() => ({
  layout: { task_color: 'default', previous: null as string | null },
  views: [] as any[],
  me: 'manager',
  reset() {
    this.layout = { task_color: 'default', previous: null };
    this.views = [];
  },
}));
const layoutBody = () => ({ task_color: server.layout.task_color, can_undo: server.layout.previous !== null });

vi.mock('@/api/projects/project-roadmap-layout.api.service', () => ({
  default: {
    get: async () => ({ done: true, body: layoutBody() }),
    save: async (_p: string, color: string) => {
      server.layout = { task_color: color, previous: server.layout.task_color };
      return { done: true, body: layoutBody() };
    },
    undo: async () => {
      server.layout = { task_color: server.layout.previous as string, previous: null };
      return { done: true, body: layoutBody() };
    },
  },
}));
vi.mock('@/api/projects/project-saved-views.api.service', () => ({
  default: {
    list: async () => ({ done: true, body: server.views }),
    createRoadmapView: async (_p: string, body: any) => {
      const view = { id: `v${server.views.length + 1}`, ...body, can_undo: false, created_by: server.me };
      server.views.push(view);
      return { done: true, body: view };
    },
    updateRoadmapView: async () => ({ done: false, message: 'unused' }),
    undoRoadmapView: async () => ({ done: false, message: 'unused' }),
  },
}));

const who = vi.hoisted(() => ({ manager: true }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: () => ({ id: server.me }),
    isOwnerOrAdmin: () => who.manager,
  }),
}));
vi.mock('@/hooks/useProjectPermissions', () => ({ useProjectPermissions: () => ({ isProjectManager: false }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/features/admin-center/admin-center.slice', () => ({ openUpgradeModal: () => ({ type: 'noop' }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, o?: { defaultValue?: string }) => o?.defaultValue ?? _k }),
}));

const mount = async (tabId?: string) => {
  const store = configureStore({
    reducer: {
      roadmapLayoutPreviewReducer,
      roadmapLayoutReducer,
      savedViewsReducer,
      projectReducer: (s = {}) => ({ project: { is_guest: false } }),
    },
    middleware: gdm => gdm({ serializableCheck: false, immutableCheck: false }),
  });
  await store.dispatch(fetchSavedViews('p1'));
  await store.dispatch(fetchRoadmapLayout('p1'));
  render(
    <Provider store={store}>
      <MemoryRouter>
        <RoadmapLayoutControl projectId="p1" tabId={tabId} />
      </MemoryRouter>
    </Provider>
  );
  fireEvent.click(screen.getByRole('button', { name: /layout$/i }));
  await screen.findByText('Layout options');
  return store;
};
const btn = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const pick = async (title: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByTitle(title));
};
const SAVE = /^(?:\w+\s+)?save$/i; // icon label + "Save"
const UNDO = /undo last save/i;

describe('flow 1: manager saves Priority, then undoes', () => {
  beforeEach(() => {
    server.reset();
    server.me = 'manager';
    who.manager = true;
  });

  it('walks save -> undo on the built-in Roadmap tab', async () => {
    const store = await mount();
    // Fresh tab: nothing to save, nothing to undo.
    expect(btn(SAVE).disabled).toBe(true);
    expect(btn(UNDO).disabled).toBe(true);

    await pick('Priority');
    await waitFor(() => expect(btn(SAVE).disabled).toBe(false));
    fireEvent.click(btn(SAVE));

    // Saved: the rule is now the saved one, Save is off again, Undo is available.
    await waitFor(() => expect(btn(UNDO).disabled).toBe(false));
    expect(server.layout.task_color).toBe('priority');
    expect(selectEffectiveTaskColor(store.getState(), 'p1')).toBe('priority');
    await waitFor(() => expect(btn(SAVE).disabled).toBe(true));

    fireEvent.click(btn(UNDO));
    // Undone: back to the previous rule for everyone; Undo is spent.
    await waitFor(() => expect(btn(UNDO).disabled).toBe(true));
    expect(server.layout.task_color).toBe('default');
    expect(selectEffectiveTaskColor(store.getState(), 'p1')).toBe('default');
    expect(store.getState().roadmapLayoutPreviewReducer.byTab[getRoadmapTabKey('p1')]).toBeUndefined();
  });
});

describe('flow 2: member saves a personal "My status view"', () => {
  beforeEach(() => {
    server.reset();
    server.me = 'member';
    who.manager = false;
  });

  it('previews on the built-in tab, cannot save it, saves as a personal tab', async () => {
    const store = await mount();
    await pick('Status');
    await waitFor(() => expect(selectEffectiveTaskColor(store.getState(), 'p1')).toBe('status'));
    // No right to change the shared layout.
    expect(btn(SAVE).disabled).toBe(true);
    expect(btn(UNDO).disabled).toBe(true);

    fireEvent.click(btn(/save as new tab/i));
    expect((await screen.findByTestId('save-as-new-tab-visibility')).textContent).toBe(
      'Only you will see this tab.'
    );
    fireEvent.change(screen.getByLabelText('Tab name'), { target: { value: 'My status view' } });
    fireEvent.click(btn(/create tab/i));

    await waitFor(() => expect(server.views).toHaveLength(1));
    expect(server.views[0]).toMatchObject({
      name: 'My status view',
      base_view: 'roadmap',
      visibility: 'personal',
      config: { version: 1, task_color: 'status' },
    });
    // The built-in tab's saved layout was not touched.
    expect(server.layout).toEqual({ task_color: 'default', previous: null });
    await waitFor(() => expect(store.getState().savedViewsReducer.roadmapViews).toHaveLength(1));
    // The new tab shows its own saved rule.
    expect(selectEffectiveTaskColor(store.getState(), 'p1', 'v1')).toBe('status');
    expect(selectSavedTaskColor(store.getState(), 'p1')).toBe('default');
  });
});
