import { Module } from '@nestjs/common';
import { PaymentResumeStepRegistry } from './application/payment-resume-step';

/**
 * Audit S23a: the shared late-bound holder of the payment resume step. No
 * imports, so the human-decisions and human-requests modules can import it
 * without a cycle; `LlmAgentModule` registers the agent into it at boot.
 */
@Module({
  providers: [PaymentResumeStepRegistry],
  exports: [PaymentResumeStepRegistry],
})
export class PaymentResumeStepModule {}
