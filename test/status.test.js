'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { autoViewStatus, resolveStatusParticipant } = require('../src/status');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeSock(overrides = {}) {
  const ev = new EventEmitter();
  const calls = { receipts: [], asserts: [], sent: [] };
  const sock = {
    ev,
    calls,
    readMessages: async (keys) => { calls.receipts.push(...keys); },
    assertSessions: async (jids, force) => { calls.asserts.push({ jids, force }); return true; },
    sendMessage: async (jid, content, opts) => { calls.sent.push({ jid, content, opts }); },
    signalRepository: { lidMapping: { getPNForLID: async () => null } },
    ...overrides,
  };
  return sock;
}

function statusMsg(id, key = {}, message = { imageMessage: {} }) {
  return {
    key: { remoteJid: 'status@broadcast', id, fromMe: false, participant: '254700000001@s.whatsapp.net', ...key },
    message,
    messageTimestamp: Math.floor(Date.now() / 1000),
  };
}

test('views every status, no cap skips', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1 });
  const messages = Array.from({ length: 60 }, (_, i) => statusMsg('S' + i));
  sock.ev.emit('messages.upsert', { messages, type: 'notify' });
  await sleep(300);
  assert.strictEqual(handle.stats().viewed, 60);
  assert.strictEqual(sock.calls.receipts.length, 60);
  handle.stop();
});

test('receipt is PN-only even when participant is LID with participantPn', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1 });
  sock.ev.emit('messages.upsert', {
    messages: [statusMsg('A1', { participant: '12345@lid', participantPn: '254700000002:3@s.whatsapp.net' })],
    type: 'notify',
  });
  await sleep(50);
  assert.strictEqual(sock.calls.receipts[0].participant, '254700000002@s.whatsapp.net');
  assert.strictEqual(sock.calls.receipts[0].remoteJid, 'status@broadcast');
  handle.stop();
});

test('LID-only publisher resolved via lidMapping', async () => {
  const sock = fakeSock({
    signalRepository: { lidMapping: { getPNForLID: async () => '254700000003@s.whatsapp.net' } },
  });
  const handle = autoViewStatus(sock, { delayMs: 1 });
  sock.ev.emit('messages.upsert', {
    messages: [statusMsg('A2', { participant: '999@lid' })],
    type: 'notify',
  });
  await sleep(50);
  assert.strictEqual(handle.stats().viewed, 1);
  assert.strictEqual(sock.calls.receipts[0].participant, '254700000003@s.whatsapp.net');
  handle.stop();
});

test('unresolved LID is retried, never receipted to @lid', async () => {
  let mapped = null;
  const sock = fakeSock({
    signalRepository: { lidMapping: { getPNForLID: async () => mapped } },
  });
  const handle = autoViewStatus(sock, { delayMs: 1, retryBaseMs: 10, resolveRetries: 5 });
  sock.ev.emit('messages.upsert', {
    messages: [statusMsg('A3', { participant: '888@lid' })],
    type: 'notify',
  });
  await sleep(30);
  assert.strictEqual(sock.calls.receipts.length, 0);
  mapped = '254700000004@s.whatsapp.net';
  await sleep(120);
  assert.strictEqual(handle.stats().viewed, 1);
  assert.strictEqual(sock.calls.receipts[0].participant, '254700000004@s.whatsapp.net');
  handle.stop();
});

test('assertSessions before receipt, cached per publisher', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1 });
  sock.ev.emit('messages.upsert', {
    messages: [statusMsg('B1'), statusMsg('B2')],
    type: 'notify',
  });
  await sleep(80);
  assert.strictEqual(sock.calls.asserts.length, 1);
  assert.deepStrictEqual(sock.calls.asserts[0], { jids: ['254700000001@s.whatsapp.net'], force: false });
  handle.stop();
});

test('receipt failure force-recreates session and retries', async () => {
  let failures = 1;
  const sock = fakeSock({
    readMessages: async (keys) => {
      if (failures-- > 0) throw new Error('stream error');
      sock.calls.receipts.push(...keys);
    },
  });
  const handle = autoViewStatus(sock, { delayMs: 1, retryBaseMs: 10 });
  sock.ev.emit('messages.upsert', { messages: [statusMsg('C1')], type: 'notify' });
  await sleep(150);
  const stats = handle.stats();
  assert.strictEqual(stats.viewed, 1);
  assert.strictEqual(stats.receiptFailures, 1);
  assert.strictEqual(stats.sessionRecreations, 1);
  assert.ok(sock.calls.asserts.some((a) => a.force === true));
  handle.stop();
});

test('dedupe redelivered status, skip own/auxiliary/expired', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1 });
  const old = statusMsg('D4');
  old.messageTimestamp = Math.floor(Date.now() / 1000) - 25 * 3600;
  sock.ev.emit('messages.upsert', {
    messages: [
      statusMsg('D1'),
      statusMsg('D1'),
      statusMsg('D2', { fromMe: true }),
      statusMsg('D3', {}, { reactionMessage: {} }),
      old,
      { key: { remoteJid: '254700000001@s.whatsapp.net', id: 'X1', fromMe: false }, message: { conversation: 'hi' } },
    ],
    type: 'notify',
  });
  await sleep(80);
  const stats = handle.stats();
  assert.strictEqual(stats.viewed, 1);
  assert.strictEqual(stats.duplicates, 1);
  assert.strictEqual(stats.skippedOwn, 1);
  assert.strictEqual(stats.skippedAuxiliary, 1);
  assert.strictEqual(stats.skippedExpired, 1);
  assert.ok(stats.lastFreshInboundAt > 0);
  assert.strictEqual(stats.freshInbound, 5);
  handle.stop();
});

test('undecrypted status stub is still viewed by key', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1 });
  const stub = statusMsg('E1');
  delete stub.message;
  sock.ev.emit('messages.upsert', { messages: [stub], type: 'append' });
  await sleep(50);
  assert.strictEqual(handle.stats().viewed, 1);
  handle.stop();
});

test('react option reacts after viewing with statusJidList', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1, react: 'fire', reactDelayMs: 1 });
  sock.ev.emit('messages.upsert', { messages: [statusMsg('F1')], type: 'notify' });
  await sleep(80);
  assert.strictEqual(handle.stats().reacted, 1);
  assert.strictEqual(sock.calls.sent[0].jid, 'status@broadcast');
  assert.deepStrictEqual(sock.calls.sent[0].opts.statusJidList, ['254700000001@s.whatsapp.net']);
  handle.stop();
});

test('resolveStatusParticipant prefers PN fields', async () => {
  const sock = fakeSock();
  assert.strictEqual(
    await resolveStatusParticipant({ participant: '1@lid', remoteJidAlt: '254700000009@s.whatsapp.net' }, sock),
    '254700000009@s.whatsapp.net'
  );
  assert.strictEqual(await resolveStatusParticipant({ participant: '1@lid' }, sock), null);
});

test('react keeps original LID participant, receipt stays PN', async () => {
  const sock = fakeSock();
  const handle = autoViewStatus(sock, { delayMs: 1, react: 'heart', reactDelayMs: 1 });
  sock.ev.emit('messages.upsert', {
    messages: [statusMsg('F2', { participant: '12345@lid', participantPn: '254700000002@s.whatsapp.net' })],
    type: 'notify',
  });
  await sleep(80);
  assert.strictEqual(handle.stats().viewed, 1);
  assert.strictEqual(handle.stats().reacted, 1);
  assert.strictEqual(sock.calls.receipts[0].participant, '254700000002@s.whatsapp.net');
  assert.strictEqual(sock.calls.sent[0].content.react.key.participant, '12345@lid');
  assert.deepStrictEqual(sock.calls.sent[0].opts.statusJidList, ['12345@lid']);
  handle.stop();
});
