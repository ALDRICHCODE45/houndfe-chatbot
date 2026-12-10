import type { ConversationStore } from '../../conversation/domain/conversation-store';
import type { HumanHandoffService } from '../../human-handoff/application/human-handoff.service';
import type { MinimalCatalogAgentService } from '../../llm-agent/application/minimal-catalog-agent.service';
import type { AgentRunner } from '../../llm-agent/application/agent-runner.service';
import type { ReceiptIngressService } from '../../receipt-media/application/receipt-ingress.service';
import type { WebhookEventDto } from '../presentation/dto/webhook-event.dto';
import { WebhookDispatcherService } from './webhook-dispatcher.service';

/**
 * natural-language T21 (S24a): a customer's 📍 location pin gets the agent's
 * location reply instead of silence (it is still recorded and mirrored like
 * before, in step 1b). HUMAN mode stays silent; an ops-phone pin stays
 * mirror-only; sticker and video keep their silent path.
 */
const SENDER = '5215550001111';
const OPS = '5215500000000';
const PIN_REPLY = 'Gracias por su ubicación. ¿Es para un envío?';

const event = (messages: unknown[]): WebhookEventDto =>
  ({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { messages } }] }],
  }) as WebhookEventDto;

const location = (
  id: string,
  from = SENDER,
  coords: unknown = { latitude: 19.4326, longitude: -99.1332 },
) => ({
  id,
  from,
  timestamp: '1719000000',
  type: 'location',
  location: coords,
});

function setup(options: { human?: boolean; pending?: boolean } = {}) {
  const sender = {
    sendText: jest.fn(() =>
      Promise.resolve({ providerMessageId: 'wamid.out' }),
    ),
    sendTemplate: jest.fn(),
    sendImage: jest.fn(),
    sendInteractive: jest.fn(),
  };
  const agent = {
    prepareCustomer: jest.fn(() => Promise.resolve()),
    customerStyle: jest.fn(() => ({
      register: 'usted',
      emojis: false,
      tone: 'neutral',
    })),
    tryHandle: jest.fn(() => Promise.resolve({ reply: 'Hola' })),
    answerLocationPin: jest.fn(() => Promise.resolve(PIN_REPLY)),
  };
  const runner = { handle: jest.fn() };
  const handoff = {
    isOpsSender: (id: string) => id === OPS,
    resolveReply: jest.fn(),
  };
  const dedup = {
    claim: jest.fn(() => Promise.resolve<string | null>('claim-token')),
    release: jest.fn(() => Promise.resolve()),
    purgeBefore: jest.fn(() => Promise.resolve(0)),
    markSeen: jest.fn(() => Promise.resolve()),
  };
  const humanRequests = {
    onCustomerInbound: jest.fn(() => Promise.resolve()),
    onHumanCustomerInbound: jest.fn(() => Promise.resolve()),
  };
  const handoffMode = {
    isHumanMode: jest.fn(() => Promise.resolve(options.human === true)),
  };
  const service = new WebhookDispatcherService(
    runner as unknown as AgentRunner,
    sender,
    dedup,
    { remember: jest.fn(), isKnown: () => false },
    handoff as unknown as HumanHandoffService,
    {
      get: jest.fn(() =>
        Promise.resolve(
          options.pending === true
            ? {
                senderId: SENDER,
                lastMessageAt: '2026-12-10T00:00:00.000Z',
                data: {
                  pendingHumanRequest: {
                    requestId: 'hf-1',
                    ref: 'HF-1',
                    createdAt: '2026-12-10T00:00:00.000Z',
                    customerNotifiedAt: '2026-12-10T00:00:00.000Z',
                  },
                },
              }
            : null,
        ),
      ),
    } as unknown as ConversationStore,
    { admit: jest.fn() } as unknown as ReceiptIngressService,
    agent as unknown as MinimalCatalogAgentService,
    { recognize: jest.fn() } as never,
    undefined,
    undefined,
    handoffMode,
    humanRequests,
  );
  return { service, sender, agent, runner, dedup, humanRequests };
}

describe('WebhookDispatcherService location pin reply (T21 / S24a)', () => {
  it('BOT: replies with the agent location copy, passing the coordinates; claimed and marked seen', async () => {
    const h = setup();
    await h.service.dispatch(event([location('wamid.l1')]));
    expect(h.agent.answerLocationPin).toHaveBeenCalledWith({
      senderId: SENDER,
      latitude: 19.4326,
      longitude: -99.1332,
    });
    expect(h.sender.sendText).toHaveBeenCalledWith({
      to: SENDER,
      text: PIN_REPLY,
    });
    expect(h.dedup.claim).toHaveBeenCalledWith('wamid.l1');
    expect(h.dedup.markSeen).toHaveBeenCalledWith('wamid.l1');
    // Never an LLM turn, receipt ingress or vision.
    expect(h.agent.tryHandle).not.toHaveBeenCalled();
    expect(h.runner.handle).not.toHaveBeenCalled();
  });

  it('existing behavior: BOT still replays the pending deliveries once', async () => {
    const h = setup();
    await h.service.dispatch(event([location('wamid.l2')]));
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.humanRequests.onCustomerInbound).toHaveBeenCalledTimes(1);
    expect(h.humanRequests.onHumanCustomerInbound).not.toHaveBeenCalled();
  });

  it('a pin without coordinates still gets the reply (no coordinates passed)', async () => {
    const h = setup();
    await h.service.dispatch(event([location('wamid.l3', SENDER, {})]));
    expect(h.agent.answerLocationPin).toHaveBeenCalledWith({
      senderId: SENDER,
    });
    expect(h.sender.sendText).toHaveBeenCalledTimes(1);
  });

  it('HUMAN: no reply; the deferred staff messages are replayed', async () => {
    const h = setup({ human: true });
    await h.service.dispatch(event([location('wamid.h1')]));
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.agent.answerLocationPin).not.toHaveBeenCalled();
    expect(h.sender.sendText).not.toHaveBeenCalled();
    expect(h.humanRequests.onHumanCustomerInbound).toHaveBeenCalledTimes(1);
  });

  it('a pending human request keeps its short-circuit reply', async () => {
    const h = setup({ pending: true });
    await h.service.dispatch(event([location('wamid.p1')]));
    expect(h.agent.answerLocationPin).not.toHaveBeenCalled();
    expect(h.sender.sendText).toHaveBeenCalledTimes(1);
  });

  it('existing behavior: an ops-phone pin stays mirror-only (no claim, no reply)', async () => {
    const h = setup();
    await h.service.dispatch(event([location('wamid.o1', OPS)]));
    expect(h.dedup.claim).not.toHaveBeenCalled();
    expect(h.sender.sendText).not.toHaveBeenCalled();
    expect(h.agent.answerLocationPin).not.toHaveBeenCalled();
  });
});
