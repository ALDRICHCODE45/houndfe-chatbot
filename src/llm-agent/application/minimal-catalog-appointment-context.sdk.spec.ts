import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { generateText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { EvalFakeApi } from '../../../scripts/eval/fixtures/fake-api';
import { APPOINTMENT_CONTEXT_RULE } from '../domain/appointment-context';
import { InMemoryMinimalCatalogSessionStore } from '../infrastructure/in-memory-minimal-catalog-session.store';
import type { GenerateTextFn } from '../infrastructure/generate-text.provider';
import { AppointmentContextReader } from './appointment-context.reader';
import { CostGuardService } from './cost-guard.service';
import { MinimalCatalogAgentService } from './minimal-catalog-agent.service';
import {
  toolAvailabilityRule,
  unavailableToolsLine,
} from '../domain/prompt-cache';

/**
 * S15/S15b: with an OPEN upcoming appointment every minimal-catalog turn
 * tells the model about it (the exact line and the rule reach the model
 * call); without one, or when the read fails, the prompt is byte-identical
 * to a turn of an agent that has no appointment reader at all.
 */
const SENDER = '5215550004444';
const LIVE_TEXT = 'Buenos dias, si, gracias, estoy al pendiente.';
const NOW = new Date('2026-12-07T15:00:00.000Z'); // 9:00 a. m. CDMX
const APPOINTMENT = {
  requestId: 'req-1',
  subtype: 'GENERAL',
  scheduledFor: '2026-12-07T15:30:00.000Z', // hoy 9:30 a. m.
  scheduleVersion: 1,
  timeZone: 'America/Mexico_City',
  rescheduleCount: 0,
};
const LINE =
  'El cliente tiene una cita para que una persona del equipo le atienda hoy a las 9:30 a. m.';

const say = (text: string) => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
  warnings: [],
});

type Seen = { system?: unknown; messages?: unknown };

function harness(find?: () => Promise<typeof APPOINTMENT | null>): {
  agent: MinimalCatalogAgentService;
  seen: Seen[];
} {
  const config = {
    get: (key: string) =>
      key === 'chatbotApi.cashierUserId'
        ? ''
        : { model: 'm', maxSteps: 6, historyTurns: 12 },
  } as unknown as ConfigService;
  const seen: Seen[] = [];
  const generate: GenerateTextFn = async (input) => {
    seen.push(input);
    return generateText({
      ...input,
      model: new MockLanguageModelV4({
        doGenerate: [say('¡Perfecto! Le esperamos.')],
      } as never),
    });
  };
  const reader =
    find === undefined
      ? undefined
      : new AppointmentContextReader({
          state: { findAppointment: jest.fn(find) },
          registry: {
            getRequest: () => Promise.resolve({ status: 'OPEN' }),
          } as never,
          clock: () => NOW,
        });
  const agent = new MinimalCatalogAgentService(
    new EvalFakeApi({ kind: 'new' }),
    generate,
    new CostGuardService(100000),
    config,
    new InMemoryMinimalCatalogSessionStore(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    reader,
  );
  return { agent, seen };
}

const systemOf = (seen: Seen[]): string => {
  const value = seen.at(-1)?.system;
  if (typeof value !== 'string') throw new Error('no system prompt');
  return value;
};

/** The always-declared (here unavailable) getMyAppointment, removed. */
const withoutAppointmentTool = (system: string): string =>
  system
    .replace(toolAvailabilityRule(['getMyAppointment']), '')
    .replace(unavailableToolsLine(['getMyAppointment']), '');

describe('S15b minimal-catalog turns know the open appointment', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('S15: «Buenos dias, si, gracias, estoy al pendiente.» reaches the model with the appointment line and rule', async () => {
    const h = harness(() => Promise.resolve(APPOINTMENT));
    await h.agent.tryHandle({ senderId: SENDER, text: LIVE_TEXT });
    expect(h.seen).toHaveLength(1);
    const system = systemOf(h.seen);
    expect(system).toContain(LINE);
    expect(system).toContain(APPOINTMENT_CONTEXT_RULE);
    expect(JSON.stringify(h.seen[0].messages)).toContain(LIVE_TEXT);
  });

  it('without an appointment the prompt is byte-identical to an agent with no reader', async () => {
    const baseline = harness();
    await baseline.agent.tryHandle({ senderId: SENDER, text: LIVE_TEXT });
    const none = harness(() => Promise.resolve(null));
    await none.agent.tryHandle({ senderId: SENDER, text: LIVE_TEXT });
    // llm-cost-caching S2(2): the reader's getMyAppointment is declared on
    // every turn (stable prefix): its availability rule and «no disponible»
    // line are the only difference.
    expect(withoutAppointmentTool(systemOf(none.seen))).toBe(
      systemOf(baseline.seen),
    );
    expect(systemOf(none.seen)).not.toContain('tiene una cita');
  });

  it('a failing appointment read leaves the prompt unchanged and the turn runs', async () => {
    const baseline = harness();
    await baseline.agent.tryHandle({ senderId: SENDER, text: LIVE_TEXT });
    const failing = harness(() => Promise.reject(new Error('db down')));
    const decision = await failing.agent.tryHandle({
      senderId: SENDER,
      text: LIVE_TEXT,
    });
    expect(decision).toMatchObject({ kind: 'handled' });
    expect(withoutAppointmentTool(systemOf(failing.seen))).toBe(
      systemOf(baseline.seen),
    );
  });
});
