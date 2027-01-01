'use strict';

const DEFAULT_SERVER_URL = 'https://api.worklenz.com';
const PAGE_SIZE = 100;
// Zapier stops a step after 30 seconds and a key may make 60 requests a minute.
const MAX_PAGES = 5;

const isBlank = value =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

/** Drops the fields a user left empty, so an update never clears them by accident. */
const withoutBlanks = object =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => !isBlank(value)));

/** The API key is sent to this address, so accept nothing but a plain HTTPS server address. */
const getServerUrl = (z, bundle) => {
  const input = String(bundle.authData.server_url || '').trim() || DEFAULT_SERVER_URL;
  let url;
  try {
    url = new URL(input.includes('://') ? input : `https://${input}`);
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new z.errors.Error(
      'The server address must look like https://api.example.com and start with https://.',
      'invalid_server_url',
      400
    );
  }
  // The API Keys page in Worklenz shows the address with /v1 at the end, so accept that too.
  return `${url.origin}${url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')}`;
};

const request = async (z, bundle, { method = 'GET', path, params = {}, body }) => {
  const response = await z.request({
    method,
    url: `${getServerUrl(z, bundle)}/v1${path}`,
    params: withoutBlanks(params),
    ...(body && { body }),
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${String(bundle.authData.api_key || '').trim()}`,
    },
    // The API never redirects. Following one could send the key somewhere else.
    redirect: 'manual',
    skipThrowForStatus: true,
  });

  const { status } = response;
  let data;
  try {
    data = JSON.parse(response.content);
  } catch {
    data = undefined;
  }
  if (status >= 200 && status < 300 && data) return data;

  const error = data?.error;
  if (status === 401) {
    throw new z.errors.ExpiredAuthError(
      'Worklenz did not accept the API key. It may have expired or been revoked. Create a new key and reconnect.'
    );
  }
  if (status === 429) {
    const retryAfter = Number(response.getHeader('retry-after'));
    throw new z.errors.ThrottledError(
      error?.message || 'Worklenz received too many requests.',
      retryAfter > 0 ? retryAfter : 60
    );
  }
  if (error?.message) throw new z.errors.Error(error.message, error.code, status);
  if (status >= 500) {
    throw new z.errors.Error('Worklenz is not available right now.', 'server_error', status);
  }
  throw new z.errors.Error(
    'This address is not a Worklenz API server. Check the server address of your connection.',
    'invalid_server_url',
    status
  );
};

/** Reads pages, newest first, until `isDone` says so or the page limit is reached. */
const listItems = async (z, bundle, path, params, { maxPages = 1, isDone = () => false } = {}) => {
  const items = [];
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await request(z, bundle, {
      path,
      params: { ...params, limit: PAGE_SIZE, cursor },
    });
    items.push(...response.data);
    cursor = response.next_cursor;
    if (!cursor || isDone(response.data)) break;
  }
  return items;
};

module.exports = {
  DEFAULT_SERVER_URL,
  MAX_PAGES,
  PAGE_SIZE,
  getServerUrl,
  listItems,
  request,
  withoutBlanks,
};
