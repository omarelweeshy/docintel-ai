// Reads the text of a DOCX file in the browser, so the public demo can take Word files.
// Same rules as the API's reader (apps/api/app/services/docx_text.py): paragraphs in order, table
// rows as "a | b", with form fields, nested tables, text boxes and tracked insertions, and without
// deleted text or empty form fields.

const MAX_ENTRIES = 2000;
const MAX_XML = 20 * 1024 * 1024;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";

export class DocxError extends Error {}

/** Finds one file in a zip through its central directory. Returns null when it is not there. */
async function readEntry(data: ArrayBuffer, wanted: string) {
  const view = new DataView(data);
  let end = -1;
  for (
    let i = data.byteLength - 22;
    i >= Math.max(0, data.byteLength - 65557);
    i--
  )
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new DocxError("This is not a valid DOCX file.");
  const count = view.getUint16(end + 10, true);
  if (count > MAX_ENTRIES) throw new DocxError("This DOCX file is too large.");
  let at = view.getUint32(end + 16, true);
  const names = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50)
      throw new DocxError("This is not a valid DOCX file.");
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = names.decode(new Uint8Array(data, at + 46, nameLength));
    if (name === wanted) {
      const local = view.getUint32(at + 42, true);
      const start =
        local +
        30 +
        view.getUint16(local + 26, true) +
        view.getUint16(local + 28, true);
      const bytes = new Uint8Array(data, start, packed);
      if (method === 0) return bytes;
      if (method !== 8)
        throw new DocxError("This DOCX file could not be read.");
      return inflate(bytes);
    }
    at +=
      46 +
      nameLength +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true);
  }
  return null;
}

/** The size is counted while unpacking, because the size written in a zip can be false. */
async function inflate(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_XML) {
      void reader.cancel().catch(() => {});
      throw new DocxError("This DOCX file is too large.");
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// Wrappers a reader never notices, and parts that are not in the document as it reads now.
const WRAPPERS = new Set(["sdt", "sdtContent", "ins", "moveTo", "customXml"]);
const REMOVED = new Set(["del", "moveFrom", "pPr", "rPr"]);

const isWord = (el: Element, ...names: string[]) =>
  el.namespaceURI === W && names.includes(el.localName);
const child = (el: Element | undefined, name: string) =>
  el && [...el.children].find((x) => isWord(x, name));

const nodes = (parent: Element) =>
  [...parent.children].filter((x) => {
    if (x.namespaceURI !== W) return true;
    if (REMOVED.has(x.localName)) return false;
    // An empty form field shows "Click here to enter text".
    return !(
      x.localName === "sdt" && child(child(x, "sdtPr"), "showingPlcHdr")
    );
  });

/** Child elements of one kind, looking through wrappers. */
const parts = (parent: Element, name: string): Element[] =>
  nodes(parent).flatMap((x) =>
    isWord(x, name) ? [x] : isWord(x, ...WRAPPERS) ? parts(x, name) : [],
  );

function inline(parent: Element): string {
  return nodes(parent)
    .map((x) => {
      if (isWord(x, "t")) return x.textContent ?? "";
      if (isWord(x, "tab")) return " ";
      if (isWord(x, "br", "cr")) return "\n";
      if (isWord(x, "noBreakHyphen")) return "-";
      if (isWord(x, "txbxContent")) return `\n${lines(x).join("\n")}\n`;
      // Word saves a text box in a new and an old format. Read the first one only.
      if (x.namespaceURI === MC && x.localName === "AlternateContent")
        return x.firstElementChild ? inline(x.firstElementChild) : "";
      return inline(x);
    })
    .join("");
}

function rows(table: Element): string[] {
  const above = new Map<number, string>();
  return parts(table, "tr")
    .filter((row) => !child(child(row, "trPr"), "del"))
    .map((row) => {
      let column = 0;
      return parts(row, "tc")
        .map((cell) => {
          const settings = child(cell, "tcPr");
          const merge = child(settings, "vMerge");
          // The lower part of a cell that covers several rows: its text applies here too.
          const text =
            merge && merge.getAttributeNS(W, "val") !== "restart"
              ? (above.get(column) ?? "")
              : lines(cell).join(" ").trim();
          above.set(column, text);
          const span = child(settings, "gridSpan")?.getAttributeNS(W, "val");
          column += Math.max(1, Number(span) || 1);
          return text;
        })
        .join(" | ");
    });
}

/** Paragraphs and table rows in reading order. */
const lines = (parent: Element): string[] =>
  nodes(parent).flatMap((x) => {
    if (isWord(x, "p")) return [inline(x)];
    if (isWord(x, "tbl")) return rows(x);
    return isWord(x, ...WRAPPERS) ? lines(x) : [];
  });

export async function readDocx(data: ArrayBuffer): Promise<string> {
  let xml: string;
  try {
    const entry = await readEntry(data, "word/document.xml");
    if (!entry) throw new DocxError("This is not a valid DOCX file.");
    xml = new TextDecoder().decode(entry);
  } catch (error) {
    if (error instanceof DocxError) throw error;
    throw new DocxError("This DOCX file could not be read.");
  }
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  if (!body || doc.getElementsByTagName("parsererror").length)
    throw new DocxError("This DOCX file could not be read.");
  // A blank line between blocks keeps each paragraph and row on its own.
  return lines(body)
    .filter((x) => x.trim())
    .join("\n\n");
}
