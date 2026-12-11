import { describe, expect, it } from 'vitest';
import { resolveTaskBarColor, TaskColorRule } from './task-bar-color';

const NEUTRAL = '#8c8c8c';
const ctx = { projectColor: '#111111', neutralColor: NEUTRAL };
const full = {
  status_color: '#00aa00',
  priority_color: '#cc0000',
  phase_color: '#3b7ad4',
};

describe('resolveTaskBarColor', () => {
  it('default: the project colour, whatever the task has', () => {
    expect(resolveTaskBarColor(full, 'default', ctx)).toBe('#111111');
  });
  it('default: neutral when the project has no colour', () => {
    expect(resolveTaskBarColor(full, 'default', { neutralColor: NEUTRAL })).toBe(NEUTRAL);
  });
  it('phase: uses the task phase colour', () => {
    expect(resolveTaskBarColor(full, 'phase', ctx)).toBe('#3b7ad4');
  });
  it('phase: falls back to the project colour when the task has no phase colour', () => {
    expect(resolveTaskBarColor({ ...full, phase_color: null }, 'phase', ctx)).toBe('#111111');
    expect(resolveTaskBarColor({ ...full, phase_color: undefined }, 'phase', ctx)).toBe('#111111');
    expect(resolveTaskBarColor({ ...full, phase_color: '  ' }, 'phase', ctx)).toBe('#111111');
  });
  it('phase: neutral when there is neither phase nor project colour', () => {
    expect(
      resolveTaskBarColor({ ...full, phase_color: null }, 'phase', { neutralColor: NEUTRAL })
    ).toBe(NEUTRAL);
  });
  it('status: uses the status colour', () => {
    expect(resolveTaskBarColor(full, 'status', ctx)).toBe('#00aa00');
  });
  it('priority: uses the priority colour', () => {
    expect(resolveTaskBarColor(full, 'priority', ctx)).toBe('#cc0000');
  });
  it('none: the chart background, or black without one', () => {
    expect(resolveTaskBarColor(full, 'none', { ...ctx, noneColor: '#ffffff' })).toBe('#ffffff');
    expect(resolveTaskBarColor(full, 'none', ctx)).toBe('#000000');
  });
  it('empty field: neutral grey, not the phase or project colour', () => {
    expect(resolveTaskBarColor({ ...full, status_color: null }, 'status', ctx)).toBe(NEUTRAL);
    expect(resolveTaskBarColor({ ...full, status_color: '' }, 'status', ctx)).toBe(NEUTRAL);
    expect(resolveTaskBarColor({ ...full, priority_color: undefined }, 'priority', ctx)).toBe(NEUTRAL);
    expect(resolveTaskBarColor({}, 'status', ctx)).toBe(NEUTRAL);
  });
  it('unknown rule behaves like default', () => {
    expect(resolveTaskBarColor(full, 'bogus' as TaskColorRule, ctx)).toBe('#111111');
  });
});
