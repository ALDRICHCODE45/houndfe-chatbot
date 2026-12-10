/**
 * natural-language T19e hardening (re-verify of T19d): the provider id
 * (wamid) of the last message Meta accepted for each recipient, kept in
 * process. `MetaWhatsappSender` writes it right after Meta accepts and
 * BEFORE the transcript write (every send type; never the ops phone), so a
 * failed transcript write cannot hide a newer message from the sale-cancel
 * «is the question still the last outbound?» check. Lost on restart (the
 * check then falls back to the transcript).
 */
export const LAST_OUTBOUND_REGISTRY = Symbol('LAST_OUTBOUND_REGISTRY');

export interface LastOutboundRegistry {
  /** The raw wa_id (before any sandbox rewrite) and the accepted id. */
  record(recipient: string, providerMessageId: string): void;
  /** The newest accepted id for the recipient, or `null` when unknown. */
  get(recipient: string): string | null;
}
