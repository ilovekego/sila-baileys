'use strict';

// SILA Baileys: the official Baileys package, re-exported in full, with
// native interactive helpers attached to every socket it creates.
//
// Base version is pinned to @whiskeysockets/baileys 6.7.24, the version
// proven live with these helpers. Upstream 7.x will be adopted after its
// breaking changes are audited and tested.

const baileys = require('@whiskeysockets/baileys');
const interactive = require('./interactive');
const viewonce = require('./viewonce');

// View-once delivery depends on the companion-device identity declared
// at pairing time. WhatsApp fans the full, downloadable view-once
// original out to an Android-identity companion device, while a
// desktop identity (the upstream default, Browsers.ubuntu('Chrome'))
// receives only a stub with no media content. Upstream Baileys has no
// Android browser identity, so SILA Baileys adds one. The identity is
// registered with WhatsApp when the device pairs, so changing the
// browser option on an already-paired session does not change the
// registered identity: re-pair with a fresh session to switch.
const Browsers = {
  ...baileys.Browsers,
  android: (browser = 'Chrome') => ['Android', browser, '13'],
};

const VIEW_ONCE_BROWSER = Browsers.android('Chrome');

// Socket options with the Android identity view-once retrieval needs.
// Pass your own options through; an explicit browser in them wins.
function silaSocketOptions(options = {}) {
  const config = { browser: [...VIEW_ONCE_BROWSER], ...options };
  if (!config.browser) config.browser = [...VIEW_ONCE_BROWSER];
  return config;
}

function makeWASocket(config) {
  const sock = baileys.default(config);
  return viewonce.attachViewOnceHelpers(interactive.attachHelpers(sock));
}

module.exports = {
  ...baileys,
  Browsers,
  VIEW_ONCE_BROWSER,
  silaSocketOptions,
  default: makeWASocket,
  makeWASocket,
  attachHelpers: (sock) =>
    viewonce.attachViewOnceHelpers(interactive.attachHelpers(sock)),
  retrieveViewOnce: viewonce.retrieveViewOnce,
  downloadViewOnce: viewonce.downloadViewOnce,
  isViewOnceMessage: viewonce.isViewOnceMessage,
  getViewOnceMedia: viewonce.getViewOnceMedia,
  unwrapViewOnce: viewonce.unwrapViewOnce,
  createMessageStore: viewonce.createMessageStore,
  isViewOnceStub: viewonce.isViewOnceStub,
  createViewOnceArchive: viewonce.createViewOnceArchive,
  captureViewOnce: viewonce.captureViewOnce,
  requestViewOnceResend: viewonce.requestViewOnceResend,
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
