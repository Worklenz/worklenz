import { getTeamMemberSeatLimit, shouldEnforceSeatLimit } from "../shared/subscription-limits";

describe("per-user DirectPay seat limits", () => {
  it("uses purchased seats as the limit with no free floor", () => {
    expect(getTeamMemberSeatLimit({ is_custom: true, custom_per_user_seats: 2 })).toBe(2);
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
