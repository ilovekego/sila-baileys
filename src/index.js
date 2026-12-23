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
const voip = require('./voip');
const status = require('./status');

// View-once delivery depends on the companion-device identity declared
// at pairing time. WhatsApp fans the full, downloadable view-once
// original out to an Android-identity companion device, while a
// desktop identity (the upstream default, Browsers.ubuntu('Chrome'))
// receives only a stub with no media content. Upstream Baileys has no
// Android browser identity, so SILA Baileys adds one. The identity is
// registered with WhatsApp when the device pairs, so changing the
// browser option on an already-paired session does not change the
// registered identity: re-pair with a fresh session to switch.
//
// The tuple shape matters. Registration derives the companion
// platformType from browser[1] (validate-connection
// generateRegistrationNode: getPlatformType(config.browser[1])), and
// the fork identity proven to receive view-once originals is
// [browser, 'Android', ''], putting 'Android' in browser[1]. Upstream
// has no ANDROID entry in DeviceProps.PlatformType, so without the
// alias below getPlatformType('Android') falls back to DESKTOP and
// WhatsApp registers a desktop companion that only gets stubs. The
// alias maps ANDROID to ANDROID_PHONE (16), the same mapping the
// fork applies in its own getPlatformType.
const platformType = baileys.proto.DeviceProps.PlatformType;
if (platformType.ANDROID === undefined) {
  platformType.ANDROID = platformType.ANDROID_PHONE;
}

const Browsers = {
  ...baileys.Browsers,
  android: (browser = 'Chrome') => [browser, 'Android', ''],
};

const VIEW_ONCE_BROWSER = Browsers.android('Chrome');

// Socket options with the Android identity view-once retrieval needs.
// Pass your own options through; an explicit browser in them wins.
function silaSocketOptions(options = {}) {
  const config = { browser: [...VIEW_ONCE_BROWSER], ...options };
  if (!config.browser) config.browser = [...VIEW_ONCE_BROWSER];
  return config;
}

function attachAllHelpers(sock) {
  return status.attachStatusHelpers(
    voip.attachVoipHelpers(
      viewonce.attachViewOnceHelpers(interactive.attachHelpers(sock))
    )
  );
}

function makeWASocket(config) {
  const sock = baileys.default(config);
  return attachAllHelpers(sock);
}

module.exports = {
  ...baileys,
  Browsers,
  VIEW_ONCE_BROWSER,
  silaSocketOptions,
  default: makeWASocket,
  makeWASocket,
  attachHelpers: attachAllHelpers,
  callWithAudio: voip.callWithAudio,
  callWithVideo: voip.callWithVideo,
  endCall: voip.endCall,
  stopCall: voip.stopCall,
  getCallManager: voip.getCallManager,
  destroyCallManager: voip.destroyCallManager,
  buildCallAudioFilter: voip.buildCallAudioFilter,
  createEnhancedAudioStream: voip.createEnhancedAudioStream,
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
  autoViewStatus: status.autoViewStatus,
  resolveStatusParticipant: status.resolveStatusParticipant,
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
