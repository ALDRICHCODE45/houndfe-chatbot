/**
 * Meta-shaped inbound webhooks for the simulator (scripts/sim/README.md):
 * builds the payload Meta would POST for a customer message, signs the raw
 * body with X-Hub-Signature-256 (HMAC-SHA256 with the app secret, exactly
 * what SignatureGuard recomputes) and POSTs it to the app's /webhook.
 *
 * A turn resolves when the POST returns (the app processes the webhook
 * inline), then waits a quiet window (default 1.5 s) so async sends (media
 * replays, handoff notices) are collected too.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { GraphEvent } from './lib/events';

// ───────────────────────────── signing ─────────────────────────────

export function signBody(rawBody: string | Buffer, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

// ───────────────────────────── payloads ────────────────────────────

export interface WebhookContext {
  /** META_PHONE_NUMBER_ID of the app (metadata.phone_number_id). */
  phoneNumberId: string;
  displayPhoneNumber?: string;
  /** Customer wa_id (`from` and contacts[0].wa_id). */
  waId: string;
  profileName?: string;
  /** WABA id shown in entry[0].id. */
  wabaId?: string;
}

export type InboundMessage = Record<string, unknown> & {
  id: string;
  type: string;
};

export const newWamid = (): string =>
  `wamid.SIM${randomBytes(12).toString('hex').toUpperCase()}`;

/** Meta sends seconds as a string; never later than the app's observedAt. */
export const nowSeconds = (now: Date = new Date()): string =>
  String(Math.floor(now.getTime() / 1000));

function envelope(
  ctx: WebhookContext,
  value: Record<string, unknown>,
): Record<string, unknown> {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: ctx.wabaId ?? '100000000000000',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: ctx.displayPhoneNumber ?? '15550000000',
                phone_number_id: ctx.phoneNumberId,
              },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

/** One customer message inside a full webhook event. */
export function inboundEvent(
  ctx: WebhookContext,
  message: Omit<InboundMessage, 'id'> & { id?: string },
  now: Date = new Date(),
): { event: Record<string, unknown>; messageId: string } {
  const messageId = message.id ?? newWamid();
  const event = envelope(ctx, {
    contacts: [
      {
        profile: { name: ctx.profileName ?? 'Cliente Simulado' },
        wa_id: ctx.waId,
      },
    ],
    messages: [
      {
        from: ctx.waId,
        id: messageId,
        timestamp: nowSeconds(now),
        ...message,
      },
    ],
  });
  return { event, messageId };
}

/** `context` Meta attaches to a reply/tap on one of the bot's messages. */
const replyContext = (ctx: WebhookContext, repliedTo?: string) =>
  repliedTo === undefined
    ? {}
    : {
        context: {
          from: ctx.displayPhoneNumber ?? '15550000000',
          id: repliedTo,
        },
      };

export const messages = {
  text: (body: string) => ({ type: 'text', text: { body } }),
  buttonReply: (
    ctx: WebhookContext,
    id: string,
    title: string,
    repliedTo?: string,
  ) => ({
    type: 'interactive',
    interactive: { type: 'button_reply', button_reply: { id, title } },
    ...replyContext(ctx, repliedTo),
  }),
  listReply: (
    ctx: WebhookContext,
    id: string,
    title: string,
    description?: string,
    repliedTo?: string,
  ) => ({
    type: 'interactive',
    interactive: {
      type: 'list_reply',
      list_reply: {
        id,
        title,
        ...(description === undefined ? {} : { description }),
      },
    },
    ...replyContext(ctx, repliedTo),
  }),
  /** Legacy quick-reply template button (`type: 'button'`). */
  templateButton: (
    ctx: WebhookContext,
    payload: string,
    text: string,
    repliedTo?: string,
  ) => ({
    type: 'button',
    button: { payload, text },
    ...replyContext(ctx, repliedTo),
  }),
  image: (media: SimMediaRef, caption?: string) => ({
    type: 'image',
    image: {
      id: media.id,
      mime_type: media.mimeType,
      sha256: media.sha256,
      ...(caption === undefined ? {} : { caption }),
    },
  }),
  document: (media: SimMediaRef, filename: string, caption?: string) => ({
    type: 'document',
    document: {
      id: media.id,
      mime_type: media.mimeType,
      sha256: media.sha256,
      filename,
      ...(caption === undefined ? {} : { caption }),
    },
  }),
  location: (
    latitude: number,
    longitude: number,
    name?: string,
    address?: string,
  ) => ({
    type: 'location',
    location: {
      latitude,
      longitude,
      ...(name === undefined ? {} : { name }),
      ...(address === undefined ? {} : { address }),
    },
  }),
};

/** Delivery status webhook (`value.statuses[]`) for one outbound wamid. */
export function statusEvent(
  ctx: Pick<WebhookContext, 'phoneNumberId' | 'displayPhoneNumber' | 'wabaId'>,
  status: 'sent' | 'delivered' | 'read' | 'failed',
  providerMessageId: string,
  recipientWaId: string,
  now: Date = new Date(),
): Record<string, unknown> {
  return envelope(
    { ...ctx, waId: recipientWaId },
    {
      statuses: [
        {
          id: providerMessageId,
          status,
          timestamp: nowSeconds(now),
          recipient_id: recipientWaId,
          ...(status === 'failed'
            ? { errors: [{ code: 131026, title: 'Message undeliverable' }] }
            : {}),
        },
      ],
    },
  );
}

// ─────────────────────────── media refs ────────────────────────────

/**
 * Inbound media id that the sim's local-file fake (fake-media.ts) resolves
 * to `scripts/sim/fixtures/<file>`.
 */
export const SIM_MEDIA_PREFIX = 'sim-media.';

export interface SimMediaRef {
  id: string;
  mimeType: string;
  sha256?: string;
}

/**
 * T19b: `comprobante.pdf~<nonce>` names the fixture `comprobante.pdf` with a
 * unique media id (the receipt intake de-duplicates by media id, so a
 * re-run with the bare fixture id is silently ignored).
 */
export function fixtureFileOf(file: string): string {
  const at = file.indexOf('~');
  return at < 0 ? file : file.slice(0, at);
}

export function mimeTypeOf(file: string): string {
  const ext = fixtureFileOf(file).toLowerCase().split('.').pop();
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'pdf':
      return 'application/pdf';
    case 'webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
}

export function fixtureMediaRef(file: string, bytes?: Buffer): SimMediaRef {
  return {
    id: `${SIM_MEDIA_PREFIX}${file}`,
    mimeType: mimeTypeOf(file),
    ...(bytes === undefined
      ? {}
      : { sha256: createHash('sha256').update(bytes).digest('base64') }),
  };
}

// ───────────────────────────── client ──────────────────────────────

/** Where the client reads outbound messages from (the in-process FakeGraph). */
export interface OutboundSource {
  beginTurn(label: string): number;
  lastSeq(): number;
  eventsSince(seq: number): GraphEvent[];
  waitQuiet(sinceSeq: number, quietMs: number, maxMs: number): Promise<void>;
}

export interface WebhookClientOptions extends WebhookContext {
  /** e.g. http://127.0.0.1:3900/webhook */
  webhookUrl: string;
  appSecret: string;
  outbound?: OutboundSource;
  quietMs?: number;
  /** Upper bound of the quiet wait after the POST returned. */
  maxQuietWaitMs?: number;
  /** Abort the POST after this long (the turn runs inline). */
  postTimeoutMs?: number;
}

export interface TurnResult {
  turn: number;
  label: string;
  messageId: string;
  httpStatus: number;
  responseBody: string;
  durationMs: number;
  /** Every Graph call recorded since the turn began. */
  events: GraphEvent[];
}

export class WebhookClient {
  private ctx: WebhookContext;

  constructor(private readonly options: WebhookClientOptions) {
    this.ctx = {
      phoneNumberId: options.phoneNumberId,
      displayPhoneNumber: options.displayPhoneNumber,
      waId: options.waId,
      profileName: options.profileName,
      wabaId: options.wabaId,
    };
  }

  get context(): WebhookContext {
    return this.ctx;
  }

  /** `/reset`: talk as a new customer. */
  setCustomer(waId: string, profileName?: string): void {
    this.ctx = {
      ...this.ctx,
      waId,
      profileName: profileName ?? this.ctx.profileName,
    };
  }

  /** Signs and POSTs a raw event; returns the HTTP status and body. */
  async post(
    event: Record<string, unknown>,
  ): Promise<{ status: number; body: string }> {
    const raw = JSON.stringify(event);
    const response = await fetch(this.options.webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signBody(raw, this.options.appSecret),
      },
      body: raw,
      signal: AbortSignal.timeout(this.options.postTimeoutMs ?? 120_000),
    });
    return { status: response.status, body: await response.text() };
  }

  /** One customer message as a turn: POST, then the quiet window. */
  async deliver(
    message: Omit<InboundMessage, 'id'>,
    label: string,
  ): Promise<TurnResult> {
    const out = this.options.outbound;
    const startSeq = out?.lastSeq() ?? 0;
    const turn = out?.beginTurn(label) ?? 0;
    const started = Date.now();
    const { event, messageId } = inboundEvent(this.ctx, message);
    const response = await this.post(event);
    const quietMs = this.options.quietMs ?? 1500;
    if (out) {
      await out.waitQuiet(
        startSeq,
        quietMs,
        this.options.maxQuietWaitMs ?? 30_000,
      );
    } else {
      await new Promise((r) => setTimeout(r, quietMs));
    }
    return {
      turn,
      label,
      messageId,
      httpStatus: response.status,
      responseBody: response.body,
      durationMs: Date.now() - started,
      events: out?.eventsSince(startSeq) ?? [],
    };
  }

  text(body: string): Promise<TurnResult> {
    return this.deliver(messages.text(body), body);
  }

  buttonReply(id: string, title: string, repliedTo?: string) {
    return this.deliver(
      messages.buttonReply(this.ctx, id, title, repliedTo),
      `[tap ${title}]`,
    );
  }

  listReply(
    id: string,
    title: string,
    description?: string,
    repliedTo?: string,
  ) {
    return this.deliver(
      messages.listReply(this.ctx, id, title, description, repliedTo),
      `[list ${title}]`,
    );
  }

  templateButton(payload: string, text: string, repliedTo?: string) {
    return this.deliver(
      messages.templateButton(this.ctx, payload, text, repliedTo),
      `[template ${text}]`,
    );
  }

  image(media: SimMediaRef, caption?: string) {
    return this.deliver(messages.image(media, caption), `[image ${media.id}]`);
  }

  document(media: SimMediaRef, filename: string, caption?: string) {
    return this.deliver(
      messages.document(media, filename, caption),
      `[document ${filename}]`,
    );
  }

  location(
    latitude: number,
    longitude: number,
    name?: string,
    address?: string,
  ) {
    return this.deliver(
      messages.location(latitude, longitude, name, address),
      `[location ${latitude},${longitude}]`,
    );
  }
}
