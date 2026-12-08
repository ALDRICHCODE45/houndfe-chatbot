/* eslint-disable @typescript-eslint/no-unsafe-assignment */

import { readFileSync } from 'node:fs';
import type { FactoryProvider } from '@nestjs/common';
import { MinimalOrderService } from './application/minimal-order.service';
import { MinimalShippingService } from './application/minimal-shipping.service';
import { MinimalZoneResumeService } from './application/minimal-zone-resume.service';
import { DeliveryZoneResumeRegistry } from '../delivery-zones/domain/delivery-zone-resume';
import { join } from 'node:path';
import { HumanRequestCreateService } from '../human-requests/application/human-request-create.service';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { AppConfigModule } from '../config/config.module';
import { ConversationModule } from '../conversation/conversation.module';
import { ChatbotApiModule } from '../chatbot-api/chatbot-api.module';
import { SaleFlowModule } from '../sale-flow/sale-flow.module';
import { CHATBOT_API_CLIENT } from '../chatbot-api/domain/chatbot-api.client';
import { ChatbotApiHttpClient } from '../chatbot-api/infrastructure/chatbot-api-http.client';
import { CONVERSATION_STORE } from '../conversation/domain/conversation-store';
import { PostgresConversationStore } from '../conversation/infrastructure/postgres-conversation.store';
import { RealToolRegistry } from '../sale-flow/infrastructure/real-tool-registry';
import { LLM_AGENT_SYSTEM_PROMPT, SYSTEM_PROMPT } from './domain/system-prompt';
import { SALE_FLOW_INSTRUCTIONS } from '../sale-flow/domain/sale-flow-instructions';
import { DELIVERY_ZONE_INTAKE } from '../delivery-zones/application/delivery-zone-intake.service';
import { LlmAgentModule } from './llm-agent.module';
import { ConversationGates } from '../conversation-gates/application/conversation-gates';
import { PostgresConversationGateStore } from '../conversation-gates/infrastructure/postgres-conversation-gate.store';
import { BackorderOfferRegistry } from '../backorders/domain/backorder-offer';
import { MinimalBackorderManageService } from './application/minimal-backorder-manage.service';
import { MinimalBackorderOfferService } from './application/minimal-backorder-offer.service';
import { MinimalCatalogAgentService } from './application/minimal-catalog-agent.service';
import { LLM_AGENT, type LlmAgentPort } from './domain/llm-agent.port';
import { TOOL_REGISTRY, type ToolRegistry } from './domain/tool-registry.port';
import { GENERATE_TEXT } from './infrastructure/generate-text.provider';
import { MINIMAL_CATALOG_SESSION_STORE } from './domain/minimal-catalog-session.store';
import { InMemoryMinimalCatalogSessionStore } from './infrastructure/in-memory-minimal-catalog-session.store';
import { AgentRunner } from './application/agent-runner.service';
import { AppointmentContextReader } from './application/appointment-context.reader';
import { CustomerStateReader } from './application/customer-state.reader';
import { ConversationActionsRegistry } from './domain/conversation-actions';
import {
  ASSISTANT_NOTICE_RECORDER_REF,
  type AssistantNoticeRecorderRef,
} from './application/assistant-notice-recorder';
import { CostGuardService } from './application/cost-guard.service';
import { LLM_SPEND_STORE } from './domain/llm-spend';
import { PostgresLlmSpendStore } from './infrastructure/postgres-llm-spend.store';
import { MinimalRestockRequestService } from './application/minimal-restock-request.service';
import { VercelAiLlmAgent } from './infrastructure/vercel-ai-llm-agent';

/**
 * Integration test for LlmAgentModule.
 *
 * Boots the full graph in a TestingModule, sets env vars via
 * AppConfigModule.forRoot({ ignoreEnvFile: true }), and asserts every
 * symbol binding resolves.
 *
 * No live gateway calls: GENERATE_TEXT is the real ai.generateText
 * but the LlmAgentPort is reached only through AgentRunner, which we
 * do not invoke here. The test is about module wiring, not about
 * calling the SDK.
 */
describe('LlmAgentModule integration', () => {
  const VALID_ENV: Record<string, string> = {
    META_VERIFY_TOKEN: 't',
    META_APP_SECRET: 's',
    META_ACCESS_TOKEN: 'a',
    META_PHONE_NUMBER_ID: '123',
    CHATBOT_API_BASE_URL: 'https://api.houndfe.com',
    SERVICE_KEY: 'svc_x',
    CHATBOT_API_BRANCH_ID: 'b',
    CHATBOT_API_CASHIER_USER_ID: '00000000-4000-9000-0000-000000000001',
    OPENAI_API_KEY: 'ok',
    LLM_MODEL: 'anthropic/claude-sonnet-4.5',
    DATABASE_URL: 'postgres://u:p@localhost:5432/d',
    OPS_CHANNEL_PHONE: '5215500000000',
    // Removed shipping flags (U6): stale values must have no effect.
    SHIPPING_QUOTES_ENABLED: 'true',
    MINIMAL_CATALOG_SHIPPING_ENABLED: 'false',
    // Removed flag: RESTOCK is always on, so this stale value must have no
    // effect (the binding test below proves the gate is still built).
    HUMAN_DECISIONS_RESTOCK_ENABLED: 'false',
  };
  const MANAGED_KEYS = [...Object.keys(VALID_ENV), 'LLM_MAX_STEPS'];

  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of MANAGED_KEYS) {
      savedEnv[key] = process.env[key];
    }
    Object.assign(process.env, VALID_ENV);
    delete process.env.LLM_MAX_STEPS;
  });

  afterEach(() => {
    for (const key of MANAGED_KEYS) {
      const saved = savedEnv[key];
      if (saved === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved;
      }
    }
    savedEnv = {};
  });

  function stubChatbotApi() {
    return {
      searchCatalog: jest.fn(),
      getStock: jest.fn(),
      evaluateCart: jest.fn(),
      getCustomerByPhone: jest.fn(),
      upsertCustomer: jest.fn(),
      createSale: jest.fn(),
      updateDelivery: jest.fn(),
      getOrderHistory: jest.fn(),
    };
  }

  function stubStore() {
    return {
      get: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    };
  }

  it('[S9] always builds the minimal shipping service over the chatbot API (no flag)', () => {
    const providers = Reflect.getMetadata(
      'providers',
      LlmAgentModule,
    ) as FactoryProvider[];
    const factory = providers.find(
      (entry) => entry.provide === MinimalShippingService,
    )!;
    expect(factory.inject).toContain(CHATBOT_API_CLIENT);
    expect(factory.inject).not.toContain(ConfigService);
    expect(factory.inject).toContain(DELIVERY_ZONE_INTAKE);
    const create = factory.useFactory as (...args: unknown[]) => unknown;
    expect(
      create(
        {},
        {},
        {},
        { createShippingQuote: jest.fn() },
        { register: jest.fn() },
      ),
    ).toBeInstanceOf(MinimalShippingService);
  });

  it('[S4] registers the zone-approved checkout resume in the delivery-zone registry', () => {
    const providers = Reflect.getMetadata(
      'providers',
      LlmAgentModule,
    ) as FactoryProvider[];
    const factory = providers.find(
      (entry) => entry.provide === MinimalZoneResumeService,
    )!;
    expect(factory.inject).toContain(DeliveryZoneResumeRegistry);
    const registry = new DeliveryZoneResumeRegistry();
    expect(registry.current()).toBeNull();
    const create = factory.useFactory as (...args: unknown[]) => unknown;
    const service = create({}, {}, {}, {}, registry);
    expect(service).toBeInstanceOf(MinimalZoneResumeService);
    expect(registry.current()).toBe(service);
  });

  it('[S6,S9] MinimalOrderService requires the shipping service for re-quotes', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      MinimalOrderService,
    ) as unknown[];
    expect(params).toContain(MinimalShippingService);
    expect(
      (Reflect.getMetadata('optional:paramtypes', MinimalOrderService) as
        | number[]
        | undefined) ?? [],
    ).not.toContain(params.indexOf(MinimalShippingService));
  });

  it('resolves every symbol binding and exports AgentRunner', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppConfigModule.forRoot({ ignoreEnvFile: true }),
        HttpModule,
        ConversationModule,
        ChatbotApiModule,
        SaleFlowModule,
        LlmAgentModule,
      ],
    })
      .overrideProvider(CHATBOT_API_CLIENT)
      .useValue(stubChatbotApi())
      .overrideProvider(ChatbotApiHttpClient)
      .useValue(stubChatbotApi())
      .overrideProvider(CONVERSATION_STORE)
      .useValue(stubStore())
      .overrideProvider(PostgresConversationStore)
      .useValue(stubStore())
      .compile();

    // Generics / symbol bindings resolve to the expected concrete classes.
    const llm = moduleRef.get<LlmAgentPort>(LLM_AGENT);
    expect(llm).toBeInstanceOf(VercelAiLlmAgent);

    // TOOL_REGISTRY resolves to RealToolRegistry with the 11 sale-flow tools.
    const tools = moduleRef.get<ToolRegistry>(TOOL_REGISTRY);
    expect(tools).toBeInstanceOf(RealToolRegistry);
    const toolKeys = Object.keys(tools.getTools()).sort();
    expect(toolKeys).toEqual(
      [
        'searchCatalog',
        'checkStock',
        'evaluateCart',
        'getCustomerByPhone',
        'upsertCustomer',
        'createSale',
        'updateDelivery',
        'getOrderHistory',
        'getPaymentDetails',
        'cancelSale',
        'requestHumanAssistance',
      ].sort(),
    );
    // The placeholder tool is no longer the production binding.
    expect(tools.getTools()).not.toHaveProperty('getCurrentTime');

    // LLM_AGENT_SYSTEM_PROMPT is composed at boot (base + slice, NO bank
    // block appended because the seam is gone) and contains the refusal
    // phrase + the sale-flow slice instruction markers + the new
    // step-12 getPaymentDetails gating substring.
    const composed = moduleRef.get<string>(LLM_AGENT_SYSTEM_PROMPT);
    expect(composed).toContain('esa función aún no está disponible');
    expect(composed).toContain('searchCatalog');
    expect(composed).toContain('originalPriceCents');
    expect(composed).toContain(
      'Llama a `getPaymentDetails` después de que `createSale` confirme',
    );
    // The boot-composed prompt is byte-identical to base + '\n\n' + slice
    // and never mentions a chatbot-side shipping quote tool.
    expect(composed).toBe(SYSTEM_PROMPT + '\n\n' + SALE_FLOW_INSTRUCTIONS);
    expect(composed).not.toContain('getShippingQuote');

    const generateTextFn = moduleRef.get(GENERATE_TEXT);
    expect(typeof generateTextFn).toBe('function');

    const runner = moduleRef.get(AgentRunner);
    expect(runner).toBeInstanceOf(AgentRunner);

    const costGuard = moduleRef.get(CostGuardService);
    expect(costGuard).toBeInstanceOf(CostGuardService);
    // Cost protection S2: the guard books into the persistent ledger.
    expect(moduleRef.get(LLM_SPEND_STORE)).toBeInstanceOf(
      PostgresLlmSpendStore,
    );
    expect(costGuard.settings.monthlyBudgetUsd).toBe(200);

    // The read-only catalog route's per-sender history resolves to the
    // in-memory adapter (no hidden fallback constructed inside the service).
    const sessionStore = moduleRef.get(MINIMAL_CATALOG_SESSION_STORE);
    expect(sessionStore).toBeInstanceOf(InMemoryMinimalCatalogSessionStore);

    // S6: the askTeam create path is injected into the minimal route.
    const minimal = moduleRef.get(MinimalCatalogAgentService);
    expect((minimal as unknown as { team?: unknown }).team).toBeInstanceOf(
      HumanRequestCreateService,
    );
    // S15b: the open-appointment context reader is injected too.
    expect(
      (minimal as unknown as { appointments?: unknown }).appointments,
    ).toBeInstanceOf(AppointmentContextReader);
    // natural-language T2: the customer state reader (snapshot + getMyOrders).
    expect(
      (minimal as unknown as { customerState?: unknown }).customerState,
    ).toBeInstanceOf(CustomerStateReader);
    // natural-language T3: the late-bound actions holder (talk to human,
    // appointment change / cancel), the same instance the module exports.
    expect((minimal as unknown as { actions?: unknown }).actions).toBe(
      moduleRef.get(ConversationActionsRegistry),
    );
    // Audit S16: the human-requests holder records the handoff farewell in
    // this agent's session (late-bound at boot).
    expect(
      moduleRef.get<AssistantNoticeRecorderRef>(ASSISTANT_NOTICE_RECORDER_REF)
        .current,
    ).toBe(minimal);

    // The config is also wired correctly (used by VercelAiLlmAgent ctor).
    const config = moduleRef.get(ConfigService);
    expect(config.get<string>('llm.model')).toBe('anthropic/claude-sonnet-4.5');
    expect(config.get<number>('llm.maxSteps')).toBe(4);

    await moduleRef.close();
  });

  it('always builds the bounded RESTOCK gate, even with the removed flag set to false', async () => {
    const boot = async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          AppConfigModule.forRoot({ ignoreEnvFile: true }),
          HttpModule,
          ConversationModule,
          ChatbotApiModule,
          SaleFlowModule,
          LlmAgentModule,
        ],
      })
        .overrideProvider(CHATBOT_API_CLIENT)
        .useValue(stubChatbotApi())
        .overrideProvider(ChatbotApiHttpClient)
        .useValue(stubChatbotApi())
        .overrideProvider(CONVERSATION_STORE)
        .useValue(stubStore())
        .overrideProvider(PostgresConversationStore)
        .useValue(stubStore())
        .compile();
      const service = moduleRef.get(MinimalRestockRequestService);
      const internals = service as unknown as {
        deps: { restock?: { reconcileExpired?: unknown } };
      };
      const reconcileExpired = internals.deps.restock?.reconcileExpired;
      // The callback is bound to the runtime; before bootstrap it is inert.
      const bounded =
        typeof reconcileExpired === 'function'
          ? await (reconcileExpired as (senderId: string) => Promise<boolean>)(
              'sender',
            )
          : null;
      await moduleRef.close();
      return {
        hasCallback: typeof reconcileExpired === 'function',
        bounded,
      };
    };

    expect(process.env.HUMAN_DECISIONS_RESTOCK_ENABLED).toBe('false');
    await expect(boot()).resolves.toEqual({
      hasCallback: true,
      bounded: false,
    });
  });

  it('[S4] every gate owner shares the one durable ConversationGates', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppConfigModule.forRoot({ ignoreEnvFile: true }),
        HttpModule,
        ConversationModule,
        ChatbotApiModule,
        SaleFlowModule,
        LlmAgentModule,
      ],
    })
      .overrideProvider(CHATBOT_API_CLIENT)
      .useValue(stubChatbotApi())
      .overrideProvider(ChatbotApiHttpClient)
      .useValue(stubChatbotApi())
      .overrideProvider(CONVERSATION_STORE)
      .useValue(stubStore())
      .overrideProvider(PostgresConversationStore)
      .useValue(stubStore())
      .compile();
    const gates = moduleRef.get(ConversationGates);
    expect(gates['store']).toBeInstanceOf(PostgresConversationGateStore);
    expect(moduleRef.get(MinimalCatalogAgentService)['gates']).toBe(gates);
    expect([...gates['participants'].keys()].sort()).toEqual([
      'backorder_offer',
      'backorder_quantity',
      'checkout_address',
      'checkout_confirmation',
      'checkout_confirmed',
      'order_confirmation',
      'payment_offer',
      'pet_choice',
      'restock_pending',
    ]);
    // Restock backorder S1: the offer service owns the two backorder gates,
    // answers the customer turn and is what the RESTOCK coordinator resolves.
    const offers = moduleRef.get(MinimalBackorderOfferService);
    expect(moduleRef.get(MinimalCatalogAgentService)['backorder']).toBe(offers);
    expect(
      moduleRef.get(BackorderOfferRegistry, { strict: false }).current(),
    ).toBe(offers);
    // Restock backorder S8: cancel / status of a scheduled order, no gate kind.
    expect(moduleRef.get(MinimalCatalogAgentService)['backorderManage']).toBe(
      moduleRef.get(MinimalBackorderManageService),
    );
    await moduleRef.close();
  });

  it('allows tests to override TOOL_REGISTRY with a stub', async () => {
    const stubToolSet = {
      stub: { description: 'stub', inputSchema: {}, execute: jest.fn() },
    };
    const stubToolRegistry = { getTools: () => stubToolSet };

    const moduleRef = await Test.createTestingModule({
      imports: [
        AppConfigModule.forRoot({ ignoreEnvFile: true }),
        HttpModule,
        ConversationModule,
        ChatbotApiModule,
        SaleFlowModule,
        LlmAgentModule,
      ],
    })
      .overrideProvider(CHATBOT_API_CLIENT)
      .useValue(stubChatbotApi())
      .overrideProvider(ChatbotApiHttpClient)
      .useValue(stubChatbotApi())
      .overrideProvider(CONVERSATION_STORE)
      .useValue(stubStore())
      .overrideProvider(PostgresConversationStore)
      .useValue(stubStore())
      .overrideProvider(TOOL_REGISTRY)
      .useValue(stubToolRegistry)
      .compile();

    const tools = moduleRef.get<ToolRegistry>(TOOL_REGISTRY);
    expect(tools.getTools()).toBe(stubToolSet);

    await moduleRef.close();
  });

  it('confines the `ai` SDK to infrastructure/ (the module itself never imports it)', () => {
    // Spec (llm-agent): "no file outside src/llm-agent/infrastructure/ imports from `ai`".
    // The module is the composition root but must reach the runtime `generateText`
    // through the infrastructure provider seam, not via a direct `from 'ai'` import.
    const moduleSource = readFileSync(
      join(__dirname, 'llm-agent.module.ts'),
      'utf8',
    );
    expect(moduleSource).not.toMatch(/from\s+['"]ai['"]/);
  });
});
