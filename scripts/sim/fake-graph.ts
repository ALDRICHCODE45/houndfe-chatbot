/**
 * Local stand-in for the Meta Graph API (scripts/sim/README.md). Point
 * META_GRAPH_API_BASE_URL at it (e.g. http://127.0.0.1:3901/v23.0) and the
 * real MetaWhatsappSender sends here instead of Meta, so the transcript,
 * the mirror outbox and every other side effect of a send stay real.
 *
 *   POST /:version/:phoneId/messages  text, interactive (button/list), image,
 *        document (link or media id), location, template, mark-as-read
 *        → { messaging_product, contacts: [{input, wa_id}], messages: [{id}] }
 *          (mark-as-read → { success: true })
 *   POST /:version/:phoneId/media     multipart upload → { id }
 *   GET  /__sim/events?since=N        recorded events (JSON)
 *   POST /__sim/turn {label}          start a new turn (standalone use)
 *
 * Every call is recorded as an ordered GraphEvent tagged with the current
 * turn and printed WhatsApp-style (button / row ids shown so they can be
 * tapped). Optionally posts signed `statuses` webhooks (sent, delivered,
 * read) back to the app.
 *
 * Standalone: `pnpm sim:graph` (port SIM_GRAPH_PORT, default 3901).
 */
import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  formatEvent,
  sameWaId,
  type GraphEvent,
  type SimButton,
  type SimListRow,
} from './lib/events';
import { loadSimEnv, simSettings } from './lib/env';
import { signBody, statusEvent, type OutboundSource } from './webhook-client';

export interface FakeGraphOptions {
  host?: string;
  port?: number;
  /** Rejects sends to another phone-number id when set (Meta error 100). */
  phoneNumberId?: string;
  /** Marks sends to this wa_id as OPS in the transcript. */
  opsPhone?: string;
  /** Print each event (true → console.log). */
  print?: boolean | ((line: string) => void);
  /** Post signed status webhooks back to the app after each accepted send. */
  statusWebhooks?: {
    webhookUrl: string;
    appSecret: string;
    statuses?: Array<'sent' | 'delivered' | 'read'>;
    delayMs?: number;
  };
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;

const MESSAGE_TYPES = new Set([
  'text',
  'interactive',
  'image',
  'document',
  'location',
  'template',
  'audio',
  'video',
  'sticker',
  'reaction',
  'contacts',
]);

/** Meta-shaped Graph error. */
function graphError(message: string, code = 100, status = 400) {
  return {
    status,
    body: {
      error: {
        message,
        type: 'OAuthException',
        code,
        error_subcode: 2494010,
        fbtrace_id: `sim${randomBytes(6).toString('hex')}`,
      },
    },
  };
}

export class FakeGraph implements OutboundSource {
  readonly events: GraphEvent[] = [];
  private server?: Server;
  private turn = 0;
  private turnLabel?: string;
  private lastEventAt = 0;
  private listeners = new Set<(e: GraphEvent) => void>();
  private uploads = 0;
  private pendingStatusPosts = new Set<Promise<void>>();

  constructor(private readonly options: FakeGraphOptions = {}) {}

  // ─────────────────────────── lifecycle ───────────────────────────

  async start(): Promise<{ url: string; port: number }> {
    const server = createServer((req, res) => {
      this.handle(req, res).catch((error: unknown) => {
        this.reply(res, 500, { error: { message: String(error) } });
      });
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(
        this.options.port ?? 0,
        this.options.host ?? '127.0.0.1',
        () => resolve(),
      );
    });
    const { port } = server.address() as AddressInfo;
    return { url: `http://${this.options.host ?? '127.0.0.1'}:${port}`, port };
  }

  async stop(): Promise<void> {
    await Promise.allSettled([...this.pendingStatusPosts]);
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // ──────────────────────── OutboundSource ─────────────────────────

  beginTurn(label: string): number {
    this.turn += 1;
    this.turnLabel = label;
    return this.turn;
  }

  currentTurn(): number {
    return this.turn;
  }

  lastSeq(): number {
    return this.events.length;
  }

  eventsSince(seq: number): GraphEvent[] {
    return this.events.slice(seq);
  }

  onEvent(listener: (e: GraphEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Resolves once no new event arrived for `quietMs` (counting from now or
   * from the last event after `sinceSeq`), or after `maxMs`.
   */
  async waitQuiet(
    sinceSeq: number,
    quietMs: number,
    maxMs: number,
  ): Promise<void> {
    const started = Date.now();
    for (;;) {
      const lastAt = this.events.length > sinceSeq ? this.lastEventAt : started;
      const quietFor = Date.now() - Math.max(lastAt, started);
      if (quietFor >= quietMs) return;
      if (Date.now() - started >= maxMs) return;
      await sleep(Math.min(100, quietMs - quietFor));
    }
  }

  /** First event after `sinceSeq` matching `predicate`, or null on timeout. */
  waitFor(
    predicate: (e: GraphEvent) => boolean,
    options: { sinceSeq?: number; timeoutMs: number },
  ): Promise<GraphEvent | null> {
    const existing = this.events
      .slice(options.sinceSeq ?? 0)
      .find((e) => predicate(e));
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve(null);
      }, options.timeoutMs);
      const off = this.onEvent((e) => {
        if (!predicate(e)) return;
        clearTimeout(timer);
        off();
        resolve(e);
      });
    });
  }

  // ─────────────────────────── recording ───────────────────────────

  private record(partial: Omit<GraphEvent, 'seq' | 'turn' | 'at'>): GraphEvent {
    const event: GraphEvent = {
      seq: this.events.length + 1,
      turn: this.turn,
      ...(this.turnLabel === undefined ? {} : { turnLabel: this.turnLabel }),
      at: new Date().toISOString(),
      ...partial,
    };
    this.events.push(event);
    this.lastEventAt = Date.now();
    const print = this.options.print;
    if (print === true) console.log(formatEvent(event));
    else if (typeof print === 'function') print(formatEvent(event));
    for (const l of this.listeners) l(event);
    return event;
  }

  // ──────────────────────────── routing ────────────────────────────

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://sim.local');
    const path = url.pathname;

    if (path === '/__sim/health') return this.reply(res, 200, { ok: true });
    if (path === '/__sim/events' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? '0') || 0;
      return this.reply(res, 200, { events: this.eventsSince(since) });
    }
    if (path === '/__sim/turn' && req.method === 'POST') {
      const body = await readJson(req);
      const turn = this.beginTurn(
        str(isObject(body) ? body.label : undefined) ?? '',
      );
      return this.reply(res, 200, { turn });
    }

    // /:version/:phoneId/(messages|media); the version segment is optional.
    const match = /^\/(?:([^/]+)\/)?([^/]+)\/(messages|media)\/?$/.exec(path);
    if (!match || req.method !== 'POST') {
      const err = graphError(
        `Unsupported request - method type: ${req.method} ${path}`,
      );
      this.record({ kind: 'rejected', error: `${req.method} ${path}` });
      return this.reply(res, err.status, err.body);
    }
    const [, , phoneId, edge] = match;

    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !/^Bearer\s+\S+/.test(auth)) {
      await drain(req);
      const err = graphError(
        'An access token is required to request this resource.',
        104,
        401,
      );
      this.record({ kind: 'rejected', error: 'missing access token' });
      return this.reply(res, err.status, err.body);
    }
    if (this.options.phoneNumberId && phoneId !== this.options.phoneNumberId) {
      await drain(req);
      const err = graphError(
        `Unsupported post request. Object with ID '${phoneId}' does not exist`,
      );
      this.record({
        kind: 'rejected',
        error: `unknown phone-number id ${phoneId}`,
      });
      return this.reply(res, err.status, err.body);
    }

    if (edge === 'media') return this.handleUpload(req, res);
    return this.handleMessage(req, res);
  }

  private async handleUpload(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const contentType = req.headers['content-type'] ?? '';
    const body = await readBody(req);
    if (!/^multipart\/form-data;\s*boundary=/i.test(contentType)) {
      const err = graphError('(#100) The parameter file is required.');
      this.record({
        kind: 'rejected',
        error: 'media upload without multipart body',
      });
      return this.reply(res, err.status, err.body);
    }
    const text = body.toString('latin1');
    const product = /name="messaging_product"\r\n\r\n([^\r]*)/.exec(text)?.[1];
    const fileType = /name="type"\r\n\r\n([^\r]*)/.exec(text)?.[1];
    const filename = /name="file"; filename="([^"]*)"/.exec(text)?.[1];
    if (product !== 'whatsapp' || !/name="file"/.test(text)) {
      const err = graphError(
        '(#100) Param messaging_product / file is required.',
      );
      this.record({
        kind: 'rejected',
        error: 'media upload missing messaging_product or file',
      });
      return this.reply(res, err.status, err.body);
    }
    this.uploads += 1;
    const id = `sim-upload-${this.uploads}-${randomBytes(4).toString('hex')}`;
    this.record({
      kind: 'media_upload',
      providerId: id,
      media: {
        id,
        ...(fileType === undefined ? {} : { mimeType: fileType }),
        ...(filename === undefined ? {} : { filename }),
        bytes: body.length,
      },
    });
    return this.reply(res, 200, { id });
  }

  private async handleMessage(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const payload = await readJson(req);
    if (!isObject(payload) || payload.messaging_product !== 'whatsapp') {
      const err = graphError(
        '(#100) The parameter messaging_product is required.',
      );
      this.record({
        kind: 'rejected',
        error: 'messaging_product missing',
        raw: payload,
      });
      return this.reply(res, err.status, err.body);
    }
    // Mark as read: { status: 'read', message_id }.
    if (payload.status === 'read') {
      const forId = str(payload.message_id) ?? '';
      this.record({
        kind: 'mark_read',
        status: { status: 'read', forId },
        raw: payload,
      });
      return this.reply(res, 200, { success: true });
    }
    const to = str(payload.to);
    const type = str(payload.type) ?? 'text';
    if (!to || to === '') {
      const err = graphError('(#100) The parameter to is required.');
      this.record({ kind: 'rejected', error: 'to missing', raw: payload });
      return this.reply(res, err.status, err.body);
    }
    if (!MESSAGE_TYPES.has(type) || !isObject(payload[type])) {
      const err = graphError(
        `(#100) Invalid parameter: ${type} object missing`,
      );
      this.record({
        kind: 'rejected',
        error: `bad ${type} payload`,
        to,
        raw: payload,
      });
      return this.reply(res, err.status, err.body);
    }
    const problem = validateMessage(type, payload[type]);
    if (problem) {
      const err = graphError(`(#100) ${problem}`);
      this.record({ kind: 'rejected', error: problem, to, type, raw: payload });
      return this.reply(res, err.status, err.body);
    }

    const wamid = `wamid.SIMOUT${randomBytes(12).toString('hex').toUpperCase()}`;
    const ops =
      this.options.opsPhone !== undefined &&
      sameWaId(to, this.options.opsPhone);
    this.record({
      kind: 'message',
      to,
      ops,
      type,
      providerId: wamid,
      raw: payload,
      ...describeMessage(type, payload[type]),
    });
    this.reply(res, 200, {
      messaging_product: 'whatsapp',
      contacts: [{ input: to, wa_id: to }],
      messages: [
        type === 'template'
          ? { id: wamid, message_status: 'accepted' }
          : { id: wamid },
      ],
    });
    this.scheduleStatuses(wamid, to);
  }

  private scheduleStatuses(wamid: string, to: string): void {
    const cfg = this.options.statusWebhooks;
    if (!cfg || !this.options.phoneNumberId) return;
    const phoneNumberId = this.options.phoneNumberId;
    const run = async () => {
      for (const status of cfg.statuses ?? ['sent', 'delivered', 'read']) {
        await sleep(cfg.delayMs ?? 200);
        const raw = JSON.stringify(
          statusEvent({ phoneNumberId }, status, wamid, to),
        );
        let httpStatus: number | undefined;
        try {
          const response = await fetch(cfg.webhookUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-hub-signature-256': signBody(raw, cfg.appSecret),
            },
            body: raw,
            signal: AbortSignal.timeout(10_000),
          });
          httpStatus = response.status;
          await response.text();
        } catch {
          httpStatus = undefined;
        }
        this.record({
          kind: 'status_webhook',
          to,
          status: {
            status,
            forId: wamid,
            ...(httpStatus === undefined ? {} : { httpStatus }),
          },
        });
      }
    };
    const p = run().finally(() => this.pendingStatusPosts.delete(p));
    this.pendingStatusPosts.add(p);
  }

  private reply(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    const raw = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(raw),
    });
    res.end(raw);
  }
}

// ───────────────────────────── helpers ─────────────────────────────

/** Meta's documented limits the real sender already respects. */
function validateMessage(type: string, body: Json): string | null {
  switch (type) {
    case 'text':
      return typeof body.body === 'string' && body.body !== ''
        ? null
        : 'text.body is required';
    case 'image':
    case 'document': {
      const hasLink = typeof body.link === 'string';
      const hasId = typeof body.id === 'string';
      if (hasLink === hasId) return `${type} needs exactly one of id / link`;
      return null;
    }
    case 'location':
      return typeof body.latitude === 'number' &&
        typeof body.longitude === 'number'
        ? null
        : 'location.latitude and longitude are required';
    case 'template':
      return typeof body.name === 'string' && isObject(body.language)
        ? null
        : 'template.name and language are required';
    case 'interactive': {
      const action = isObject(body.action) ? body.action : undefined;
      const bodyText = isObject(body.body) ? str(body.body.text) : undefined;
      if (!bodyText) return 'interactive.body.text is required';
      if (bodyText.length > 1024) return 'interactive body over 1024 chars';
      if (body.type === 'button') {
        const buttons = Array.isArray(action?.buttons) ? action.buttons : [];
        if (buttons.length < 1 || buttons.length > 3)
          return 'buttons: 1-3 required';
        for (const b of buttons) {
          const reply = isObject(b) && isObject(b.reply) ? b.reply : undefined;
          const title = str(reply?.title);
          if (!str(reply?.id) || !title)
            return 'button reply id/title required';
          if (title.length > 20) return `button title over 20 chars: ${title}`;
        }
        return null;
      }
      if (body.type === 'list') {
        const sections = Array.isArray(action?.sections) ? action.sections : [];
        const rows = sections.flatMap((s) =>
          isObject(s) && Array.isArray(s.rows) ? (s.rows as unknown[]) : [],
        );
        if (!str(action?.button)) return 'list action.button required';
        if (rows.length < 1 || rows.length > 10)
          return 'list rows: 1-10 required';
        for (const r of rows) {
          const title = isObject(r) ? str(r.title) : undefined;
          if (!isObject(r) || !str(r.id) || !title)
            return 'row id/title required';
          if (title.length > 24) return `row title over 24 chars: ${title}`;
        }
        return null;
      }
      return `unsupported interactive type ${String(body.type)}`;
    }
    default:
      return null;
  }
}

function describeMessage(type: string, body: Json): Partial<GraphEvent> {
  switch (type) {
    case 'text':
      return { text: str(body.body) };
    case 'image':
    case 'document':
      return {
        ...(str(body.caption) === undefined ? {} : { text: str(body.caption) }),
        media: {
          ...(str(body.id) === undefined ? {} : { id: str(body.id) }),
          ...(str(body.link) === undefined ? {} : { link: str(body.link) }),
          ...(str(body.filename) === undefined
            ? {}
            : { filename: str(body.filename) }),
        },
      };
    case 'location':
      return {
        location: {
          latitude: body.latitude as number,
          longitude: body.longitude as number,
          ...(str(body.name) === undefined ? {} : { name: str(body.name) }),
          ...(str(body.address) === undefined
            ? {}
            : { address: str(body.address) }),
        },
      };
    case 'template': {
      const components = Array.isArray(body.components) ? body.components : [];
      const parameters = components
        .flatMap((c) =>
          isObject(c) && Array.isArray(c.parameters)
            ? (c.parameters as unknown[])
            : [],
        )
        .map((p) => (isObject(p) ? str(p.text) : undefined))
        .filter((t): t is string => t !== undefined);
      return {
        template: {
          name: str(body.name) ?? '',
          ...(isObject(body.language) && str(body.language.code)
            ? { language: str(body.language.code) }
            : {}),
          parameters,
        },
      };
    }
    case 'interactive': {
      const action = isObject(body.action) ? body.action : {};
      const header = isObject(body.header) ? str(body.header.text) : undefined;
      const footer = isObject(body.footer) ? str(body.footer.text) : undefined;
      const base: Partial<GraphEvent> = {
        text: isObject(body.body) ? str(body.body.text) : undefined,
        ...(header === undefined ? {} : { header }),
        ...(footer === undefined ? {} : { footer }),
      };
      if (body.type === 'button') {
        const buttons: SimButton[] = (
          Array.isArray(action.buttons) ? action.buttons : []
        )
          .map((b) => (isObject(b) && isObject(b.reply) ? b.reply : {}))
          .map((r) => ({ id: str(r.id) ?? '', title: str(r.title) ?? '' }));
        return { ...base, buttons };
      }
      const sections = Array.isArray(action.sections) ? action.sections : [];
      const first = sections.find(isObject);
      const rows: SimListRow[] = sections
        .flatMap((s) =>
          isObject(s) && Array.isArray(s.rows) ? (s.rows as unknown[]) : [],
        )
        .filter(isObject)
        .map((r) => ({
          id: str(r.id) ?? '',
          title: str(r.title) ?? '',
          ...(str(r.description) === undefined
            ? {}
            : { description: str(r.description) }),
        }));
      return {
        ...base,
        list: {
          button: str(action.button) ?? '',
          ...(first && str(first.title)
            ? { sectionTitle: str(first.title) }
            : {}),
          rows,
        },
      };
    }
    default:
      return {};
  }
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req);
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

async function drain(req: IncomingMessage): Promise<void> {
  await readBody(req);
}

const sleep = (ms: number) =>
  new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ─────────────────────────── standalone ────────────────────────────

async function main(): Promise<void> {
  loadSimEnv();
  const settings = simSettings();
  const graph = new FakeGraph({
    port: settings.graphPort,
    phoneNumberId: process.env.META_PHONE_NUMBER_ID,
    opsPhone: process.env.OPS_CHANNEL_PHONE,
    print: true,
    ...(settings.statusWebhooks && process.env.META_APP_SECRET
      ? {
          statusWebhooks: {
            webhookUrl:
              process.env.SIM_APP_WEBHOOK_URL ??
              `http://127.0.0.1:${settings.appPort}/webhook`,
            appSecret: process.env.META_APP_SECRET,
          },
        }
      : {}),
  });
  const { url } = await graph.start();
  console.log(`fake Graph API listening on ${url}`);
  console.log(`set META_GRAPH_API_BASE_URL=${url}/v23.0 in the app env`);
  const stop = () => {
    void graph.stop().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
