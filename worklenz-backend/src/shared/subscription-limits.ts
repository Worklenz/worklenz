interface ISubscriptionDataForLimits {
  effective_user_limit?: number | string | null;
  quantity?: number | string | null;
  is_ltd?: boolean | null;
  ltd_users?: number | string | null;
  billing_provider?: string | null;
  plan_name?: string | null;
  is_custom?: boolean | null;
  is_credit?: boolean | null;
  subscription_status?: string | null;
  custom_per_user_seats?: number | string | null;
  /** Seats being bought in a DirectPay checkout that is still being charged (see seat-checkout-hold). */
  pending_checkout_seats?: number | string | null;
}

const parsePositiveInt = (value: unknown): number => {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? parseInt(value, 10)
        : NaN;

  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
};

/** Seats purchased on a per-user DirectPay (LKR) plan, or 0 when the team is not on one. */
export const getPerUserCustomSeats = (
  subscriptionData: ISubscriptionDataForLimits | null | undefined,
): number => parsePositiveInt(subscriptionData?.custom_per_user_seats);

/**
 * Whether member add/reactivate checks must enforce a seat limit. Flat custom plans stay
 * unenforced (unchanged behaviour); per-user custom plans are sold by seat, so they are enforced.
 */
export const shouldEnforceSeatLimit = (
  subscriptionData: ISubscriptionDataForLimits | null | undefined,
): boolean => {
  if (!subscriptionData) return false;
  // While a per-user checkout is being charged, members must fit the seats being bought.
  if (getPendingCheckoutSeats(subscriptionData) > 0) return true;
  return isPlanSeatLimitEnforced(subscriptionData);
};

const isPlanSeatLimitEnforced = (subscriptionData: ISubscriptionDataForLimits): boolean => {
  if (subscriptionData.is_credit) return false;
  if (getPerUserCustomSeats(subscriptionData) > 0) return true;
  return !subscriptionData.is_custom && subscriptionData.subscription_status === "active";
};

const getPendingCheckoutSeats = (
  subscriptionData: ISubscriptionDataForLimits | null | undefined,
): number => parsePositiveInt(subscriptionData?.pending_checkout_seats);

/** A per-user DirectPay checkout is being charged: every seat-taking add must be seat-checked. */
export const hasPendingCheckoutSeats = (
  subscriptionData: ISubscriptionDataForLimits | null | undefined,
): boolean => getPendingCheckoutSeats(subscriptionData) > 0;

/**
 * The member seat limit. During a per-user DirectPay checkout it is capped at what the checkout
 * will set (the seats being bought plus lifetime seats), so members invited while the card is
 * being charged can never leave the new limit below the active member count.
 */
export const getTeamMemberSeatLimit = (
  subscriptionData: ISubscriptionDataForLimits | null | undefined,
  defaultLimit = 25,
): number => {
  const planLimit = getPlanSeatLimit(subscriptionData, defaultLimit);
  const pendingSeats = getPendingCheckoutSeats(subscriptionData);
  if (!subscriptionData || pendingSeats === 0) return planLimit;

  const ltdSeats =
    subscriptionData.is_ltd === true ? parsePositiveInt(subscriptionData.ltd_users) : 0;
  const limitAfterCheckout = pendingSeats + ltdSeats;
  // The current plan's limit still applies until the payment succeeds, when it is enforced.
  return isPlanSeatLimitEnforced(subscriptionData)
    ? Math.min(planLimit, limitAfterCheckout)
    : limitAfterCheckout;
};

const getPlanSeatLimit = (
  subscriptionData: ISubscriptionDataForLimits | null | undefined,
  defaultLimit: number,
): number => {
  // Per-user DirectPay plans: the purchased seat count is the limit, with no free floor.
  // Lifetime (AppSumo) seats are a separate entitlement and stack on top of the purchased seats.
  const customSeats = getPerUserCustomSeats(subscriptionData);
  if (customSeats > 0) {
    const ltdSeats =
      subscriptionData?.is_ltd === true ? parsePositiveInt(subscriptionData?.ltd_users) : 0;
    return customSeats + ltdSeats;
  }

  // Per-user Paddle Billing plans are sold by seat: the purchased quantity is the limit, with no
  // free floor. Lifetime/AppSumo seats still stack on top, as below.
  if (subscriptionData?.billing_provider === "paddle_billing") {
    const purchasedSeats = parsePositiveInt(subscriptionData?.quantity);
    if (purchasedSeats > 0) {
      const ltdSeats =
        subscriptionData?.is_ltd === true ? parsePositiveInt(subscriptionData?.ltd_users) : 0;
      // AppSumo Expansion seats are bought on top of the codes' own seats, so they add up.
      const isExpansion = /expansion/i.test(String(subscriptionData?.plan_name ?? ""));
      return isExpansion ? purchasedSeats + ltdSeats : Math.max(purchasedSeats, ltdSeats);
    }
  }

  const effectiveUserLimit = parsePositiveInt(
    subscriptionData?.effective_user_limit,
  );
  const quantityLimit = parsePositiveInt(subscriptionData?.quantity);

  // Lifetime/AppSumo codes can grant extra member capacity; keep that entitlement
  // even when the org is on an active paid subscription.
  const ltdLimit =
    subscriptionData?.is_ltd === true
      ? parsePositiveInt(subscriptionData?.ltd_users)
      : 0;

  return Math.max(defaultLimit, effectiveUserLimit, quantityLimit, ltdLimit);
};

