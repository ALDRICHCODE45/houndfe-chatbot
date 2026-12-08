import { createHash } from 'node:crypto';

/**
 * S29a (2): log-safe labels for the RESTOCK notice delivery lines. The sender
 * is the customer's WhatsApp id (their phone): only its last 4 digits are
 * kept. Request/decision ids are replaced by a stable, non-reversible tag
 * (first 8 hex of sha256) that still correlates lines. No customer text.
 */
export function maskRestockSender(senderId: unknown): string {
  if (typeof senderId !== 'string') return 'wa:…(none)';
  const digits = senderId.replace(/[^0-9]/g, '');
  return `wa:…${digits.slice(-4) || '(none)'}`;
}

export function fingerprintRestockId(prefix: string, id: unknown): string {
  if (typeof id !== 'string' || id.length === 0) return `${prefix}#(none)`;
  return `${prefix}#${createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
}
