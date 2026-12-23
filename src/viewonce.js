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
  if (options.archive) {
    const id =
      (info && info.stanzaId) ||
      (message && message.key && message.key.id);
    const cached = id ? options.archive.getBytes(id) : undefined;
    if (cached) return cached;
    const archived = id ? options.archive.get(id) : undefined;
    if (archived && archived !== message) {
      return retrieveViewOnce(archived, { ...options, archive: undefined });
    }
  }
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
  sock.isViewOnceStub = isViewOnceStub;
  sock.captureViewOnce = (message, options = {}) =>
    captureViewOnce(message, {
      reuploadRequest: sock.updateMediaMessage
        ? (msg) => sock.updateMediaMessage(msg)
        : undefined,
      ...options,
    });
  sock.requestViewOnceResend = (stub, options = {}) =>
    requestViewOnceResend(sock, stub, options);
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
  isViewOnceStub,
  createViewOnceArchive,
  captureViewOnce,
  requestViewOnceResend,
};

// A view-once stub is how WhatsApp delivers view-once media to a
// companion device it will not fan the media out to. Two shapes seen
// live: no message content at all (key.isViewOnce set, stub type
// CIPHERTEXT 2), and an empty viewOnceMessage wrapper whose inner
// message carries no media (DM delivery, 2026-12-23: contentKeys
// [viewOnceMessage], hasMediaKey false, hasUrl false, while group
// view-once arrived full). The only recovery route is a placeholder
// resend request to the primary phone; the phone may or may not
// honour it for view-once media.
function isViewOnceStub(message) {
  if (!message || !message.key || !message.key.isViewOnce) return false;
  if (!message.message) return true;
  const info = getViewOnceMedia(message);
  return Boolean(
    info === null ||
      (info.isViewOnce && !info.quoted && !info.hasMediaKey && !info.hasUrl)
  );
}

// Archive of original view-once messages plus downloaded bytes, the
// mechanism proven in production bots: capture on arrival, because a
// later quoted copy has no mediaKey and the original may never be
// delivered again. Entries expire after ttlMs (default 30 minutes).
function createViewOnceArchive(options = {}) {
  const ttlMs = options.ttlMs || 30 * 60 * 1000;
  const max = options.max || 1000;
  const messages = new Map();
  const bytes = new Map();
  const prune = () => {
    const now = Date.now();
    for (const [id, entry] of messages) {
      if (now - entry.storedAt > ttlMs) messages.delete(id);
    }
    for (const [id, entry] of bytes) {
      if (now - entry.storedAt > ttlMs) bytes.delete(id);
    }
    while (messages.size > max) messages.delete(messages.keys().next().value);
    while (bytes.size > max) bytes.delete(bytes.keys().next().value);
  };
  return {
    archive(message) {
      if (!message || !message.key || !message.key.id || !message.message) {
        return false;
      }
      const info = getViewOnceMedia(message);
      if (!info || !info.isViewOnce || info.quoted) return false;
      let snapshot = message;
      try {
        snapshot = structuredClone(message);
      } catch (err) {
        snapshot = message;
      }
      messages.set(message.key.id, { message: snapshot, storedAt: Date.now() });
      prune();
      return true;
    },
    get(id) {
      prune();
      const entry = id ? messages.get(id) : null;
      return entry ? entry.message : undefined;
    },
    setBytes(id, result) {
      if (!id || !result || !Buffer.isBuffer(result.buffer)) return false;
      bytes.set(id, { result, storedAt: Date.now() });
      prune();
      return true;
    },
    getBytes(id) {
      prune();
      const entry = id ? bytes.get(id) : null;
      return entry ? entry.result : undefined;
    },
    get size() {
      return messages.size;
    },
  };
}

// Downloads view-once media the moment it arrives and caches the
// bytes in the archive, so a later ".vv" quote can be answered even
// if WhatsApp strips or expires the original.
async function captureViewOnce(message, options = {}) {
  const archive = options.archive;
  if (archive) archive.archive(message);
  const result = await retrieveViewOnce(message, options);
  if (archive && message && message.key) {
    archive.setBytes(message.key.id, result);
  }
  return result;
}

// Requests a placeholder resend for a view-once stub and waits for
// the recovered message, which Baileys emits as a messages.upsert
// with requestId set. Resolves with the recovered message, or null
// on timeout. If the built-in request fails (seen live: bad-request
// from assertSessions across many linked devices), falls back to a
// peer data operation relayed to the primary device only.
async function requestViewOnceResend(sock, stub, options = {}) {
  const timeoutMs = options.timeoutMs || 30000;
  const rawKey = stub && stub.key ? stub.key : stub;
  // Normalize the key the way the primary phone stored it: fromMe is
  // always a boolean, and participant only exists for group chats.
  // A quoted .vv stub built from contextInfo otherwise carries
  // fromMe undefined plus a DM participant, which does not match
  // the original message key.
  const key = rawKey && {
    id: rawKey.id,
    remoteJid: rawKey.remoteJid,
    fromMe: Boolean(rawKey.fromMe),
  };
  if (key && rawKey.participant && String(rawKey.remoteJid || '').endsWith('@g.us')) {
    key.participant = rawKey.participant;
  }
  if (!sock || !key || !key.id) {
    throw new TypeError('requestViewOnceResend needs a socket and a message key');
  }
  const recovered = new Promise((resolve) => {
    const timer = setTimeout(() => {
      sock.ev.off('messages.upsert', onUpsert);
      resolve(null);
    }, timeoutMs);
    const onUpsert = ({ messages, requestId }) => {
      for (const msg of messages || []) {
        if (msg && msg.key && msg.key.id === key.id && msg.message) {
          clearTimeout(timer);
          sock.ev.off('messages.upsert', onUpsert);
          resolve(msg);
          return;
        }
      }
      if (requestId) {
        // A response for another request; keep waiting for ours.
      }
    };
    sock.ev.on('messages.upsert', onUpsert);
  });
  try {
    await sock.requestPlaceholderResend(key);
  } catch (err) {
    if (options.logger) {
      options.logger.warn(
        { err: err.message },
        'placeholder resend failed, trying primary-device peer request'
      );
    }
    const { proto } = require('@whiskeysockets/baileys');
    const meId = sock.user && sock.user.id;
    if (!meId) throw err;
    const meUser = String(meId).split(':')[0].split('@')[0];
    const meJid = meUser + '@s.whatsapp.net';
    await sock.relayMessage(
      meJid,
      {
        protocolMessage: {
          peerDataOperationRequestMessage: {
            placeholderMessageResendRequest: [{ messageKey: key }],
            peerDataOperationRequestType:
              proto.Message.PeerDataOperationRequestType
                .PLACEHOLDER_MESSAGE_RESEND,
          },
          type: proto.Message.ProtocolMessage.Type
            .PEER_DATA_OPERATION_REQUEST_MESSAGE,
        },
      },
      {
        // Primary device is device 0; naming it explicitly keeps
        // relayMessage from fanning out to every linked device,
        // where one stale session fails the whole request.
        participant: { jid: meUser + ':0@s.whatsapp.net' },
        additionalAttributes: {
          category: 'peer',
          push_priority: 'high_force',
        },
      }
    );
  }
  return recovered;
}
