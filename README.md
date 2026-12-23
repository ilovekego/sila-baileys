# SILA Baileys

A WhatsApp socket library with native interactive message helpers:
carousel cards, list menus, quick replies, and URL, copy, and call buttons.

SILA Baileys is built on the official Baileys package
(`@whiskeysockets/baileys`, pinned to 6.7.24) and re-exports its full
surface. Everything that works with Baileys works here unchanged: QR and
pairing-code login, groups, newsletters, media, presence, and receipts.
The helpers below are added on top, because the upstream package exposes
the interactive message proto types but no helpers for sending them.

## Install

```bash
npm install sila-baileys
```

Or install directly from GitHub:

```bash
npm install github:ilovekego/sila-baileys
```

## Quick start

```js
const { makeWASocket, useMultiFileAuthState } = require('sila-baileys');

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('./session');
  const sock = makeWASocket({ auth: state });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', ({ connection }) => {
    if (connection === 'open') console.log('Connected');
  });
  return sock;
}
```

Every socket created by `makeWASocket` carries the helpers below. If you
already have a socket from another source, attach them with
`attachHelpers(sock)`, or call the standalone forms such as
`sendCarousel(sock, jid, options)`.

## Carousel

Horizontally scrollable cards. Each card can carry an image header
(`imageUrl`, a `Buffer` in `image`, or a solid colour header generated
from `color` as `[r, g, b]`), body text, a footer, and up to three
buttons.

```js
await sock.sendCarousel(jid, {
  text: 'Our products',
  footer: 'SILA',
  cards: [
    {
      title: 'SadeNet',
      body: 'Deploy apps and pay per hour.',
      color: [20, 83, 45],
      buttons: [{ text: 'Visit', url: 'https://sadenet.tech' }],
    },
    {
      title: 'SILA MD',
      body: 'WhatsApp bot with university past papers.',
      color: [30, 58, 138],
      buttons: [{ text: 'Get started', id: 'start' }],
    },
  ],
});
```

## List menu

```js
await sock.sendList(jid, {
  text: 'Pick a university',
  buttonText: 'Universities',
  footer: 'Past Papers',
  sections: [
    {
      title: 'Kenya',
      rows: [
        { id: 'embu', title: 'Embu', description: 'University of Embu' },
        { id: 'meru', title: 'Meru', description: 'Meru University' },
      ],
    },
  ],
});
```

The tapped row id arrives in the incoming message as
`listResponseMessage.singleSelectReply.selectedRowId`, and native-flow
button taps arrive in `nativeFlowResponseMessage.paramsJson`.

## Buttons

```js
await sock.sendButtons(jid, {
  text: 'Your pairing code is ready.',
  footer: 'SILA',
  buttons: [
    { text: 'Copy Code', copy: 'ABCD-1234' },
    { text: 'Open site', url: 'https://sila-md.cv' },
    { text: 'Call us', phone: '254700000000' },
  ],
});
```

Button shapes: `{ text, url }` for a link, `{ text, copy }` (or
`{ text, code }`) for copy-to-clipboard, `{ text, phone }` for a call
button, and `{ text, id }` for a quick reply. Raw native-flow buttons
(`{ name, buttonParamsJson }`) pass through unchanged.

## Quick replies

```js
await sock.sendQuickReplies(jid, {
  text: 'Continue?',
  replies: ['Yes', 'No'],
});
```

## Copy and URL shortcuts

```js
await sock.sendCopyButton(jid, {
  text: 'Pairing code: ABCD-1234',
  code: 'ABCD-1234',
  buttonText: 'Copy Code',
});

await sock.sendUrlButton(jid, {
  text: 'Read the guide.',
  url: 'https://sila-md.cv',
  buttonText: 'Open guide',
});
```

## Notes

- Interactive messages are relayed with the `biz/native_flow` node
  WhatsApp expects, wrapped in a view-once message, matching what the
  official clients send.
- Limits follow WhatsApp: up to 10 carousel cards, up to 3 buttons per
  card or message, button labels are trimmed to 25 characters.
- If a carousel card image cannot be uploaded, the card falls back to a
  text header instead of failing the whole message.

## Status autoview

```js
const status = sock.autoViewStatus();
console.log(status.stats()); // viewed, pending, lastFreshInboundAt, ...
status.stop();
```

Every incoming status is queued and viewed; there is no rate cap
that skips statuses. Receipts are paced (1s apart by default,
`delayMs`) but pacing only delays. Receipts are addressed to the
publisher's phone JID only: a status receipt sent to an `@lid`
participant is malformed for WhatsApp status ack routing and can
kill the socket, so LID-only publishers are resolved through the
LID mapping and retried later instead of being receipted wrong.
The publisher's Signal session is asserted before the receipt, and
force-recreated once after a receipt failure, which keeps Bad MAC
and "No matching sessions" errors near zero without deleting any
session files. Duplicates from history redelivery are deduped.
`stats()` also tracks fresh inbound activity, so a connected but
zombie socket (no fresh inbound) is visible in one call. Pass
`react: '<emoji>'` to also react to each viewed status.


## License

MIT. SILA Baileys builds on Baileys by WhiskeySockets, also MIT licensed;
see the LICENSE file for attribution.

## View-once media

Pair with an Android companion identity. WhatsApp decides view-once
delivery from the identity declared when the device pairs: in our
tests a desktop identity (the upstream default,
`Browsers.ubuntu('Chrome')`) received only a stub with no media
content, and no download helper can recover media that was never
delivered. An Android identity is the pairing mode other bots use to
receive the full original, so SILA Baileys adds `Browsers.android`,
plus `silaSocketOptions()` which sets it for you:

```js
const { makeWASocket, silaSocketOptions } = require('sila-baileys');

const sock = makeWASocket(silaSocketOptions({ auth: state }));
// equivalent to: makeWASocket({ auth: state, browser: Browsers.android('Chrome') })
```

The identity is registered with WhatsApp at pairing time. Changing
the `browser` option on an already-paired session does not change the
registered identity, so a bot paired as a desktop device must re-pair
with a fresh session (back up the old session first) before view-once
originals can arrive in full.

Retrieve view-once photos and videos when they are received.
`retrieveViewOnce` recognises the `viewOnceMessage`,
`viewOnceMessageV2`, and `viewOnceMessageV2Extension` wrappers,
downloads the media inside, and returns the buffer with its type and
mimetype. Plain (non view-once) media messages work too.

```js
sock.ev.on('messages.upsert', async ({ messages }) => {
  for (const msg of messages) {
    if (!sock.isViewOnceMessage(msg)) continue;
    const media = await sock.retrieveViewOnce(msg);
    // media: { buffer, type, mimetype, caption, isViewOnce, size }
    if (media.type === 'image') {
      await sock.sendMessage(msg.key.remoteJid, {
        image: media.buffer,
        caption: 'Retrieved view-once photo (' + media.size + ' bytes)',
      });
    }
  }
});
```

The standalone forms `retrieveViewOnce(message, options)` and
`downloadViewOnce(message, options)` are exported as well, along with
`isViewOnceMessage(message)`, `getViewOnceMedia(message)` for metadata
without downloading, and `unwrapViewOnce(message)`.

Quoted view-once media needs the original message. WhatsApp strips the
media key and url from the copy inside a quote, so a ".vv" reply alone
cannot be downloaded. Store every incoming message when it first
arrives with `createMessageStore`, then pass the store so the quote
resolves to the stored original:

```js
const { createMessageStore } = require('sila-baileys');
const store = createMessageStore(200);

sock.ev.on('messages.upsert', async ({ messages }) => {
  for (const msg of messages) {
    store.set(msg);
    const text = msg.message?.extendedTextMessage?.text || '';
    if (text.trim().toLowerCase() === '.vv') {
      const media = await sock.retrieveViewOnce(msg, { store });
      // media.buffer holds the retrieved photo or video
    }
  }
});
```

For production bots, capture on arrival instead. `createViewOnceArchive`
keeps the original message and the downloaded bytes for 30 minutes, so a
later ".vv" quote is answered from the archive even after WhatsApp strips
or expires the original:

```js
const { createViewOnceArchive } = require('sila-baileys');
const archive = createViewOnceArchive();

sock.ev.on('messages.upsert', async ({ messages }) => {
  for (const msg of messages) {
    if (sock.isViewOnceMessage(msg)) {
      await sock.captureViewOnce(msg, { archive });
    }
    if (sock.isViewOnceStub(msg)) {
      // WhatsApp did not fan the media out to this companion device.
      // Ask the primary phone to resend it; it may decline view-once.
      const recovered = await sock.requestViewOnceResend(msg);
      if (recovered) await sock.captureViewOnce(recovered, { archive });
    }
  }
});
```

A view-once stub (`key.isViewOnce` set, no message content) means
WhatsApp withheld the media from this companion device, which is what
a desktop-identity pairing gets. The placeholder resend request is
the only recovery route for that message, and the primary phone
decides whether to honour it for view-once media; pairing with the
Android identity above is the recommended setup for receiving
originals in full.

## Voice and video calls (optional)

`sock.callWithAudio(jid, audioSource, options)` places a 1:1 WhatsApp
voice call and plays audio into it: a file path, a URL, or a readable
stream, anything FFmpeg can read. That is the ".call plays the full
song" shape: fetch the song however you like, then hand the file or
stream to the call.

Calls run on [baileys-voip](https://www.npmjs.com/package/baileys-voip),
which is an optional peer dependency, not a bundled dependency. Normal
installs stay light and every other helper works without it; the VoIP
module is loaded lazily on the first call, and a missing install fails
with a clear error naming the install command.

```bash
npm install baileys-voip node-datachannel
```

Requirements for calls:

- Node >= 20 (baileys-voip is ESM-only).
- FFmpeg on `PATH` (or `FFMPEG_PATH`) for anything other than raw PCM.
- `node-datachannel` for the default media-relay dialer. A session
  paired with an Android identity (see view-once above) gets relays the
  datachannel dialer cannot reach; pass `{ dialer: 'udp' }` for those,
  which needs no `node-datachannel`.
- A baileys ^7.2.0 socket. baileys-voip peer-depends on `baileys`
  ^7.2.0 and needs socket surface (`signalRepository.lidMapping`,
  `getStatus`, and friends) that the socket bundled here
  (`@whiskeysockets/baileys` 6.7.24) does not expose yet, so
  `callWithAudio` on a bundled socket fails up front with a clear
  incompatible-socket error instead of crashing inside the call engine.
  Attach the helpers to a Baileys 7 socket to place calls today:

```js
const makeWASocket = require('baileys').default;
const { attachHelpers } = require('sila-baileys');

const sock = attachHelpers(makeWASocket({ auth: state }));

// Resolves once the call is answered and playback has started.
const handle = await sock.callWithAudio('254700000000', './song.mp3', {
  ringingTimeoutMs: 45000, // default; unanswered calls hang up and reject
  onStateChange: (from, to) => console.log(from.status, '->', to.status),
});

// handle.done resolves when the song ends (the call hangs up then) or
// the call ends; it rejects on a playback error.
const result = await handle.done; // { reason: 'audio-ended' | 'call-ended' | 'local-hangup' }
```

For a bot command that should only return after the full song, pass
`waitForEnd: true` and `callWithAudio` itself awaits the end:

```js
await sock.callWithAudio(jid, songStream, { waitForEnd: true });
```

Audio quality: a WhatsApp call is 16 kHz mono through MLow,
WhatsApp's speech codec, so stereo and anything above ~8 kHz cannot
survive it. By default (`audioProcessing: 'enhanced'`) arbitrary
sources are mastered for that boundary before the codec sees them:
0.5/0.5 stereo downmix, 65 Hz highpass / 7.8 kHz lowpass, a small
presence lift, EBU R128 loudnorm to -14 LUFS with a -1.5 dBTP
ceiling (`loudnessLufs` / `truePeakDb`), soxr resample to 16 kHz,
and a lookahead limiter so nothing clips. `audioProcessing: 'none'`
restores the plain decode, `audioFilter` overrides the whole
FFmpeg chain, and raw PCM / prebuilt resources are never
reprocessed. `buildCallAudioFilter(options)` and
`createEnhancedAudioStream(source, options)` are exported for
pre-mastering a file before dialling.

Options: `ringingTimeoutMs` (alias `timeoutMs`, default 45000),
`hangupOnAudioEnd` (default `true`; set `false` to leave the call up
after the audio), `waitForEnd`, `volume`, `inputType` (`'arbitrary'`
default, or `'raw'` for s16le mono 16 kHz PCM), `metadata`, `dialer`
(`'node-datachannel'`, `'udp'`, or `'browser'`) or a raw `dialRelay`,
and `onStateChange` / `onPlayerStateChange` / `onError` callbacks. The
handle exposes the raw baileys-voip `call`, `player`, `manager`, and
`resource` for anything else (for example `call.receiver` for the other
side's audio, or `call.setMuted(true)`).

Stop a call early with `handle.hangup()` (aliases `handle.stop()`,
`handle.end()`), or from anywhere with `sock.endCall()` /
`sock.stopCall()`. The standalone forms `callWithAudio(sock, jid,
audioSource, options)`, `endCall(sock)`, `getCallManager(sock)`, and
`destroyCallManager(sock)` are exported as well. One call manager is
cached per socket, because it taps the socket's call stanzas.

A bare phone number is accepted and normalized to
`<number>@s.whatsapp.net`; `@lid` user jids work too. Group jids are
rejected: this helper places 1:1 calls.


### Video calls

`sock.callWithVideo(jid, videoSource, options)` places a 1:1 video
call and plays a video file or URL into it, audio and video together.
It defaults to 1280x720 at 30 fps and 1.8 Mbit/s, re-encoded by
FFmpeg with libx264 to H.264 Constrained Baseline, the form WhatsApp
sends; tune with `width`, `height`, `fps`, and `bitrate` options. The
source must be a file path or URL, since the audio and video players
each open it. `audioSource` + `audioInputType` may supply a
separately prepared audio track (for example pre-mastered raw PCM)
while the video player reads the video file. The handle adds `videoPlayer` and `videoResource`, and
`handle.done` resolves with `video-ended` or `audio-ended`, whichever
finishes first. `sock.endCall()` stops it like a voice call.

```js
const handle = await sock.callWithVideo('254700000000', './clip.mp4', {
  width: 1280, height: 720, fps: 30, bitrate: 1800000, dialer: 'udp',
});
```
