/**
 * What the fake Graph API records for every call the app makes, and the
 * WhatsApp-style rendering shared by the runner and the REPL.
 */

export interface SimButton {
  id: string;
  title: string;
}

export interface SimListRow {
  id: string;
  title: string;
  description?: string;
}

export type GraphEventKind =
  | 'message'
  | 'mark_read'
  | 'media_upload'
  | 'status_webhook'
  | 'rejected';

export interface GraphEvent {
  /** 1-based, strictly increasing in arrival order. */
  seq: number;
  /** The turn active when the call arrived (0 = before the first turn). */
  turn: number;
  turnLabel?: string;
  at: string;
  kind: GraphEventKind;
  /** Recipient wa_id as sent (`to`). */
  to?: string;
  /** True when `to` is the configured ops phone (staff digest / handoff). */
  ops?: boolean;
  /** Graph message type: text, interactive, image, document, location, template. */
  type?: string;
  /** Text body, interactive body or media caption. */
  text?: string;
  /** Interactive header/footer text, when present. */
  header?: string;
  footer?: string;
  buttons?: SimButton[];
  list?: { button: string; sectionTitle?: string; rows: SimListRow[] };
  media?: {
    id?: string;
    link?: string;
    filename?: string;
    mimeType?: string;
    bytes?: number;
  };
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  template?: { name: string; language?: string; parameters: string[] };
  /** wamid the fake answered with (messages) or media id (uploads). */
  providerId?: string;
  /** Status webhook posted back to the app. */
  status?: { status: string; forId: string; httpStatus?: number };
  /** Why a call was rejected (Meta-shaped 4xx). */
  error?: string;
  /** The JSON body exactly as received (messages only). */
  raw?: unknown;
}

/** Everything a customer can read in one outbound event, for `expect`. */
export function readableText(event: GraphEvent): string {
  const parts: string[] = [];
  if (event.header) parts.push(event.header);
  if (event.text) parts.push(event.text);
  if (event.footer) parts.push(event.footer);
  for (const b of event.buttons ?? []) parts.push(b.title);
  if (event.list) {
    parts.push(event.list.button);
    for (const r of event.list.rows) {
      parts.push(r.title);
      if (r.description) parts.push(r.description);
    }
  }
  if (event.location) {
    if (event.location.name) parts.push(event.location.name);
    if (event.location.address) parts.push(event.location.address);
  }
  if (event.template) {
    parts.push(event.template.name, ...event.template.parameters);
  }
  if (event.media?.filename) parts.push(event.media.filename);
  return parts.join('\n');
}

/** Customer-visible outbound messages (no ops, no uploads, no statuses). */
export function isCustomerMessage(event: GraphEvent, waId?: string): boolean {
  return (
    event.kind === 'message' &&
    event.ops !== true &&
    (waId === undefined || event.to === undefined || sameWaId(event.to, waId))
  );
}

/**
 * Meta test-number compatibility (META_SANDBOX_RECIPIENT_NORMALIZATION):
 * `521` + 10 digits and `52` + 10 digits are the same Mexican number.
 */
export function sameWaId(a: string, b: string): boolean {
  const canon = (v: string) => (/^521\d{10}$/.test(v) ? `52${v.slice(3)}` : v);
  return canon(a) === canon(b);
}

const indent = (text: string, pad = '   ') =>
  text
    .split('\n')
    .map((l) => `${pad}${l}`)
    .join('\n');

/** WhatsApp-style rendering; button and row ids are shown so they can be tapped. */
export function formatEvent(event: GraphEvent): string {
  const head = `[t${event.turn} #${event.seq}]`;
  switch (event.kind) {
    case 'media_upload':
      return `${head} ⇪ media upload ${event.media?.mimeType ?? '?'} (${event.media?.bytes ?? '?'} B) → ${event.providerId}`;
    case 'mark_read':
      return `${head} ✓✓ mark-as-read ${event.status?.forId ?? ''}`;
    case 'status_webhook':
      return `${head} ↩ status ${event.status?.status} for ${event.status?.forId} (app HTTP ${event.status?.httpStatus ?? '?'})`;
    case 'rejected':
      return `${head} ✗ Graph call rejected: ${event.error}`;
    case 'message':
      break;
  }
  const who = event.ops ? `🛎  OPS ${event.to}` : `🤖 → ${event.to}`;
  const lines: string[] = [`${head} ${who} (${event.type})`];
  if (event.header) lines.push(indent(`*${event.header}*`));
  if (event.text) lines.push(indent(event.text));
  if (event.footer) lines.push(indent(`_${event.footer}_`));
  for (const b of event.buttons ?? []) {
    lines.push(`   [ ${b.title} ]  ⟨id: ${b.id}⟩`);
  }
  if (event.list) {
    lines.push(
      `   ☰ ${event.list.button}${event.list.sectionTitle ? ` — ${event.list.sectionTitle}` : ''}`,
    );
    for (const r of event.list.rows) {
      lines.push(
        `     • ${r.title}${r.description ? ` — ${r.description}` : ''}  ⟨id: ${r.id}⟩`,
      );
    }
  }
  if (event.media) {
    const src = event.media.link ?? `media:${event.media.id ?? '?'}`;
    lines.push(
      `   📎 ${event.type} ${event.media.filename ? `"${event.media.filename}" ` : ''}${src}`,
    );
  }
  if (event.location) {
    const l = event.location;
    lines.push(
      `   📍 ${l.name ?? ''}${l.address ? ` (${l.address})` : ''} @ ${l.latitude},${l.longitude}`,
    );
  }
  if (event.template) {
    lines.push(
      `   📄 template ${event.template.name} [${event.template.language ?? ''}] ${JSON.stringify(event.template.parameters)}`,
    );
  }
  return lines.join('\n');
}
