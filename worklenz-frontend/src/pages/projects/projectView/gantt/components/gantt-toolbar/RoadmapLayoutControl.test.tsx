import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import roadmapLayoutPreviewReducer, {
  getRoadmapTabKey,
  selectPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import RoadmapLayoutControl from './RoadmapLayoutControl';

const state = vi.hoisted(() => ({ allowed: true }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => state.allowed }));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  openUpgradeModal: (variant: string, source: string) => ({ type: 'upgrade', payload: variant, meta: { source } }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, o: { defaultValue: string }) => o.defaultValue }),
}));

const makeStore = () =>
  configureStore({ reducer: { roadmapLayoutPreviewReducer: roadmapLayoutPreviewReducer } });

const setup = () => {
  const store = makeStore();
  const dispatch = vi.spyOn(store, 'dispatch');
  render(
    <Provider store={store}>
      <RoadmapLayoutControl projectId="p1" />
    </Provider>
  );
  return { store, dispatch };
};

describe('RoadmapLayoutControl', () => {
  beforeEach(() => {
    state.allowed = true;
  });

  it('opens the "Layout options" panel with Worklenz default preselected', async () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole('button', { name: /layout/i }));
    expect(await screen.findByText('Layout options')).toBeTruthy();
    expect(screen.getByText('Task colour')).toBeTruthy();
    expect(screen.getAllByText('Worklenz default').length).toBeGreaterThan(0);
    expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p1'))).toBe('default');
  });

  it('changing the dropdown updates the unsaved preview for this tab only', async () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole('button', { name: /layout/i }));
    await screen.findByText('Layout options');
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByTitle('Priority'));
    await waitFor(() =>
      expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p1'))).toBe('priority')
    );
    expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p1', 'other'))).toBe('default');
    expect(selectPreviewTaskColor(store.getState(), getRoadmapTabKey('p2'))).toBe('default');
  });

  it('below Business, the button still shows but opens the upgrade prompt, not the panel', async () => {
    state.allowed = false;
    const { dispatch } = setup();
    fireEvent.click(screen.getByRole('button', { name: /layout/i }));
    expect(await screen.findByText('Business plan required')).toBeTruthy();
    expect(screen.queryByText('Task colour')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /upgrade to business/i }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'upgrade', meta: { source: 'roadmap_layout_gate' } })
    );
  });
});
