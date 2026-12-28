import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPrefillEmail,
  clearReturnOrganization,
  clearReturnTo,
  isSafeReturnPath,
  peekPrefillEmail,
  peekReturnOrganization,
  peekReturnTo,
  savePrefillEmail,
  saveReturnOrganization,
  saveReturnTo,
} from '../returnTo';
import { linkTargetPath, targetPath, toProjectTab } from '../targets';

describe('return path', () => {
  beforeEach(() => sessionStorage.clear());

  it('remembers an in-app path until it is cleared', () => {
    saveReturnTo('/approvals/ap123?x=1');
    expect(peekReturnTo()).toBe('/approvals/ap123?x=1');
    clearReturnTo();
    expect(peekReturnTo()).toBeNull();
  });

  it('refuses anything that could leave the app or loop through sign-in', () => {
    ['//evil.example', 'https://evil.example', '/\\evil', '/auth/login', '/invite?token=x', '/go', '/go?x=1', '/access-removed', 'javascript:alert(1)'].forEach(path => {
      expect(isSafeReturnPath(path)).toBe(false);
      saveReturnTo(path);
      expect(peekReturnTo()).toBeNull();
    });
  });

  it('stores and clears prefill email safely', () => {
    savePrefillEmail('alex@brandbase.com');
    expect(peekPrefillEmail()).toBe('alex@brandbase.com');
    clearPrefillEmail();
    expect(peekPrefillEmail()).toBeNull();
  });

  it('stores return organization and clears it with the return path', () => {
    saveReturnTo('/invoices/inv-1');
    saveReturnOrganization('org-b');
    expect(peekReturnOrganization()).toBe('org-b');
    clearReturnTo();
    expect(peekReturnTo()).toBeNull();
    expect(peekReturnOrganization()).toBeNull();

    saveReturnOrganization('org-c');
    clearReturnOrganization();
    expect(peekReturnOrganization()).toBeNull();
  });

  it('clears the saved organization when saving a different path, but preserves it for the same path', () => {
    saveReturnTo('/invoices/inv-1');
    saveReturnOrganization('org-b');

    saveReturnTo('/invoices/inv-1');
    expect(peekReturnTo()).toBe('/invoices/inv-1');
    expect(peekReturnOrganization()).toBe('org-b');

    saveReturnTo('/approvals/ap-2');
    expect(peekReturnTo()).toBe('/approvals/ap-2');
    expect(peekReturnOrganization()).toBeNull();
  });
});

describe('link targets', () => {
  it('builds the route for each kind of item', () => {
    expect(targetPath({ page: 'approval', id: 'a1' })).toBe('/approvals/a1');
    expect(targetPath({ page: 'change_request', id: 'c1' })).toBe('/change-requests/c1');
    expect(targetPath({ page: 'project', projectId: 'p1' })).toBe('/projects/p1');
    expect(targetPath({ page: 'milestone', projectId: 'p1', id: 'm1' })).toBe('/projects/p1/milestones?ms=m1');
    expect(targetPath({ page: 'task', projectId: 'p1', id: 't1' })).toBe('/projects/p1/tasks?task=t1');
    expect(targetPath({ page: 'file', projectId: 'p1', id: 'f1' })).toBe('/projects/p1/files?file=f1');
    expect(targetPath({ page: 'thread', projectId: 'p1', id: 'th1' })).toBe('/projects/p1/discussions?thread=th1');
    expect(targetPath({ page: 'thread', projectId: null, id: 'th-gen' })).toBe('/discussions?thread=th-gen');
  });

  it('opens Overview for an unknown project tab', () => {
    expect(toProjectTab('files')).toBe('files');
    expect(toProjectTab('nonsense')).toBe('overview');
    expect(toProjectTab(undefined)).toBe('overview');
  });

  it('maps shared-link targets to portal routes', () => {
    expect(linkTargetPath('approval', 'ap1')).toBe('/approvals/ap1');
    expect(linkTargetPath('change_request', 'cr1')).toBe('/change-requests/cr1');
    expect(linkTargetPath('invoice', 'inv1')).toBe('/invoices/inv1');
    expect(linkTargetPath('project', 'p1')).toBe('/projects/p1');
    expect(linkTargetPath('thread', 'th1', 'p1')).toBe('/projects/p1/discussions?thread=th1');
    expect(linkTargetPath('thread', 'th1', null)).toBe('/discussions?thread=th1');
    expect(linkTargetPath('thread', null, null)).toBe('/dashboard');
    expect(linkTargetPath(null, null, null)).toBe('/dashboard');
  });
});
