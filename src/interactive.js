'use strict';

// Native interactive message helpers for WhatsApp, built on the raw
// interactiveMessage proto. The upstream Baileys package exposes the proto
// types but no helpers for carousel, list, or native-flow buttons, so this
// module builds those messages directly and relays them with the
// biz/native_flow node WhatsApp expects.

const zlib = require('zlib');
const {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  proto,
} = require('@whiskeysockets/baileys');

function text(value, max) {
  return String(value == null ? '' : value).slice(0, max);
}

// --- Solid colour PNG header image (no external asset needed) ---

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function solidPng(width, height, rgb) {
  const [r, g, b] = rgb;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Button builders ---

// Accepts friendly button shapes:
//   { text, url }                 -> cta_url
//   { text, copy } / { text, code } -> cta_copy
//   { text, phone }               -> cta_call
//   { text, id }                  -> quick_reply
//   { name, buttonParamsJson }    -> passed through unchanged
function buildButton(button) {
  if (!button || typeof button !== 'object') {
    throw new TypeError('button must be an object');
  }
  if (button.name && button.buttonParamsJson) {
    return { name: button.name, buttonParamsJson: button.buttonParamsJson };
  }
  const displayText = text(button.text || button.displayText || 'Open', 25);
  if (button.url) {
    return {
      name: 'cta_url',
      buttonParamsJson: JSON.stringify({
        display_text: displayText,
        url: button.url,
        merchant_url: button.url,
      }),
    };
  }
  const copyCode = button.copy != null ? button.copy : button.code;
  if (copyCode != null) {
    return {
      name: 'cta_copy',
      buttonParamsJson: JSON.stringify({
        display_text: displayText,
        copy_code: String(copyCode),
      }),
    };
  }
  if (button.phone) {
    return {
      name: 'cta_call',
      buttonParamsJson: JSON.stringify({
        display_text: displayText,
        phone_number: String(button.phone),
      }),
    };
  }
  return {
    name: 'quick_reply',
    buttonParamsJson: JSON.stringify({
      display_text: displayText,
      id: String(button.id != null ? button.id : displayText),
    }),
  };
}

function buildButtons(buttons, max) {
  return (buttons || []).slice(0, max || 3).map(buildButton);
}

// --- Content builders (pure, unit-testable) ---

function wrapInteractive(interactiveMessage) {
  return {
    viewOnceMessage: {
      message: {
        messageContextInfo: { deviceListMetadataVersion: 2, deviceListMetadata: {} },
        interactiveMessage,
      },
    },
  };
}

function buildButtonsContent(options) {
  const opts = options || {};
  const buttons = buildButtons(opts.buttons, 3);
  if (!buttons.length) throw new Error('sendButtons: at least one button is required');
  return wrapInteractive(
    proto.Message.InteractiveMessage.fromObject({
      body: { text: text(opts.text || opts.body, 1024) },
      header: {
        title: text(opts.title, 60),
        subtitle: text(opts.subtitle, 60),
        hasMediaAttachment: false,
      },
      footer: { text: text(opts.footer, 60) },
      nativeFlowMessage: { buttons, messageParamsJson: '' },
    })
  );
}

function buildListContent(options) {
  const opts = options || {};
  const sections = (opts.sections || []).map((section) => ({
    title: text(section.title, 24),
    rows: (section.rows || []).map((row) => ({
      id: String(row.id != null ? row.id : row.title),
      title: text(row.title, 24),
      description: text(row.description, 72),
    })),
  }));
  if (!sections.length || !sections[0].rows.length) {
    throw new Error('sendList: at least one section with one row is required');
  }
  const button = {
    name: 'single_select',
    buttonParamsJson: JSON.stringify({
      title: text(opts.buttonText || opts.buttonTitle || 'Select', 24),
      sections,
    }),
  };
  return wrapInteractive(
    proto.Message.InteractiveMessage.fromObject({
      body: { text: text(opts.text || opts.body, 1024) },
      header: {
        title: text(opts.title, 60),
        subtitle: text(opts.subtitle, 60),
        hasMediaAttachment: false,
      },
      footer: { text: text(opts.footer, 60) },
      nativeFlowMessage: { buttons: [button], messageParamsJson: '' },
    })
  );
}

function buildQuickRepliesContent(options) {
  const opts = options || {};
  const replies = opts.replies || opts.buttons || [];
  if (!replies.length) throw new Error('sendQuickReplies: at least one reply is required');
  return buildButtonsContent({
    ...opts,
    buttons: replies.map((reply) =>
      typeof reply === 'string' ? { text: reply, id: reply } : reply
    ),
  });
}

async function buildCarouselCard(sock, card) {
  let header = { title: text(card.title, 60), hasMediaAttachment: false };
  try {
    const media = card.imageUrl
      ? { image: { url: card.imageUrl } }
      : card.image
        ? { image: card.image }
        : { image: solidPng(800, 450, card.color || [20, 83, 45]) };
    const prepared = await prepareWAMessageMedia(media, {
      upload: sock.waUploadToServer,
    });
    if (prepared && prepared.imageMessage) {
      header = {
        title: header.title,
        hasMediaAttachment: true,
        imageMessage: prepared.imageMessage,
      };
    }
  } catch (err) {
    // Text header fallback when media upload is unavailable.
  }
  return {
    header,
    body: { text: text(card.body, 300) },
    footer: { text: text(card.footer, 60) },
    nativeFlowMessage: { buttons: buildButtons(card.buttons, 3) },
  };
}

async function buildCarouselContent(sock, options) {
  const opts = options || {};
  const cards = [];
  for (const card of (opts.cards || []).slice(0, 10)) {
    cards.push(await buildCarouselCard(sock, card));
  }
  if (!cards.length) throw new Error('sendCarousel: at least one card is required');
  return wrapInteractive({
    body: { text: text(opts.text || opts.body, 300) },
    footer: { text: text(opts.footer, 60) },
    header: { title: text(opts.title, 60), hasMediaAttachment: false },
    carouselMessage: { cards },
  });
}

// --- Relay ---

const BIZ_NATIVE_FLOW_NODE = {
  tag: 'biz',
  attrs: {},
  content: [
    {
      tag: 'interactive',
      attrs: { type: 'native_flow', v: '1' },
      // Version 9: newer button types (cta_copy) are gated on the
      // native_flow version; at version 2 the client silently drops
      // the copy button while url/quick_reply/list still render.
      content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
    },
  ],
};

async function relayInteractive(sock, jid, content, options) {
  const opts = options || {};
  const msg = generateWAMessageFromContent(jid, content, {
    userJid: (sock.user && sock.user.id) || jid,
    ...(opts.quoted ? { quoted: opts.quoted } : {}),
  });
  await sock.relayMessage(jid, msg.message, {
    messageId: msg.key.id,
    additionalNodes: [BIZ_NATIVE_FLOW_NODE],
  });
  return msg.key;
}

// --- Send helpers (standalone: sendX(sock, jid, options)) ---

async function sendButtons(sock, jid, options) {
  return relayInteractive(sock, jid, buildButtonsContent(options), options);
}

async function sendList(sock, jid, options) {
  return relayInteractive(sock, jid, buildListContent(options), options);
}

async function sendQuickReplies(sock, jid, options) {
  return relayInteractive(sock, jid, buildQuickRepliesContent(options), options);
}

async function sendCarousel(sock, jid, options) {
  const content = await buildCarouselContent(sock, options);
  return relayInteractive(sock, jid, content, options);
}

async function sendCopyButton(sock, jid, options) {
  const opts = options || {};
  return sendButtons(sock, jid, {
    ...opts,
    buttons: [{ text: opts.buttonText || 'Copy Code', copy: opts.code }],
  });
}

async function sendUrlButton(sock, jid, options) {
  const opts = options || {};
  return sendButtons(sock, jid, {
    ...opts,
    buttons: [{ text: opts.buttonText || 'Open', url: opts.url }],
  });
}

// --- Socket attachment ---

// Adds sock.sendCarousel / sendList / sendQuickReplies / sendButtons /
// sendCopyButton / sendUrlButton, each called as (jid, options).
function attachHelpers(sock) {
  sock.sendCarousel = (jid, options) => sendCarousel(sock, jid, options);
  sock.sendList = (jid, options) => sendList(sock, jid, options);
  sock.sendQuickReplies = (jid, options) => sendQuickReplies(sock, jid, options);
  sock.sendButtons = (jid, options) => sendButtons(sock, jid, options);
  sock.sendCopyButton = (jid, options) => sendCopyButton(sock, jid, options);
  sock.sendUrlButton = (jid, options) => sendUrlButton(sock, jid, options);
  return sock;
}

module.exports = {
  attachHelpers,
  buildButton,
  buildButtons,
  buildButtonsContent,
  buildCarouselCard,
  buildCarouselContent,
  buildListContent,
  buildQuickRepliesContent,
  relayInteractive,
  sendButtons,
  sendCarousel,
  sendCopyButton,
  sendList,
  sendQuickReplies,
  sendUrlButton,
  solidPng,
};
