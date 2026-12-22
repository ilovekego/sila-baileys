'use strict';

// SILA Baileys: the official Baileys package, re-exported in full, with
// native interactive helpers attached to every socket it creates.
//
// Base version is pinned to @whiskeysockets/baileys 6.7.24, the version
// proven live with these helpers. Upstream 7.x will be adopted after its
// breaking changes are audited and tested.

const baileys = require('@whiskeysockets/baileys');
const interactive = require('./interactive');

function makeWASocket(config) {
  const sock = baileys.default(config);
  return interactive.attachHelpers(sock);
}

module.exports = {
  ...baileys,
  default: makeWASocket,
  makeWASocket,
  attachHelpers: interactive.attachHelpers,
  sendButtons: interactive.sendButtons,
  sendCarousel: interactive.sendCarousel,
  sendCopyButton: interactive.sendCopyButton,
  sendList: interactive.sendList,
  sendQuickReplies: interactive.sendQuickReplies,
  sendUrlButton: interactive.sendUrlButton,
  buildButton: interactive.buildButton,
  buildButtonsContent: interactive.buildButtonsContent,
  buildCarouselContent: interactive.buildCarouselContent,
  buildListContent: interactive.buildListContent,
  buildQuickRepliesContent: interactive.buildQuickRepliesContent,
};
