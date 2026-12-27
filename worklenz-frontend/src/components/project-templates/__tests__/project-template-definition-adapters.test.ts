import {
  allocateCopyName,
  stripCopyNameRoot,
} from '@/utils/template-copy-name';
import {
  createEmptyDefinitionState,
  definitionStateToPayload,
  stripColorAlpha,
  templateDetailToDefinitionState,
} from '../project-template-definition-adapters';

describe('project-template-definition-adapters', () => {
  it('strips 8-digit hex alpha suffixes', () => {
    expect(stripColorAlpha('#1890ffaa')).toBe('#1890ff');
    expect(stripColorAlpha('#1890ff')).toBe('#1890ff');
  });

  it('maps template detail into editable state with preferred name', () => {
    const state = templateDetailToDefinitionState(
      {
        name: 'Bug Tracking',
        phase_label: 'Stage',
        color_code: '#11223344',
        phases: [{ name: 'Design', color_code: '#abcdef12' }],
        status: [{ name: 'To Do', category_id: 'cat-1' } as { name: string; category_id: string }],
        labels: [{ name: 'Bug', color_code: '#ff0000' }],
        tasks: [
          {
            id: 't1',
            name: 'Report bug',
            status_name: 'To Do',
            priority_name: 'High',
            phases: [{ name: 'Design' }],
          },
        ],
      },
      'Copy of Bug Tracking'
    );

    expect(state.name).toBe('Copy of Bug Tracking');
    expect(state.phase_label).toBe('Stage');
    expect(state.color_code).toBe('#112233');
    expect(state.phases[0].name).toBe('Design');
    expect(state.phases[0].color_code).toBe('#abcdef');
    expect(state.statuses[0].category_id).toBe('cat-1');
    expect(state.tasks[0].phase_name).toBe('Design');
    expect(state.tasks[0].name).toBe('Report bug');
  });

  it('builds a save payload from editable state', () => {
    const state = createEmptyDefinitionState('My Template');
    state.phases = [{ key: 'p1', name: 'Build', color_code: '#000000' }];
    state.statuses = [
      { key: 's1', name: 'Doing', category_id: 'c1', sort_order: 0 },
    ];
    state.tasks = [
      {
        key: 'task-1',
        name: 'Implement',
        status_name: 'Doing',
        priority_name: 'Medium',
        phase_name: 'Build',
        parent_key: null,
        description: '',
        total_minutes: 30,
      },
    ];

    const payload = definitionStateToPayload(state);
    expect(payload.name).toBe('My Template');
    expect(payload.phases).toEqual([{ name: 'Build', color_code: '#000000' }]);
    expect(payload.status?.[0]).toMatchObject({
      name: 'Doing',
      category_id: 'c1',
    });
    expect(payload.tasks?.[0]).toMatchObject({
      id: 'task-1',
      name: 'Implement',
      status_name: 'Doing',
      phase_name: 'Build',
      total_minutes: 30,
    });
  });

  it('falls back to the first named status when a task has a blank status_name', () => {
    const state = createEmptyDefinitionState('My Template');
    state.statuses = [
      { key: 's1', name: 'To Do', category_id: 'c1', sort_order: 0 },
      { key: 's2', name: 'Doing', category_id: 'c1', sort_order: 1 },
    ];
    state.tasks = [
      {
        key: 'task-1',
        name: 'Copy - Define the job position',
        status_name: '',
        priority_name: 'Medium',
        phase_name: '',
        parent_key: null,
        description: '',
        total_minutes: 0,
      },
    ];

    const payload = definitionStateToPayload(state);
    expect(payload.tasks?.[0]?.status_name).toBe('To Do');
  });

  it('sends a newly added template label in the save payload', () => {
    const state = createEmptyDefinitionState('Copy of Sprint 4');
    state.labels = [
      { key: 'l1', name: '  Release  ', color_code: '#13c2c2' },
      { key: 'l2', name: '   ', color_code: '#000000' },
    ];

    const payload = definitionStateToPayload(state);
    expect(payload.labels).toEqual([{ name: 'Release', color_code: '#13c2c2' }]);
  });

  it('keeps task labels through edit and save instead of dropping them', () => {
    const state = templateDetailToDefinitionState({
      name: 'Bug Tracking',
      labels: [{ name: 'Bug', color_code: '#ff0000' }],
      tasks: [{ id: 't1', name: 'Report bug', status_name: 'To Do', labels: [{ name: 'Bug' }] }],
    });

    expect(state.tasks[0].label_names).toEqual(['Bug']);
    expect(state.tasks[0].extras?.labels).toBeUndefined();

    const payload = definitionStateToPayload(state);
    expect(payload.labels).toEqual([{ name: 'Bug', color_code: '#ff0000' }]);
    expect(payload.tasks?.[0]?.labels).toEqual([{ name: 'Bug' }]);
  });

  it('moves task labels to a renamed label and drops removed labels', () => {
    const state = templateDetailToDefinitionState({
      name: 'Bug Tracking',
      labels: [
        { name: 'Bug', color_code: '#ff0000' },
        { name: 'UI', color_code: '#00ff00' },
      ],
      tasks: [
        {
          id: 't1',
          name: 'Report bug',
          status_name: 'To Do',
          labels: [{ name: 'Bug' }, { name: 'UI' }],
        },
      ],
    });

    state.labels = [
      { ...state.labels[0], name: 'Defect' },
      { key: 'new', name: 'Bug', color_code: '#0000ff' },
    ];

    const payload = definitionStateToPayload(state);
    expect(payload.labels?.map(label => label.name)).toEqual(['Defect', 'Bug']);
    expect(payload.tasks?.[0]?.labels).toEqual([{ name: 'Defect' }]);
  });

  it('does not reattach a removed label through another label renamed to its name', () => {
    const state = templateDetailToDefinitionState({
      name: 'Bug Tracking',
      labels: [
        { name: 'Bug', color_code: '#ff0000' },
        { name: 'UI', color_code: '#00ff00' },
      ],
      tasks: [{ id: 't1', name: 'Report bug', status_name: 'To Do', labels: [{ name: 'Bug' }] }],
    });

    // Remove "Bug", then rename "UI" to "Bug".
    state.labels = [{ ...state.labels[1], name: 'Bug' }];

    const payload = definitionStateToPayload(state);
    expect(payload.labels?.map(label => label.name)).toEqual(['Bug']);
    expect(payload.tasks?.[0]?.labels).toEqual([]);
  });

  it('keeps labels that differ only by case apart', () => {
    const state = templateDetailToDefinitionState({
      name: 'Bug Tracking',
      labels: [
        { name: 'Bug', color_code: '#ff0000' },
        { name: 'bug', color_code: '#00ff00' },
      ],
      tasks: [
        { id: 't1', name: 'First', status_name: 'To Do', labels: [{ name: 'Bug' }] },
        { id: 't2', name: 'Second', status_name: 'To Do', labels: [{ name: 'bug' }] },
      ],
    });

    const payload = definitionStateToPayload(state);
    expect(payload.tasks?.[0]?.labels).toEqual([{ name: 'Bug' }]);
    expect(payload.tasks?.[1]?.labels).toEqual([{ name: 'bug' }]);
  });
});

describe('template-copy-name (frontend mirror)', () => {
  it('allocates numbered copies', () => {
    expect(stripCopyNameRoot('Copy of Temp 1 (2)')).toBe('Temp 1');
    expect(allocateCopyName('Temp 1', ['Copy of Temp 1'])).toBe('Copy of Temp 1 (2)');
  });
});
