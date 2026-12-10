/**
 * T15 simulator: the webhook client's signature and payloads are what the
 * real app accepts (SignatureGuard, WebhookEventDto, normalizeInboundMessages,
 * the customer-inbound capture and the status normalizer).
 */
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { normalizeInboundMessages } from '../../src/whatsapp/application/webhook-dispatcher.service';
import { prepareCustomerInboundObservations } from '../../src/whatsapp/application/customer-inbound-capture';
import { normalizeMetaStatuses } from '../../src/whatsapp/application/meta-status-normalizer';
import { WebhookEventDto } from '../../src/whatsapp/presentation/dto/webhook-event.dto';
import { SignatureGuard } from '../../src/whatsapp/presentation/signature.guard';
import {
  fixtureMediaRef,
  inboundEvent,
  messages,
  signBody,
  statusEvent,
  type WebhookContext,
} from './webhook-client';

const SECRET = 'sim-app-secret';

describe('fixtureMediaRef «~nonce» (T19b: unique media id per run)', () => {
  it('keeps the suffix in the id and reads the mime type of the file', () => {
    expect(fixtureMediaRef('comprobante.pdf~abc123')).toEqual({
      id: 'sim-media.comprobante.pdf~abc123',
      mimeType: 'application/pdf',
    });
  });
});
const ctx: WebhookContext = {
  phoneNumberId: '100000000000001',
  waId: '5215550001111',
  profileName: 'Cliente Simulado',
};

function guardRequest(raw: string, signature: string) {
  return {
    headers: { 'x-hub-signature-256': signature },
    rawBody: Buffer.from(raw, 'utf8'),
  };
}

function contextOf(request: object): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

async function dtoErrors(event: unknown) {
  const instance = plainToInstance(WebhookEventDto, event);
  return validate(instance, { whitelist: true });
}

describe('sim webhook client', () => {
  const guard = new SignatureGuard(
    new ConfigService({ meta: { appSecret: SECRET } }),
  );

  it('signs the raw body so the real SignatureGuard accepts it', () => {
    const { event } = inboundEvent(ctx, messages.text('hola'));
    const raw = JSON.stringify(event);
    expect(
      guard.canActivate(contextOf(guardRequest(raw, signBody(raw, SECRET)))),
    ).toBe(true);
  });

  it('a tampered body or another secret is rejected by the guard', () => {
    const { event } = inboundEvent(ctx, messages.text('hola'));
    const raw = JSON.stringify(event);
    const sig = signBody(raw, SECRET);
    expect(() =>
      guard.canActivate(
        contextOf(guardRequest(raw.replace('hola', 'hol4'), sig)),
      ),
    ).toThrow(UnauthorizedException);
    expect(() =>
      guard.canActivate(contextOf(guardRequest(raw, signBody(raw, 'other')))),
    ).toThrow(UnauthorizedException);
  });

  it('the signed request passes the customer-inbound capture (phone id, timestamp, ids)', () => {
    const { event, messageId } = inboundEvent(ctx, messages.text('hola'));
    const raw = JSON.stringify(event);
    const request = guardRequest(raw, signBody(raw, SECRET));
    expect(guard.canActivate(contextOf(request))).toBe(true);
    const prepared = prepareCustomerInboundObservations(request, {
      phone: ctx.phoneNumberId,
      isOpsSender: () => false,
      isKnownOutbound: () => false,
    });
    expect(prepared.action).toBe('prepared');
    if (prepared.action !== 'prepared') return;
    expect(prepared.observations).toHaveLength(1);
    expect(prepared.observations[0]).toMatchObject({
      senderId: ctx.waId,
      receivingPhoneNumberId: ctx.phoneNumberId,
      messageId,
    });
  });

  const png = fixtureMediaRef('producto.png', Buffer.from('x'));
  const pdf = fixtureMediaRef('comprobante.pdf');
  const cases: Array<
    [
      string,
      Record<string, unknown> & { type: string },
      Record<string, unknown>,
    ]
  > = [
    [
      'text',
      messages.text('¿cómo va lo de los peces?'),
      { text: '¿cómo va lo de los peces?' },
    ],
    [
      'button_reply',
      messages.buttonReply(ctx, 'forget_data_no', 'No', 'wamid.BOT1'),
      { interactiveReplyId: 'forget_data_no', interactiveReplyTitle: 'No' },
    ],
    [
      'list_reply',
      messages.listReply(ctx, 'slot_1', 'Lunes 10:00', 'Sucursal Centro'),
      { interactiveReplyId: 'slot_1', interactiveReplyTitle: 'Lunes 10:00' },
    ],
    [
      'template button',
      messages.templateButton(ctx, 'confirm_backorder', 'Sí, lo quiero'),
      { text: 'Sí, lo quiero' },
    ],
    [
      'image',
      messages.image(png, 'este'),
      {
        text: 'este',
        media: expect.objectContaining({
          providerMediaId: 'sim-media.producto.png',
        }) as unknown,
      },
    ],
    [
      'document',
      messages.document(pdf, 'comprobante.pdf'),
      {
        media: expect.objectContaining({
          providerMediaId: 'sim-media.comprobante.pdf',
        }) as unknown,
      },
    ],
    [
      'location',
      messages.location(19.43, -99.13),
      { mirrorOnly: { type: 'location' } },
    ],
  ];

  it.each(cases)(
    '%s payload validates with WebhookEventDto and normalizes',
    async (_name, message, expected) => {
      const { event, messageId } = inboundEvent(ctx, message);
      expect(await dtoErrors(event)).toEqual([]);
      const dto = plainToInstance(WebhookEventDto, event);
      const inbound = normalizeInboundMessages(dto);
      expect(inbound).toHaveLength(1);
      expect(inbound[0]).toMatchObject({
        senderId: ctx.waId,
        messageId,
        receivingPhoneNumberId: ctx.phoneNumberId,
        profileName: 'Cliente Simulado',
        ...expected,
      });
    },
  );

  it('status webhooks normalize as Meta delivery statuses', async () => {
    const event = statusEvent(ctx, 'delivered', 'wamid.SIMOUT1', ctx.waId);
    expect(await dtoErrors(event)).toEqual([]);
    const { statuses, ignored } = normalizeMetaStatuses(event);
    expect(ignored).toEqual([]);
    expect(statuses).toEqual([
      expect.objectContaining({
        providerMessageId: 'wamid.SIMOUT1',
        recipientWaId: ctx.waId,
        status: 'delivered',
      }),
    ]);
  });
});
