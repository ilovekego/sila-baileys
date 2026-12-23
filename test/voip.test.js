'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const lib = require('../src/index');
const voipHelper = require('../src/voip');

// A fake baileys-voip module with the same shapes as the real one:
// createCallManager(sock).place(jid) -> Call (EventEmitter, state.status,
// subscribe(player), hangup()), createAudioPlayer() -> player
// (play(resource), stop(), stateChange), createAudioResource(source, opts).
function fakeVoip({ answer = true, endBeforeAnswer = false } = {}) {
  const seen = { managers: 0, placed: [], resources: [], managerOpts: [] };
  class FakeCall extends EventEmitter {
    constructor(jid) {
      super();
      this.peer = jid;
      this.state = { status: 'offering' };
      this.hungUp = false;
      this.subscribed = null;
      this.subscriptions = [];
    }
    get status() {
      return this.state.status;
    }
    setStatus(status) {
      const from = { ...this.state };
      this.state = { status };
      this.emit('stateChange', from, this.state);
      this.emit(status, from, this.state);
    }
    subscribe(player) {
      this.subscribed = player;
      this.subscriptions.push(player);
      return { player, unsubscribe() {} };
    }
    async hangup() {
      this.hungUp = true;
      if (this.state.status !== 'ended') this.setStatus('ended');
    }
  }
  class FakePlayer extends EventEmitter {
    constructor() {
      super();
      this.state = { status: 'idle' };
      this.played = null;
    }
    setStatus(status) {
      const from = { ...this.state };
      this.state = { status };
      this.emit('stateChange', from, this.state);
      this.emit(status, from, this.state);
    }
    play(resource) {
      this.played = resource;
      setImmediate(() => this.setStatus('playing'));
    }
    stop() {
      if (this.state.status === 'idle') return false;
      this.setStatus('idle');
      return true;
    }
    finish() {
      this.setStatus('idle');
    }
  }
  const voip = {
    CallStatus: {
      Offering: 'offering',
      Ringing: 'ringing',
      Connecting: 'connecting',
      Active: 'active',
      Ended: 'ended',
    },
    AudioPlayerStatus: { Idle: 'idle', Playing: 'playing', Buffering: 'buffering' },
    VideoPlayerStatus: { Idle: 'idle', Playing: 'playing', Buffering: 'buffering' },
    createUdpDialer: () => 'udp-dialer',
    createCallManager(sock, opts) {
      seen.managers += 1;
      seen.managerOpts.push(opts);
      const manager = new EventEmitter();
      manager.active = new Map();
      manager.place = async (jid, placeOpts) => {
        seen.placed.push({ jid, placeOpts });
        const call = new FakeCall(jid);
        manager.active.set('call-1', call);
        seen.call = call;
        if (endBeforeAnswer) {
          setImmediate(() => call.setStatus('ended'));
        } else if (answer) {
          setImmediate(() => call.setStatus('ringing'));
          setImmediate(() => call.setStatus('active'));
        }
        return call;
      };
      manager.destroy = async () => {
        seen.destroyed = true;
      };
      seen.manager = manager;
      return manager;
    },
    createAudioPlayer() {
      seen.player = new FakePlayer();
      return seen.player;
    },
    createVideoPlayer() {
      seen.videoPlayer = new FakePlayer();
      return seen.videoPlayer;
    },
    createVideoResource(source, opts) {
      const resource = { source, opts, ended: false, read() {} };
      seen.videoResources = seen.videoResources || [];
      seen.videoResources.push(resource);
      return resource;
    },
    createAudioResource(source, opts) {
      const resource = {
        source,
        opts,
        ended: false,
        read() {},
        volume: opts && opts.inlineVolume
          ? {
              volume: 1,
              setVolume(v) {
                this.volume = v;
              },
            }
          : undefined,
      };
      seen.resources.push(resource);
      return resource;
    },
  };
  return { voip, seen };
}

function fakeSock() {
  return {};
}

test('exports voip helpers and attaches them to sockets', () => {
  assert.equal(typeof lib.callWithAudio, 'function');
  assert.equal(typeof lib.callWithVideo, 'function');
  assert.equal(typeof lib.endCall, 'function');
  assert.equal(typeof lib.stopCall, 'function');
  assert.equal(typeof lib.getCallManager, 'function');
  const sock = lib.attachHelpers({});
  assert.equal(typeof sock.callWithAudio, 'function');
  assert.equal(typeof sock.callWithVideo, 'function');
  assert.equal(typeof sock.endCall, 'function');
  assert.equal(typeof sock.stopCall, 'function');
});

test('normalizeCallJid accepts numbers and user jids, rejects groups', () => {
  assert.equal(
    voipHelper.normalizeCallJid('254700000000'),
    '254700000000@s.whatsapp.net'
  );
  assert.equal(
    voipHelper.normalizeCallJid('+254 700 000 000'),
    '254700000000@s.whatsapp.net'
  );
  assert.equal(
    voipHelper.normalizeCallJid('254700000000@s.whatsapp.net'),
    '254700000000@s.whatsapp.net'
  );
  assert.equal(voipHelper.normalizeCallJid('123@lid'), '123@lid');
  assert.throws(
    () => voipHelper.normalizeCallJid('120363000000000000@g.us'),
    /1:1 calls/
  );
  assert.throws(() => voipHelper.normalizeCallJid(''), /phone number/);
});

test('missing baileys-voip fails with a clear install error', async () => {
  const sock = fakeSock();
  await assert.rejects(
    lib.callWithAudio(sock, '254700000000', './song.mp3', {
      loadVoip: async () => {
        const err = new Error(
          "Cannot find package 'baileys-voip' imported from /app/src/voip.js"
        );
        err.code = 'ERR_MODULE_NOT_FOUND';
        throw err;
      },
    }),
    (err) => {
      assert.equal(err.code, 'SILA_VOIP_MISSING_PEER');
      assert.match(err.message, /npm install baileys-voip node-datachannel/);
      return true;
    }
  );
});

test('incompatible socket fails clearly before placing a call', async () => {
  const { voip, seen } = fakeVoip();
  // loadVoip path (not injected voip) still runs the socket surface check.
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
      loadVoip: async () => voip,
    }),
    (err) => {
      assert.equal(err.code, 'SILA_VOIP_SOCKET_INCOMPATIBLE');
      assert.match(err.message, /baileys \^7\.2\.0/);
      assert.match(err.message, /lidMapping/);
      return true;
    }
  );
  assert.equal(seen.placed.length, 0);
});

test('callWithAudio places, waits for active, plays, hangs up on audio end', async () => {
  const { voip, seen } = fakeVoip();
  const sock = lib.attachHelpers(fakeSock());
  const states = [];
  const handle = await sock.callWithAudio('254700000000', './song.mp3', {
    voip,
    audioProcessing: 'none',
    onStateChange: (from, to) => states.push(to.status),
  });
  assert.deepEqual(seen.placed, [
    { jid: '254700000000@s.whatsapp.net', placeOpts: { video: false } },
  ]);
  assert.equal(seen.resources.length, 1);
  assert.equal(seen.resources[0].source, './song.mp3');
  assert.equal(seen.call.subscribed, seen.player);
  assert.equal(seen.player.played, seen.resources[0]);
  assert.equal(handle.call, seen.call);
  assert.equal(handle.player, seen.player);
  assert.equal(handle.status, 'active');
  assert.ok(states.includes('active'));

  // Let playback start, then the song ends: idle after playing.
  await new Promise((resolve) => setImmediate(resolve));
  seen.player.finish();
  const result = await handle.done;
  assert.equal(result.reason, 'audio-ended');
  assert.equal(seen.call.hungUp, true);
});

test('waitForEnd resolves only after the audio ends (full song)', async () => {
  const { voip, seen } = fakeVoip();
  const sock = fakeSock();
  let resolved = false;
  const pending = lib
    .callWithAudio(sock, '254700000000@s.whatsapp.net', 'https://example.com/song.mp3', {
      voip,
      audioProcessing: 'none',
      waitForEnd: true,
    })
    .then((handle) => {
      resolved = true;
      return handle;
    });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(resolved, false);
  seen.player.finish();
  const handle = await pending;
  assert.equal(resolved, true);
  assert.equal(seen.resources[0].source, 'https://example.com/song.mp3');
  assert.equal((await handle.done).reason, 'audio-ended');
});

test('stream source, volume and inputType pass through to the resource', async () => {
  const { voip, seen } = fakeVoip();
  const stream = Readable.from([Buffer.alloc(10)]);
  const handle = await lib.callWithAudio(fakeSock(), '123@lid', stream, {
    voip,
    volume: 0.5,
    inputType: 'raw',
    metadata: { title: 'song' },
  });
  assert.equal(seen.resources[0].source, stream);
  assert.equal(seen.resources[0].opts.inputType, 'raw');
  assert.equal(seen.resources[0].opts.inlineVolume, true);
  assert.deepEqual(seen.resources[0].opts.metadata, { title: 'song' });
  assert.equal(seen.resources[0].volume.volume, 0.5);
  await handle.hangup();
  assert.equal((await handle.done).reason, 'local-hangup');
});

test('ringing timeout hangs up and rejects', async () => {
  const { voip, seen } = fakeVoip({ answer: false });
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
      voip,
      ringingTimeoutMs: 30,
    }),
    (err) => {
      assert.equal(err.code, 'SILA_VOIP_RINGING_TIMEOUT');
      assert.match(err.message, /not answered within 30ms/);
      return true;
    }
  );
  assert.equal(seen.call.hungUp, true);
  assert.equal(seen.resources.length, 0);
});

test('call ending before answer rejects fast, no resource built', async () => {
  const { voip, seen } = fakeVoip({ endBeforeAnswer: true });
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
      voip,
      ringingTimeoutMs: 5000,
    }),
    (err) => err.code === 'SILA_VOIP_CALL_ENDED'
  );
  assert.equal(seen.resources.length, 0);
});

test('endCall hangs up the current call; manager is cached per socket', async () => {
  const { voip, seen } = fakeVoip();
  const sock = lib.attachHelpers(fakeSock());
  const first = await sock.callWithAudio('254700000000', './a.mp3', { voip, audioProcessing: 'none' });
  assert.equal(await sock.endCall(), true);
  assert.equal(seen.call.hungUp, true);
  assert.equal((await first.done).reason, 'local-hangup');
  assert.equal(await sock.endCall(), false);

  const second = await sock.callWithAudio('254700000000', './b.mp3', { voip, audioProcessing: 'none' });
  assert.equal(seen.managers, 1);
  await second.stop();
  await sock.destroyCallManager();
  assert.equal(seen.destroyed, true);
});

test('hangupOnAudioEnd false leaves the call up', async () => {
  const { voip, seen } = fakeVoip();
  const handle = await lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
    voip,
    hangupOnAudioEnd: false,
  });
  await new Promise((resolve) => setImmediate(resolve));
  seen.player.finish();
  const result = await handle.done;
  assert.equal(result.reason, 'audio-ended');
  assert.equal(result.callLeftUp, true);
  assert.equal(seen.call.hungUp, false);
  await handle.hangup();
});

test('udp dialer is passed to createCallManager', async () => {
  const { voip, seen } = fakeVoip();
  const handle = await lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
    voip,
    audioProcessing: 'none',
    dialer: 'udp',
  });
  assert.deepEqual(seen.managerOpts, [{ dialRelay: 'udp-dialer' }]);
  await handle.hangup();
});

test('bad audio source and bad jid reject before loading voip', async () => {
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '254700000000', null, {}),
    (err) => err.code === 'SILA_VOIP_BAD_AUDIO'
  );
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '120363000000000000@g.us', './song.mp3', {}),
    (err) => err.code === 'SILA_VOIP_BAD_JID'
  );
});


test('callWithVideo places a video call and plays audio plus 720p video', async () => {
  const { voip, seen } = fakeVoip();
  const sock = lib.attachHelpers(fakeSock());
  const handle = await sock.callWithVideo('254700000000', './clip.mp4', {
    voip,
    audioProcessing: 'none',
    fps: 25,
  });
  assert.deepEqual(seen.placed, [
    { jid: '254700000000@s.whatsapp.net', placeOpts: { video: true } },
  ]);
  assert.equal(seen.resources[0].source, './clip.mp4');
  assert.equal(seen.videoResources.length, 1);
  assert.equal(seen.videoResources[0].source, './clip.mp4');
  assert.equal(seen.videoResources[0].opts.width, 1280);
  assert.equal(seen.videoResources[0].opts.height, 720);
  assert.equal(seen.videoResources[0].opts.fps, 25);
  assert.equal(seen.videoResources[0].opts.bitrate, 1800000);
  assert.deepEqual(seen.call.subscriptions, [seen.player, seen.videoPlayer]);
  assert.equal(seen.videoPlayer.played, seen.videoResources[0]);
  assert.equal(handle.videoPlayer, seen.videoPlayer);
  await new Promise((resolve) => setImmediate(resolve));
  seen.videoPlayer.finish();
  const result = await handle.done;
  assert.equal(result.reason, 'video-ended');
  assert.equal(seen.call.hungUp, true);
});

test('callWithVideo validates source and dimensions', async () => {
  await assert.rejects(
    lib.callWithVideo(fakeSock(), '254700000000', null, {}),
    (err) => err.code === 'SILA_VOIP_BAD_VIDEO'
  );
  const { voip } = fakeVoip();
  await assert.rejects(
    lib.callWithVideo(fakeSock(), '254700000000', './clip.mp4', { voip, width: 1279 }),
    (err) => err.code === 'SILA_VOIP_BAD_OPTION'
  );
});


test('enhanced audio processing is the default and masters to raw PCM', async () => {
  const filter = voipHelper.buildCallAudioFilter();
  assert.match(filter, /pan=mono\|c0=0\.5\*c0\+0\.5\*c1/);
  assert.match(filter, /highpass=f=65/);
  assert.match(filter, /lowpass=f=7800/);
  assert.match(filter, /loudnorm=I=-14:TP=-1\.5:LRA=11/);
  assert.match(filter, /aresample=16000:resampler=soxr/);
  assert.match(filter, /alimiter=limit=0\.8414/);
  assert.match(
    voipHelper.buildCallAudioFilter({ loudnessLufs: -16, truePeakDb: -2 }),
    /loudnorm=I=-16:TP=-2/
  );
  const { voip, seen } = fakeVoip();
  const handle = await lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', { voip });
  // Resource is fed a mastered raw PCM stream, not the raw file.
  assert.equal(seen.resources[0].opts.inputType, 'raw');
  assert.equal(typeof seen.resources[0].source.pipe, 'function');
  seen.resources[0].source.destroy();
  await handle.hangup();
});

test('audioProcessing none and raw input pass through untouched', async () => {
  const { voip, seen } = fakeVoip();
  const handle = await lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
    voip,
    audioProcessing: 'none',
  });
  assert.equal(seen.resources[0].source, './song.mp3');
  assert.equal(seen.resources[0].opts.inputType, undefined);
  await handle.hangup();
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
      voip,
      audioProcessing: 'loud',
    }),
    (err) => err.code === 'SILA_VOIP_BAD_OPTION'
  );
  await assert.rejects(
    lib.callWithAudio(fakeSock(), '254700000000', './song.mp3', {
      voip,
      loudnessLufs: 0,
    }),
    (err) => err.code === 'SILA_VOIP_BAD_OPTION'
  );
});

test('callWithVideo accepts a separately prepared audio track', async () => {
  const { voip, seen } = fakeVoip();
  const handle = await lib.callWithVideo(fakeSock(), '254700000000', './clip.mp4', {
    voip,
    audioSource: './clip.pcm',
    audioInputType: 'raw',
  });
  assert.equal(seen.resources[0].source, './clip.pcm');
  assert.equal(seen.resources[0].opts.inputType, 'raw');
  assert.equal(seen.videoResources[0].source, './clip.mp4');
  await handle.hangup();
});

test('callWithVideo holds audio until first video frames are ready', async () => {
  const { voip, seen } = fakeVoip();
  const order = [];
  const origVideo = voip.createVideoResource;
  voip.createVideoResource = (source, opts) => {
    const resource = origVideo(source, opts);
    resource.readable = false;
    setTimeout(() => { resource.readable = true; }, 120);
    return resource;
  };
  const origAudioPlayer = voip.createAudioPlayer;
  voip.createAudioPlayer = () => {
    const player = origAudioPlayer();
    const play = player.play.bind(player);
    player.play = (resource) => { order.push(['audio', Date.now()]); play(resource); };
    return player;
  };
  const origVideoPlayer = voip.createVideoPlayer;
  voip.createVideoPlayer = () => {
    const player = origVideoPlayer();
    const play = player.play.bind(player);
    player.play = (resource) => { order.push(['video', Date.now()]); play(resource); };
    return player;
  };
  const started = Date.now();
  const handle = await lib.callWithVideo(fakeSock(), '254700000000', './clip.mp4', {
    voip,
    audioSource: './clip.pcm',
    audioInputType: 'raw',
    fps: 29.97,
  });
  // Both players started only after the video resource was readable,
  // video first, in the same tick.
  assert.equal(order.length, 2);
  assert.equal(order[0][0], 'video');
  assert.equal(order[1][0], 'audio');
  assert.ok(order[0][1] - started >= 100, 'audio held for video buffering');
  assert.ok(order[1][1] - order[0][1] < 50, 'audio and video start together');
  assert.equal(seen.videoResources[0].opts.fps, 29.97);
  await handle.hangup();
});
