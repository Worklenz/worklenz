import { descriptionToHtml } from "../public-api/text";

describe("descriptionToHtml", () => {
  it("keeps the line breaks of plain text", () => {
    expect(descriptionToHtml("one\ntwo\r\nthree")).toBe("one<br />two<br />three");
    expect(descriptionToHtml("1 < 2\n3 > 2")).toBe("1 < 2<br />3 > 2");
    expect(descriptionToHtml("a > b\n<open")).toBe("a > b<br /><open");
  });

  it("leaves HTML alone", () => {
    expect(descriptionToHtml("<p>one</p>\n<p>two</p>")).toBe("<p>one</p>\n<p>two</p>");
    expect(descriptionToHtml('<a title="1 < 2">x</a>\n')).toBe('<a title="1 < 2">x</a>\n');
  });

  it("stays fast on many unclosed tags", () => {
    const text = "<a".repeat(500_000);
    const startedAt = Date.now();
    expect(descriptionToHtml(text)).toBe(text);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});
