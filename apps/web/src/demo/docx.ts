// Reads the text of a DOCX file in the browser, so the public demo can take Word files.
// Output matches the API's parser: paragraphs in order, table rows as "a | b".

const MAX_ENTRIES = 2000;
const MAX_XML = 20 * 1024 * 1024;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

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

const kids = (el: Element, name: string) =>
  [...el.children].filter((x) => x.namespaceURI === W && x.localName === name);

function paragraph(p: Element): string {
  let text = "";
  const walk = (node: Element) => {
    for (const x of node.children) {
      if (x.namespaceURI !== W) continue;
      if (x.localName === "t") text += x.textContent ?? "";
      else if (x.localName === "tab") text += " ";
      else if (x.localName === "br" || x.localName === "cr") text += "\n";
      // Deleted text in tracked changes is not part of the document.
      else if (x.localName !== "del" && x.localName !== "pPr") walk(x);
    }
  };
  walk(p);
  return text;
}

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
  const blocks: string[] = [];
  const read = (parent: Element) => {
    for (const x of parent.children) {
      if (x.namespaceURI !== W) continue;
      if (x.localName === "p") blocks.push(paragraph(x));
      else if (x.localName === "tbl")
        for (const row of kids(x, "tr"))
          blocks.push(
            kids(row, "tc")
              .map((cell) => kids(cell, "p").map(paragraph).join(" ").trim())
              .join(" | "),
          );
      else if (x.localName === "sdt")
        kids(x, "sdtContent").forEach((content) => read(content));
    }
  };
  read(body);
  // A blank line between blocks keeps each paragraph and row on its own.
  return blocks.filter((x) => x.trim()).join("\n\n");
}
