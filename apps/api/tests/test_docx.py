"""Word files as people really save them: form fields, nested tables and tracked changes."""

import io
import re

import pytest
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls

from app.ingest.structure import parse_blocks
from app.services.parsing import parse_document


def xml(fragment: str):
    """Parse a piece of Word XML, declaring the w: prefix on its first tag."""
    return parse_xml(re.sub(r"^<[\w:]+", lambda tag: f"{tag[0]} {nsdecls('w')}", fragment))


def paragraph(text: str) -> str:
    return f"<w:p><w:r><w:t>{text}</w:t></w:r></w:p>"


def saved(document) -> bytes:
    stream = io.BytesIO()
    document.save(stream)
    return stream.getvalue()


def words(document) -> str:
    return parse_document(saved(document), ".docx", 100_000, 10).pages[0].text


def rows(document) -> list[str]:
    blocks, _ = parse_blocks(saved(document), ".docx", 100_000, 10)
    return [block.text for block in blocks]


def test_text_in_content_controls_is_read() -> None:
    document = Document()
    document.add_paragraph("Before.")
    control = f"<w:sdt><w:sdtContent>{paragraph('Owner: Legal.')}</w:sdtContent></w:sdt>"
    document.element.body.insert(1, xml(control))
    inline = document.add_paragraph("Review date: ")
    inline._p.append(
        xml("<w:sdt><w:sdtContent><w:r><w:t>1 March 2027</w:t></w:r></w:sdtContent></w:sdt>")
    )
    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "Approver"
    cell = table.cell(0, 1)._tc
    cell.append(xml(f"<w:sdt><w:sdtContent>{paragraph('Finance')}</w:sdtContent></w:sdt>"))
    assert words(document) == ("Before. Owner: Legal. Review date: 1 March 2027 Approver | Finance")
    assert "Owner: Legal." in rows(document)


def test_an_empty_form_field_is_not_text() -> None:
    document = Document()
    document.add_paragraph("Name:")
    hint = paragraph("Click or tap here to enter text.")
    document.element.body.insert(
        1,
        xml(
            "<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr>"
            f"<w:sdtContent>{hint}</w:sdtContent></w:sdt>"
        ),
    )
    assert words(document) == "Name:"


def test_tables_inside_table_cells_are_read_in_place() -> None:
    document = Document()
    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "Contacts"
    inner = table.cell(0, 1).add_table(rows=2, cols=2)
    for n, value in enumerate(["Security", "2210", "Facilities", "2255"]):
        inner.cell(n // 2, n % 2).text = value
    text = words(document)
    assert "Contacts" in text
    assert text.index("Security | 2210") < text.index("Facilities | 2255")
    assert any("Facilities | 2255" in row for row in rows(document))


def test_tracked_changes_read_as_the_accepted_text() -> None:
    document = Document()
    edited = document.add_paragraph("Records are kept for ")
    author = 'w:id="1" w:author="Reviewer"'
    edited._p.append(xml(f"<w:del {author}><w:r><w:delText>one year</w:delText></w:r></w:del>"))
    edited._p.append(xml(f"<w:ins {author}><w:r><w:t>two years</w:t></w:r></w:ins>"))
    document.element.body.insert(
        1, xml(f"<w:moveFrom {author}>{paragraph('Moved away.')}</w:moveFrom>")
    )
    table = document.add_table(rows=2, cols=1)
    table.cell(0, 0).text = "Kept row"
    table.cell(1, 0).text = "Removed row"
    table.rows[1]._tr.get_or_add_trPr().append(xml(f"<w:del {author}/>"))
    assert words(document) == "Records are kept for two years Kept row"


def test_a_text_box_is_read_once() -> None:
    # Word saves a text box twice: in the current format and in one for old versions.
    document = Document()
    box = f"<w:txbxContent>{paragraph('Call 2210 at once.')}</w:txbxContent>"
    document.add_paragraph("Emergency")._p.append(
        xml(
            "<w:r><mc:AlternateContent xmlns:mc="
            '"http://schemas.openxmlformats.org/markup-compatibility/2006">'
            f"<mc:Choice>{box}</mc:Choice><mc:Fallback><w:pict>{box}</w:pict></mc:Fallback>"
            "</mc:AlternateContent></w:r>"
        )
    )
    assert words(document) == "Emergency Call 2210 at once."


def test_merged_cells() -> None:
    document = Document()
    table = document.add_table(rows=3, cols=3)
    title = table.cell(0, 0).merge(table.cell(0, 2))
    title.text = "Retention"
    label = table.cell(1, 0).merge(table.cell(2, 0))
    label.text = "Logs"
    for cell, value in zip(
        [table.cell(1, 1), table.cell(1, 2), table.cell(2, 1), table.cell(2, 2)],
        ["Access", "90 days", "Audit", "7 years"],
        strict=True,
    ):
        cell.text = value
    # Written once across columns, and repeated down the rows it covers.
    assert words(document) == "Retention Logs | Access | 90 days Logs | Audit | 7 years"


@pytest.mark.parametrize("style,level", [("Title", 1), ("Heading 1", 2), ("Heading 3", 4)])
def test_heading_styles_keep_their_level(style: str, level: int) -> None:
    document = Document()
    document.add_paragraph("Scope", style=style)
    document.add_paragraph("This policy applies to everyone.")
    blocks, _ = parse_blocks(saved(document), ".docx", 100_000, 10)
    assert [(b.kind, b.level) for b in blocks] == [("heading", level), ("text", 1)]
