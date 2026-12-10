/**
 * T15 simulator: the real MetaWhatsappSender, pointed at the fake Graph API,
 * accepts every response (text, interactive buttons/list, long-body split,
 * image/document by link or id, media upload, location, template) and the
 * fake records them as tappable events.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import type { OutboundTranscriptRecorder } from '../../src/conversation-transcript/application/transcript-recorder';
import { normalizeMetaStatuses } from '../../src/whatsapp/application/meta-status-normalizer';
import {
  MetaWhatsappSender,
  WhatsappSendError,
} from '../../src/whatsapp/infrastructure/meta-whatsapp.sender';
import { FakeGraph } from './fake-graph';
import { formatEvent } from './lib/events';
import { signBody } from './webhook-client';

const PHONE_ID = '100000000000001';
const CUSTOMER = '5215550001111';
const OPS = '5215550009999';
const FIXTURES = join(__dirname, 'fixtures');

describe('sim fake Graph API with the real MetaWhatsappSender', () => {
  let graph: FakeGraph;
  let sender: MetaWhatsappSender;
  let recorded: Array<{
    providerMessageId: string;
    type: string;
    text?: string;
  }>;
  let baseUrl: string;

  const senderFor = (phoneId: string) =>
    new MetaWhatsappSender(
      new HttpService(axios.create()),
      new ConfigService({
        meta: {
          graphApiBaseUrl: `${baseUrl}/v23.0`,
          phoneNumberId: phoneId,
          accessToken: 'sim-token',
          sandboxRecipientNormalizationEnabled: false,
        },
        humanHandoff: { opsChannelPhone: OPS },
      }),
      {
        recordOutbound: (entry: {
          providerMessageId: string;
          type: string;
          text?: string;
        }) => {
          recorded.push(entry);
          return Promise.resolve();
        },
      } as unknown as OutboundTranscriptRecorder,
    );

  beforeEach(async () => {
    graph = new FakeGraph({ phoneNumberId: PHONE_ID, opsPhone: OPS });
    baseUrl = (await graph.start()).url;
    recorded = [];
    sender = senderFor(PHONE_ID);
  });

  afterEach(async () => {
    await graph.stop();
  });

  it('text: Meta-shaped response, recorded event and transcript entry', async () => {
    graph.beginTurn('hola');
    const { providerMessageId } = await sender.sendText({
      to: CUSTOMER,
      text: 'Hola, ¿en qué le ayudo?',
    });
    expect(providerMessageId).toMatch(/^wamid\.SIMOUT[0-9A-F]+$/);
    expect(graph.events).toEqual([
      expect.objectContaining({
        seq: 1,
        turn: 1,
        turnLabel: 'hola',
        kind: 'message',
        to: CUSTOMER,
        ops: false,
        type: 'text',
        text: 'Hola, ¿en qué le ayudo?',
        providerId: providerMessageId,
      }),
    ]);
    expect(recorded).toEqual([
      expect.objectContaining({
        providerMessageId,
        type: 'text',
        text: 'Hola, ¿en qué le ayudo?',
      }),
    ]);
  });

  it('interactive buttons and list: ids and titles are recorded and printed', async () => {
    await sender.sendInteractive({
      to: CUSTOMER,
      body: '¿Borro sus datos?',
      interactive: {
        type: 'buttons',
        buttons: [
          { id: 'forget_yes', title: 'Sí, borrar' },
          { id: 'forget_no', title: 'No' },
        ],
      },
    });
    await sender.sendInteractive({
      to: CUSTOMER,
      body: 'Elija un horario',
      interactive: {
        type: 'list',
        buttonText: 'Ver horarios',
        sectionTitle: 'Lunes',
        rows: [
          { id: 'slot_1', title: '10:00', description: 'Sucursal Centro' },
          { id: 'slot_2', title: '11:00' },
        ],
      },
    });
    const [buttons, list] = graph.events;
    expect(buttons.buttons).toEqual([
      { id: 'forget_yes', title: 'Sí, borrar' },
      { id: 'forget_no', title: 'No' },
    ]);
    expect(list.list).toEqual({
      button: 'Ver horarios',
      sectionTitle: 'Lunes',
      rows: [
        { id: 'slot_1', title: '10:00', description: 'Sucursal Centro' },
        { id: 'slot_2', title: '11:00' },
      ],
    });
    expect(formatEvent(buttons)).toContain('[ No ]  ⟨id: forget_no⟩');
    expect(formatEvent(list)).toContain(
      '10:00 — Sucursal Centro  ⟨id: slot_1⟩',
    );
  });

  it('interactive over 1024 chars: text first, then the controls (two wamids)', async () => {
    const result = await sender.sendInteractive({
      to: CUSTOMER,
      body: 'x'.repeat(1100),
      shortBody: '¿Confirmamos?',
      interactive: { type: 'buttons', buttons: [{ id: 'ok', title: 'Sí' }] },
    });
    expect(result.providerMessageIds).toHaveLength(2);
    expect(graph.events.map((e) => e.type)).toEqual(['text', 'interactive']);
    expect(graph.events[1].text).toBe('¿Confirmamos?');
  });

  it('image/document by link and id, location and template are accepted', async () => {
    await sender.sendImage({
      to: CUSTOMER,
      link: 'https://example.com/p.png',
      caption: 'Pro Plan',
    });
    await sender.sendDocument({
      to: CUSTOMER,
      mediaId: 'm-1',
      filename: 'ticket.pdf',
    });
    await sender.sendLocation({
      to: CUSTOMER,
      latitude: 19.43,
      longitude: -99.13,
      name: 'Sucursal Centro',
      address: 'Calle 1',
    });
    await sender.sendTemplate({
      to: CUSTOMER,
      templateName: 'pedido_reposicion_llego',
      languageCode: 'es_MX',
      bodyParameters: ['BO-000002', 'Peces'],
    });
    expect(graph.events.map((e) => [e.kind, e.type])).toEqual([
      ['message', 'image'],
      ['message', 'document'],
      ['message', 'location'],
      ['message', 'template'],
    ]);
    expect(graph.events[0].media).toEqual({
      link: 'https://example.com/p.png',
    });
    expect(graph.events[1].media).toEqual({
      id: 'm-1',
      filename: 'ticket.pdf',
    });
    expect(graph.events[2].location).toEqual({
      latitude: 19.43,
      longitude: -99.13,
      name: 'Sucursal Centro',
      address: 'Calle 1',
    });
    expect(graph.events[3].template).toEqual({
      name: 'pedido_reposicion_llego',
      language: 'es_MX',
      parameters: ['BO-000002', 'Peces'],
    });
    expect(recorded).toHaveLength(4);
  });

  it('sendMediaFile uploads (multipart) then sends by the returned media id', async () => {
    const image = await sender.sendMediaFile({
      to: CUSTOMER,
      filePath: join(FIXTURES, 'producto.png'),
      mimeType: 'image/png',
      caption: 'Así se ve',
    });
    const doc = await sender.sendMediaFile({
      to: CUSTOMER,
      filePath: join(FIXTURES, 'comprobante.pdf'),
      mimeType: 'application/pdf',
      filename: 'comprobante.pdf',
    });
    expect(image.providerMediaId).toMatch(/^sim-upload-1-/);
    expect(doc.providerMediaId).toMatch(/^sim-upload-2-/);
    expect(graph.events.map((e) => e.kind)).toEqual([
      'media_upload',
      'message',
      'media_upload',
      'message',
    ]);
    // No filename given: the sender's safe default.
    expect(graph.events[0].media).toMatchObject({
      mimeType: 'image/png',
      filename: 'media',
    });
    expect(graph.events[2].media).toMatchObject({
      mimeType: 'application/pdf',
      filename: 'comprobante.pdf',
    });
    expect(graph.events[1]).toMatchObject({
      type: 'image',
      media: { id: image.providerMediaId },
    });
    expect(graph.events[3]).toMatchObject({
      type: 'document',
      media: { id: doc.providerMediaId, filename: 'comprobante.pdf' },
    });
  });

  it('sends to the ops phone are flagged and not transcribed', async () => {
    await sender.sendText({ to: OPS, text: 'Nueva solicitud S-000017' });
    expect(graph.events[0]).toMatchObject({ ops: true, to: OPS });
    expect(recorded).toEqual([]);
  });

  it('a wrong phone-number id gets a Meta-shaped error the sender maps', async () => {
    const wrong = senderFor('999');
    const error = await wrong
      .sendText({ to: CUSTOMER, text: 'x' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WhatsappSendError);
    expect(error).toMatchObject({ status: 400, graphErrorCode: 100 });
    expect(graph.events[0]).toMatchObject({ kind: 'rejected' });
  });

  it('mark-as-read answers { success: true }', async () => {
    const response = await axios.post(
      `${baseUrl}/v23.0/${PHONE_ID}/messages`,
      {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: 'wamid.IN1',
      },
      { headers: { Authorization: 'Bearer t' } },
    );
    expect(response.data).toEqual({ success: true });
    expect(graph.events[0]).toMatchObject({
      kind: 'mark_read',
      status: { forId: 'wamid.IN1' },
    });
  });

  it('waitQuiet waits for a silent window; waitFor finds later events', async () => {
    const since = graph.lastSeq();
    const pending = graph.waitFor((e) => e.text === 'tarde', {
      sinceSeq: since,
      timeoutMs: 2000,
    });
    setTimeout(
      () => void sender.sendText({ to: CUSTOMER, text: 'tarde' }),
      100,
    );
    const started = Date.now();
    await graph.waitQuiet(since, 300, 5000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect((await pending)?.text).toBe('tarde');
    expect(await graph.waitFor(() => false, { timeoutMs: 50 })).toBeNull();
  });
});

describe('sim fake Graph status webhooks', () => {
  let app: Server;
  let received: Array<{ raw: string; signature: string | undefined }>;
  let graph: FakeGraph;

  afterEach(async () => {
    await graph.stop();
    await new Promise<void>((r) => app.close(() => r()));
  });

  it('posts signed sent/delivered/read webhooks the status normalizer accepts', async () => {
    received = [];
    app = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({
          raw: Buffer.concat(chunks).toString('utf8'),
          signature: req.headers['x-hub-signature-256'] as string | undefined,
        });
        res.writeHead(200).end('{"received":true}');
      });
    });
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()));
    const appPort = (app.address() as AddressInfo).port;
    graph = new FakeGraph({
      phoneNumberId: PHONE_ID,
      statusWebhooks: {
        webhookUrl: `http://127.0.0.1:${appPort}/webhook`,
        appSecret: 'sim-secret',
        delayMs: 10,
      },
    });
    const { url } = await graph.start();
    const sender = new MetaWhatsappSender(
      new HttpService(axios.create()),
      new ConfigService({
        meta: {
          graphApiBaseUrl: `${url}/v23.0`,
          phoneNumberId: PHONE_ID,
          accessToken: 't',
        },
      }),
    );
    const { providerMessageId } = await sender.sendText({
      to: CUSTOMER,
      text: 'hola',
    });
    const done = await graph.waitFor(
      (e) => e.kind === 'status_webhook' && e.status?.status === 'read',
      { timeoutMs: 3000 },
    );
    expect(done).not.toBeNull();
    expect(received).toHaveLength(3);
    const statuses = received.map(({ raw, signature }) => {
      expect(signature).toBe(signBody(raw, 'sim-secret'));
      return normalizeMetaStatuses(JSON.parse(raw)).statuses[0];
    });
    expect(
      statuses.map((s) => [s.status, s.providerMessageId, s.recipientWaId]),
    ).toEqual([
      ['sent', providerMessageId, CUSTOMER],
      ['delivered', providerMessageId, CUSTOMER],
      ['read', providerMessageId, CUSTOMER],
    ]);
  });
});
