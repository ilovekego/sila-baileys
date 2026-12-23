import baileys, { WASocket } from '@whiskeysockets/baileys';

export * from '@whiskeysockets/baileys';

export type SilaBrowserIdentity = [string, string, string];

export interface SilaBrowsers {
  ubuntu(browser: string): SilaBrowserIdentity;
  macOS(browser: string): SilaBrowserIdentity;
  baileys(browser: string): SilaBrowserIdentity;
  windows(browser: string): SilaBrowserIdentity;
  appropriate(browser: string): SilaBrowserIdentity;
  /** Android companion identity; required for full view-once delivery. */
  android(browser?: string): SilaBrowserIdentity;
}

export declare const Browsers: SilaBrowsers;

/** Browsers.android('Chrome'): the identity view-once retrieval needs. */
export declare const VIEW_ONCE_BROWSER: SilaBrowserIdentity;

/**
 * Socket options with the Android identity view-once retrieval needs.
 * The identity is registered at pairing time, so switching an
 * already-paired session requires re-pairing with a fresh session.
 */
export declare function silaSocketOptions<T extends object>(
  options?: T
): T & { browser: SilaBrowserIdentity };

export interface SilaButton {
  text?: string;
  url?: string;
  copy?: string;
  code?: string;
  phone?: string;
  id?: string;
  name?: string;
  buttonParamsJson?: string;
}

export interface SilaListRow {
  id: string;
  title: string;
  description?: string;
}

export interface SilaListSection {
  title: string;
  rows: SilaListRow[];
}

export interface SilaCarouselCard {
  title?: string;
  body?: string;
  footer?: string;
  color?: [number, number, number];
  imageUrl?: string;
  image?: Buffer;
  buttons?: SilaButton[];
}

export interface InteractiveOptions {
  text?: string;
  body?: string;
  title?: string;
  subtitle?: string;
  footer?: string;
  quoted?: unknown;
}

export interface ButtonsOptions extends InteractiveOptions {
  buttons: SilaButton[];
}

export interface ListOptions extends InteractiveOptions {
  buttonText?: string;
  sections: SilaListSection[];
}

export interface QuickRepliesOptions extends InteractiveOptions {
  replies: Array<string | SilaButton>;
}

export interface CarouselOptions extends InteractiveOptions {
  cards: SilaCarouselCard[];
}

export interface CopyButtonOptions extends InteractiveOptions {
  code: string;
  buttonText?: string;
}

export interface UrlButtonOptions extends InteractiveOptions {
  url: string;
  buttonText?: string;
}

export interface ViewOnceMediaInfo {
  type: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  contentType: string;
  mimetype: string | null;
  caption: string;
  fileLength: number | null;
  width: number | null;
  height: number | null;
  seconds: number | null;
  isViewOnce: boolean;
  wrapper: string | null;
  quoted: boolean;
  stanzaId: string | null;
  hasMediaKey: boolean;
  hasUrl: boolean;
  media: unknown;
}

export interface RetrievedViewOnce {
  buffer: Buffer;
  type: ViewOnceMediaInfo['type'];
  contentType: string;
  mimetype: string | null;
  caption: string;
  isViewOnce: boolean;
  wrapper: string | null;
  size: number;
}

export interface RetrieveViewOnceOptions {
  logger?: unknown;
  reuploadRequest?: (message: unknown) => Promise<unknown>;
  download?: (message: unknown) => Promise<Buffer>;
  store?: MessageStore;
  archive?: ViewOnceArchive;
}

export interface MessageStore {
  set(message: unknown): boolean;
  get(id: string): unknown;
  has(id: string): boolean;
  readonly size: number;
}

export declare function createMessageStore(capacity?: number): MessageStore;

export interface ViewOnceArchive {
  archive(message: unknown): boolean;
  get(id: string): unknown;
  setBytes(id: string, result: RetrievedViewOnce): boolean;
  getBytes(id: string): RetrievedViewOnce | undefined;
  readonly size: number;
}

export declare function createViewOnceArchive(options?: {
  ttlMs?: number;
  max?: number;
}): ViewOnceArchive;
export declare function isViewOnceStub(message: unknown): boolean;
export declare function captureViewOnce(
  message: unknown,
  options?: RetrieveViewOnceOptions
): Promise<RetrievedViewOnce>;
export declare function requestViewOnceResend(
  sock: WASocket,
  stub: unknown,
  options?: { timeoutMs?: number; logger?: unknown }
): Promise<unknown>;


export type CallAudioSource = string | NodeJS.ReadableStream | unknown;

export interface CallWithAudioOptions {
  /** Milliseconds to wait for the call to be answered. Default 45000. */
  ringingTimeoutMs?: number;
  /** Alias for ringingTimeoutMs. */
  timeoutMs?: number;
  /** Hang up when the audio ends. Default true. */
  hangupOnAudioEnd?: boolean;
  /** Resolve only after the audio ends or the call ends. Default false. */
  waitForEnd?: boolean;
  /** Playback volume; enables inline volume on the resource. */
  volume?: number;
  inlineVolume?: boolean;
  /** Passed to baileys-voip createAudioResource: "arbitrary" (default) or "raw". */
  inputType?: string;
  /**
   * "enhanced" (default) masters arbitrary sources for the 16 kHz
   * mono MLow call boundary: stereo downmix, band-limit, loudnorm,
   * soxr resample, limiter. "none" is the plain decode. Raw PCM and
   * prebuilt resources are never reprocessed.
   */
  audioProcessing?: 'enhanced' | 'none';
  /** Loudness target for enhanced processing. Default -14 LUFS. */
  loudnessLufs?: number;
  /** True-peak ceiling for enhanced processing. Default -1.5 dBTP. */
  truePeakDb?: number;
  /** Override the whole FFmpeg filter chain for enhanced processing. */
  audioFilter?: string;
  metadata?: unknown;
  /** "node-datachannel" (default), "udp" for Android-identity logins, or "browser". */
  dialer?: 'node-datachannel' | 'udp' | 'browser';
  /** A baileys-voip RelayDialer; overrides dialer. */
  dialRelay?: unknown;
  playerOptions?: unknown;
  forceNewManager?: boolean;
  skipCompatCheck?: boolean;
  /** Inject the baileys-voip module (tests, custom builds). */
  voip?: unknown;
  loadVoip?: () => Promise<unknown>;
  onStateChange?: (from: unknown, to: unknown, call: unknown) => void;
  onPlayerStateChange?: (from: unknown, to: unknown, player: unknown) => void;
  onError?: (error: Error) => void;
  onManagerError?: (error: Error) => void;
}

export interface CallWithVideoOptions extends CallWithAudioOptions {
  /** Default 1280. */
  width?: number;
  /** Default 720. */
  height?: number;
  /** Default 30. */
  fps?: number;
  /** Target video bitrate in bits per second. Default 1800000. */
  bitrate?: number;
  keyframeInterval?: number;
  videoInputType?: string;
  /** Separately prepared audio track (e.g. pre-mastered raw PCM). */
  audioSource?: CallAudioSource;
  /** Input type for audioSource: "arbitrary" or "raw". */
  audioInputType?: string;
  videoPlayerOptions?: unknown;
  onVideoPlayerStateChange?: (from: unknown, to: unknown, player: unknown) => void;
}

export interface CallWithAudioResult {
  reason: 'audio-ended' | 'video-ended' | 'call-ended' | 'local-hangup';
  call: unknown;
  player: unknown;
  videoPlayer?: unknown;
  endReason?: unknown;
  callLeftUp?: boolean;
}

export interface CallWithAudioHandle {
  /** The baileys-voip Call (state, receiver, hangup, events). */
  call: unknown;
  /** The baileys-voip AudioPlayer. */
  player: unknown;
  /** The baileys-voip VideoPlayer (callWithVideo only). */
  videoPlayer?: unknown;
  videoResource?: unknown;
  /** The baileys-voip CallManager for this socket. */
  manager: unknown;
  resource: unknown;
  state: unknown;
  status: string;
  /** Resolves when the audio or the call ends; rejects on playback error. */
  done: Promise<CallWithAudioResult>;
  hangup(): Promise<void>;
  stop(): Promise<void>;
  end(): Promise<void>;
}

export declare function callWithAudio(
  sock: WASocket,
  jid: string,
  audioSource: CallAudioSource,
  options?: CallWithAudioOptions
): Promise<CallWithAudioHandle>;
export declare function callWithVideo(
  sock: WASocket,
  jid: string,
  videoSource: string,
  options?: CallWithVideoOptions
): Promise<CallWithAudioHandle>;
export declare function endCall(sock: WASocket): Promise<boolean>;
export declare function stopCall(sock: WASocket): Promise<boolean>;
export declare function getCallManager(
  sock: WASocket,
  options?: CallWithAudioOptions
): Promise<unknown>;
export declare function destroyCallManager(sock: WASocket): Promise<void>;
/** The FFmpeg filter chain used to master audio for WhatsApp calls. */
export declare function buildCallAudioFilter(options?: CallWithAudioOptions): string;
/** Decode + master a source to raw s16le mono 16 kHz PCM. */
export declare function createEnhancedAudioStream(
  source: string | NodeJS.ReadableStream,
  options?: CallWithAudioOptions
): NodeJS.ReadableStream;

export interface AutoViewStatusOptions {
  /** Pacing between receipts in ms (default 1000). Pacing delays, never skips. */
  delayMs?: number;
  /** Optional reaction emoji sent after viewing; default off. */
  react?: string | null;
  reactDelayMs?: number;
  /** Statuses older than this are not receipted (default 24h). */
  maxAgeMs?: number;
  maxRetries?: number;
  onView?: (info: { participant: string; statusId: string; viewed: number }) => void;
  onError?: (error: Error, job: unknown) => void;
  logger?: unknown;
}

export interface AutoViewStatusStats {
  received: number;
  queued: number;
  viewed: number;
  reacted: number;
  duplicates: number;
  skippedOwn: number;
  skippedAuxiliary: number;
  skippedExpired: number;
  unresolved: number;
  receiptFailures: number;
  sessionRecreations: number;
  lastViewedAt: number | null;
  lastFreshInboundAt: number | null;
  freshInbound: number;
  pending: number;
  paused: boolean;
}

export interface AutoViewStatusHandle {
  stop(): void;
  stats(): AutoViewStatusStats;
  enqueue(message: unknown): boolean;
}

export declare function autoViewStatus(
  sock: WASocket,
  options?: AutoViewStatusOptions
): AutoViewStatusHandle;
export declare function resolveStatusParticipant(
  key: unknown,
  sock: WASocket
): Promise<string | null>;

export interface SilaSocket extends WASocket {
  retrieveViewOnce(
    message: unknown,
    options?: RetrieveViewOnceOptions
  ): Promise<RetrievedViewOnce>;
  downloadViewOnce(
    message: unknown,
    options?: RetrieveViewOnceOptions
  ): Promise<RetrievedViewOnce>;
  isViewOnceMessage(message: unknown): boolean;
  isViewOnceStub(message: unknown): boolean;
  captureViewOnce(
    message: unknown,
    options?: RetrieveViewOnceOptions
  ): Promise<RetrievedViewOnce>;
  requestViewOnceResend(
    stub: unknown,
    options?: { timeoutMs?: number; logger?: unknown }
  ): Promise<unknown>;
  sendCarousel(jid: string, options: CarouselOptions): Promise<unknown>;
  sendList(jid: string, options: ListOptions): Promise<unknown>;
  sendQuickReplies(jid: string, options: QuickRepliesOptions): Promise<unknown>;
  sendButtons(jid: string, options: ButtonsOptions): Promise<unknown>;
  sendCopyButton(jid: string, options: CopyButtonOptions): Promise<unknown>;
  sendUrlButton(jid: string, options: UrlButtonOptions): Promise<unknown>;
  callWithAudio(
    jid: string,
    audioSource: CallAudioSource,
    options?: CallWithAudioOptions
  ): Promise<CallWithAudioHandle>;
  callWithVideo(
    jid: string,
    videoSource: string,
    options?: CallWithVideoOptions
  ): Promise<CallWithAudioHandle>;
  endCall(): Promise<boolean>;
  stopCall(): Promise<boolean>;
  autoViewStatus(options?: AutoViewStatusOptions): AutoViewStatusHandle;
  getCallManager(options?: CallWithAudioOptions): Promise<unknown>;
  destroyCallManager(): Promise<void>;
}

export declare function makeWASocket(
  config: Parameters<typeof baileys>[0]
): SilaSocket;

export declare function attachHelpers(sock: WASocket): SilaSocket;

export declare function sendCarousel(
  sock: WASocket,
  jid: string,
  options: CarouselOptions
): Promise<unknown>;
export declare function sendList(
  sock: WASocket,
  jid: string,
  options: ListOptions
): Promise<unknown>;
export declare function sendQuickReplies(
  sock: WASocket,
  jid: string,
  options: QuickRepliesOptions
): Promise<unknown>;
export declare function sendButtons(
  sock: WASocket,
  jid: string,
  options: ButtonsOptions
): Promise<unknown>;
export declare function sendCopyButton(
  sock: WASocket,
  jid: string,
  options: CopyButtonOptions
): Promise<unknown>;
export declare function sendUrlButton(
  sock: WASocket,
  jid: string,
  options: UrlButtonOptions
): Promise<unknown>;

export declare function retrieveViewOnce(
  message: unknown,
  options?: RetrieveViewOnceOptions
): Promise<RetrievedViewOnce>;
export declare function downloadViewOnce(
  message: unknown,
  options?: RetrieveViewOnceOptions
): Promise<RetrievedViewOnce>;
export declare function isViewOnceMessage(message: unknown): boolean;
export declare function getViewOnceMedia(
  message: unknown
): ViewOnceMediaInfo | null;
export declare function unwrapViewOnce(message: unknown): {
  content: unknown;
  wrapper: string | null;
  isViewOnce: boolean;
};

export default makeWASocket;
