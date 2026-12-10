/**
 * Interactive WhatsApp-style chat with the real bot (scripts/sim/README.md).
 *
 *   pnpm sim:chat
 *
 *   <texto>                 send a customer message
 *   /tap <id|título>        tap a button or list row of the latest message
 *   /template <payload> <texto>  tap a template quick reply
 *   /img <file> [caption]   send a photo from scripts/sim/fixtures
 *   /doc <file> [caption]   send a document from scripts/sim/fixtures
 *   /loc <lat> <lng>        share a location
 *   /wait <pattern> [s]     wait for an outbound message (default 30 s)
 *   /reset                  talk as a new customer (fresh wa_id)
 *   /whoami                 current customer wa_id
 *   /transcript             print the whole session again
 *   /help, /quit
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { startSim } from './bootstrap';
import { isCustomerMessage, readableText } from './lib/events';
import { OUT_DIR } from './lib/scenario-files';
import { findTapTarget, freshWaId, matches, toPattern } from './scenario';
import { fixtureMediaRef, type TurnResult } from './webhook-client';

const HELP = `comandos: /tap <id|título>  /template <payload> <texto>  /img <file> [caption]  /doc <file> [caption]
          /loc <lat> <lng>  /wait <pattern> [s]  /reset  /whoami  /transcript  /help  /quit`;

async function main(): Promise<void> {
  const transcript: string[] = [];
  const out = (line: string) => {
    transcript.push(line);
    console.log(line);
  };
  const sim = await startSim({ print: out });
  const { client, graph } = sim;
  let waId = sim.settings.customerWaId;
  console.log(
    `sim: app ${sim.appUrl} · fake Graph ${process.env.META_GRAPH_API_BASE_URL}`,
  );
  console.log(`sim: customer ${waId} · ops ${process.env.OPS_CHANNEL_PHONE}`);
  console.log(HELP);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    rl.close();
    mkdirSync(OUT_DIR, { recursive: true });
    const file = join(
      OUT_DIR,
      `chat-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`,
    );
    writeFileSync(file, `${transcript.join('\n')}\n`);
    console.log(`transcript saved to ${file}`);
    await sim.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());

  const report = (result: TurnResult) => {
    if (result.httpStatus !== 200) {
      out(
        `!! webhook HTTP ${result.httpStatus}: ${result.responseBody.slice(0, 300)}`,
      );
    }
    if (!result.events.some((e) => isCustomerMessage(e, waId))) {
      out(`   (sin respuesta al cliente en ${result.durationMs} ms)`);
    }
  };

  // Async iteration buffers lines, so piped input works too.
  let inputClosed = false;
  rl.on('close', () => {
    inputClosed = true;
  });
  const prompt = () => {
    if (!closing && !inputClosed) rl.prompt();
  };
  rl.setPrompt('👤 ');
  prompt();
  for await (const raw of rl) {
    const line = raw.trim();
    if (line === '') {
      prompt();
      continue;
    }
    try {
      if (!line.startsWith('/')) {
        transcript.push(`👤 ${line}`);
        report(await client.text(line));
        continue;
      }
      const [cmd, ...rest] = line.split(/\s+/);
      const arg = line.slice(cmd.length).trim();
      switch (cmd) {
        case '/quit':
        case '/exit':
          await shutdown();
          return;
        case '/help':
          console.log(HELP);
          break;
        case '/whoami':
          console.log(`customer ${waId}`);
          break;
        case '/reset':
          waId = freshWaId();
          client.setCustomer(waId);
          out(`-- nuevo cliente ${waId}`);
          break;
        case '/transcript':
          console.log(transcript.join('\n'));
          break;
        case '/tap': {
          const target = findTapTarget(graph.events, arg, waId);
          if (!target) {
            console.log(
              `no hay botón ni fila "${arg}" en los mensajes del bot`,
            );
            break;
          }
          transcript.push(`👤 [tap ${target.title}] ⟨${target.id}⟩`);
          report(
            target.kind === 'button'
              ? await client.buttonReply(
                  target.id,
                  target.title,
                  target.event.providerId,
                )
              : await client.listReply(
                  target.id,
                  target.title,
                  target.description,
                  target.event.providerId,
                ),
          );
          break;
        }
        case '/template': {
          const [payload, ...words] = rest;
          if (!payload || words.length === 0) {
            console.log('uso: /template <payload> <texto>');
            break;
          }
          transcript.push(`👤 [template ${words.join(' ')}]`);
          report(await client.templateButton(payload, words.join(' ')));
          break;
        }
        case '/img':
        case '/doc': {
          const [file, ...caption] = rest;
          if (!file) {
            console.log(
              `uso: ${cmd} <archivo en scripts/sim/fixtures> [caption]`,
            );
            break;
          }
          const text = caption.length > 0 ? caption.join(' ') : undefined;
          transcript.push(
            `👤 ${cmd === '/img' ? '📷' : '📄'} ${file}${text ? ` "${text}"` : ''}`,
          );
          report(
            cmd === '/img'
              ? await client.image(fixtureMediaRef(file), text)
              : await client.document(fixtureMediaRef(file), file, text),
          );
          break;
        }
        case '/loc': {
          const [lat, lng] = rest.map(Number);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            console.log('uso: /loc <lat> <lng>');
            break;
          }
          transcript.push(`👤 📍 ${lat},${lng}`);
          report(await client.location(lat, lng));
          break;
        }
        case '/wait': {
          const seconds = Number(rest[rest.length - 1]);
          const hasSeconds = rest.length > 1 && Number.isFinite(seconds);
          const raw = hasSeconds ? rest.slice(0, -1).join(' ') : arg;
          const pattern = toPattern(raw, 'wait');
          console.log(`esperando ${String(pattern)}…`);
          const turn = graph.currentTurn();
          const hit = await graph.waitFor(
            (e) =>
              e.turn >= turn &&
              isCustomerMessage(e, waId) &&
              matches(pattern, readableText(e)),
            { sinceSeq: 0, timeoutMs: (hasSeconds ? seconds : 30) * 1000 },
          );
          console.log(hit ? `✓ llegó #${hit.seq}` : '✗ no llegó a tiempo');
          break;
        }
        default:
          console.log(`comando desconocido ${cmd}. ${HELP}`);
      }
    } catch (error) {
      out(`!! ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      prompt();
    }
  }
  await shutdown();
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
