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

test('quoted view-once (.vv reply) is detected and downloaded as its own message', async () => {
  const msg = {
    key: { id: 'VV1', remoteJid: '254711111111@s.whatsapp.net' },
    message: {
      extendedTextMessage: {
        text: '.vv',
        contextInfo: {
          stanzaId: 'ORIGINAL1',
          quotedMessage: {
            viewOnceMessageV2: {
              message: {
                imageMessage: {
                  url: 'https://example.invalid/media',
                  mimetype: 'image/jpeg',
                  caption: '',
                },
              },
            },
          },
        },
      },
    },
  };
  assert.equal(viewonce.isViewOnceMessage(msg), true);
  const info = viewonce.getViewOnceMedia(msg);
  assert.equal(info.type, 'image');
  assert.equal(info.quoted, true);
  assert.equal(info.stanzaId, 'ORIGINAL1');
  const out = await lib.retrieveViewOnce(msg, {
    download: async (target) => {
      assert.equal(target.key.id, 'ORIGINAL1');
      assert.ok(target.message.imageMessage);
      return Buffer.from('quoted-bytes');
    },
  });
  assert.equal(out.buffer.toString(), 'quoted-bytes');
  assert.equal(out.quoted, true);
  assert.equal(out.isViewOnce, true);
});

test('media viewOnce flag without wrapper counts as view-once', () => {
  const msg = {
    key: { id: 'F1' },
    message: { imageMessage: { mimetype: 'image/jpeg', viewOnce: true } },
  };
  assert.equal(viewonce.isViewOnceMessage(msg), true);
});

test('quoted view-once resolves to stored original with media key', async () => {
  const store = lib.createMessageStore(200);
  const original = {
    key: { id: 'ORIG2', remoteJid: '254711111111@s.whatsapp.net' },
    message: {
      viewOnceMessageV2: {
        message: {
          imageMessage: {
            url: 'https://example.invalid/media',
            mediaKey: Buffer.alloc(32, 7),
            mimetype: 'image/jpeg',
          },
        },
      },
    },
  };
  store.set(original);
  // A later stripped copy must not overwrite the stored original.
  store.set({
    key: { id: 'ORIG2' },
    message: { imageMessage: { mimetype: 'image/jpeg' } },
  });
  assert.equal(viewonce.getViewOnceMedia(store.get('ORIG2')).hasMediaKey, true);
  const quote = {
    key: { id: 'VV2', remoteJid: '254711111111@s.whatsapp.net' },
    message: {
      extendedTextMessage: {
        text: '.vv',
        contextInfo: {
          stanzaId: 'ORIG2',
          quotedMessage: {
            viewOnceMessageV2: {
              message: { imageMessage: { mimetype: 'image/jpeg' } },
            },
          },
        },
      },
    },
  };
  const info = viewonce.getViewOnceMedia(quote);
  assert.equal(info.hasMediaKey, false);
  assert.equal(info.hasUrl, false);
  const out = await lib.retrieveViewOnce(quote, {
    store,
    download: async (target) => {
      assert.equal(target.key.id, 'ORIG2');
      assert.ok(target.message.viewOnceMessageV2);
      return Buffer.from('stored-bytes');
    },
  });
  assert.equal(out.buffer.toString(), 'stored-bytes');
});

test('quoted view-once without store gives a clear error', async () => {
  const quote = {
    key: { id: 'VV3' },
    message: {
      extendedTextMessage: {
        text: '.vv',
        contextInfo: {
          stanzaId: 'MISSING',
          quotedMessage: {
            viewOnceMessage: {
              message: { imageMessage: { mimetype: 'image/jpeg' } },
            },
          },
        },
      },
    },
  };
  await assert.rejects(
    () => lib.retrieveViewOnce(quote),
    /quoted view-once media has no media key/
  );
});

test('message store is bounded', () => {
  const store = lib.createMessageStore(2);
  for (const id of ['A', 'B', 'C']) {
    store.set({ key: { id }, message: { conversation: id } });
  }
  assert.equal(store.size, 2);
  assert.equal(store.has('A'), false);
  assert.equal(store.has('C'), true);
});


test('isViewOnceStub detects unavailable view-once stub', () => {
  const stub = { key: { id: 'S1', isViewOnce: true }, messageStubType: 2 };
  assert.equal(viewonce.isViewOnceStub(stub), true);
  assert.equal(lib.isViewOnceStub(stub), true);
  assert.equal(viewonce.isViewOnceStub(viewOnceImage('viewOnceMessage')), false);
  // DM stub shape seen live 2026-12-23: empty wrapper, no media inside.
  const dmStub = {
    key: { id: 'S2', isViewOnce: true },
    message: { viewOnceMessage: { message: {} } },
  };
  assert.equal(viewonce.isViewOnceStub(dmStub), true);
  const stripped = {
    key: { id: 'S3', isViewOnce: true },
    message: { viewOnceMessage: { message: { imageMessage: { mimetype: 'image/jpeg' } } } },
  };
  assert.equal(viewonce.isViewOnceStub(stripped), true);
  const full = viewOnceImage('viewOnceMessage');
  full.key.isViewOnce = true;
  full.message.viewOnceMessage.message.imageMessage.mediaKey = Buffer.from('k');
  full.message.viewOnceMessage.message.imageMessage.url = 'https://example.invalid/x';
  assert.equal(viewonce.isViewOnceStub(full), false);
});

test('archive captures original and bytes for later .vv', async () => {
  const archive = viewonce.createViewOnceArchive();
  const msg = viewOnceImage('viewOnceMessageV2');
  msg.message.viewOnceMessageV2.message.imageMessage.mediaKey = Buffer.from('k');
  const out = await viewonce.captureViewOnce(msg, {
    archive,
    download: async () => Buffer.from('bytes'),
  });
  assert.equal(out.buffer.toString(), 'bytes');
  assert.ok(archive.get('ABC'));
  const quoted = {
    key: { id: 'VV9' },
    message: { extendedTextMessage: { text: '.vv', contextInfo: {
      stanzaId: 'ABC',
      quotedMessage: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg' } } } },
    } } },
  };
  const again = await viewonce.retrieveViewOnce(quoted, { archive });
  assert.equal(again.buffer.toString(), 'bytes');
});

test('requestViewOnceResend resolves recovered upsert', async () => {
  const { EventEmitter } = require('node:events');
  const ev = new EventEmitter();
  const sock = {
    ev,
    user: { id: '254700000000:1@s.whatsapp.net' },
    requestPlaceholderResend: async () => 'PDO1',
  };
  const promise = viewonce.requestViewOnceResend(
    sock,
    { key: { id: 'S1', remoteJid: '254711111111@s.whatsapp.net', isViewOnce: true } },
    { timeoutMs: 1000 }
  );
  ev.emit('messages.upsert', {
    requestId: 'PDO1',
    messages: [{ key: { id: 'S1' }, message: { imageMessage: {} } }],
  });
  const recovered = await promise;
  assert.equal(recovered.key.id, 'S1');
});

test('Browsers.android gives the Android identity view-once needs', () => {
  assert.deepEqual(lib.Browsers.android('Chrome'), ['Chrome', 'Android', '']);
  assert.deepEqual(lib.Browsers.android(), ['Chrome', 'Android', '']);
  // Upstream identities still pass through unchanged.
  assert.deepEqual(lib.Browsers.ubuntu('Chrome'), ['Ubuntu', 'Chrome', '22.04.4']);
  assert.deepEqual(lib.VIEW_ONCE_BROWSER, ['Chrome', 'Android', '']);
});

test('silaSocketOptions sets the Android identity and passes options through', () => {
  const auth = { creds: {} };
  const config = lib.silaSocketOptions({ auth, syncFullHistory: false });
  assert.deepEqual(config.browser, ['Chrome', 'Android', '']);
  assert.equal(config.auth, auth);
  assert.equal(config.syncFullHistory, false);
  // An explicit browser wins, and mutating a returned tuple is safe.
  const custom = lib.silaSocketOptions({ browser: ['Ubuntu', 'Chrome', '22.04.4'] });
  assert.deepEqual(custom.browser, ['Ubuntu', 'Chrome', '22.04.4']);
  config.browser[1] = 'Mutated';
  assert.deepEqual(lib.VIEW_ONCE_BROWSER, ['Chrome', 'Android', '']);
  assert.deepEqual(lib.silaSocketOptions().browser, ['Chrome', 'Android', '']);
});

test('Android identity registers as ANDROID_PHONE platformType', () => {
  // Registration derives platformType from browser[1]; upstream has no
  // ANDROID enum entry, so SILA Baileys aliases it to ANDROID_PHONE.
  const { proto, getPlatformId } = lib;
  assert.equal(proto.DeviceProps.PlatformType.ANDROID, proto.DeviceProps.PlatformType.ANDROID_PHONE);
  assert.equal(getPlatformId(lib.VIEW_ONCE_BROWSER[1]), String(proto.DeviceProps.PlatformType.ANDROID_PHONE));
});
