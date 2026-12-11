import { describe, expect, it } from 'vitest';
import {
  RoadmapActor,
  canCreateRoadmapTab,
  canEditRoadmapTab,
  canManageSharedRoadmap,
  isSaveEnabled,
  isUndoEnabled,
  newRoadmapTabVisibility,
  validateRoadmapTabName,
} from './roadmap-layout-permissions';

const actor = (over: Partial<RoadmapActor> = {}): RoadmapActor => ({
  userId: 'u1',
  isGuest: false,
  isOwnerOrAdmin: false,
  isProjectManager: false,
  ...over,
});
const owner = actor({ isOwnerOrAdmin: true });
const pm = actor({ isProjectManager: true });
const member = actor();
const guest = actor({ isGuest: true, isProjectManager: true });

const shared = { visibility: 'shared' as const, created_by: 'someone' };
const personalOf = (id: string) => ({ visibility: 'personal' as const, created_by: id });

describe('who may save the built-in tab and shared tabs', () => {
  it.each([
    ['owner/admin', owner, true],
    ['project manager', pm, true],
    ['member', member, false],
    ['guest', guest, false],
  ])('%s -> %s', (_label, who, expected) => {
    expect(canManageSharedRoadmap(who)).toBe(expected);
    expect(canEditRoadmapTab(who)).toBe(expected); // built-in tab
    expect(canEditRoadmapTab(who, shared)).toBe(expected);
  });

  it('personal tab: only its creator, admins and managers included', () => {
    expect(canEditRoadmapTab(member, personalOf('u1'))).toBe(true);
    expect(canEditRoadmapTab(owner, personalOf('other'))).toBe(false);
    expect(canEditRoadmapTab(pm, personalOf('other'))).toBe(false);
    expect(canEditRoadmapTab(actor({ isGuest: true }), personalOf('u1'))).toBe(false);
  });
});

describe('Save enable rule', () => {
  it('needs both the right to save and a preview that differs from the saved rule', () => {
    expect(isSaveEnabled({ canSave: true, previewRule: 'priority', savedRule: 'default' })).toBe(true);
    expect(isSaveEnabled({ canSave: true, previewRule: 'default', savedRule: 'default' })).toBe(false);
    expect(isSaveEnabled({ canSave: false, previewRule: 'priority', savedRule: 'default' })).toBe(false);
  });
  it('is off while a request is running', () => {
    expect(isSaveEnabled({ canSave: true, previewRule: 'status', savedRule: 'default', busy: true })).toBe(false);
  });
});

describe('Undo last save enable rule', () => {
  it('is disabled on a tab never saved, or after an undo (can_undo false)', () => {
    expect(isUndoEnabled({ canSave: true, canUndo: false })).toBe(false);
  });
  it('is enabled when there is something to restore and the user may save', () => {
    expect(isUndoEnabled({ canSave: true, canUndo: true })).toBe(true);
    expect(isUndoEnabled({ canSave: false, canUndo: true })).toBe(false);
    expect(isUndoEnabled({ canSave: true, canUndo: true, busy: true })).toBe(false);
  });
});

describe('new tab visibility', () => {
  it('managers create shared tabs, other members personal ones, guests none', () => {
    expect(newRoadmapTabVisibility(owner)).toBe('shared');
    expect(newRoadmapTabVisibility(pm)).toBe('shared');
    expect(newRoadmapTabVisibility(member)).toBe('personal');
    expect(canCreateRoadmapTab(member)).toBe(true);
    expect(canCreateRoadmapTab(guest)).toBe(false);
  });
});

describe('tab name validation', () => {
  const names = ['Roadmap', 'By priority'];
  it('is required', () => {
    expect(validateRoadmapTabName('', names)).toBe('required');
    expect(validateRoadmapTabName('   ', names)).toBe('required');
  });
  it('is unique among visible tabs, ignoring case and surrounding spaces', () => {
    expect(validateRoadmapTabName(' by PRIORITY ', names)).toBe('duplicate');
    expect(validateRoadmapTabName('roadmap', names)).toBe('duplicate');
    expect(validateRoadmapTabName('My status view', names)).toBeNull();
  });
  it('is at most 100 characters', () => {
    expect(validateRoadmapTabName('a'.repeat(100), names)).toBeNull();
    expect(validateRoadmapTabName('a'.repeat(101), names)).toBe('tooLong');
  });
});
