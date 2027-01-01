'use strict';

const { version: platformVersion } = require('zapier-platform-core');

const authentication = require('./authentication');
const creates = require('./creates');
const searches = require('./searches');
const dropdowns = require('./triggers/dropdowns');
const polling = require('./triggers/polling');
const { version } = require('./package.json');

module.exports = {
  version,
  platformVersion,
  // The app drops empty fields itself, see withoutBlanks.
  flags: { cleanInputData: false },
  authentication,
  triggers: { ...polling, ...dropdowns },
  searches,
  creates,
};
