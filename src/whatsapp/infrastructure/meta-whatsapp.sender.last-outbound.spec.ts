import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { AxiosHeaders, type AxiosResponse } from 'axios';
import { of, throwError } from 'rxjs';
import type { OutboundTranscriptRecorder } from '../../conversation-transcript/application/transcript-recorder';
import { InMemoryLastOutboundRegistry } from './in-memory-last-outbound.registry';
import { MetaWhatsappSender } from './meta-whatsapp.sender';

/**
 * natural-language T19e hardening (re-verify of T19d): the sender keeps the
 * last Meta-accepted provider id per recipient in process, written right
 * after Meta accepts and BEFORE the transcript write, for every send type
 * (ops phone excluded). A failed transcript write can no longer hide a
 * newer message from the sale-cancel «last outbound» check.
 */
const TO = '5215550001111';
const OPS = '5215559999999';

function axiosResponse<T>(data: T): AxiosResponse<T> {
  return {
    data,
    status: 200,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
  };
}

describe('MetaWhatsappSender last outbound registry (T19e)', () => {
  let post: jest.SpiedFunction<HttpService['post']>;
  let registry: InMemoryLastOutboundRegistry;
  let seenAtRecord: Array<string | null>;
  let sender: MetaWhatsappSender;
  let sandbox: boolean;

  const accept = (...ids: string[]) => {
    for (const id of ids)
      post.mockReturnValueOnce(of(axiosResponse({ messages: [{ id }] })));
  };

  beforeEach(() => {
    const http = new HttpService();
    post = jest
      .spyOn(http, 'post')
      .mockImplementation(() =>
        throwError(() => new Error('unexpected network request')),
      );
    registry = new InMemoryLastOutboundRegistry();
    seenAtRecord = [];
    const recorder: OutboundTranscriptRecorder = {
      recordOutbound: jest.fn(() => {
        // What the registry holds when the transcript write starts.
        seenAtRecord.push(registry.get(TO));
        return Promise.reject(new Error('db down'));
      }),
    };
    sandbox = false;
    const config = new ConfigService({
      humanHandoff: { opsChannelPhone: OPS },
      meta: {
        accessToken: 't',
        phoneNumberId: '1',
        graphApiBaseUrl: 'https://graph.facebook.com/v23.0',
        get sandboxRecipientNormalizationEnabled() {
          return sandbox;
        },
      },
    });
    sender = new MetaWhatsappSender(http, config, recorder, registry);
    jest
      .spyOn(
        (sender as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
  });

  it('a text: recorded before the transcript write, even when that write fails', async () => {
    accept('wamid.a');
    await sender.sendText({ to: TO, text: 'hola' });
    expect(registry.get(TO)).toBe('wamid.a');
    expect(seenAtRecord).toEqual(['wamid.a']);
  });

  it('every send type updates it (interactive with a long body = 2 messages, template, location)', async () => {
    accept('wamid.body', 'wamid.buttons');
    await sender.sendInteractive({
      to: TO,
      body: 'x'.repeat(1100),
      interactive: {
        type: 'buttons',
        buttons: [{ id: 'a', title: 'A' }],
      },
      shortBody: '¿Sí?',
    });
    expect(registry.get(TO)).toBe('wamid.buttons');
    accept('wamid.tpl');
    await sender.sendTemplate({
      to: TO,
      templateName: 'backorder_reserved',
      languageCode: 'es_MX',
      bodyParameters: ['Rosa'],
      origin: 'TEMPLATE',
    });
    expect(registry.get(TO)).toBe('wamid.tpl');
    accept('wamid.loc');
    await sender.sendLocation({ to: TO, latitude: 19.4, longitude: -99.1 });
    expect(registry.get(TO)).toBe('wamid.loc');
  });

  it('keyed by the raw wa_id (before the sandbox rewrite)', async () => {
    sandbox = true;
    accept('wamid.s');
    await sender.sendText({ to: TO, text: 'hola' });
    expect(registry.get(TO)).toBe('wamid.s');
  });

  it('the ops phone is never recorded', async () => {
    accept('wamid.ops');
    await sender.sendText({ to: OPS, text: 'alerta' });
    expect(registry.get(OPS)).toBeNull();
  });

  it('a send Meta rejected leaves the previous id', async () => {
    accept('wamid.1');
    await sender.sendText({ to: TO, text: 'uno' });
    await expect(sender.sendText({ to: TO, text: 'dos' })).rejects.toThrow();
    expect(registry.get(TO)).toBe('wamid.1');
  });

  it('without a registry the sender works as before', async () => {
    const http = new HttpService();
    jest
      .spyOn(http, 'post')
      .mockReturnValue(of(axiosResponse({ messages: [{ id: 'wamid.n' }] })));
    const plain = new MetaWhatsappSender(
      http,
      new ConfigService({
        meta: { accessToken: 't', phoneNumberId: '1', graphApiBaseUrl: 'x' },
      }),
    );
    await expect(plain.sendText({ to: TO, text: 'hola' })).resolves.toEqual({
      providerMessageId: 'wamid.n',
    });
  });
});

describe('InMemoryLastOutboundRegistry', () => {
  it('keeps the newest id per recipient and stays bounded (oldest recipient dropped)', () => {
    const registry = new InMemoryLastOutboundRegistry(2);
    registry.record('a', '1');
    registry.record('a', '2');
    expect(registry.get('a')).toBe('2');
    registry.record('b', '3');
    registry.record('c', '4');
    expect(registry.get('a')).toBeNull();
    expect(registry.get('b')).toBe('3');
    expect(registry.get('c')).toBe('4');
    registry.record('b', '5');
    registry.record('d', '6');
    // «b» was refreshed, so «c» is the oldest now.
    expect(registry.get('c')).toBeNull();
    expect(registry.get('b')).toBe('5');
  });
});
