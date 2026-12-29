import { describe, expect, it } from 'vitest';

import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import {
  classifyProjectLoadResult,
  resolveGroupingType,
  resolveProjectGroupBy,
} from './projectLoadResult';

describe('classifyProjectLoadResult', () => {
  it('redirects when the settled promise itself was rejected', () => {
    expect(
      classifyProjectLoadResult({
        status: 'rejected',
        reason: new Error('network error'),
      })
    ).toEqual({ kind: 'redirect' });
  });

  it('redirects when fulfilled value is missing or not an object', () => {
    expect(classifyProjectLoadResult({ status: 'fulfilled', value: null })).toEqual({
      kind: 'redirect',
    });
    expect(classifyProjectLoadResult({ status: 'fulfilled', value: undefined })).toEqual({
      kind: 'redirect',
    });
  });

  it('returns forbidden redirect with server message for rejected 403 action', () => {
    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/rejected',
          payload: { statusCode: 403, message: 'Forbidden by server' },
        },
      })
    ).toEqual({
      kind: 'redirect',
      error: 'forbidden',
      serverMessage: 'Forbidden by server',
    });
  });

  it('returns forbidden redirect without serverMessage when 403 message is absent or empty', () => {
    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/rejected',
          payload: { statusCode: 403 },
        },
      })
    ).toEqual({
      kind: 'redirect',
      error: 'forbidden',
    });

    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/rejected',
          payload: { statusCode: 403, message: '' },
        },
      })
    ).toEqual({
      kind: 'redirect',
      error: 'forbidden',
    });
  });

  it('returns failed redirect for non-403 rejected Redux actions', () => {
    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/rejected',
          payload: { statusCode: 500, message: 'Internal error' },
        },
      })
    ).toEqual({
      kind: 'redirect',
      error: 'failed',
    });

    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/rejected',
        },
      })
    ).toEqual({
      kind: 'redirect',
      error: 'failed',
    });
  });

  it('redirects when fulfilled action has no payload', () => {
    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/fulfilled',
          payload: null,
        },
      })
    ).toEqual({ kind: 'redirect' });

    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/fulfilled',
        },
      })
    ).toEqual({ kind: 'redirect' });
  });

  it('returns ok with project data when fulfilled with payload', () => {
    const project: IProjectViewModel = {
      id: 'proj-1',
      name: 'Alpha',
      task_list_group_by: 'priority',
      board_group_by: 'assignee',
    };

    expect(
      classifyProjectLoadResult({
        status: 'fulfilled',
        value: {
          type: 'project/getProject/fulfilled',
          payload: project,
        },
      })
    ).toEqual({
      kind: 'ok',
      project,
    });
  });
});

describe('resolveProjectGroupBy', () => {
  it('validates grouping types and falls back to status', () => {
    expect(resolveGroupingType('priority')).toBe('priority');
    expect(resolveGroupingType('phase')).toBe('phase');
    expect(resolveGroupingType('assignee')).toBe('assignee');
    expect(resolveGroupingType('status')).toBe('status');
    expect(resolveGroupingType('invalid')).toBe('status');
    expect(resolveGroupingType(undefined)).toBe('status');
  });

  it('resolves both task list and board grouping from project data', () => {
    expect(
      resolveProjectGroupBy({
        task_list_group_by: 'phase',
        board_group_by: 'priority',
      })
    ).toEqual({
      taskListGroupBy: 'phase',
      boardGroupBy: 'priority',
    });

    expect(resolveProjectGroupBy(null)).toEqual({
      taskListGroupBy: 'status',
      boardGroupBy: 'status',
    });
  });
});
