'use strict';

// Optional VoIP helper: place a 1:1 WhatsApp voice call and play audio
// (a file path, a URL, or a readable stream) into it, for example a full
// song fetched by the bot.
//
// The calling stack is baileys-voip, which is NOT a dependency of this
// package: it is an optional peer, loaded lazily on the first call, so
// normal installs stay light and every other helper works without it.
// baileys-voip is ESM-only, needs Node >= 20, FFmpeg on PATH (or
// FFMPEG_PATH) for anything other than raw PCM, node-datachannel for the
// default media-relay dialer, and it peer-depends on baileys ^7.2.0: the
// socket passed here must be a Baileys 7 socket. The socket this package
// currently bundles (@whiskeysockets/baileys 6.7.24) does not expose the
// surface baileys-voip needs (signalRepository.lidMapping, getStatus,
// and friends), so callWithAudio checks for it up front and fails with a
// clear error instead of crashing inside the call engine. Attach the
// helpers to a Baileys 7 socket with attachHelpers(sock) to use calls
// today; the bundled base will be upgraded after its breaking changes
// are audited.
//
// API follows baileys-voip itself (which mirrors @discordjs/voice):
// createCallManager(sock).place(jid), entersState(call, CallStatus.Active),
// call.subscribe(player), player.play(createAudioResource(source)),
// call.hangup(). This module wires those steps together with a ringing
// timeout and hangup when the audio ends.

const INSTALL_HINT =
  'npm install baileys-voip node-datachannel';

function voipError(message, code, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

function missingModuleError(name, cause) {
  return voipError(
    'sila-baileys VoIP needs the optional peer "' + name + '", which is ' +
      'not installed. Install it with: ' + INSTALL_HINT +
      ' (baileys-voip also needs Node >= 20, FFmpeg on PATH, and a ' +
      'baileys ^7.2.0 socket).',
    'SILA_VOIP_MISSING_PEER',
    cause
  );
}

function isMissingModule(err, name) {
  if (!err) return false;
  if (err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'MODULE_NOT_FOUND') {
    return String(err.message || '').includes(name) || !name;
  }
  return false;
}

// Lazy ESM load. baileys-voip ships "type": "module", so require() cannot
// load it; dynamic import() from CommonJS can.
async function loadVoipModule() {
  try {
    return await import('baileys-voip');
  } catch (err) {
    if (isMissingModule(err, 'baileys-voip') || isMissingModule(err, 'baileys')) {
      throw missingModuleError('baileys-voip', err);
    }
    throw voipError(
      'Failed to load baileys-voip: ' + (err && err.message ? err.message : err),
      'SILA_VOIP_LOAD_FAILED',
      err
    );
  }
}

async function assertNodeDatachannel() {
  try {
    await import('node-datachannel');
  } catch (err) {
    if (isMissingModule(err, 'node-datachannel')) {
      throw missingModuleError('node-datachannel', err);
    }
    throw voipError(
      'Failed to load node-datachannel: ' +
        (err && err.message ? err.message : err),
      'SILA_VOIP_LOAD_FAILED',
      err
    );
  }
}

// The socket surface baileys-voip's host layer actually touches. Checking
// it here turns a deep engine crash into one actionable message.
const REQUIRED_SOCKET_SURFACE = [
  ['getUSyncDevices', (sock) => typeof sock.getUSyncDevices === 'function'],
  ['assertSessions', (sock) => typeof sock.assertSessions === 'function'],
  ['sendNode', (sock) => typeof sock.sendNode === 'function'],
  ['generateMessageTag', (sock) => typeof sock.generateMessageTag === 'function'],
  ['getStatus', (sock) => typeof sock.getStatus === 'function'],
  ['authState.creds', (sock) => !!(sock.authState && sock.authState.creds)],
  [
    'signalRepository.lidMapping',
    (sock) =>
      !!(
        sock.signalRepository &&
        sock.signalRepository.lidMapping &&
        typeof sock.signalRepository.encryptMessage === 'function'
      ),
  ],
  ['ws.on', (sock) => !!(sock.ws && typeof sock.ws.on === 'function')],
  ['ev.on', (sock) => !!(sock.ev && typeof sock.ev.on === 'function')],
];

function assertCallCapableSocket(sock) {
  if (!sock || typeof sock !== 'object') {
    throw voipError(
      'callWithAudio needs a Baileys socket as its first argument.',
      'SILA_VOIP_BAD_SOCKET'
    );
  }
  const missing = REQUIRED_SOCKET_SURFACE.filter(
    ([, check]) => !check(sock)
  ).map(([name]) => name);
  if (missing.length) {
    throw voipError(
      'This socket cannot place VoIP calls: baileys-voip peer-depends on ' +
        'baileys ^7.2.0 and needs ' +
        missing.join(', ') +
        ', which this socket does not expose. The socket bundled with ' +
        'sila-baileys (@whiskeysockets/baileys 6.7.24) is not call-capable ' +
        'yet; attach the helpers to a baileys ^7.2.0 socket with ' +
        'attachHelpers(sock) and call sock.callWithAudio(...) on that.',
      'SILA_VOIP_SOCKET_INCOMPATIBLE'
    );
  }
}

function normalizeCallJid(jid) {
  if (typeof jid !== 'string' || !jid.trim()) {
    throw voipError(
      'callWithAudio needs a phone number or user jid, for example ' +
        '"254700000000" or "254700000000@s.whatsapp.net".',
      'SILA_VOIP_BAD_JID'
    );
  }
  const value = jid.trim();
  if (value.endsWith('@g.us')) {
    throw voipError(
      'callWithAudio places 1:1 calls; group jids are not supported. ' +
        'Pass a user jid instead.',
      'SILA_VOIP_BAD_JID'
    );
  }
  if (value.includes('@')) return value;
  const digits = value.replace(/[^\d]/g, '');
  if (!digits) {
    throw voipError(
      'callWithAudio needs a phone number or user jid, for example ' +
        '"254700000000" or "254700000000@s.whatsapp.net".',
      'SILA_VOIP_BAD_JID'
    );
  }
  return digits + '@s.whatsapp.net';
}

function assertAudioSource(source) {
  if (typeof source === 'string' && source.trim()) return;
  if (source && typeof source.pipe === 'function') return; // readable stream
  if (
    source &&
    typeof source.read === 'function' &&
    'ended' in source
  ) {
    return; // a pre-built baileys-voip AudioResource
  }
  throw voipError(
    'callWithAudio needs an audio source: a file path, a URL, or a ' +
      'readable stream (anything FFmpeg can read), or a baileys-voip ' +
      'AudioResource.',
    'SILA_VOIP_BAD_AUDIO'
  );
}

function assertVideoSource(source) {
  // A file path or URL: audio and video players each open the source,
  // so a one-shot readable stream cannot feed both.
  if (typeof source === 'string' && source.trim()) return;
  throw voipError(
    'callWithVideo needs a video file path or URL (anything FFmpeg can ' +
      'read, with audio and video).',
    'SILA_VOIP_BAD_VIDEO'
  );
}

function videoOptions(opts) {
  const width = opts.width == null ? 1280 : opts.width;
  const height = opts.height == null ? 720 : opts.height;
  const fps = opts.fps == null ? 30 : opts.fps;
  const bitrate = opts.bitrate == null ? 1800000 : opts.bitrate;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || width % 2 || height % 2) {
    throw voipError('Video width and height must be positive even integers.', 'SILA_VOIP_BAD_OPTION');
  }
  if (!Number.isFinite(fps) || fps <= 0 || fps > 60) {
    throw voipError('Video fps must be between 1 and 60.', 'SILA_VOIP_BAD_OPTION');
  }
  if (!Number.isFinite(bitrate) || bitrate <= 0) {
    throw voipError('Video bitrate must be a positive number.', 'SILA_VOIP_BAD_OPTION');
  }
  return { width, height, fps, bitrate };
}

function isPrebuiltResource(source) {
  return (
    !!source &&
    typeof source === 'object' &&
    typeof source.pipe !== 'function' &&
    typeof source.read === 'function' &&
    'ended' in source
  );
}

// One CallManager per socket: it taps the socket's call stanzas, so a
// second manager on the same socket would fight the first.
const managers = new WeakMap();
const activeCalls = new WeakMap();

function dialerOptions(voip, opts) {
  if (typeof opts.dialRelay === 'function') {
    return { dialRelay: opts.dialRelay };
  }
  const dialer = opts.dialer || 'node-datachannel';
  if (dialer === 'node-datachannel') return {}; // baileys-voip default
  if (dialer === 'udp') {
    // Android-identity logins get relays without an auth_token, which the
    // datachannel dialer cannot reach; the UDP dialer talks to the relay
    // the way the official mobile apps do and needs no node-datachannel.
    if (typeof voip.createUdpDialer !== 'function') {
      throw voipError(
        'This baileys-voip version has no createUdpDialer export.',
        'SILA_VOIP_LOAD_FAILED'
      );
    }
    return { dialRelay: voip.createUdpDialer() };
  }
  if (dialer === 'browser') {
    if (typeof voip.createBrowserDatachannelDialer !== 'function') {
      throw voipError(
        'This baileys-voip version has no createBrowserDatachannelDialer export.',
        'SILA_VOIP_LOAD_FAILED'
      );
    }
    return { dialRelay: voip.createBrowserDatachannelDialer() };
  }
  throw voipError(
    'Unknown dialer "' + dialer + '". Use "node-datachannel" (default), ' +
      '"udp" (Android-identity logins), "browser", or pass opts.dialRelay.',
    'SILA_VOIP_BAD_OPTION'
  );
}

async function resolveVoip(opts) {
  if (opts.voip) return opts.voip;
  if (typeof opts.loadVoip === 'function') {
    try {
      return await opts.loadVoip();
    } catch (err) {
      if (err && err.code && String(err.code).startsWith('SILA_VOIP')) throw err;
      if (isMissingModule(err, 'baileys-voip') || isMissingModule(err, 'baileys')) {
        throw missingModuleError('baileys-voip', err);
      }
      throw err;
    }
  }
  return loadVoipModule();
}

async function getCallManager(sock, opts = {}) {
  const cached = managers.get(sock);
  if (cached && !opts.forceNewManager) return cached;
  const voip = await resolveVoip(opts);
  if (!opts.voip && !opts.skipCompatCheck) assertCallCapableSocket(sock);
  const manager = voip.createCallManager(sock, dialerOptions(voip, opts));
  managers.set(sock, manager);
  return manager;
}

async function destroyCallManager(sock) {
  const manager = managers.get(sock);
  managers.delete(sock);
  activeCalls.delete(sock);
  if (manager && typeof manager.destroy === 'function') {
    await manager.destroy();
  }
}

function callStatus(call) {
  if (!call) return undefined;
  if (call.state && call.state.status) return call.state.status;
  return call.status;
}

// Wait for Active, but fail fast if the call ends first (declined, busy,
// unreachable) instead of sitting out the whole ringing timeout.
function waitForActive(call, timeoutMs, activeStatus, endedStatus) {
  return new Promise((resolve, reject) => {
    if (callStatus(call) === activeStatus) return resolve(call);
    if (callStatus(call) === endedStatus) {
      return reject(
        voipError('Call ended before it was answered.', 'SILA_VOIP_CALL_ENDED')
      );
    }
    let settled = false;
    const timer = setTimeout(() => {
      finish(
        voipError(
          'Call was not answered within ' + timeoutMs + 'ms.',
          'SILA_VOIP_RINGING_TIMEOUT'
        )
      );
    }, timeoutMs);
    if (timer.unref) timer.unref();
    function cleanup() {
      clearTimeout(timer);
      if (typeof call.off === 'function') {
        call.off('stateChange', onState);
        call.off(endedStatus, onEnded);
        call.off('error', onError);
      }
    }
    function finish(err) {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(call);
    }
    function onState(_from, to) {
      const status = to && to.status ? to.status : callStatus(call);
      if (status === activeStatus) finish();
      else if (status === endedStatus) {
        finish(
          voipError(
            'Call ended before it was answered.',
            'SILA_VOIP_CALL_ENDED'
          )
        );
      }
    }
    function onEnded() {
      finish(
        voipError('Call ended before it was answered.', 'SILA_VOIP_CALL_ENDED')
      );
    }
    function onError(err) {
      finish(
        voipError(
          'Call failed while ringing: ' +
            (err && err.message ? err.message : err),
          'SILA_VOIP_CALL_ERROR',
          err
        )
      );
    }
    call.on('stateChange', onState);
    call.on(endedStatus, onEnded);
    call.on('error', onError);
  });
}

/**
 * Place a 1:1 voice call to `jid` and play `audioSource` into it.
 *
 * Resolves once the call is Active and playback has started, with a
 * handle { call, player, manager, resource, hangup(), stop(), done }.
 * `done` resolves when the audio ends (the call is hung up then, unless
 * opts.hangupOnAudioEnd is false) or the call ends, and rejects on a
 * playback error. Pass opts.waitForEnd to await `done` before resolving,
 * which is the "play the full song, then return" shape.
 *
 * Options:
 * - ringingTimeoutMs (alias timeoutMs): default 45000.
 * - hangupOnAudioEnd: default true.
 * - waitForEnd: default false.
 * - volume: 0..n, enables inline volume on the resource.
 * - inputType: passed to createAudioResource ("arbitrary" default, or
 *   "raw" for s16le mono 16 kHz PCM). metadata is passed through too.
 * - dialer: "node-datachannel" (default), "udp" for Android-identity
 *   logins, or "browser"; or dialRelay, a baileys-voip RelayDialer.
 * - onStateChange(from, to, call), onPlayerStateChange(from, to, player),
 *   onError(err): event passthrough. The raw call and player are on the
 *   handle for anything else (call.on("stateChange", ...), call.receiver).
 * - voip / loadVoip: inject the baileys-voip module (tests, custom builds).
 * - skipCompatCheck: skip the Baileys 7 socket surface check.
 */
async function callWithMedia(sock, jid, source, opts = {}, video = false) {
  const target = normalizeCallJid(jid);
  if (video) assertVideoSource(source); else assertAudioSource(source);
  const videoOpts = video ? videoOptions(opts) : null;
  const ringingTimeoutMs =
    opts.ringingTimeoutMs != null
      ? opts.ringingTimeoutMs
      : opts.timeoutMs != null
        ? opts.timeoutMs
        : 45000;
  if (!(ringingTimeoutMs > 0)) {
    throw voipError(
      'ringingTimeoutMs must be a positive number of milliseconds.',
      'SILA_VOIP_BAD_OPTION'
    );
  }
  const hangupOnAudioEnd = opts.hangupOnAudioEnd !== false;

  const voip = await resolveVoip(opts);
  if (!opts.voip && !opts.skipCompatCheck) assertCallCapableSocket(sock);
  const dialer = opts.dialer || (opts.dialRelay ? 'custom' : 'node-datachannel');
  if (!opts.voip && dialer === 'node-datachannel') {
    await assertNodeDatachannel();
  }

  let manager = managers.get(sock);
  if (!manager || opts.forceNewManager) {
    manager = voip.createCallManager(sock, dialerOptions(voip, opts));
    managers.set(sock, manager);
  }
  if (typeof opts.onManagerError === 'function' && manager.on) {
    manager.on('error', opts.onManagerError);
  }

  const CallStatus = voip.CallStatus || {};
  const activeStatus = CallStatus.Active || 'active';
  const endedStatus = CallStatus.Ended || 'ended';
  const AudioPlayerStatus = voip.AudioPlayerStatus || {};
  const idleStatus = AudioPlayerStatus.Idle || 'idle';
  const playingStatus = AudioPlayerStatus.Playing || 'playing';

  const call = await manager.place(target, { video });
  const player = voip.createAudioPlayer(
    opts.playerOptions || {
      behaviors: { noSubscriber: 'pause' },
    }
  );
  const videoPlayer = video
    ? voip.createVideoPlayer(opts.videoPlayerOptions || { behaviors: { noSubscriber: 'pause' } })
    : null;

  let resource;
  let videoResource;
  let playbackStarted = false;
  let videoPlaybackStarted = false;
  let mediaEnding = false;
  let finished = false;
  let localHangup = false;
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // A caller who never awaits done must not crash on an unhandled
  // rejection; awaiting it later still sees the rejection.
  done.catch(() => {});

  const handle = {
    call,
    player,
    videoPlayer,
    manager,
    get resource() {
      return resource;
    },
    get videoResource() {
      return videoResource;
    },
    get state() {
      return call.state;
    },
    get status() {
      return callStatus(call);
    },
    done,
    hangup,
    stop: hangup,
    end: hangup,
  };

  async function hangup() {
    // Set before stopping anything: player idle and call ended events
    // fire synchronously inside stop()/hangup() and must not win the
    // finish reason over the local hangup.
    localHangup = true;
    for (const p of [player, videoPlayer]) {
      try {
        if (p && typeof p.stop === 'function') p.stop();
      } catch (_) {
        // Player already idle; hanging up is what matters.
      }
    }
    if (call && typeof call.hangup === 'function') {
      await call.hangup();
    }
    finish({ reason: 'local-hangup' });
  }

  function finish(result) {
    if (finished) return;
    finished = true;
    if (activeCalls.get(sock) === handle) activeCalls.delete(sock);
    resolveDone({ call, player, videoPlayer, ...result });
  }

  function fail(err) {
    if (finished) return;
    finished = true;
    if (activeCalls.get(sock) === handle) activeCalls.delete(sock);
    rejectDone(err);
  }

  if (call.on) {
    call.on('stateChange', (from, to) => {
      if (typeof opts.onStateChange === 'function') {
        opts.onStateChange(from, to, call);
      }
      const status = to && to.status ? to.status : callStatus(call);
      if (status === endedStatus) {
        for (const p of [player, videoPlayer]) { try { if (p && p.stop) p.stop(); } catch (_) {} }
        finish({
          reason: localHangup ? 'local-hangup' : 'call-ended',
          endReason: call.state ? call.state.endReason : undefined,
        });
      }
    });
    call.on('error', (err) => {
      if (typeof opts.onError === 'function') opts.onError(err);
    });
  }
  if (player.on) {
    player.on('stateChange', (from, to) => {
      if (typeof opts.onPlayerStateChange === 'function') {
        opts.onPlayerStateChange(from, to, player);
      }
      const status = to && to.status ? to.status : undefined;
      if (status === playingStatus) playbackStarted = true;
      if (status === idleStatus && playbackStarted && !localHangup && !mediaEnding) {
        mediaEnding = true;
        // The resource ran out (or was stopped): the song is over.
        const resourceError = resource && resource.error;
        try { if (videoPlayer && videoPlayer.stop) videoPlayer.stop(); } catch (_) {}
        if (resourceError) {
          fail(
            voipError(
              'Audio playback failed: ' +
                (resourceError.message || resourceError),
              'SILA_VOIP_AUDIO_ERROR',
              resourceError
            )
          );
          if (hangupOnAudioEnd) {
            Promise.resolve(call.hangup && call.hangup()).catch(() => {});
          }
          return;
        }
        if (hangupOnAudioEnd) {
          finish({ reason: 'audio-ended' });
          Promise.resolve(call.hangup && call.hangup()).catch(() => {});
        } else {
          finish({ reason: 'audio-ended', callLeftUp: true });
        }
      }
    });
    player.on('error', (err) => {
      if (mediaEnding) return;
      mediaEnding = true;
      if (typeof opts.onError === 'function') opts.onError(err);
      fail(
        voipError(
          'Audio playback failed: ' + (err && err.message ? err.message : err),
          'SILA_VOIP_AUDIO_ERROR',
          err
        )
      );
      if (hangupOnAudioEnd) {
        Promise.resolve(call.hangup && call.hangup()).catch(() => {});
      }
    });
  }

  if (videoPlayer && videoPlayer.on) {
    const VideoPlayerStatus = voip.VideoPlayerStatus || {};
    const videoIdle = VideoPlayerStatus.Idle || 'idle';
    const videoPlaying = VideoPlayerStatus.Playing || 'playing';
    videoPlayer.on('stateChange', (from, to) => {
      if (typeof opts.onVideoPlayerStateChange === 'function') {
        opts.onVideoPlayerStateChange(from, to, videoPlayer);
      }
      const status = to && to.status ? to.status : undefined;
      if (status === videoPlaying) videoPlaybackStarted = true;
      if (status === videoIdle && videoPlaybackStarted && !localHangup && !mediaEnding) {
        mediaEnding = true;
        const resourceError = videoResource && videoResource.error;
        try { if (player && player.stop) player.stop(); } catch (_) {}
        if (resourceError) {
          fail(voipError(
            'Video playback failed: ' + (resourceError.message || resourceError),
            'SILA_VOIP_VIDEO_ERROR', resourceError));
        } else if (hangupOnAudioEnd) {
          finish({ reason: 'video-ended' });
        } else {
          finish({ reason: 'video-ended', callLeftUp: true });
        }
        if (hangupOnAudioEnd) Promise.resolve(call.hangup && call.hangup()).catch(() => {});
      }
    });
    videoPlayer.on('error', (err) => {
      if (mediaEnding) return;
      mediaEnding = true;
      if (typeof opts.onError === 'function') opts.onError(err);
      try { if (player && player.stop) player.stop(); } catch (_) {}
      fail(voipError(
        'Video playback failed: ' + (err && err.message ? err.message : err),
        'SILA_VOIP_VIDEO_ERROR', err));
      if (hangupOnAudioEnd) Promise.resolve(call.hangup && call.hangup()).catch(() => {});
    });
  }

  activeCalls.set(sock, handle);

  try {
    await waitForActive(call, ringingTimeoutMs, activeStatus, endedStatus);
  } catch (err) {
    // Ringing timeout, decline, or error: do not leave a call ringing.
    try {
      if (call.hangup) await call.hangup();
    } catch (_) {
      // Already ended; the original error is the useful one.
    }
    if (activeCalls.get(sock) === handle) activeCalls.delete(sock);
    finished = true;
    rejectDone(err);
    throw err;
  }

  // Build the resource only once the call is Active, so FFmpeg does not
  // decode (and a stream does not drain) while the phone is still ringing.
  resource = !video && isPrebuiltResource(source)
    ? source
    : voip.createAudioResource(source, {
        inputType: opts.inputType,
        inlineVolume: opts.volume != null ? true : opts.inlineVolume,
        metadata: opts.metadata,
      });
  if (opts.volume != null && resource.volume) {
    resource.volume.setVolume(opts.volume);
  }
  if (video) {
    videoResource = voip.createVideoResource(source, {
      width: videoOpts.width,
      height: videoOpts.height,
      fps: videoOpts.fps,
      bitrate: videoOpts.bitrate,
      keyframeInterval: opts.keyframeInterval,
      inputType: opts.videoInputType,
      metadata: opts.metadata,
    });
  }

  call.subscribe(player);
  if (videoPlayer) call.subscribe(videoPlayer);
  player.play(resource);
  if (videoPlayer) videoPlayer.play(videoResource);

  if (opts.waitForEnd) {
    await done;
  }
  return handle;
}

async function callWithAudio(sock, jid, audioSource, opts = {}) {
  return callWithMedia(sock, jid, audioSource, opts, false);
}

/**
 * Place a 1:1 video call and play a video file/URL into it, audio and
 * video together. Defaults to 1280x720 at 30 fps and 1.8 Mbit/s,
 * re-encoded by FFmpeg/libx264 to H.264 Constrained Baseline, the form
 * WhatsApp sends. Options width/height/fps/bitrate/keyframeInterval
 * tune the video; the rest match callWithAudio. The handle adds
 * videoPlayer and videoResource; done resolves 'video-ended' or
 * 'audio-ended', whichever finishes first.
 */
async function callWithVideo(sock, jid, videoSource, opts = {}) {
  return callWithMedia(sock, jid, videoSource, opts, true);
}

/** Hang up the current callWithAudio/callWithVideo call, if any. */
async function endCall(sock) {
  const handle = activeCalls.get(sock);
  if (handle) {
    await handle.hangup();
    return true;
  }
  const manager = managers.get(sock);
  if (manager && manager.active && typeof manager.active.values === 'function') {
    const calls = [...manager.active.values()].filter(
      (call) => callStatus(call) !== 'ended'
    );
    await Promise.all(
      calls.map((call) =>
        Promise.resolve(call.hangup && call.hangup()).catch(() => {})
      )
    );
    return calls.length > 0;
  }
  return false;
}

function attachVoipHelpers(sock) {
  sock.callWithAudio = (jid, audioSource, opts) =>
    callWithAudio(sock, jid, audioSource, opts);
  sock.callWithVideo = (jid, videoSource, opts) =>
    callWithVideo(sock, jid, videoSource, opts);
  sock.endCall = () => endCall(sock);
  sock.stopCall = sock.endCall;
  sock.getCallManager = (opts) => getCallManager(sock, opts);
  sock.destroyCallManager = () => destroyCallManager(sock);
  return sock;
}

module.exports = {
  attachVoipHelpers,
  callWithAudio,
  callWithVideo,
  endCall,
  stopCall: endCall,
  getCallManager,
  destroyCallManager,
  normalizeCallJid,
  assertCallCapableSocket,
};
