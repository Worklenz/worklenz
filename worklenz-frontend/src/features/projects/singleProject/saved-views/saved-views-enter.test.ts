import { describe, expect, it, vi } from 'vitest';
import { enterSavedView } from './saved-views.slice';

// The task list already matching the view keeps these tests to the option check.
vi.mock('./saved-view-config', () => ({
  serializeSavedViewConfig: () => ({}),
  areSavedViewConfigsEqual: () => true,
}));

interface Options {
  members?: string[];
  labels?: string[];
  taskAssignees?: { id: string }[];
  taskLabels?: { id: string }[];
}

const enter = async ({
  members = [],
  labels = [],
  taskAssignees = [],
  taskLabels = [],
}: Options) => {
  const getState = () => ({
    savedViewsReducer: {
      activeViewId: 'view-a',
      views: [{ id: 'view-a', config: { members, labels } }],
    },
    taskReducer: { taskAssignees, labels: taskLabels },
  });

  return enterSavedView({ projectId: 'project-a', viewId: 'view-a' })(
    vi.fn() as never,
    getState as never,
    undefined
  );
};

describe('enterSavedView result', () => {
  it('reports the view as applied when the lists it filters on are loaded', async () => {
    const result = await enter({
      members: ['m1'],
      labels: ['l1'],
      taskAssignees: [{ id: 'm1' }],
      taskLabels: [{ id: 'l1' }],
    });

    expect(result.payload).toBe(true);
  });

  it('reports the view as applied when it has no member or label filters', async () => {
    expect((await enter({})).payload).toBe(true);
  });

  it('reports the view as not applied when members failed to load', async () => {
    expect((await enter({ members: ['m1'] })).payload).toBe(false);
  });

  it('reports the view as not applied when labels failed to load', async () => {
    expect((await enter({ labels: ['l1'] })).payload).toBe(false);
  });
});
