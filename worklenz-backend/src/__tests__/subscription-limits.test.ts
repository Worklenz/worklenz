import { getTeamMemberSeatLimit, shouldEnforceSeatLimit } from "../shared/subscription-limits";

describe("per-user DirectPay seat limits", () => {
  it("uses purchased seats as the limit with no free floor", () => {
    expect(getTeamMemberSeatLimit({ is_custom: true, custom_per_user_seats: 2 })).toBe(2);
  });

  it("stacks lifetime seats on top of purchased per-user seats", () => {
    expect(getTeamMemberSeatLimit({ custom_per_user_seats: 2, is_ltd: true, ltd_users: 5 })).toBe(7);
  });

  it("enforces per-user custom plans even though they are custom", () => {
    expect(shouldEnforceSeatLimit({ is_custom: true, custom_per_user_seats: 5 })).toBe(true);
  });

  it("keeps flat custom plans unenforced", () => {
    expect(shouldEnforceSeatLimit({ is_custom: true, subscription_status: "active" })).toBe(false);
  });

  it("keeps standard active plans enforced and credit plans exempt", () => {
    expect(shouldEnforceSeatLimit({ subscription_status: "active" })).toBe(true);
    expect(shouldEnforceSeatLimit({ is_credit: true, subscription_status: "active" })).toBe(false);
  });

  it("falls back to the default floor when not on a per-user plan", () => {
    expect(getTeamMemberSeatLimit({ is_custom: true })).toBe(25);
  });
});

describe("seats held by an in-flight DirectPay checkout", () => {
  it("enforces the held seats even when the current plan is not enforced", () => {
    const flatCustom = { is_custom: true, subscription_status: "active", pending_checkout_seats: 4 };
    expect(shouldEnforceSeatLimit(flatCustom)).toBe(true);
    expect(getTeamMemberSeatLimit(flatCustom)).toBe(4);
  });

  it("caps an enforced plan at the held seats until the payment succeeds", () => {
    expect(getTeamMemberSeatLimit({ custom_per_user_seats: 10, pending_checkout_seats: 6 })).toBe(6);
    expect(getTeamMemberSeatLimit({ custom_per_user_seats: 3, pending_checkout_seats: 6 })).toBe(3);
  });

  it("adds lifetime seats to the held seats, as activation will", () => {
    expect(
      getTeamMemberSeatLimit({ is_custom: true, pending_checkout_seats: 4, is_ltd: true, ltd_users: 5 }),
    ).toBe(9);
  });

  it("leaves the limit unchanged without a hold", () => {
    expect(getTeamMemberSeatLimit({ custom_per_user_seats: 10, pending_checkout_seats: null })).toBe(10);
  });
});
