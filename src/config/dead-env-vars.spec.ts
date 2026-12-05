import { Logger } from '@nestjs/common';
import {
  DEAD_ENV_VARS,
  DeadEnvVarsWarning,
  deadEnvVarsWarning,
  findDeadEnvVars,
} from './dead-env-vars';

// odd/tasks/env-cleanup.md S4/S6: one boot warning naming every known dead
// env var present; names only, never values; nothing when none is present.
const CANARY = 'CANARY_dead_env_4e1a';

describe('dead env vars', () => {
  it('lists the removed S1/S2 flags and the retired names and families', () => {
    expect(DEAD_ENV_VARS.names).toEqual(
      expect.arrayContaining([
        'CONVERSATION_MIRROR_DELIVERY_ENABLED',
        'RECEIPT_DESTINATION_FIELDS_ENABLED',
        'BACKORDER_TEMPLATES_ENABLED',
        'PAY_IN_STORE_TEMPLATES_ENABLED',
        'PAY_IN_STORE_ENABLED',
        'SHIPPING_QUOTES_ENABLED',
        'MINIMAL_CATALOG_SHIPPING_ENABLED',
        'SKYDROPX_CLIENT_SECRET',
        'MINIMAL_CATALOG_AGENT_ENABLED',
        'MINIMAL_CATALOG_ORDER_ENABLED',
        'HUMAN_HANDOFF_ENABLED',
        'HUMAN_DECISIONS_RESTOCK_ENABLED',
        'RECEIPT_MEDIA_ENABLED',
        'RECEIPT_MEDIA_PUBLIC_BASE_URL',
        'LLM_MONTHLY_TOKEN_CEILING',
        'META_WABA_ID',
        'META_API_VERSION',
      ]),
    );
    expect(DEAD_ENV_VARS.prefixes).toEqual([
      'RECEIPT_STORAGE_',
      'RECEIPT_CAPABILITY_',
    ]);
    // A live variable is never on the list.
    for (const live of [
      'META_SANDBOX_RECIPIENT_NORMALIZATION',
      'RECEIPT_MEDIA_MAX_BYTES',
      'RECEIPT_MEDIA_METRICS_TOKEN',
      'BACKORDER_TEMPLATE_RESERVED',
      'LLM_MONTHLY_BUDGET_USD',
    ])
      expect(findDeadEnvVars({ [live]: 'x' })).toEqual([]);
  });

  it('finds exactly the dead names present, families included, sorted', () => {
    expect(
      findDeadEnvVars({
        PATH: '/usr/bin',
        META_APP_SECRET: CANARY,
        PAY_IN_STORE_ENABLED: 'false',
        META_WABA_ID: CANARY,
        RECEIPT_STORAGE_BUCKET: CANARY,
        RECEIPT_CAPABILITY_KEYS: CANARY,
        CONVERSATION_MIRROR_DELIVERY_ENABLED: '',
        HUMAN_HANDOFF_ENABLED: undefined,
      }),
    ).toEqual([
      'CONVERSATION_MIRROR_DELIVERY_ENABLED',
      'META_WABA_ID',
      'PAY_IN_STORE_ENABLED',
      'RECEIPT_CAPABILITY_KEYS',
      'RECEIPT_STORAGE_BUCKET',
    ]);
  });

  it('words the warning with the names only', () => {
    expect(deadEnvVarsWarning(['A', 'B', 'C'])).toBe(
      'Estas variables de entorno ya no se usan y se pueden borrar: A, B, C',
    );
    expect(deadEnvVarsWarning([])).toBeNull();
  });

  describe('DeadEnvVarsWarning (boot)', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it('warns once with the present dead names and never their values', () => {
      new DeadEnvVarsWarning({
        META_APP_SECRET: CANARY,
        BACKORDER_TEMPLATES_ENABLED: 'false',
        RECEIPT_STORAGE_SECRET_ACCESS_KEY: CANARY,
        LLM_MONTHLY_TOKEN_CEILING: CANARY,
      }).onModuleInit();
      expect(warn.mock.calls).toEqual([
        [
          'Estas variables de entorno ya no se usan y se pueden borrar: BACKORDER_TEMPLATES_ENABLED, LLM_MONTHLY_TOKEN_CEILING, RECEIPT_STORAGE_SECRET_ACCESS_KEY',
        ],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain(CANARY);
    });

    it('stays silent when no dead var is present', () => {
      new DeadEnvVarsWarning({
        META_APP_SECRET: CANARY,
        PATH: '/usr/bin',
      }).onModuleInit();
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
