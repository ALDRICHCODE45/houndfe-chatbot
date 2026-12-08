/**
 * natural-language T3 (S3): the actions the model may ask for that live
 * outside the LLM agent module: talk to a person (the dispatcher's
 * talk-to-human path) and change / cancel the open appointment (the
 * scheduling policy). The composition root (WhatsappModule, which imports
 * both sides) registers them; this module only sees the port, so neither
 * imports the other.
 *
 * Every reply is the SAME usted copy the deterministic route answers (the
 * agent styles it); `null` means nothing was promised (the model answers,
 * never claiming the action).
 */

/** A policy answer: usted text plus the slot list or reply buttons. */
export interface ConversationActionReply {
  text: string;
  list?: {
    buttonText: string;
    rows: ReadonlyArray<{ id: string; title: string; description: string }>;
  };
  buttons?: { buttons: ReadonlyArray<{ id: string; title: string }> };
}

export interface TalkToHumanActionInput {
  /** Raw Meta wa_id. */
  senderId: string;
  /** The customer's own words. */
  text: string;
  inboundAt?: string | null;
  triggerWaMessageId?: string | null;
}

export interface AppointmentActionInput {
  /** Raw Meta wa_id. */
  senderId: string;
  text: string;
  inboundAt: string | null;
  messageId: string;
}

/** Each hook is present only when its dependency is wired. */
export interface ConversationActionsPort {
  talkToHuman?(
    input: TalkToHumanActionInput,
  ): Promise<ConversationActionReply | null>;
  changeAppointment?(
    input: AppointmentActionInput,
  ): Promise<ConversationActionReply | null>;
  cancelAppointment?(
    input: AppointmentActionInput,
  ): Promise<ConversationActionReply | null>;
}

/**
 * Late-bound holder of the actions (like ReceiptReviewStatusRegistry). Until
 * the composition root registers them (or in tests without them) there are
 * no actions, so their tools are not offered.
 */
export class ConversationActionsRegistry {
  private current: ConversationActionsPort | null = null;

  register(port: ConversationActionsPort): void {
    this.current = port;
  }

  port(): ConversationActionsPort | null {
    return this.current;
  }
}
