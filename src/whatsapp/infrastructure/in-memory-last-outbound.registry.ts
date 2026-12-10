import type { LastOutboundRegistry } from '../domain/last-outbound.registry';

/** Recipients kept before the least recently written one is dropped. */
const DEFAULT_MAX_RECIPIENTS = 10_000;

/**
 * Bounded in-process `LastOutboundRegistry` (T19e hardening). A Map keeps
 * insertion order: a write moves the recipient to the end, and past the cap
 * the oldest-written recipient is dropped (its check then falls back to the
 * transcript). Holds wa_ids and wamids only, never message text.
 */
export class InMemoryLastOutboundRegistry implements LastOutboundRegistry {
  private readonly last = new Map<string, string>();

  constructor(private readonly maxRecipients = DEFAULT_MAX_RECIPIENTS) {}

  record(recipient: string, providerMessageId: string): void {
    if (recipient === '' || providerMessageId === '') return;
    this.last.delete(recipient);
    this.last.set(recipient, providerMessageId);
    while (this.last.size > this.maxRecipients) {
      const oldest = this.last.keys().next();
      if (oldest.done === true) break;
      this.last.delete(oldest.value);
    }
  }

  get(recipient: string): string | null {
    return this.last.get(recipient) ?? null;
  }
}
