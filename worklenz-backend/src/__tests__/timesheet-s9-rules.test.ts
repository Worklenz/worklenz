import {
  APPROVAL_OFFSET_MAX,
  isTurnOffOnly,
  parseSettingsUpdate,
  SUBMIT_OFFSET_MAX,
  SUBMIT_OFFSET_MIN,
} from "../shared/timesheet-settings-rules";

describe("timesheet settings rules", () => {
  it("keeps deadlines in the seven days from the week's last day", () => {
    expect([SUBMIT_OFFSET_MIN, SUBMIT_OFFSET_MAX, APPROVAL_OFFSET_MAX]).toEqual([-1440, 8639, 18718]);
  });

  it("rounds weekly hours to two decimals", () => {
    expect(parseSettingsUpdate({ weeklyHours: 37.456 })).toEqual({ weeklyHours: 37.46 });
  });

  it.each([null, [], "enabled"])("refuses the body %p", body => {
    expect(() => parseSettingsUpdate(body)).toThrow("Send the settings to change.");
  });

  it.each([
    [{ enabled: false }, true],
    [{ enabled: true }, false],
    [{ enabled: false, backWeeks: 1 }, false],
    [{}, false],
    [undefined, false],
  ])("turning off only: %p", (body, expected) => {
    expect(isTurnOffOnly(body)).toBe(expected);
  });
});
