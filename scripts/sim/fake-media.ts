/**
 * Local-file stand-in for Meta media downloads (scripts/sim/README.md).
 * The real MetaMediaClient pins public DNS and refuses local hosts (SSRF
 * guard), so the simulator overrides META_MEDIA, ProductImageRecognitionService
 * and MIRROR_META_DOWNLOADER with this fake: an inbound media id
 * `sim-media.<file>` resolves to `scripts/sim/fixtures/<file>`.
 *
 * Every download is a fresh temp copy (the consumers own and clean up the
 * file); the fixture itself is never touched.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type {
  DownloadedMirrorFile,
  MirrorMetaDownloader,
  MirrorSourceResult,
} from '../../src/conversation-mirror/domain/mirror-media';
import {
  MetaMediaError,
  type MetaMediaPort,
  type MetaMediaRequest,
  type ValidatedMediaFile,
} from '../../src/receipt-media/domain/meta-media.port';
import { SIM_MEDIA_PREFIX, fixtureFileOf, mimeTypeOf } from './webhook-client';

export const FIXTURES_DIR = resolve(__dirname, 'fixtures');

interface TempCopy {
  filePath: string;
  mimeType: string;
  byteCount: number;
  sha256: Buffer;
  cleanup: () => Promise<void>;
}

export class LocalFixtureMedia implements MetaMediaPort, MirrorMetaDownloader {
  /** Media ids resolved so far (for the transcript / tests). */
  readonly downloads: string[] = [];

  constructor(private readonly fixturesDir: string = FIXTURES_DIR) {}

  /** `sim-media.<file>` → absolute fixture path, or null. */
  fixturePath(providerMediaId: string): string | null {
    if (!providerMediaId.startsWith(SIM_MEDIA_PREFIX)) return null;
    // T19b: a `~<nonce>` suffix only makes the media id unique.
    const name = fixtureFileOf(providerMediaId.slice(SIM_MEDIA_PREFIX.length));
    // No directories: only files directly under fixtures/.
    if (name === '' || basename(name) !== name) return null;
    return join(this.fixturesDir, name);
  }

  private async copy(providerMediaId: string): Promise<TempCopy | null> {
    const source = this.fixturePath(providerMediaId);
    if (source === null) return null;
    let bytes: Buffer;
    try {
      bytes = await fs.readFile(source);
    } catch {
      return null;
    }
    const dir = await fs.mkdtemp(join(tmpdir(), 'houndfe-sim-media-'));
    const filePath = join(dir, basename(source));
    await fs.writeFile(filePath, bytes, { mode: 0o600 });
    this.downloads.push(providerMediaId);
    let cleaned = false;
    return {
      filePath,
      mimeType: mimeTypeOf(source),
      byteCount: bytes.length,
      sha256: createHash('sha256').update(bytes).digest(),
      cleanup: async () => {
        if (cleaned) return;
        cleaned = true;
        await fs.rm(dir, { recursive: true, force: true });
      },
    };
  }

  /** META_MEDIA (receipts) and the product-photo recognizer. */
  async resolveAndDownload(
    input: MetaMediaRequest,
  ): Promise<ValidatedMediaFile> {
    if (input.signal.aborted) {
      throw new MetaMediaError('META_TRANSPORT', 'ABORTED');
    }
    const file = await this.copy(input.providerMediaId);
    if (file === null) {
      throw new MetaMediaError('META_TRANSPORT', 'HTTP_PERMANENT');
    }
    if (file.mimeType !== input.declaredMimeType) {
      await file.cleanup();
      throw new MetaMediaError('MEDIA_VALIDATION', 'MIME_MISMATCH');
    }
    return {
      filePath: file.filePath,
      mimeType: file.mimeType,
      byteCount: file.byteCount,
      providerDeclaredBytes: file.byteCount,
      sha256: file.sha256,
      cleanup: file.cleanup,
    };
  }

  /** MIRROR_META_DOWNLOADER (conversation mirror IN media). */
  async download(input: {
    providerMediaId: string;
    signal: AbortSignal;
  }): Promise<MirrorSourceResult<DownloadedMirrorFile>> {
    if (input.signal.aborted) return { kind: 'retry', cause: 'aborted' };
    const file = await this.copy(input.providerMediaId);
    if (file === null)
      return { kind: 'unsupported', reason: 'media_unavailable' };
    return {
      kind: 'ok',
      value: {
        filePath: file.filePath,
        mimeType: file.mimeType,
        byteCount: file.byteCount,
        sha256Hex: file.sha256.toString('hex'),
        cleanup: file.cleanup,
      },
    };
  }
}
