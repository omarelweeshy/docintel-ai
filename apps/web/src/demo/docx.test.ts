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
  it("reads form fields, nested tables, text boxes and tracked insertions", async () => {
    const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const field = (inner: string, settings = "") =>
      `<w:sdt><w:sdtPr>${settings}</w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
    const box = `<w:txbxContent>${p("Call 2210")}</w:txbxContent>`;
    const text = await readDocx(
      zip(
        "word/document.xml",
        word(
          [
            field(p("Owner: Legal")),
            field(p("Click here to enter text."), "<w:showingPlcHdr/>"),
            `<w:p><w:r><w:t>Kept </w:t></w:r><w:ins><w:r><w:t>two years</w:t></w:r></w:ins></w:p>`,
            `<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice>${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r></w:p>`,
            `<w:tbl><w:tr><w:tc>${p("Contacts")}</w:tc>${field(`<w:tc><w:tbl><w:tr><w:tc>${p("Security")}</w:tc><w:tc>${p("2210")}</w:tc></w:tr></w:tbl></w:tc>`)}</w:tr></w:tbl>`,
          ].join(""),
        ),
      ),
    );
    expect(text).toBe(
      "Owner: Legal\n\nKept two years\n\n\nCall 2210\n\n\nContacts | Security | 2210",
    );
  });
  it("repeats a merged label on each row it covers", async () => {
    const cell = (text: string, settings = "") =>
      `<w:tc><w:tcPr>${settings}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const text = await readDocx(
      zip(
        "word/document.xml",
        word(
          `<w:tbl><w:tr>${cell("Retention", '<w:gridSpan w:val="2"/>')}</w:tr>` +
            `<w:tr>${cell("Logs", '<w:vMerge w:val="restart"/>')}${cell("90 days")}</w:tr>` +
            `<w:tr>${cell("", "<w:vMerge/>")}${cell("7 years")}</w:tr></w:tbl>`,
        ),
      ),
    );
    expect(text).toBe("Retention\n\nLogs | 90 days\n\nLogs | 7 years");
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
