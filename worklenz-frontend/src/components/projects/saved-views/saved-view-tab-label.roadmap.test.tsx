import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import savedViewsReducer from '@/features/projects/singleProject/saved-views/saved-views.slice';
import { SavedViewTabLabel } from './saved-view-tab-label';
import {
  RoadmapActor,
  canEditRoadmapTab,
} from '@/utils/roadmap-layout-permissions';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_k: string, o?: { defaultValue?: string }) => o?.defaultValue ?? _k }),
}));

const actor = (over: Partial<RoadmapActor>): RoadmapActor => ({
  userId: 'me',
  isGuest: false,
  isOwnerOrAdmin: false,
  isProjectManager: false,
  ...over,
});

const renderLabel = (who: RoadmapActor, view: { visibility: 'shared' | 'personal'; created_by: string }) => {
  const store = configureStore({ reducer: { savedViewsReducer } });
  render(
    <Provider store={store}>
      <SavedViewTabLabel
        view={{ id: 'v1', name: 'By priority', base_view: 'roadmap', visibility: view.visibility }}
        projectId="p1"
        isActive
        canEdit={canEditRoadmapTab(who, { visibility: view.visibility, created_by: view.created_by })}
        onDeleted={() => undefined}
      />
    </Provider>
  );
};

const hasOptions = () => !!screen.queryByRole('button', { name: 'Tab options' });

describe('Roadmap tab: rename / delete menu per role', () => {
  it('shared tab: owner/admin and project manager see it, a plain member does not', () => {
    renderLabel(actor({ isOwnerOrAdmin: true }), { visibility: 'shared', created_by: 'x' });
    expect(hasOptions()).toBe(true);
  });
  it('shared tab: project manager sees it', () => {
    renderLabel(actor({ isProjectManager: true }), { visibility: 'shared', created_by: 'x' });
    expect(hasOptions()).toBe(true);
  });
  it('shared tab: member does not', () => {
    renderLabel(actor({}), { visibility: 'shared', created_by: 'x' });
    expect(screen.getByText('By priority')).toBeTruthy();
    expect(hasOptions()).toBe(false);
  });
  it('personal tab: its creator sees it, even as a plain member', () => {
    renderLabel(actor({}), { visibility: 'personal', created_by: 'me' });
    expect(hasOptions()).toBe(true);
  });
});
