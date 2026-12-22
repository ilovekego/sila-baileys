'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { proto } = require('@whiskeysockets/baileys');
const lib = require('../src/index');
const interactive = require('../src/interactive');

function encode(content) {
  const message = proto.Message.fromObject(content);
  const bytes = proto.Message.encode(message).finish();
  assert.ok(bytes.length > 0);
  return proto.Message.decode(bytes);
}

function interactiveOf(decoded) {
  return decoded.viewOnceMessage.message.interactiveMessage;
}

test('exports official surface plus helpers', () => {
  assert.equal(typeof lib.makeWASocket, 'function');
  assert.equal(typeof lib.useMultiFileAuthState, 'function');
  assert.equal(typeof lib.sendCarousel, 'function');
  assert.equal(typeof lib.sendList, 'function');
  assert.equal(typeof lib.sendButtons, 'function');
});

test('buildButton maps friendly shapes', () => {
  assert.equal(lib.buildButton({ text: 'Visit', url: 'https://example.com' }).name, 'cta_url');
  assert.equal(lib.buildButton({ text: 'Copy', copy: '1234' }).name, 'cta_copy');
  assert.equal(lib.buildButton({ text: 'Call', phone: '254700000000' }).name, 'cta_call');
  assert.equal(lib.buildButton({ text: 'Yes', id: 'yes' }).name, 'quick_reply');
  const copy = JSON.parse(lib.buildButton({ text: 'Copy', code: 'ABCD' }).buttonParamsJson);
  assert.equal(copy.copy_code, 'ABCD');
});

test('buttons content encodes as interactive proto', () => {
  const decoded = encode(
    lib.buildButtonsContent({
      text: 'Choose',
      footer: 'SILA',
      buttons: [
        { text: 'Visit', url: 'https://example.com' },
        { text: 'Copy Code', copy: 'ABCD-1234' },
        { text: 'Yes', id: 'yes' },
      ],
    })
  );
  const buttons = interactiveOf(decoded).nativeFlowMessage.buttons;
  assert.deepEqual(
    buttons.map((b) => b.name),
    ['cta_url', 'cta_copy', 'quick_reply']
  );
});

test('list content encodes single_select sections', () => {
  const decoded = encode(
    lib.buildListContent({
      text: 'Pick a university',
      buttonText: 'Universities',
      sections: [
        {
          title: 'Kenya',
          rows: [{ id: 'embu', title: 'Embu', description: 'University of Embu' }],
        },
      ],
    })
  );
  const button = interactiveOf(decoded).nativeFlowMessage.buttons[0];
  assert.equal(button.name, 'single_select');
  const params = JSON.parse(button.buttonParamsJson);
  assert.equal(params.sections[0].rows[0].id, 'embu');
});

test('quick replies content encodes', () => {
  const decoded = encode(
    lib.buildQuickRepliesContent({ text: 'Continue?', replies: ['Yes', 'No'] })
  );
  const buttons = interactiveOf(decoded).nativeFlowMessage.buttons;
  assert.equal(buttons.length, 2);
  assert.equal(JSON.parse(buttons[0].buttonParamsJson).id, 'Yes');
});

test('carousel content encodes cards with text header fallback', async () => {
  const fakeSock = {
    user: { id: '254700000000@s.whatsapp.net' },
    waUploadToServer: async () => {
      throw new Error('offline in test');
    },
  };
  const content = await lib.buildCarouselContent(fakeSock, {
    text: 'Products',
    cards: [
      {
        title: 'SadeNet',
        body: 'Deploy apps',
        buttons: [{ text: 'Visit', url: 'https://example.com' }],
      },
      {
        title: 'SILA MD',
        body: 'WhatsApp bot',
        buttons: [{ text: 'Start', id: 'start' }],
      },
    ],
  });
  const decoded = encode(content);
  const cards = interactiveOf(decoded).carouselMessage.cards;
  assert.equal(cards.length, 2);
  assert.equal(cards[0].header.title, 'SadeNet');
  assert.equal(cards[0].nativeFlowMessage.buttons[0].name, 'cta_url');
});

test('send helpers relay with biz native_flow node', async () => {
  const relayed = [];
  const fakeSock = {
    user: { id: '254700000000@s.whatsapp.net' },
    waUploadToServer: async () => {
      throw new Error('offline in test');
    },
    relayMessage: async (jid, message, options) => {
      relayed.push({ jid, message, options });
    },
  };
  lib.attachHelpers(fakeSock);
  await fakeSock.sendButtons('254711111111@s.whatsapp.net', {
    text: 'Hi',
    buttons: [{ text: 'Copy Code', copy: 'ABCD' }],
  });
  await fakeSock.sendList('254711111111@s.whatsapp.net', {
    text: 'Pick',
    sections: [{ title: 'S', rows: [{ id: 'a', title: 'A' }] }],
  });
  await fakeSock.sendCarousel('254711111111@s.whatsapp.net', {
    text: 'Cards',
    cards: [{ title: 'One', body: 'Body', buttons: [{ text: 'Go', id: 'go' }] }],
  });
  assert.equal(relayed.length, 3);
  for (const item of relayed) {
    assert.equal(item.options.additionalNodes[0].tag, 'biz');
    assert.ok(item.options.messageId);
    // cta_copy is dropped by the client below native_flow version 9.
    const nativeFlow = item.options.additionalNodes[0].content[0].content[0];
    assert.equal(nativeFlow.attrs.v, '9');
  }
});

test('solidPng produces a PNG header', () => {
  const png = interactive.solidPng(10, 10, [20, 83, 45]);
  assert.deepEqual([...png.slice(0, 4)], [137, 80, 78, 71]);
});
