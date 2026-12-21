jest.unmock('express');
jest.unmock('express-rate-limit');
jest.unmock('../controllers/document-sharing-controller');
jest.unmock('../controllers/public-documents-controller');
jest.unmock('../controllers/project-documents-controller');
jest.unmock('../controllers/worklenz-controller-base');
jest.unmock('../decorators/handle-exceptions');
jest.unmock('../middlewares/project-document-access');
jest.unmock('../models/server-response');
jest.unmock('../shared/team-permissions');
jest.unmock('../shared/validation-helpers');
jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));
jest.mock('../shared/entitlements/gates', () => ({ teamCanUseFeature: jest.fn().mockResolvedValue(true) }));

import db from '../config/db';
import DocumentSharingController from '../controllers/document-sharing-controller';
import PublicDocumentsController from '../controllers/public-documents-controller';
import { attachDocumentScope } from '../middlewares/project-document-access';
import { createMockRequest, createMockResponse } from './utils/express-mock';

const query = db.query as jest.Mock;
const connect = db.connect as jest.Mock;

const documentId = '550e8400-e29b-41d4-a716-446655440000';
const memberId = '550e8400-e29b-41d4-a716-446655440001';
const sectionId = '550e8400-e29b-41d4-a716-446655440002';
const token = 'a'.repeat(43);
const updatedAt = '2026-01-02T00:00:00.000Z';

const contentMentioning = (...ids: string[]) => ({
  version: 1,
  sections: [{ id: sectionId, type: 'paragraph', content: ids.map(id => ({ type: 'memberMention', attrs: { id } })) }],
});

const publicRow = (permission: 'view' | 'edit') => ({
  id: documentId,
  team_id: 'team-1',
  title: 'Spec',
  content: contentMentioning(memberId),
  updated_at: new Date(updatedAt),
  public_share_permission: permission,
});

const shareRow = {
  team_id: 'team-1',
  project_id: null,
  created_by: 'author',
  public_share_enabled: false,
  public_share_token: null,
  public_share_permission: 'view',
  public_share_expires_at: null,
};

const clientReturning = (row: object | null) => {
  const client = {
    query: jest.fn().mockImplementation((sql: string) =>
      Promise.resolve({ rows: /FROM project_documents WHERE/.test(sql) && row ? [row] : /^\s*UPDATE/.test(sql) ? [row] : [] })),
    release: jest.fn(),
  };
  connect.mockResolvedValue(client);
  return client;
};

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  connect.mockReset();
});

describe('public document links', () => {
  it('rejects a malformed token without querying', async () => {
    const res = createMockResponse();
    await PublicDocumentsController.get(createMockRequest({ params: { token: 'short' } }) as any, res as any);
    expect(res.statusCode).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it('only matches enabled, unexpired links on live pages', async () => {
    const res = createMockResponse();
    await PublicDocumentsController.get(createMockRequest({ params: { token } }) as any, res as any);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('public_share_enabled = TRUE');
    expect(sql).toContain('deleted_at IS NULL');
    expect(sql).toContain('public_share_expires_at > CURRENT_TIMESTAMP');
    expect(res.statusCode).toBe(404);
  });

  it('hides mentioned people and internal identifiers', async () => {
    query.mockResolvedValue({ rows: [publicRow('view')] });
    const res = createMockResponse();
    await PublicDocumentsController.get(createMockRequest({ params: { token } }) as any, res as any);
    expect(res.body.body.mentions.members[memberId]).toMatchObject({ name: null, unavailable: true });
    expect(Object.keys(res.body.body).sort()).toEqual(['content', 'mentions', 'permission', 'title', 'updated_at']);
  });

  it('refuses to save through a view-only link', async () => {
    const client = clientReturning(publicRow('view'));
    const res = createMockResponse();
    await PublicDocumentsController.update(
      createMockRequest({ params: { token }, body: { title: 'New', expected_updated_at: updatedAt } }) as any, res as any);
    expect(res.statusCode).toBe(403);
    expect(client.query.mock.calls.some(([sql]) => /UPDATE project_documents/.test(sql as string))).toBe(false);
  });

  it('reports a conflict for a stale save', async () => {
    clientReturning(publicRow('edit'));
    const res = createMockResponse();
    await PublicDocumentsController.update(
      createMockRequest({ params: { token }, body: { title: 'New', expected_updated_at: '2020-01-01T00:00:00.000Z' } }) as any, res as any);
    expect(res.statusCode).toBe(409);
  });

  it('does not let an anonymous editor add a mention', async () => {
    clientReturning(publicRow('edit'));
    const res = createMockResponse();
    await PublicDocumentsController.update(
      createMockRequest({
        params: { token },
        body: { content: contentMentioning(memberId, documentId), expected_updated_at: updatedAt },
      }) as any, res as any);
    expect(res.statusCode).toBe(400);
  });

  it('saves an anonymous edit without an author', async () => {
    const client = clientReturning(publicRow('edit'));
    const res = createMockResponse();
    await PublicDocumentsController.update(
      createMockRequest({ params: { token }, body: { title: 'New', expected_updated_at: updatedAt } }) as any, res as any);
    expect(res.statusCode).toBe(200);
    const update = client.query.mock.calls.find(([sql]) => /UPDATE project_documents/.test(sql as string));
    expect(update?.[0]).toContain('updated_by = NULL');
  });
});

describe('share settings', () => {
  const request = (user: object, body: object = {}) =>
    createMockRequest({ user: { team_id: 'team-1', ...user }, params: { id: documentId }, query: {}, body }) as any;

  it('is limited to the author and team managers', async () => {
    query.mockResolvedValue({ rows: [shareRow] });
    for (const [user, status] of [
      [{ id: 'other' }, 403],
      [{ id: 'author' }, 200],
      [{ id: 'boss', owner: true }, 200],
    ] as const) {
      const req = request(user);
      req.standaloneDocs = true;
      const res = createMockResponse();
      await DocumentSharingController.getShare(req, res as any);
      expect(res.statusCode).toBe(status);
    }
  });

  it('rejects an expiry in the past', async () => {
    const res = createMockResponse();
    await DocumentSharingController.updateShare(
      request({ id: 'author' }, { enabled: true, expires_at: '2020-01-01T00:00:00.000Z' }), res as any);
    expect(res.statusCode).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it('issues a long random token when sharing is turned on', async () => {
    query.mockResolvedValue({ rows: [shareRow] });
    const req = request({ id: 'author' }, { enabled: true, permission: 'edit' });
    req.standaloneDocs = true;
    await DocumentSharingController.updateShare(req, createMockResponse() as any);
    expect(query.mock.calls[1][1][2]).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('page access without a project', () => {
  const run = async (user: object, row: object) => {
    query.mockResolvedValue({ rows: [row] });
    const req = createMockRequest({ user, params: { id: documentId }, query: {} }) as any;
    const res = createMockResponse();
    const next = jest.fn();
    await attachDocumentScope(req, res as any, next);
    return { req, res, next };
  };
  const standalone = { project_id: null, team_id: 'team-1' };

  it('admits a team member', async () => {
    const { req, next } = await run({ id: 'u', team_id: 'team-1' }, standalone);
    expect(next).toHaveBeenCalled();
    expect(req.standaloneDocs).toBe(true);
  });

  it('hides pages of another team', async () => {
    const { res, next } = await run({ id: 'u', team_id: 'team-2' }, standalone);
    expect(res.statusCode).toBe(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('denies guests', async () => {
    const { res } = await run({ id: 'u', team_id: 'team-1', is_guest: true }, standalone);
    expect(res.statusCode).toBe(403);
  });

  it('attaches the project for pages that have one', async () => {
    const { req, next } = await run({ id: 'u', team_id: 'team-1' }, { project_id: 'p', team_id: 'team-1' });
    expect(next).toHaveBeenCalled();
    expect(req.query.project_id).toBe('p');
  });
});
