/** T15 simulator: local-file stand-in for Meta media downloads. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MetaMediaError } from '../../src/receipt-media/domain/meta-media.port';
import { FIXTURES_DIR, LocalFixtureMedia } from './fake-media';

const signal = () => new AbortController().signal;

describe('sim LocalFixtureMedia', () => {
  const media = new LocalFixtureMedia();

  it('T19b: a «~nonce» suffix (a unique media id per run) resolves to the same fixture', async () => {
    expect(media.fixturePath('sim-media.comprobante.pdf~1765340000')).toBe(
      join(FIXTURES_DIR, 'comprobante.pdf'),
    );
    const file = await media.resolveAndDownload({
      providerMediaId: 'sim-media.comprobante.pdf~abc123',
      declaredMimeType: 'application/pdf',
      signal: signal(),
    });
    expect(file.mimeType).toBe('application/pdf');
    await file.cleanup();
  });

  it('resolves sim-media.<file> to a temp copy of the fixture; cleanup keeps the fixture', async () => {
    const file = await media.resolveAndDownload({
      providerMediaId: 'sim-media.comprobante.png',
      declaredMimeType: 'image/png',
      signal: signal(),
    });
    const fixture = join(FIXTURES_DIR, 'comprobante.png');
    expect(file.filePath).not.toBe(fixture);
    expect(readFileSync(file.filePath)).toEqual(readFileSync(fixture));
    expect(file).toMatchObject({
      mimeType: 'image/png',
      byteCount: readFileSync(fixture).length,
    });
    expect(file.sha256).toHaveLength(32);
    await file.cleanup();
    await file.cleanup();
    expect(existsSync(file.filePath)).toBe(false);
    expect(existsSync(fixture)).toBe(true);
  });

  it('rejects unknown ids, path traversal and a declared mime that does not match', async () => {
    for (const providerMediaId of [
      'real-meta-id',
      'sim-media.../package.json',
      'sim-media.nope.png',
    ]) {
      await expect(
        media.resolveAndDownload({
          providerMediaId,
          declaredMimeType: 'image/png',
          signal: signal(),
        }),
      ).rejects.toBeInstanceOf(MetaMediaError);
    }
    await expect(
      media.resolveAndDownload({
        providerMediaId: 'sim-media.comprobante.pdf',
        declaredMimeType: 'image/png',
        signal: signal(),
      }),
    ).rejects.toMatchObject({ code: 'MIME_MISMATCH' });
  });

  it('serves the mirror downloader contract', async () => {
    const ok = await media.download({
      providerMediaId: 'sim-media.producto.png',
      signal: signal(),
    });
    expect(ok.kind).toBe('ok');
    if (ok.kind === 'ok') {
      expect(ok.value.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
      await ok.value.cleanup();
    }
    expect(
      await media.download({ providerMediaId: 'x', signal: signal() }),
    ).toEqual({
      kind: 'unsupported',
      reason: 'media_unavailable',
    });
  });
});
