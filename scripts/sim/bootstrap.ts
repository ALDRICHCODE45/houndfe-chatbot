/**
 * Boots the REAL chatbot (AppModule: signature guard, dispatcher, agent, real
 * LLM, tools, Postgres, workers) for the simulator, with only the Meta media
 * downloads replaced by local fixtures (fake-media.ts) and the Graph API
 * replaced by the in-process FakeGraph (via META_GRAPH_API_BASE_URL).
 *
 * Env: the sim env file (scripts/sim/README.md) plus the shell. The repo's
 * dotenv file is never read: `AppConfigModule.forRoot()` runs when app.module
 * is first evaluated (decorator) and would load the cwd's dotenv file into
 * process.env, so AppModule is required lazily, after the sim env is loaded,
 * with the cwd switched to scripts/sim (no dotenv file there); the module is
 * then swapped for its `ignoreEnvFile` variant.
 */
import 'reflect-metadata';
import { isStubBackend, stubDatabaseUrl } from './lib/stub-guard';
import type { INestApplication } from '@nestjs/common';
import { ConsoleLogger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AppModule as AppModuleClass } from '../../src/app.module';
import { AppConfigModule } from '../../src/config/config.module';
import { MIRROR_META_DOWNLOADER } from '../../src/conversation-mirror/domain/mirror-media';
import { ProductImageRecognitionService } from '../../src/product-image/application/product-image-recognition.service';
import {
  PRODUCT_IMAGE_DESCRIBER,
  type ProductImageDescriberPort,
} from '../../src/product-image/domain/product-image';
import { META_MEDIA } from '../../src/receipt-media/domain/meta-media.port';
import { FakeGraph } from './fake-graph';
import { LocalFixtureMedia } from './fake-media';
import { loadSimEnv, simSettings, type SimSettings } from './lib/env';
import { WebhookClient } from './webhook-client';

export interface SimHandle {
  app: INestApplication;
  graph: FakeGraph;
  client: WebhookClient;
  media: LocalFixtureMedia;
  settings: SimSettings;
  appUrl: string;
  close(): Promise<void>;
}

export interface StartSimOptions {
  envFile?: string;
  /** Print Graph events as they arrive. */
  print?: boolean | ((line: string) => void);
  /** Nest logger levels (default: warn + error). */
  logLevels?: Array<'log' | 'error' | 'warn' | 'debug' | 'verbose' | 'fatal'>;
}

/** Vars the app refuses to boot without; checked before Nest starts. */
const REQUIRED = [
  'META_VERIFY_TOKEN',
  'META_APP_SECRET',
  'META_ACCESS_TOKEN',
  'META_PHONE_NUMBER_ID',
  'CHATBOT_API_BASE_URL',
  'SERVICE_KEY',
  'CHATBOT_API_BRANCH_ID',
  'CHATBOT_API_CASHIER_USER_ID',
  'OPENAI_API_KEY',
  'LLM_MODEL',
  'OPS_CHANNEL_PHONE',
  'DATABASE_URL',
] as const;

export function missingEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return REQUIRED.filter((key) => (env[key] ?? '') === '');
}

/**
 * Requires app.module with the cwd moved to scripts/sim, so the decorator's
 * `AppConfigModule.forRoot()` finds no dotenv file to load.
 */
export function loadAppModule(): typeof AppModuleClass {
  const cwd = process.cwd();
  process.chdir(__dirname);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('../../src/app.module') as {
      AppModule: typeof AppModuleClass;
    };
    return mod.AppModule;
  } finally {
    process.chdir(cwd);
  }
}

/** The `AppConfigModule.forRoot()` object AppModule imports (identity match). */
function appConfigImport(AppModule: typeof AppModuleClass): unknown {
  const imports = (Reflect.getMetadata('imports', AppModule) ??
    []) as unknown[];
  const found = imports.find(
    (m) =>
      m !== null &&
      typeof m === 'object' &&
      (m as { module?: unknown }).module === AppConfigModule,
  );
  if (found === undefined) {
    throw new Error(
      'sim: AppConfigModule.forRoot() not found in AppModule imports',
    );
  }
  return found;
}

export async function startSim(
  options: StartSimOptions = {},
): Promise<SimHandle> {
  const loaded = loadSimEnv(options.envFile);
  if (!loaded.loaded) {
    throw new Error(
      `sim: ${loaded.file} not found. Copy scripts/sim/sim-env.example to .env.sim and fill it (scripts/sim/README.md).`,
    );
  }
  const settings = simSettings();
  const phoneNumberId = process.env.META_PHONE_NUMBER_ID ?? '';
  const appSecret = process.env.META_APP_SECRET ?? '';

  const graph = new FakeGraph({
    port: settings.graphPort,
    phoneNumberId,
    opsPhone: process.env.OPS_CHANNEL_PHONE,
    print: options.print ?? false,
    ...(settings.statusWebhooks
      ? {
          statusWebhooks: {
            webhookUrl: `http://127.0.0.1:${settings.appPort}/webhook`,
            appSecret,
          },
        }
      : {}),
  });
  const { url: graphUrl } = await graph.start();
  // The sender builds `${base}/${phoneNumberId}/messages`.
  process.env.META_GRAPH_API_BASE_URL = `${graphUrl}/v23.0`;
  process.env.PORT = String(settings.appPort);

  const missing = missingEnv();
  if (missing.length > 0) {
    await graph.stop();
    throw new Error(
      `sim: missing env ${missing.join(', ')} (see .env.sim.example)`,
    );
  }
  if (process.env.OPS_CHANNEL_PHONE === settings.customerWaId) {
    await graph.stop();
    throw new Error(
      'sim: OPS_CHANNEL_PHONE must differ from SIM_CUSTOMER_WA_ID',
    );
  }
  // T19e: never let the smoke-only stub backend write into the shared sim
  // database (its fake feed cursor stalls the real feed).
  try {
    process.env.DATABASE_URL = stubDatabaseUrl({
      isStub: await isStubBackend(process.env.CHATBOT_API_BASE_URL ?? ''),
      databaseUrl: process.env.DATABASE_URL ?? '',
      stubDatabaseUrl: process.env.SIM_STUB_DATABASE_URL ?? '',
    });
  } catch (error) {
    await graph.stop();
    throw error;
  }

  const media = new LocalFixtureMedia();
  let app: INestApplication | undefined;
  try {
    const AppModule = loadAppModule();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideModule(appConfigImport(AppModule) as never)
      .useModule(AppConfigModule.forRoot({ ignoreEnvFile: true }))
      .overrideProvider(META_MEDIA)
      .useValue(media)
      .overrideProvider(MIRROR_META_DOWNLOADER)
      .useValue(media)
      .overrideProvider(ProductImageRecognitionService)
      .useFactory({
        factory: (describer: ProductImageDescriberPort) =>
          new ProductImageRecognitionService(media, describer),
        inject: [PRODUCT_IMAGE_DESCRIBER],
      })
      .compile();

    app = moduleRef.createNestApplication({
      rawBody: true,
      logger: options.logLevels ?? ['error', 'warn'],
    });
    // SIM_LOG=1: the app's log lines too (agent traces: tool calls,
    // routes), to see why a turn answered as it did. The testing module's
    // own logger drops log and warn lines, so a console logger replaces it.
    if (process.env.SIM_LOG === '1')
      app.useLogger(
        new ConsoleLogger('sim', { logLevels: ['log', 'warn', 'error'] }),
      );
    // Same pipeline as src/main.ts.
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.enableShutdownHooks();
    await app.listen(settings.appPort, '127.0.0.1');
  } catch (error) {
    await app?.close().catch(() => undefined);
    await graph.stop();
    throw error;
  }

  const appUrl = `http://127.0.0.1:${settings.appPort}`;
  const client = new WebhookClient({
    webhookUrl: `${appUrl}/webhook`,
    appSecret,
    phoneNumberId,
    waId: settings.customerWaId,
    profileName: settings.customerName,
    outbound: graph,
    quietMs: settings.quietMs,
    postTimeoutMs: settings.maxTurnMs,
  });

  const nestApp = app;
  return {
    app: nestApp,
    graph,
    client,
    media,
    settings,
    appUrl,
    close: async () => {
      await nestApp.close().catch((error: unknown) => {
        console.error('sim: app close failed', error);
      });
      await graph.stop();
    },
  };
}
