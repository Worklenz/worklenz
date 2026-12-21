import { sanitizePlainText, toActivityLogPlainText } from "../shared/utils";

describe("sanitizePlainText", () => {
  it("strips tags and escapes HTML-sensitive text", () => {
    expect(sanitizePlainText("<b>Task</b> & item")).toBe("Task &amp; item");
  });

  it("keeps entity-encoded markup inert for HTML email sinks", () => {
    const encodedMarkup = "&lt;img src=x&gt;";

    expect(sanitizePlainText(encodedMarkup)).toBe(encodedMarkup);
  });
});

describe("toActivityLogPlainText", () => {
  it("does not store decoded markup characters from entity-encoded payloads", () => {
    const stored = toActivityLogPlainText("&lt;img src=x onerror=alert(1)&gt;");
    expect(stored).toBe("&lt;img src=x onerror=alert(1)&gt;");
    expect(stored).not.toMatch(/</);
  });

  it("strips rich comment HTML while keeping escaped plain text", () => {
    expect(toActivityLogPlainText("<p>Hello <strong>world</strong></p>")).toBe("Hello world");
    expect(toActivityLogPlainText("<p>A &amp; B</p>")).toBe("A &amp; B");
  });
});
