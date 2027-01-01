import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import roadmapLayoutPreviewReducer, {
  getRoadmapTabKey,
  selectPreviewOverride,
  selectPreviewTaskColor,
  setPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import roadmapLayoutReducer, { fetchRoadmapLayout } from '@/features/roadmap/roadmap-layout.slice';
import savedViewsReducer, { fetchSavedViews } from '@/features/projects/singleProject/saved-views/saved-views.slice';
import RoadmapLayoutControl from './RoadmapLayoutControl';

const env = vi.hoisted(() => ({
  allowed: true,
  ownerOrAdmin: true,
  projectManager: false,
  guest: false,
  userId: 'me',
}));
const api = vi.hoisted(() => ({
  layoutGet: vi.fn(),
  layoutSave: vi.fn(),
  layoutUndo: vi.fn(),
  list: vi.fn(),
  createRoadmapView: vi.fn(),
  updateRoadmapView: vi.fn(),
  undoRoadmapView: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: () => ({ id: env.userId }),
    isOwnerOrAdmin: () => env.ownerOrAdmin,
  }),
}));
vi.mock('@/hooks/useProjectPermissions', () => ({
  useProjectPermissions: () => ({ isProjectManager: env.projectManager }),
}));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => env.allowed }));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  openUpgradeModal: (variant: string, source: string) => ({ type: 'upgrade', payload: variant, meta: { source } }),
}));
vi.mock('@/api/projects/project-roadmap-layout.api.service', () => ({
  default: { get: api.layoutGet, save: api.layoutSave, undo: api.layoutUndo },
}));
vi.mock('@/api/projects/project-saved-views.api.service', () => ({
  default: {
    list: api.list,
    createRoadmapView: api.createRoadmapView,
    updateRoadmapView: api.updateRoadmapView,
    undoRoadmapView: api.undoRoadmapView,
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, o?: { defaultValue?: string; max?: number }) =>
      (o?.defaultValue ?? _k).replace('{{max}}', String(o?.max ?? '')),
  }),
}));

const ok = <T,>(body: T) => ({ done: true, body });

const makeStore = () =>
  configureStore({
    reducer: {
      roadmapLayoutPreviewReducer,
      roadmapLayoutReducer,
      savedViewsReducer,
      projectReducer: (state: { project: { is_guest: boolean } } = { project: { is_guest: false } }) => ({
        project: { is_guest: env.guest },
      }),
    },
    middleware: gdm => gdm({ serializableCheck: false, immutableCheck: false }),
  });

const setup = async (props: { tabId?: string } = {}, layout = { task_color: 'default', can_undo: false }) => {
  api.layoutGet.mockResolvedValue(ok(layout));
  const store = makeStore();
  api.list.mockResolvedValue(ok([]));
  await store.dispatch(fetchSavedViews('p1'));
  await store.dispatch(fetchRoadmapLayout('p1'));
  const view = render(
    <Provider store={store}>
      <MemoryRouter>
        <RoadmapLayoutControl projectId="p1" {...props} />
      </MemoryRouter>
    </Provider>
  );
  return { store, ...view };
};

const openPanel = async () => {
  fireEvent.click(screen.getByRole('button', { name: /layout$/i }));
  await screen.findByText('Layout options');
};
const pickRule = async (title: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(await screen.findByTitle(title));
};
const btn = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('RoadmapLayoutControl', () => {
  beforeEach(() => {
    Object.assign(env, { allowed: true, ownerOrAdmin: true, projectManager: false, guest: false, userId: 'me' });
    Object.values(api).forEach(fn => fn.mockReset());
  });

  it('opens the "Layout options" panel with Worklenz default preselected', async () => {
    const { store } = await setup();
    await openPanel();
    expect(screen.getByText('Task colour')).toBeTruthy();
    expect(screen.getAllByText('Worklenz default').length).toBeGreaterThan(0);
    expect(selectPreviewOverride(store.getState(), getRoadmapTabKey('p1'))).toBeUndefined();
  });

  it('changing the dropdown updates the unsaved preview for this tab only', async () => {
    const { store } = await setup();
    await openPanel();
    await pickRule('Priority');
    await waitFor(() =>
      expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p1'))).toBe('priority')
    );
    expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p1', 'other'))).toBe('default');
    expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p2'))).toBe('default');
  });

  it('below Business, the button still shows but opens the upgrade prompt, not the panel', async () => {
    env.allowed = false;
    await setup();
    fireEvent.click(screen.getByRole('button', { name: /layout$/i }));
    expect(await screen.findByText('Business plan required')).toBeTruthy();
    expect(screen.queryByText('Task colour')).toBeNull();
  });

  describe('Save / Undo last save', () => {
    it('Save is disabled until the preview differs from the saved rule', async () => {
      await setup();
      await openPanel();
      expect(btn(/^save\s+save$/i).disabled).toBe(true);
      await pickRule('Priority');
      await waitFor(() => expect(btn(/^save\s+save$/i).disabled).toBe(false));
      // Choosing the saved rule again makes the preview equal to it: disabled once more.
      await pickRule('Worklenz default');
      await waitFor(() => expect(btn(/^save\s+save$/i).disabled).toBe(true));
    });

    it('Undo last save is disabled on a tab that was never saved', async () => {
      await setup({}, { task_color: 'default', can_undo: false });
      await openPanel();
      expect(btn(/undo last save/i).disabled).toBe(true);
    });

    it('Undo last save is enabled after a save, and disabled again after the undo', async () => {
      await setup({}, { task_color: 'priority', can_undo: true });
      await openPanel();
      expect(btn(/undo last save/i).disabled).toBe(false);
      api.layoutUndo.mockResolvedValue(ok({ task_color: 'default', can_undo: false }));
      fireEvent.click(btn(/undo last save/i));
      await waitFor(() => expect(btn(/undo last save/i).disabled).toBe(true));
      expect(api.layoutUndo).toHaveBeenCalledWith('p1');
    });

    it('saving the built-in tab sends the previewed rule and clears the preview', async () => {
      const { store } = await setup();
      await openPanel();
      await pickRule('Priority');
      await waitFor(() => expect(btn(/^save\s+save$/i).disabled).toBe(false));
      api.layoutSave.mockResolvedValue(ok({ task_color: 'priority', can_undo: true }));
      fireEvent.click(btn(/^save\s+save$/i));
      await waitFor(() => expect(api.layoutSave).toHaveBeenCalledWith('p1', 'priority'));
      await waitFor(() => expect(btn(/undo last save/i).disabled).toBe(false));
      expect(selectPreviewOverride(store.getState(), getRoadmapTabKey('p1'))).toBeUndefined();
    });

    it('a plain member cannot save or undo the built-in tab, but can still preview', async () => {
      Object.assign(env, { ownerOrAdmin: false, projectManager: false });
      const { store, unmount } = await setup({}, { task_color: 'default', can_undo: true });
      await openPanel();
      await pickRule('Status');
      await waitFor(() =>
        expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p1'))).toBe('status')
      );
      expect(btn(/^save\s+save$/i).disabled).toBe(true);
      expect(btn(/undo last save/i).disabled).toBe(true);
      expect(btn(/save as new tab/i).disabled).toBe(false);
      // Leaving the tab discards the member's preview.
      unmount();
      expect(selectPreviewOverride(store.getState(), getRoadmapTabKey('p1'))).toBeUndefined();
    });

    it('a manager keeps an unsaved preview when leaving the tab', async () => {
      const { store, unmount } = await setup();
      store.dispatch(setPreviewTaskColor({ tabKey: getRoadmapTabKey('p1'), rule: 'status' }));
      unmount();
      expect(selectPreviewOverride(store.getState(), getRoadmapTabKey('p1'))).toBe('status');
    });
  });

  describe('Save as new tab', () => {
    it('managers are told the tab is visible to the whole project', async () => {
      await setup();
      await openPanel();
      fireEvent.click(btn(/save as new tab/i));
      expect((await screen.findByTestId('save-as-new-tab-visibility')).textContent).toBe(
        'This tab will be visible to the whole project.'
      );
    });

    it('other members are told only they will see it', async () => {
      Object.assign(env, { ownerOrAdmin: false, projectManager: false });
      await setup();
      await openPanel();
      fireEvent.click(btn(/save as new tab/i));
      expect((await screen.findByTestId('save-as-new-tab-visibility')).textContent).toBe(
        'Only you will see this tab.'
      );
    });

    it('requires a name and rejects one already used by a visible tab', async () => {
      await setup();
      await openPanel();
      fireEvent.click(btn(/save as new tab/i));
      const input = await screen.findByLabelText('Tab name');
      fireEvent.click(btn(/create tab/i));
      expect(await screen.findByText('Enter a name for the tab.')).toBeTruthy();
      fireEvent.change(input, { target: { value: ' roadmap ' } }); // the built-in tab's name
      expect(await screen.findByText('You already have a Roadmap tab with this name.')).toBeTruthy();
      expect(api.createRoadmapView).not.toHaveBeenCalled();
    });

    it("shows the server's error, e.g. the 3-tab limit, and keeps the dialog open", async () => {
      await setup();
      await openPanel();
      fireEvent.click(btn(/save as new tab/i));
      fireEvent.change(await screen.findByLabelText('Tab name'), { target: { value: 'By priority' } });
      api.createRoadmapView.mockRejectedValue(
        new Error('A project can have up to 3 Roadmap tabs. Delete one to add another.')
      );
      // The service rejecting with an Error becomes the thunk's string payload.
      fireEvent.click(btn(/create tab/i));
      expect(
        await screen.findByText('A project can have up to 3 Roadmap tabs. Delete one to add another.')
      ).toBeTruthy();
      expect(screen.getByLabelText('Tab name')).toBeTruthy();
    });

    it('creates a tab from the previewed rule and leaves the source tab alone', async () => {
      const { store } = await setup();
      await openPanel();
      await pickRule('Priority');
      fireEvent.click(btn(/save as new tab/i));
      fireEvent.change(await screen.findByLabelText('Tab name'), { target: { value: 'By priority' } });
      api.createRoadmapView.mockResolvedValue(
        ok({
          id: 'v9', project_id: 'p1', name: 'By priority', base_view: 'roadmap', visibility: 'shared',
          config: { version: 1, task_color: 'priority' }, can_undo: false, sort_order: 0,
          created_by: 'me', created_by_name: 'Me', created_at: '', updated_at: '',
        })
      );
      fireEvent.click(btn(/create tab/i));
      await waitFor(() =>
        expect(api.createRoadmapView).toHaveBeenCalledWith('p1', {
          name: 'By priority',
          base_view: 'roadmap',
          visibility: 'shared',
          config: { version: 1, task_color: 'priority' },
        })
      );
      // The tab it was created from kept its saved layout (never written) and its own preview.
      expect(api.layoutSave).not.toHaveBeenCalled();
      expect(store.getState().roadmapLayoutReducer.taskColor).toBe('default');
      await waitFor(() => expect(store.getState().savedViewsReducer.roadmapViews).toHaveLength(1));
    });
  });
});
