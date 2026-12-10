import { envBoolean } from '../../config/env-boolean';

/** The env flag of the backend sale-cancel contract v2 (T19a / T19b). */
export const SALE_CANCEL_V2_FLAG = 'CHATBOT_API_CANCEL_V2';

/**
 * T19a/T19b: `CHATBOT_API_CANCEL_V2` (the validated boolean, or the raw env
 * text read like Joi does); anything else is off. Off = today's cancel body,
 * no cancelMyOrder tool, no staff-cancel notice.
 */
export function saleCancelV2Enabled(config: {
  get<T = unknown>(key: string): T | undefined;
}): boolean {
  const raw = config.get<unknown>(SALE_CANCEL_V2_FLAG);
  if (typeof raw === 'boolean') return raw;
  return typeof raw === 'string' ? envBoolean(raw) : false;
}
