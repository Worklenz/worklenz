'use strict';

const { DEFAULT_SERVER_URL, request } = require('./lib/api');

module.exports = {
  type: 'custom',
  fields: [
    {
      key: 'api_key',
      label: 'API Key',
      type: 'password',
      required: true,
      helpText:
        'Create a key on the [API Keys page](https://app.worklenz.com/worklenz/settings/api-keys) in Worklenz. Choose **Read and write** if your Zap creates or updates anything.',
    },
    {
      key: 'server_url',
      label: 'Server Address',
      type: 'string',
      required: false,
      default: DEFAULT_SERVER_URL,
      helpText:
        'Change this only if you host Worklenz yourself. The address is shown on the API Keys page of your own Worklenz.',
    },
  ],
  test: (z, bundle) => request(z, bundle, { path: '/me' }),
  connectionLabel: '{{user__name}} @ {{team__name}}',
};
