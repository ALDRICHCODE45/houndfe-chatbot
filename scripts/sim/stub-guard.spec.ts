/**
 * natural-language T19e: the smoke-only stub backend must never poison the
 * shared sim database (its feed cursor «sim-cursor-0» made the real
 * backend answer 400 and stalled every feed notice). A sim app pointed at
 * the stub needs its own SIM_STUB_DATABASE_URL, different from the real
 * sim DATABASE_URL, or it refuses to start.
 */
import type { Server } from 'node:http';
import { isStubBackend, stubDatabaseUrl } from './lib/stub-guard';
import { startStubBackend } from './stub-backend';

describe('stubDatabaseUrl', () => {
  const REAL = 'postgres://u:p@localhost:55432/houndfe_chatbot';
  const STUB = 'postgres://u:p@localhost:55432/houndfe_chatbot_stub';

  it('a real backend keeps DATABASE_URL', () => {
    expect(
      stubDatabaseUrl({
        isStub: false,
        databaseUrl: REAL,
        stubDatabaseUrl: '',
      }),
    ).toBe(REAL);
  });

  it('the stub uses SIM_STUB_DATABASE_URL', () => {
    expect(
      stubDatabaseUrl({
        isStub: true,
        databaseUrl: REAL,
        stubDatabaseUrl: STUB,
      }),
    ).toBe(STUB);
  });

  it('the stub without its own database, or with the real one, refuses', () => {
    expect(() =>
      stubDatabaseUrl({ isStub: true, databaseUrl: REAL, stubDatabaseUrl: '' }),
    ).toThrow(/SIM_STUB_DATABASE_URL/);
    expect(() =>
      stubDatabaseUrl({
        isStub: true,
        databaseUrl: REAL,
        stubDatabaseUrl: `${REAL} `,
      }),
    ).toThrow(/must differ/);
  });
});

describe('isStubBackend', () => {
  let server: Server | undefined;
  afterEach(
    () =>
      new Promise<void>((done) => {
        if (server === undefined) return done();
        server.close(() => done());
        server = undefined;
      }),
  );

  it('the stub backend answers its marker; a dead URL is not a stub', async () => {
    const stub = await startStubBackend(0, () => undefined);
    server = stub.server;
    await expect(isStubBackend(stub.url)).resolves.toBe(true);
    await expect(isStubBackend('http://127.0.0.1:1')).resolves.toBe(false);
  });
});
