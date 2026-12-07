/**
 * Audit S16 (odd/tasks/audit-fixes.md): a fixed bot message sent outside the
 * agent (the handoff farewell) is recorded as the bot's last message in the
 * agent session, so the next turn (e.g. the S6 fixed closing) judges the
 * customer's reply against it. Owned by the llm-agent side; implemented by
 * `MinimalCatalogAgentService`.
 *
 * Leaf file on purpose (no Nest module imports): the human-requests module
 * imports it while `LlmAgentModule` imports `HumanRequestsServicesModule`.
 */
export interface AssistantNoticeRecorder {
  /** Records `text` as a bot-only turn. Synchronous; may throw (callers
   *  must never let a failure block the message already sent). */
  recordAssistantNotice(senderId: string, text: string): void;
}

/** DI token of the late-bound holder: provided (empty) by
 *  `HumanRequestsServicesModule`, filled by `LlmAgentModule` at boot. */
export const ASSISTANT_NOTICE_RECORDER_REF = Symbol(
  'ASSISTANT_NOTICE_RECORDER_REF',
);

/** `current` is absent until the llm-agent graph binds it (a no-op). */
export interface AssistantNoticeRecorderRef {
  current?: AssistantNoticeRecorder;
}

/** DI token of the `LlmAgentModule` provider that binds the agent into the
 *  holder at boot (its value is the filled holder). */
export const ASSISTANT_NOTICE_RECORDER_BINDING = Symbol(
  'ASSISTANT_NOTICE_RECORDER_BINDING',
);
