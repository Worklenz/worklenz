jest.unmock('express-rate-limit');
jest.unmock('../middlewares/time-off-update-rate-limiter');
import { timeOffUpdateRateLimiter } from '../middlewares/time-off-update-rate-limiter';
import { createMockRequest, createMockResponse } from './utils/express-mock';

const call = (id: string) => new Promise<number>(resolve => {
  const req = createMockRequest({ user: { id }, method: 'PUT' });
  Object.assign(req, { ip: '127.0.0.1', app: { get: () => undefined }, headers: {}, socket: {} });
  const res = createMockResponse();
  res.send = res.json = jest.fn().mockImplementation(() => { resolve(res.statusCode); return res; });
  res.set = res.setHeader = res.header = jest.fn().mockReturnValue(res);
  timeOffUpdateRateLimiter(req, res, () => resolve(200));
});

describe('time-off update request limits', () => {
  it('limits repeated edits per user without blocking another user', async () => {
    for (let index = 0; index < 30; index += 1) expect(await call('time-off-user-a')).toBe(200);
    expect(await call('time-off-user-a')).toBe(429);
    expect(await call('time-off-user-b')).toBe(200);
  });
});
