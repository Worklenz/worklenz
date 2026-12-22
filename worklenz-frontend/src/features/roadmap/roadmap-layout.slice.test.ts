// #2610: the built-in Roadmap tab's saved layout as the client sees it. The API is faked as a
// tiny server holding one row per project, so "reload" and "another member" are just a fresh
// store that fetches again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import roadmapLayoutReducer, {
  fetchRoadmapLayout,
  saveRoadmapLayout,
  undoRoadmapLayout,
} from './roadmap-layout.slice';
import roadmapLayoutPreviewReducer, {
  selectEffectiveTaskColor,
  selectSavedTaskColor,
  setPreviewTaskColor,
  getRoadmapTabKey,
} from './roadmap-layout-preview-slice';

type Row = { task_color: string; previous: string | null };
const server = { rows: new Map<string, Row>(), plan: 'Business' as 'Business' | 'Pro', role: 'manager' as 'manager' | 'member' };

const respond = (projectId: string) => {
  const row = server.rows.get(projectId);
  return { done: true, body: { task_color: row?.task_color ?? 'default', can_undo: !!row?.previous } };
};
const refuse = (message: string) => ({ done: false, body: null, message });

vi.mock('@/api/projects/project-roadmap-layout.api.service', () => ({
  default: {
    get: vi.fn(async (projectId: string) =>
      server.plan !== 'Business' ? refuse('This feature requires a Business plan') : respond(projectId)
    ),
    save: vi.fn(async (projectId: string, taskColor: string) => {
      if (server.plan !== 'Business') return refuse('This feature requires a Business plan');
      if (server.role !== 'manager') return refuse('You do not have permission to change the Roadmap layout');
      const row = server.rows.get(projectId);
      server.rows.set(projectId, { task_color: taskColor, previous: row?.task_color ?? 'default' });
      return respond(projectId);
    }),
    undo: vi.fn(async (projectId: string) => {
      if (server.plan !== 'Business') return refuse('This feature requires a Business plan');
      if (server.role !== 'manager') return refuse('You do not have permission to change the Roadmap layout');
      const row = server.rows.get(projectId);
      if (!row?.previous) return refuse('Nothing to undo');
      server.rows.set(projectId, { task_color: row.previous, previous: null });
      return respond(projectId);
    }),
  },
}));

const newClient = () =>
  configureStore({ reducer: { roadmapLayoutReducer, roadmapLayoutPreviewReducer } });
type Client = ReturnType<typeof newClient>;
const select = (c: Client, projectId = 'p1') => selectEffectiveTaskColor(c.getState() as never, projectId);

beforeEach(() => {
  server.rows.clear();
  server.plan = 'Business';
  server.role = 'manager';
});

describe('saved layout survives a reload and reaches other members', () => {
  it('manager saves; a brand-new client (reload) shows the saved rule and Undo enabled', async () => {
    const manager = newClient();
    await manager.dispatch(fetchRoadmapLayout('p1'));
    await manager.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'priority' }));
    expect(select(manager)).toBe('priority');

    const afterReload = newClient();
    expect(select(afterReload)).toBe('default'); // before the fetch finishes
    await afterReload.dispatch(fetchRoadmapLayout('p1'));
    expect(select(afterReload)).toBe('priority');
    expect(afterReload.getState().roadmapLayoutReducer.canUndo).toBe(true);
  });

  it('another member opening the project sees the manager\'s saved rule', async () => {
    const manager = newClient();
    await manager.dispatch(fetchRoadmapLayout('p1'));
    await manager.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'status' }));

    server.role = 'member';
    const member = newClient();
    await member.dispatch(fetchRoadmapLayout('p1'));
    expect(select(member)).toBe('status');
  });

  it('a project that was never saved shows the Worklenz default', async () => {
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));
    expect(select(c)).toBe('default');
    expect(c.getState().roadmapLayoutReducer.canUndo).toBe(false);
  });

  it('one project\'s layout never shows on another project', async () => {
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));
    await c.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'none' }));
    expect(select(c, 'p1')).toBe('none');
    expect(select(c, 'p2')).toBe('default');
    await c.dispatch(fetchRoadmapLayout('p2'));
    expect(select(c, 'p2')).toBe('default');
    expect(select(c, 'p1')).toBe('default'); // slice now tracks p2; p1 is not applied to p2's state
  });
});

describe('member without rights', () => {
  it('save and undo are rejected by the API and leave the client state untouched', async () => {
    server.rows.set('p1', { task_color: 'status', previous: 'default' });
    server.role = 'member';
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));

    const save = await c.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'none' }));
    expect(save.type).toBe(saveRoadmapLayout.rejected.type);
    const undo = await c.dispatch(undoRoadmapLayout({ projectId: 'p1' }));
    expect(undo.type).toBe(undoRoadmapLayout.rejected.type);

    expect(select(c)).toBe('status');
    expect(c.getState().roadmapLayoutReducer.canUndo).toBe(true);
    expect(server.rows.get('p1')).toEqual({ task_color: 'status', previous: 'default' }); // server unchanged
  });

  it('can still preview without saving, and the preview never reaches the server', async () => {
    server.role = 'member';
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));
    c.dispatch(setPreviewTaskColor({ tabKey: getRoadmapTabKey('p1'), rule: 'priority' }));
    expect(select(c)).toBe('priority');
    expect(selectSavedTaskColor(c.getState() as never, 'p1')).toBe('default');
    expect(server.rows.size).toBe(0);
  });
});

describe('Undo restores once, then disables', () => {
  it('save -> undo returns to the previous rule; the next undo is refused and state stays', async () => {
    server.rows.set('p1', { task_color: 'status', previous: null });
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));
    expect(c.getState().roadmapLayoutReducer.canUndo).toBe(false);

    await c.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'priority' }));
    expect(c.getState().roadmapLayoutReducer).toMatchObject({ taskColor: 'priority', canUndo: true });

    await c.dispatch(undoRoadmapLayout({ projectId: 'p1' }));
    expect(c.getState().roadmapLayoutReducer).toMatchObject({ taskColor: 'status', canUndo: false });

    const again = await c.dispatch(undoRoadmapLayout({ projectId: 'p1' }));
    expect(again.type).toBe(undoRoadmapLayout.rejected.type);
    expect(c.getState().roadmapLayoutReducer).toMatchObject({ taskColor: 'status', canUndo: false });
  });
});

describe('downgrade from Business', () => {
  it('the saved row is kept on the server but not applied on a lower plan', async () => {
    const business = newClient();
    await business.dispatch(fetchRoadmapLayout('p1'));
    await business.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'priority' }));

    server.plan = 'Pro';
    const downgraded = newClient();
    const res = await downgraded.dispatch(fetchRoadmapLayout('p1'));
    expect(res.type).toBe(fetchRoadmapLayout.rejected.type);
    expect(select(downgraded)).toBe('default'); // not applied
    expect(downgraded.getState().roadmapLayoutReducer.loaded).toBe(true); // and does not hang loading
    expect(server.rows.get('p1')).toEqual({ task_color: 'priority', previous: 'default' }); // kept
  });

  it('saving and undoing are refused while downgraded and do not change the kept row', async () => {
    server.rows.set('p1', { task_color: 'priority', previous: 'default' });
    server.plan = 'Pro';
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));
    expect((await c.dispatch(saveRoadmapLayout({ projectId: 'p1', taskColor: 'none' }))).type).toBe(saveRoadmapLayout.rejected.type);
    expect((await c.dispatch(undoRoadmapLayout({ projectId: 'p1' }))).type).toBe(undoRoadmapLayout.rejected.type);
    expect(server.rows.get('p1')).toEqual({ task_color: 'priority', previous: 'default' });
  });

  it('upgrading again restores the saved rule, including Undo', async () => {
    server.rows.set('p1', { task_color: 'priority', previous: 'default' });
    server.plan = 'Pro';
    await newClient().dispatch(fetchRoadmapLayout('p1'));

    server.plan = 'Business';
    const c = newClient();
    await c.dispatch(fetchRoadmapLayout('p1'));
    expect(select(c)).toBe('priority');
    expect(c.getState().roadmapLayoutReducer.canUndo).toBe(true);
  });
});
