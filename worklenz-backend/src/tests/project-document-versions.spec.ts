jest.unmock('../controllers/project-documents-controller');
jest.unmock('../controllers/project-document-versions-controller');
jest.unmock('../decorators/handle-exceptions');
jest.unmock('../controllers/worklenz-controller-base');
jest.unmock('../models/server-response');
jest.mock('../config/db', () => ({ __esModule: true, default: { query: jest.fn(), connect: jest.fn() } }));

import db from '../config/db';
import ProjectDocumentVersionsController from '../controllers/project-document-versions-controller';
import { createMockRequest, createMockResponse } from './utils/express-mock';

const versionId = '11111111-1111-4111-8111-111111111111';
const updatedAt = '2026-01-02T00:00:00.000Z';
const content = { version: 1, sections: [] };
const query = jest.fn();

beforeEach(() => {
  query.mockReset().mockImplementation(async (sql: string) => {
    if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'page', project_id: 'project', content, updated_at: updatedAt }] };
    if (sql.includes('FROM project_document_versions') && sql.includes('WHERE id = $1')) {
      return { rows: [{ title: 'Earlier', content, updated_at: updatedAt }] };
    }
    return { rows: [], rowCount: 0 };
  });
  (db.connect as jest.Mock).mockResolvedValue({ query, release: jest.fn() });
  (db.query as jest.Mock).mockReset().mockResolvedValue({ rows: [] });
});

const restore = async (expected: string, project = 'project') => {
  const res = createMockResponse();
  await ProjectDocumentVersionsController.restore(createMockRequest({
    user: { id: 'editor' },
    params: { id: 'page', versionId },
    query: { project_id: project },
    body: { expected_updated_at: expected },
  }), res);
  return res;
};
const wrote = () => query.mock.calls.some(([sql]) => sql.includes('UPDATE project_documents'));

it('refuses to restore over a newer edit', async () => {
  expect((await restore('2026-01-01T00:00:00.000Z')).statusCode).toBe(409);
  expect(wrote()).toBe(false);
});

it('does not restore a page outside the authorized project', async () => {
  expect((await restore(updatedAt, 'other')).statusCode).toBe(404);
  expect(wrote()).toBe(false);
});

it('writes the earlier title and records it as a new version', async () => {
  await restore(updatedAt);
  const update = query.mock.calls.find(([sql]) => sql.includes('UPDATE project_documents'))!;
  expect(update[1]).toEqual(['page', 'Earlier', JSON.stringify(content), '', 'editor']);
  expect(query.mock.calls.some(([sql]) => sql.includes('restored_from') && sql.includes('INSERT'))).toBe(true);
});

it('resolves a version\u2019s own mentions, keeping the reader\u2019s task access checks', async () => {
  const member = '22222222-2222-4222-8222-222222222222';
  const removed = {
    version: 1,
    sections: [{ id: versionId, type: 'paragraph', content: [{ type: 'memberMention', attrs: { id: member } }] }],
  };
  (db.query as jest.Mock).mockImplementation(async (sql: string) => {
    if (sql.includes('FROM project_documents d')) return { rows: [{ id: 'page', project_id: 'project', updated_at: updatedAt }] };
    if (sql.includes('jsonb_to_recordset')) return { rows: [{ mention_type: 'member', user_id: member, member_name: 'Ana' }] };
    return { rows: [{ title: 'Earlier', content: removed, updated_at: updatedAt }] };
  });
  const res = createMockResponse();
  await ProjectDocumentVersionsController.getById(createMockRequest({
    user: { id: 'editor' }, params: { id: 'page', versionId }, query: { project_id: 'project' },
  }), res);
  const [sql, params] = (db.query as jest.Mock).mock.calls.find(([text]) => text.includes('jsonb_to_recordset'))!;
  expect(sql).toContain('task_readable');
  expect(sql).not.toContain('project_document_mentions');
  expect(JSON.parse(params[0])).toEqual([{ mention_type: 'member', user_id: member }]);
  expect(res.body.body.mentions.members[member]).toMatchObject({ name: 'Ana', unavailable: false });
});
