'use strict';

// View-once media retrieval.
//
// WhatsApp wraps view-once media in viewOnceMessage, viewOnceMessageV2,
// or viewOnceMessageV2Extension. The media inside is a normal encrypted
// image or video message, so it can be downloaded with the official
// downloadMediaMessage once the wrapper is recognised. These helpers
// unwrap the message, describe the media inside, and download it to a
// Buffer with its type and mimetype.

const { downloadMediaMessage } = require('@whiskeysockets/baileys');

const WRAPPERS = [
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
];

const MEDIA_TYPES = {
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  stickerMessage: 'sticker',
};

// Finds a quoted message inside contextInfo, the shape a reply such as
// the common ".vv" command carries when it quotes view-once media.
function findQuoted(content) {
  if (!content || typeof content !== 'object') return null;
  for (const key of Object.keys(content)) {
    const part = content[key];
    const ctx = part && typeof part === 'object' ? part.contextInfo : null;
    if (ctx && ctx.quotedMessage) {
      return { quotedMessage: ctx.quotedMessage, stanzaId: ctx.stanzaId || null };
    }
  }
  return null;
}

function hasMedia(content) {
  return Boolean(
    content &&
      Object.keys(MEDIA_TYPES).some(
        (key) => content[key] && typeof content[key] === 'object'
      )
  );
}

// Accepts a full WAMessage ({ key, message }) or a bare message content
// object, and returns the innermost content plus which view-once wrapper
// was found, if any. Ephemeral wrappers around a view-once message are
// unwrapped too. When the message itself carries no media but quotes
// view-once media (a ".vv" reply), the quoted content is returned with
// quoted: true and the quoted stanza id.
function unwrapViewOnce(message) {
  let content =
    message && typeof message === 'object' && message.message
      ? message.message
      : message;
  let wrapper = null;
  let quoted = false;
  let stanzaId = null;
  for (let depth = 0; depth < 6 && content && typeof content === 'object'; depth++) {
    const found = WRAPPERS.find((name) => content[name] && content[name].message);
    if (found) {
      wrapper = found;
      content = content[found].message;
      continue;
    }
    if (content.ephemeralMessage && content.ephemeralMessage.message) {
      content = content.ephemeralMessage.message;
      continue;
    }
    if (!hasMedia(content)) {
      const hit = findQuoted(content);
      if (hit) {
        quoted = true;
        stanzaId = hit.stanzaId;
        content = hit.quotedMessage;
        continue;
      }
    }
    break;
  }
  const mediaFlag = Boolean(
    content &&
      Object.keys(MEDIA_TYPES).some(
        (key) => content[key] && content[key].viewOnce
      )
  );
  return {
    content: content || null,
    wrapper,
    quoted,
    stanzaId,
    isViewOnce: Boolean(wrapper) || mediaFlag,
  };
}

function isViewOnceMessage(message) {
  return unwrapViewOnce(message).isViewOnce;
}

// Describes the media inside a (possibly view-once) message without
// downloading it. Returns null when there is no media content.
function getViewOnceMedia(message) {
  const { content, wrapper, isViewOnce, quoted, stanzaId } =
    unwrapViewOnce(message);
  if (!content) return null;
  for (const key of Object.keys(MEDIA_TYPES)) {
    const media = content[key];
    if (media && typeof media === 'object') {
      return {
        type: MEDIA_TYPES[key],
        contentType: key,
        mimetype: media.mimetype || null,
        caption: media.caption || '',
        fileLength: media.fileLength ? Number(media.fileLength) : null,
        width: media.width || null,
        height: media.height || null,
        seconds: media.seconds || null,
        isViewOnce,
        wrapper,
        quoted,
        stanzaId,
        media,
      };
    }
  }
  return null;
}

// Downloads view-once (or plain) media and returns
// { buffer, type, mimetype, caption, isViewOnce, wrapper, size }.
//
// Options:
//   logger          pino-style logger passed to the downloader
//   reuploadRequest sock.updateMediaMessage, used when WhatsApp asks
//                   the sender to re-upload expired media
//   download        custom download function (message) => Promise<Buffer>,
//                   mainly for tests
async function retrieveViewOnce(message, options = {}) {
  const info = getViewOnceMedia(message);
  if (!info) {
    throw new TypeError('message does not contain downloadable media');
  }
  const download =
    options.download ||
    ((msg) =>
      downloadMediaMessage(
        msg,
        'buffer',
        { logger: options.logger },
        options.reuploadRequest
          ? { logger: options.logger, reuploadRequest: options.reuploadRequest }
          : undefined
      ));
  // A quoted view-once message must be downloaded as its own message:
  // the downloader reads message.message, which for a ".vv" reply is
  // the quoting text, not the media.
  const target = info.quoted
    ? {
        key: {
          ...(message && message.key ? message.key : {}),
          id: info.stanzaId || (message && message.key && message.key.id),
        },
        message: unwrapViewOnce(message).content
          ? { [info.contentType]: info.media }
          : message.message,
      }
    : message;
  const buffer = await download(target);
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('media download did not return a Buffer');
  }
  return {
    buffer,
    type: info.type,
    contentType: info.contentType,
    mimetype: info.mimetype,
    caption: info.caption,
    isViewOnce: info.isViewOnce,
    wrapper: info.wrapper,
    quoted: info.quoted,
    size: buffer.length,
  };
}

// Alias with the download naming some callers expect.
const downloadViewOnce = retrieveViewOnce;

function attachViewOnceHelpers(sock) {
  sock.retrieveViewOnce = (message, options = {}) =>
    retrieveViewOnce(message, {
      reuploadRequest: sock.updateMediaMessage
        ? (msg) => sock.updateMediaMessage(msg)
        : undefined,
      ...options,
    });
  sock.downloadViewOnce = sock.retrieveViewOnce;
  sock.isViewOnceMessage = isViewOnceMessage;
  return sock;
}

module.exports = {
  attachViewOnceHelpers,
  downloadViewOnce,
  getViewOnceMedia,
  isViewOnceMessage,
  findQuoted,
  retrieveViewOnce,
  unwrapViewOnce,
};
