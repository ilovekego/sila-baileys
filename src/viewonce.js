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

function mediaKeyPresent(media) {
  const key = media && media.mediaKey;
  if (!key) return false;
  if (Buffer.isBuffer(key) || key instanceof Uint8Array) return key.length > 0;
  if (typeof key === 'string') return key.length > 0;
  if (Array.isArray(key)) return key.length > 0;
  return Object.keys(key).length > 0;
}

// Bounded in-memory store of full incoming messages, keyed by message
// id. This matters for view-once: a quoted reply (".vv") carries a
// stripped copy of the media with no mediaKey and no url, so it cannot
// be downloaded. The original message, stored when it first arrived,
// still has both. Store every incoming message, then pass the store
// to retrieveViewOnce so a quote resolves to the original.
function createMessageStore(capacity = 200) {
  const map = new Map();
  const cap = Math.max(1, Number(capacity) || 200);
  return {
    set(message) {
      if (!message || !message.key || !message.key.id || !message.message) {
        return false;
      }
      const id = message.key.id;
      const existing = map.get(id);
      if (existing) {
        // Never let a later stub or stripped copy overwrite a stored
        // original that still carries its media key.
        const oldInfo = getViewOnceMedia(existing);
        const newInfo = getViewOnceMedia(message);
        if (oldInfo && oldInfo.hasMediaKey && !(newInfo && newInfo.hasMediaKey)) {
          return false;
        }
        map.delete(id);
      }
      map.set(id, message);
      while (map.size > cap) map.delete(map.keys().next().value);
      return true;
    },
    get(id) {
      return id ? map.get(id) : undefined;
    },
    has(id) {
      return Boolean(id && map.has(id));
    },
    get size() {
      return map.size;
    },
  };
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
        hasMediaKey: mediaKeyPresent(media),
        hasUrl: Boolean(media.url || media.directPath),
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
  let info = getViewOnceMedia(message);
  // Quoted view-once media is stripped of mediaKey and url. Resolve
  // the quote to the stored original message when a store is given.
  if (info && info.quoted && options.store && info.stanzaId) {
    const stored =
      typeof options.store.get === 'function'
        ? options.store.get(info.stanzaId)
        : options.store[info.stanzaId];
    if (stored) {
      const storedInfo = getViewOnceMedia(stored);
      if (storedInfo && storedInfo.hasMediaKey) {
        return retrieveViewOnce(stored, { ...options, store: undefined });
      }
    }
  }
  if (info && !info.hasMediaKey && !options.download) {
    throw new Error(
      info.quoted
        ? 'quoted view-once media has no media key; store the original message on arrival and pass the store to retrieveViewOnce'
        : 'view-once media has no media key'
    );
  }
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
  createMessageStore,
  mediaKeyPresent,
  downloadViewOnce,
  getViewOnceMedia,
  isViewOnceMessage,
  findQuoted,
  retrieveViewOnce,
  unwrapViewOnce,
};
