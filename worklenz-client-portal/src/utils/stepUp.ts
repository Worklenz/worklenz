/** Fired when a shared-link session attempts an action that requires email-code sign-in. */
export const STEP_UP_REQUIRED_EVENT = 'client-step-up-required';

interface ErrorBodyShape {
  body?: { code?: unknown } | null;
}

export const readErrorBodyCode = (data: unknown): string | null => {
  const code = ((data ?? {}) as ErrorBodyShape).body?.code;
  return typeof code === 'string' ? code : null;
};

export const isStepUpRequiredBody = (data: unknown): boolean =>
  readErrorBodyCode(data) === 'STEP_UP_REQUIRED';

export const isStepUpRequiredResponse = (status: number | string | undefined, data: unknown): boolean =>
  status === 403 && isStepUpRequiredBody(data);

export const isBillingForbiddenResponse = (status: number | string | undefined, data: unknown): boolean =>
  status === 403 && readErrorBodyCode(data) === 'BILLING_FORBIDDEN';

export const signalStepUpRequired = (): void => {
  window.dispatchEvent(new CustomEvent(STEP_UP_REQUIRED_EVENT));
};
