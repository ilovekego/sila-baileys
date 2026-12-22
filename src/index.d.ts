import baileys, { WASocket } from '@whiskeysockets/baileys';

export * from '@whiskeysockets/baileys';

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

export interface SilaSocket extends WASocket {
  sendCarousel(jid: string, options: CarouselOptions): Promise<unknown>;
  sendList(jid: string, options: ListOptions): Promise<unknown>;
  sendQuickReplies(jid: string, options: QuickRepliesOptions): Promise<unknown>;
  sendButtons(jid: string, options: ButtonsOptions): Promise<unknown>;
  sendCopyButton(jid: string, options: CopyButtonOptions): Promise<unknown>;
  sendUrlButton(jid: string, options: UrlButtonOptions): Promise<unknown>;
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

export default makeWASocket;
