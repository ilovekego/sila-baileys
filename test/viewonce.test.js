'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../src/index');
const viewonce = require('../src/viewonce');

function viewOnceImage(wrapper) {
  return {
    key: { id: 'ABC', remoteJid: '254711111111@s.whatsapp.net' },
    message: {
      [wrapper]: {
        message: {
          imageMessage: {
            url: 'https://example.invalid/media',
            mimetype: 'image/jpeg',
            caption: 'secret',
            fileLength: 1234,
            width: 800,
            height: 600,
          },
        },
      },
    },
  };
}

test('unwrapViewOnce recognises all three wrappers', () => {
  for (const wrapper of [
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
  ]) {
    const out = viewonce.unwrapViewOnce(viewOnceImage(wrapper));
    assert.equal(out.isViewOnce, true);
    assert.equal(out.wrapper, wrapper);
    assert.ok(out.content.imageMessage);
    assert.equal(lib.isViewOnceMessage(viewOnceImage(wrapper)), true);
  }
});

test('plain media is not view-once but still described', () => {
  const msg = {
    key: { id: 'X' },
    message: { videoMessage: { mimetype: 'video/mp4', seconds: 9 } },
  };
  assert.equal(viewonce.isViewOnceMessage(msg), false);
  const info = viewonce.getViewOnceMedia(msg);
  assert.equal(info.type, 'video');
  assert.equal(info.mimetype, 'video/mp4');
  assert.equal(info.isViewOnce, false);
});

test('getViewOnceMedia returns metadata for view-once image', () => {
  const info = viewonce.getViewOnceMedia(viewOnceImage('viewOnceMessageV2'));
  assert.equal(info.type, 'image');
  assert.equal(info.mimetype, 'image/jpeg');
  assert.equal(info.caption, 'secret');
  assert.equal(info.fileLength, 1234);
  assert.equal(info.isViewOnce, true);
});

test('retrieveViewOnce downloads via injected downloader', async () => {
  const payload = Buffer.from('fake-jpeg-bytes');
  const out = await lib.retrieveViewOnce(viewOnceImage('viewOnceMessage'), {
    download: async (msg) => {
      assert.ok(msg.message.viewOnceMessage);
      return payload;
    },
  });
  assert.ok(Buffer.isBuffer(out.buffer));
  assert.equal(out.buffer.toString(), 'fake-jpeg-bytes');
  assert.equal(out.type, 'image');
  assert.equal(out.mimetype, 'image/jpeg');
  assert.equal(out.isViewOnce, true);
  assert.equal(out.size, payload.length);
});

test('retrieveViewOnce rejects non-media messages', async () => {
  await assert.rejects(
    () =>
      lib.retrieveViewOnce(
        { key: { id: 'T' }, message: { conversation: 'hi' } },
        { download: async () => Buffer.alloc(0) }
      ),
    /does not contain downloadable media/
  );
});

test('attachHelpers adds view-once helpers to a socket', async () => {
  const fakeSock = {
    user: { id: '254700000000@s.whatsapp.net' },
    relayMessage: async () => {},
    updateMediaMessage: async (msg) => msg,
  };
  lib.attachHelpers(fakeSock);
  assert.equal(typeof fakeSock.retrieveViewOnce, 'function');
  assert.equal(typeof fakeSock.downloadViewOnce, 'function');
  assert.equal(fakeSock.isViewOnceMessage(viewOnceImage('viewOnceMessage')), true);
});
