import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DocxError, readDocx } from "./docx";

const sample = () => {
  const file = readFileSync("public/demo/asteron-vendor-access-standard.docx");
  const data = new ArrayBuffer(file.length);
  new Uint8Array(data).set(file);
  return data;
};

/** A zip with one stored file. */
function zip(name: string, content: string, entries = 1) {
  const body = new TextEncoder().encode(content);
  const title = new TextEncoder().encode(name);
  const size = 30 + title.length + body.length + 46 + title.length + 22;
  const view = new DataView(new ArrayBuffer(size));
  const bytes = new Uint8Array(view.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(26, title.length, true);
  bytes.set(title, 30);
  bytes.set(body, 30 + title.length);
  const central = 30 + title.length + body.length;
  view.setUint32(central, 0x02014b50, true);
  view.setUint32(central + 20, body.length, true);
  view.setUint16(central + 28, title.length, true);
  bytes.set(title, central + 46);
  const end = central + 46 + title.length;
  view.setUint32(end, 0x06054b50, true);
  view.setUint16(end + 10, entries, true);
  view.setUint32(end + 16, central, true);
  return view.buffer;
}
const word = (inner: string) =>
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${inner}</w:body></w:document>`;

describe("Word files in the browser", () => {
  it("reads the real sample with its tables", async () => {
    const text = await readDocx(sample());
    expect(text).toMatch(/first business day of every month/);
    expect(text).toMatch(/180 days/);
    expect(text).toMatch(/ \| /);
  });
  it("keeps Arabic and leaves out deleted text", async () => {
    const text = await readDocx(
      zip(
        "word/document.xml",
        word(
          "<w:p><w:r><w:t>مدة العقد سنة</w:t></w:r><w:del><w:r><w:t>قديم</w:t></w:r></w:del></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>أ</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>ب</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
        ),
      ),
    );
    expect(text).toBe("مدة العقد سنة\n\nأ | ب");
  });
  it.each([
    ["text renamed to docx", new TextEncoder().encode("hello").buffer],
    ["a zip that is not Word", zip("a.txt", "x")],
    ["broken XML", zip("word/document.xml", "<w:document")],
    ["too many entries", zip("word/document.xml", word(""), 60000)],
    ["a cut file", sample().slice(0, 9000)],
  ])("refuses %s", async (_, data) => {
    await expect(readDocx(data as ArrayBuffer)).rejects.toBeInstanceOf(
      DocxError,
    );
  });
});
