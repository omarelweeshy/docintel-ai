"""Text of a Word document in reading order.

python-docx's own iterators see only paragraphs and tables that sit directly in the body. Word
templates often wrap text in content controls (form fields, cover pages), put tables inside table
cells, or hold edits that are still tracked, and all of that was missing from the index. This
walks the document XML instead, so what a reader sees in Word is what gets indexed:

- content controls, nested tables, text boxes, links and tracked insertions are read;
- text deleted or moved away in tracked changes is not, nor is "Click here to enter text";
- headers, footers, footnotes and comments are separate parts of the file and are not read.
"""

import io
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

from docx import Document as DocxDocument

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}"

# Wrappers around paragraphs, rows, cells or runs that a reader never notices.
WRAPPERS = frozenset(W + name for name in ("sdt", "sdtContent", "ins", "moveTo", "customXml"))
# Not part of the document as it reads now.
REMOVED = frozenset(W + name for name in ("del", "moveFrom", "pPr", "rPr"))
BREAKS = {W + "tab": "\t", W + "br": "\n", W + "cr": "\n", W + "noBreakHyphen": "-"}


@dataclass(frozen=True)
class DocxParagraph:
    text: str
    # The style's name as Word shows it in English: "Heading 1", "Title", "Normal".
    style: str


@dataclass(frozen=True)
class DocxCell:
    text: str
    # Columns the cell covers.
    span: int = 1


@dataclass(frozen=True)
class DocxTable:
    rows: list[list[DocxCell]]

    def lines(self) -> list[str]:
        """Each row as "a | b". A merged cell is written once."""
        return [" | ".join(cell.text for cell in row) for row in self.rows]

    def grid(self) -> list[list[str]]:
        """Each row with one entry per column. A merged cell repeats in every column it covers."""
        return [[cell.text for cell in row for _ in range(cell.span)] for row in self.rows]


def _nodes(parent: Any) -> Iterator[Any]:
    """Child elements that are part of the document as it reads now."""
    for node in parent:
        if not isinstance(node.tag, str) or node.tag in REMOVED:  # comments have no tag name
            continue
        if node.tag == W + "sdt" and node.find(f"{W}sdtPr/{W}showingPlcHdr") is not None:
            continue  # an empty form field
        yield node


def _children(parent: Any, name: str) -> Iterator[Any]:
    """Child elements of one kind, looking through wrappers."""
    for node in _nodes(parent):
        if node.tag == W + name:
            yield node
        elif node.tag in WRAPPERS:
            yield from _children(node, name)


def _inline(parent: Any) -> str:
    parts: list[str] = []
    for node in _nodes(parent):
        tag = node.tag
        if tag == W + "t":
            parts.append(node.text or "")
        elif tag in BREAKS:
            parts.append(BREAKS[tag])
        elif tag == W + "txbxContent":
            parts.append("\n" + "\n".join(_lines(node, {})) + "\n")
        elif tag == MC + "AlternateContent":
            # The same text box in a new and an old format. Read the first one only.
            choice = node.find(MC + "Choice")
            parts.append(_inline(choice if choice is not None else node))
        else:
            parts.append(_inline(node))
    return "".join(parts)


def _number(parent: Any, path: str, default: int) -> int:
    node = parent.find(path) if parent is not None else None
    try:
        return max(default, int(node.get(W + "val"))) if node is not None else default
    except (TypeError, ValueError):
        return default


def _table(table: Any, styles: dict[str, str]) -> DocxTable:
    rows: list[list[DocxCell]] = []
    above: dict[int, str] = {}
    for row in _children(table, "tr"):
        if row.find(f"{W}trPr/{W}del") is not None:
            continue
        column = _number(row, f"{W}trPr/{W}gridBefore", 0)
        cells = [DocxCell("") for _ in range(column)]
        for cell in _children(row, "tc"):
            properties = cell.find(W + "tcPr")
            span = _number(properties, W + "gridSpan", 1)
            merge = properties.find(W + "vMerge") if properties is not None else None
            if merge is not None and merge.get(W + "val") != "restart":
                # The lower part of a cell that covers several rows: its text applies here too.
                text = above.get(column, "")
            else:
                text = "\n".join(_lines(cell, styles))
            above[column] = text
            cells.append(DocxCell(text, span))
            column += span
        rows.append(cells)
    return DocxTable(rows)


def _items(parent: Any, styles: dict[str, str]) -> Iterator[DocxParagraph | DocxTable]:
    for node in _nodes(parent):
        if node.tag == W + "p":
            style = node.find(f"{W}pPr/{W}pStyle")
            name = styles.get(style.get(W + "val"), "") if style is not None else ""
            yield DocxParagraph(_inline(node), name)
        elif node.tag == W + "tbl":
            yield _table(node, styles)
        elif node.tag in WRAPPERS:
            yield from _items(node, styles)


def _lines(parent: Any, styles: dict[str, str]) -> list[str]:
    lines: list[str] = []
    for item in _items(parent, styles):
        lines.extend([item.text] if isinstance(item, DocxParagraph) else item.lines())
    return lines


def read_docx(data: bytes) -> list[DocxParagraph | DocxTable]:
    """Paragraphs and tables of the document body, in reading order."""
    document = DocxDocument(io.BytesIO(data))
    styles = {style.style_id: style.name or "" for style in document.styles}
    return list(_items(document.element.body, styles))
