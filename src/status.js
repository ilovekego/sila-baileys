'use strict';

// Status autoview with Bad MAC hardening.
//
// Lessons ported from a production bot whose status autoview/autoreact
// receipts repeatedly killed its socket (connected but zero fresh
// inbound, Bad MAC storms on reconnect):
//
// 1. A status read receipt addressed to an @lid participant is
//    malformed for WhatsApp status ack routing and can kill the
//    socket (stream:error). Receipts are PN-only: resolve the
//    publisher to a phone JID (participantPn / remoteJidAlt /
//    participantAlt, then the LID mapping) and never send a receipt
//    to an @lid. LID-only publishers are retried later, when the
//    mapping may have arrived, instead of being receipted wrong.
// 2. assertSessions() the publisher before the receipt so a missing
//    or stale Signal session is (re)created up front instead of
//    surfacing as Bad MAC / "No matching sessions" on the next
//    inbound decrypt. On receipt failure, force-recreate the peer
//    session once (assertSessions force) and retry. Session files,
//    pre-keys and credentials are never pruned or deleted here.
// 3. Every status is viewed. The queue is unbounded and nothing is
//    skipped for rate: jobs are paced (default 1s apart, the
//    original production cadence) but pacing only delays, it never
//    drops. Failed receipts retry with backoff and are requeued
//    behind newer statuses so one bad publisher cannot block all.
// 4. Dedupe by publisher + status id, so append-history redelivery
//    after a reconnect does not re-receipt the same status.
// 5. Fresh-inbound watchdog counters: a connected socket with no
//    fresh inbound is a zombie until proven otherwise. stats()
//    exposes lastFreshInboundAt so callers can watch it.
//
// Statuses older than 24h are gone from WhatsApp, so receipting
// them is pointless; maxAgeMs defaults to 24h and can be raised.

const STATUS_JID = 'status@broadcast';
const PHONE_SUFFIXES = ['@s.whatsapp.net', '@c.us'];

function isPhoneJid(value) {
  return typeof value === 'string' && PHONE_SUFFIXES.some((s) => value.endsWith(s));
}

function isLidJid(value) {
  return typeof value === 'string' && value.endsWith('@lid');
}

function normalizePhoneJid(jid) {
  // Strip device suffix: 2547...:12@s.whatsapp.net -> 2547...@s.whatsapp.net
  const [user, server] = String(jid).split('@');
  return user.split(':')[0] + '@' + server;
}

async function resolveStatusParticipant(key, sock) {
  const candidates = [
    key && key.participantPn,
    key && key.remoteJidAlt,
    key && key.participantAlt,
    key && key.participant,
  ].filter(Boolean);
  const phone = candidates.find(isPhoneJid);
  if (phone) return normalizePhoneJid(phone);
  const lid = candidates.find(isLidJid);
  if (!lid) return null;
  try {
    const mapped = await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid);
    return isPhoneJid(mapped) ? normalizePhoneJid(mapped) : null;
  } catch {
    return null;
  }
}

function isAuxiliaryStatus(message) {
  // Reactions/revokes to a status are not statuses themselves.
  const content = message && message.message;
  if (!content) return false; // undecrypted stub: receipt by key still works
  return Boolean(content.reactionMessage || content.protocolMessage);
}

function statusTimestampMs(message) {
  const ts = message && message.messageTimestamp;
  if (!ts) return null;
  const n = typeof ts === 'object' ? Number(ts.low ?? ts) : Number(ts);
  return Number.isFinite(n) && n > 0 ? n * 1000 : null;
}

function autoViewStatus(sock, options = {}) {
  const {
    delayMs = 1000,
    react = null,
    reactDelayMs = 2000,
    maxAgeMs = 24 * 60 * 60 * 1000,
    maxRetries = 5,
    retryBaseMs = 5000,
    resolveRetries = 10,
    assertCacheMs = 60 * 60 * 1000,
    onView = null,
    onError = null,
    logger = null,
  } = options;

  const queue = [];
  const seen = new Map(); // dedupeKey -> viewedAt
  const asserted = new Map(); // participant -> assertedAt
  const stats = {
    received: 0,
    queued: 0,
    viewed: 0,
    reacted: 0,
    duplicates: 0,
    skippedOwn: 0,
    skippedAuxiliary: 0,
    skippedExpired: 0,
    unresolved: 0,
    receiptFailures: 0,
    sessionRecreations: 0,
    lastViewedAt: null,
    lastFreshInboundAt: null,
    freshInbound: 0,
  };
  let running = false;
  let stopped = false;
  let paused = false;
  let lastReceiptAt = 0;
  const timers = new Set();

  const log = (level, obj, msg) => {
    try { logger && logger[level] && logger[level](obj, msg); } catch { /* ignore */ }
  };
  const sleep = (ms) => new Promise((resolve) => {
    const t = setTimeout(() => { timers.delete(t); resolve(); }, ms);
    if (t.unref) t.unref();
    timers.add(t);
  });

  function pruneSeen(now) {
    if (seen.size < 5000) return;
    for (const [k, at] of seen) if (now - at > maxAgeMs) seen.delete(k);
    while (seen.size > 5000) seen.delete(seen.keys().next().value);
  }

  async function ensureSession(participant, force) {
    if (typeof sock.assertSessions !== 'function') return;
    const now = Date.now();
    if (!force && now - (asserted.get(participant) || 0) < assertCacheMs) return;
    await sock.assertSessions([participant], Boolean(force));
    asserted.set(participant, now);
    if (force) stats.sessionRecreations += 1;
  }

  async function sendViewReceipt(participant, statusId) {
    const key = { remoteJid: STATUS_JID, id: statusId, fromMe: false, participant };
    if (typeof sock.readMessages === 'function') {
      await sock.readMessages([key]);
    } else if (typeof sock.sendReceipt === 'function') {
      await sock.sendReceipt(STATUS_JID, participant, [statusId], 'read');
    } else {
      throw new Error('socket has no readMessages/sendReceipt');
    }
  }

  async function processJob(job) {
    const participant = await resolveStatusParticipant(job.key, sock);
    if (!participant) {
      job.resolveAttempts = (job.resolveAttempts || 0) + 1;
      if (job.resolveAttempts <= resolveRetries && !stopped) {
        // LID mapping may arrive later; requeue at the back after a
        // delay instead of dropping or receipting the @lid.
        sleep(Math.min(retryBaseMs * job.resolveAttempts, 60000)).then(() => {
          if (!stopped) { queue.push(job); pump(); }
        });
      } else {
        stats.unresolved += 1;
        log('warn', { statusId: job.key.id }, 'status publisher unresolved (LID-only), not viewed');
        if (onError) onError(new Error('status publisher unresolved'), job);
      }
      return;
    }

    const dedupeKey = participant + '|' + job.key.id;
    if (seen.has(dedupeKey)) { stats.duplicates += 1; return; }

    // Pace receipts; never skip. Wait out the remainder of delayMs.
    const wait = delayMs - (Date.now() - lastReceiptAt);
    if (wait > 0) await sleep(wait);
    if (stopped) return;

    try {
      await ensureSession(participant, false);
      await sendViewReceipt(participant, job.key.id);
    } catch (err) {
      stats.receiptFailures += 1;
      job.attempts = (job.attempts || 0) + 1;
      if (job.attempts <= maxRetries && !stopped) {
        // Recreate the peer Signal session once, then retry behind
        // newer statuses. No session files are deleted.
        try { await ensureSession(participant, true); } catch { /* retry anyway */ }
        log('warn', { statusId: job.key.id, attempt: job.attempts, err: err && err.message }, 'status receipt failed, retrying');
        sleep(Math.min(retryBaseMs * job.attempts, 60000)).then(() => {
          if (!stopped) { queue.push(job); pump(); }
        });
        return;
      }
      log('warn', { statusId: job.key.id, err: err && err.message }, 'status receipt gave up after retries');
      if (onError) onError(err, job);
      return;
    }

    lastReceiptAt = Date.now();
    seen.set(dedupeKey, lastReceiptAt);
    pruneSeen(lastReceiptAt);
    stats.viewed += 1;
    stats.lastViewedAt = lastReceiptAt;
    if (onView) onView({ participant, statusId: job.key.id, viewed: stats.viewed });

    if (react) {
      try {
        if (reactDelayMs > 0) await sleep(reactDelayMs);
        // Reaction addressing must keep the poster's ORIGINAL identity
        // form (usually @lid in Baileys 7.x). The view receipt above is
        // PN-only, but converting the reaction key participant to PN
        // makes WhatsApp deliver the heart to our own devices only:
        // it shows on our side, never on the poster's. Keep the
        // original participant for the reaction key + statusJidList
        // so both use the same JID form as the incoming status.
        const reactParticipant = job.key.participant || participant;
        await ensureSession(reactParticipant, false);
        await sock.sendMessage(STATUS_JID, {
          react: { text: react, key: { remoteJid: STATUS_JID, id: job.key.id, fromMe: false, participant: reactParticipant } },
        }, { statusJidList: [reactParticipant] });
        stats.reacted += 1;
      } catch (err) {
        log('warn', { statusId: job.key.id, err: err && err.message }, 'status reaction failed');
      }
    }
  }

  async function pump() {
    if (running || stopped) return;
    running = true;
    try {
      while (queue.length && !stopped) {
        if (paused) { await sleep(1000); continue; }
        const job = queue.shift();
        try { await processJob(job); } catch (err) {
          log('warn', { err: err && err.message }, 'status autoview job failed');
        }
      }
    } finally {
      running = false;
    }
  }

  function enqueue(message) {
    const key = message && message.key;
    if (!key || key.remoteJid !== STATUS_JID || !key.id) return false;
    stats.received += 1;
    if (key.fromMe) { stats.skippedOwn += 1; return false; }
    if (isAuxiliaryStatus(message)) { stats.skippedAuxiliary += 1; return false; }
    const ts = statusTimestampMs(message);
    if (ts && Date.now() - ts > maxAgeMs) { stats.skippedExpired += 1; return false; }
    queue.push({ key, attempts: 0, resolveAttempts: 0 });
    stats.queued += 1;
    pump();
    return true;
  }

  const onUpsert = ({ messages, type } = {}) => {
    for (const message of messages || []) {
      const key = message && message.key;
      if (type === 'notify' && key && !key.fromMe) {
        stats.freshInbound += 1;
        stats.lastFreshInboundAt = Date.now();
      }
      enqueue(message);
    }
  };
  const onNewsletterStatus = (event) => {
    if (!event || event.isSender || !event.messageId) return;
    const content = event.content || {};
    enqueue({
      key: {
        remoteJid: STATUS_JID,
        id: event.messageId,
        participant: event.participant || event.participantPn || event.participantAlt || event.remoteJidAlt,
        participantPn: event.participantPn,
        participantAlt: event.participantAlt,
        remoteJidAlt: event.remoteJidAlt,
        fromMe: false,
      },
      message: content.type === 'reaction'
        ? { reactionMessage: content }
        : content.type === 'revoke'
          ? { protocolMessage: content }
          : content.message,
      messageTimestamp: event.timestamp,
    });
  };
  const onConnection = (update = {}) => {
    if (update.connection === 'close') paused = true;
    if (update.connection === 'open') { paused = false; pump(); }
  };

  sock.ev.on('messages.upsert', onUpsert);
  sock.ev.on('newsletter.status', onNewsletterStatus);
  sock.ev.on('connection.update', onConnection);

  const handle = {
    stop() {
      stopped = true;
      queue.length = 0;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      if (typeof sock.ev.off === 'function') {
        sock.ev.off('messages.upsert', onUpsert);
        sock.ev.off('newsletter.status', onNewsletterStatus);
        sock.ev.off('connection.update', onConnection);
      }
    },
    stats: () => ({ ...stats, pending: queue.length, paused }),
    enqueue,
  };
  return handle;
}

function attachStatusHelpers(sock) {
  sock.autoViewStatus = (options) => autoViewStatus(sock, options);
  return sock;
}

module.exports = {
  autoViewStatus,
  attachStatusHelpers,
  resolveStatusParticipant,
  isPhoneJid,
  isLidJid,
};
