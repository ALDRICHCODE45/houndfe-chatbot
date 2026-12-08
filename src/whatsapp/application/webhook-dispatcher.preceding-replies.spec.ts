import type { AgentRunner } from '../../llm-agent/application/agent-runner.service';
import type { MinimalCatalogAgentService } from '../../llm-agent/application/minimal-catalog-agent.service';
import type { ConversationStore } from '../../conversation/domain/conversation-store';
import type { HumanHandoffService } from '../../human-handoff/application/human-handoff.service';
import type { ReceiptIngressService } from '../../receipt-media/application/receipt-ingress.service';
import type { WebhookEventDto } from '../presentation/dto/webhook-event.dto';
import { WebhookDispatcherService } from './webhook-dispatcher.service';

/**
 * Audit T25 (S33): a decision may carry `precedingReplies`, plain texts sent
 * in order BEFORE the main reply (which keeps its buttons). A decision
 * without them is dispatched exactly as before.
 */
const SENDER = '5215550001111';
const BUTTONS = {
  type: 'buttons' as const,
  buttons: [
    { id: 'fulfil_delivery:ref-1', title: 'Envío a domicilio' },
    { id: 'fulfil_pickup:ref-1', title: 'Recoger en tienda' },
  ],
  prompt: '¿Se lo enviamos?',
};
const IMAGE = {
  kind: 'image' as const,
  url: 'https://cdn.example.test/products/kong.jpg',
  caption: 'Kong Classic',
};

const textEvent = (body: string): WebhookEventDto => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        {
          value: {
            metadata: { phone_number_id: '123456789012345' },
            messages: [
              {
                id: 'wamid.in',
                from: SENDER,
                timestamp: '1719000000',
                type: 'text',
                text: { body },
              },
            ],
          },
        },
      ],
    },
  ],
});

function setup(
  decision: Record<string, unknown>,
  options: { humanAfterTexts?: number } = {},
) {
  const order: string[] = [];
  let texts = 0;
  const sender = {
    sendText: jest.fn(async ({ text }: { text: string }) => {
      texts += 1;
      order.push(`text:${text}`);
      return { providerMessageId: `wamid.text${texts}` };
    }),
    sendTemplate: jest.fn(),
    sendImage: jest.fn(async () => {
      order.push('image');
      return { providerMessageId: 'wamid.image' };
    }),
    sendInteractive: jest.fn(async ({ body }: { body: string }) => {
      order.push(`interactive:${body}`);
      return {
        providerMessageId: 'wamid.interactive',
        providerMessageIds: ['wamid.interactive'],
      };
    }),
  };
  const onSent = jest.fn(() => order.push('onSent'));
  const agent = {
    tryHandle: jest.fn(async () => ({ kind: 'handled', onSent, ...decision })),
  };
  const recentOutbound = { remember: jest.fn(), isKnown: () => false };
  const dedup = {
    claim: jest.fn(async () => 'claim-token'),
    release: jest.fn(async () => undefined),
    purgeBefore: jest.fn(async () => 0),
    markSeen: jest.fn(async () => undefined),
  };
  const humanAfter = options.humanAfterTexts;
  const handoffMode = {
    isHumanMode: jest.fn(
      async () => humanAfter !== undefined && texts >= humanAfter,
    ),
  };
  const service = new WebhookDispatcherService(
    {} as AgentRunner,
    sender,
    dedup,
    recentOutbound,
    { isOpsSender: () => false } as unknown as HumanHandoffService,
    { get: jest.fn(async () => null) } as unknown as ConversationStore,
    {} as ReceiptIngressService,
    agent as unknown as MinimalCatalogAgentService,
    undefined,
    undefined,
    undefined,
    handoffMode,
  );
  return { service, sender, order, onSent, recentOutbound, dedup };
}

describe('WebhookDispatcherService preceding replies (audit T25, S33)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('a single-message reply is dispatched unchanged (one send, no extra text)', async () => {
    const h = setup({ reply: '¿Se lo enviamos?', interactive: BUTTONS });
    await h.service.dispatch(textEvent('quiero comprar'));
    expect(h.order).toEqual(['interactive:¿Se lo enviamos?', 'onSent']);
    expect(h.sender.sendText).not.toHaveBeenCalled();
    expect(h.sender.sendInteractive).toHaveBeenCalledTimes(1);
    expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.in');
  });

  it('sends photo → each preceding text in order → the main reply with its buttons → arms', async () => {
    const h = setup({
      reply: '¿Se lo enviamos?',
      precedingReplies: ['Listo, ya está en su carrito.', 'Segundo aviso.'],
      media: [IMAGE],
      interactive: BUTTONS,
    });
    await h.service.dispatch(textEvent('Confirmo mi pedido apartado'));
    expect(h.order).toEqual([
      'image',
      'text:Listo, ya está en su carrito.',
      'text:Segundo aviso.',
      'interactive:¿Se lo enviamos?',
      'onSent',
    ]);
    for (const id of ['wamid.text1', 'wamid.text2', 'wamid.interactive'])
      expect(h.recentOutbound.remember).toHaveBeenCalledWith(id);
    expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.in');
  });

  it('a switch to HUMAN after a preceding text drops the rest of the reply', async () => {
    const h = setup(
      {
        reply: '¿Se lo enviamos?',
        precedingReplies: ['Listo, ya está en su carrito.'],
        interactive: BUTTONS,
      },
      { humanAfterTexts: 1 },
    );
    await h.service.dispatch(textEvent('Confirmo mi pedido apartado'));
    expect(h.order).toEqual(['text:Listo, ya está en su carrito.']);
    expect(h.onSent).not.toHaveBeenCalled();
    expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.in');
  });
});
