#!/usr/bin/env python3
"""Synthetic workbooks for the xlsx-preview tests (stdlib only; synthetic data, no client names).

    python3 tests/fixtures/xlsx/make_fixtures.py [out_dir]     (default: this folder)

Writes, deterministically:
  synthetic-close.xlsx   3 sheets (one hidden), shared + inline + rich strings, numbers in accounting/percent/date formats, cached formula results,
                         a formula saved WITHOUT a result, an error, booleans, merged title, frozen header, column widths, fills, fonts, borders, a shared formula
  synthetic-macro.xlsm   the same shape plus an (inert) vbaProject.bin part and an external link part: proves nothing is run or followed
  synthetic-wide.xlsx    one sheet, 3,000 rows x 12 columns (paging and search across pages)
  synthetic-stale.xlsx   synthetic-close with fullCalcOnLoad=1 (what XlsxWriter writes): saved results may be placeholders
  bad-not-zip.xlsx       plain text named .xlsx
  bad-truncated.xlsx     the first half of synthetic-close.xlsx
  bad-docx.xlsx          a Word-shaped zip named .xlsx
  synthetic.csv          comma CSV with a BOM, quoted commas, doubled quotes, an embedded line break, leading zeros, a formula-looking value, accents
  synthetic-semi.csv     semicolon-separated (European Excel export), CRLF
  synthetic-1252.csv     Windows-1252 bytes (not UTF-8)
  synthetic.tsv          tab-separated
  zip-named.csv          a workbook named .csv
  bomb.xlsx              one sheet part that inflates past the preview's cap (64 MiB of zeros in ~64 KiB)
"""
import os
import sys
import zipfile

FIXED = (2026, 12, 27, 0, 0, 0)

CT = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"""
ROOT_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"""
NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def workbook(sheets):
    items = "".join(
        f'<sheet name="{n}" sheetId="{i + 1}"{f" state={chr(34)}{st}{chr(34)}" if st else ""} r:id="rId{i + 1}"/>' for i, (n, st) in enumerate(sheets)
    )
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook {NS}><workbookPr/><sheets>{items}</sheets></workbook>'


def wb_rels(n, extra=""):
    rows = "".join(f'<Relationship Id="rId{i + 1}" Type="{REL}/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(n))
    rows += f'<Relationship Id="rId{n + 1}" Type="{REL}/styles" Target="styles.xml"/><Relationship Id="rId{n + 2}" Type="{REL}/sharedStrings" Target="sharedStrings.xml"/>'
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rows}{extra}</Relationships>'


STYLES = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet {NS}>
<numFmts count="2"><numFmt numFmtId="164" formatCode="mmm\\ d,\\ yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00;[Red]\\(#,##0.00\\)"/></numFmts>
<fonts count="4"><font><sz val="11"/><color theme="1"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1F3864"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><i/><sz val="11"/><color rgb="FF7F7F7F"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF305496"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.7999816888943144"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color auto="1"/></top><bottom style="double"><color auto="1"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment horizontal="center"/></xf>
<xf numFmtId="44" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
</styleSheet>"""

STRINGS = ["Synthetic Co. — November close", "Account", "Amount", "Share", "Posted", "Revenue", "Cost of goods", "Gross margin", "Rent & utilities", "Net"]


def sst(extra=()):
    items = "".join(f"<si><t>{s.replace('&', '&amp;')}</t></si>" for s in list(STRINGS) + list(extra))
    rich = "<si><r><rPr><b/></rPr><t>Rich </t></r><r><t xml:space=\"preserve\">text note</t></r></si>"
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst {NS} count="{len(STRINGS) + 1}" uniqueCount="{len(STRINGS) + 1}">{items}{rich}</sst>'


def close_sheet():
    # A1:D1 merged title; header row 3 frozen; data rows 4..8
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet {NS}><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="26" customWidth="1"/><col min="2" max="2" width="16" customWidth="1"/><col min="3" max="3" width="10" customWidth="1"/><col min="4" max="4" width="16" customWidth="1"/><col min="6" max="6" width="30" customWidth="1"/></cols>
<sheetData>
<row r="1" ht="21" customHeight="1"><c r="A1" s="1" t="s"><v>0</v></c></row>
<row r="3"><c r="A3" s="2" t="s"><v>1</v></c><c r="B3" s="2" t="s"><v>2</v></c><c r="C3" s="2" t="s"><v>3</v></c><c r="D3" s="2" t="s"><v>4</v></c></row>
<row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4" s="3"><v>125000</v></c><c r="C4" s="4"><f>B4/$B$4</f><v>1</v></c><c r="D4" s="5"><v>45626</v></c></row>
<row r="5"><c r="A5" t="s"><v>6</v></c><c r="B5" s="3"><v>-48250.5</v></c><c r="C5" s="4"><f t="shared" ref="C5:C6" si="0">B5/$B$4</f><v>-0.386004</v></c><c r="D5" s="5"><v>45627</v></c></row>
<row r="6"><c r="A6" t="s"><v>8</v></c><c r="B6" s="3"><v>0</v></c><c r="C6" s="4"><f t="shared" si="0"/><v>0</v></c><c r="D6" t="b"><v>1</v></c></row>
<row r="7"><c r="A7" t="s"><v>7</v></c><c r="B7" s="6"><f>SUM(B4:B6)</f><v>76749.5</v></c><c r="C7" s="4"><f>B7/B4</f></c><c r="D7" t="e"><f>1/0</f><v>#DIV/0!</v></c></row>
<row r="8"><c r="A8" t="inlineStr"><is><t>Inline string</t></is></c><c r="B8" s="6"><v>-1234.5</v></c><c r="C8" s="8"><v>1234567.891</v></c><c r="D8" t="str"><f>"a"&amp;"b"</f><v>ab</v></c><c r="F8" s="7" t="s"><v>10</v></c></row>
<row r="9" hidden="1"><c r="A9" t="s"><v>9</v></c><c r="B9"><v>3.14159265358979</v></c></row>
</sheetData><mergeCells count="1"><mergeCell ref="A1:D1"/></mergeCells></worksheet>"""


def plain_sheet(rows):
    body = "".join(f'<row r="{r}">' + "".join(f'<c r="{c}{r}"><v>{v}</v></c>' for c, v in cells) + "</row>" for r, cells in rows)
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet {NS}><sheetData>{body}</sheetData></worksheet>'


def write(path, parts, compress=zipfile.ZIP_DEFLATED):
    with zipfile.ZipFile(path, "w", compress) as z:
        for name, data in parts:
            info = zipfile.ZipInfo(name, FIXED)
            info.compress_type = compress
            z.writestr(info, data.encode() if isinstance(data, str) else data)


def base_parts(extra_rels=""):
    return [
        ("[Content_Types].xml", CT),
        ("_rels/.rels", ROOT_RELS),
        ("xl/workbook.xml", workbook([("Close", None), ("Detail", None), ("Hidden calc", "hidden")])),
        ("xl/_rels/workbook.xml.rels", wb_rels(3, extra_rels)),
        ("xl/styles.xml", STYLES),
        ("xl/sharedStrings.xml", sst()),
        ("xl/worksheets/sheet1.xml", close_sheet()),
        ("xl/worksheets/sheet2.xml", plain_sheet([(1, [("A", 1), ("B", 2)]), (2, [("A", 3), ("B", 4)])])),
        ("xl/worksheets/sheet3.xml", plain_sheet([(1, [("A", 42)])])),
    ]


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
    os.makedirs(out, exist_ok=True)
    p = lambda n: os.path.join(out, n)

    write(p("synthetic-close.xlsx"), base_parts())
    write(
        p("synthetic-macro.xlsm"),
        base_parts(f'<Relationship Id="rId9" Type="{REL}/externalLink" Target="externalLinks/externalLink1.xml"/>')
        + [("xl/vbaProject.bin", b"\xd0\xcf\x11\xe0SYNTHETIC-INERT-NOT-A-REAL-MACRO"), ("xl/externalLinks/externalLink1.xml", "<externalLink/>")],
    )
    wide = []
    for r in range(1, 3001):
        wide.append((r, [(chr(65 + c), r * 100 + c) for c in range(12)]))
    wide[1499] = (1500, [("A", 424242)] + [(chr(65 + c), 1500 * 100 + c) for c in range(1, 12)])
    write(p("synthetic-wide.xlsx"), [(n, d) for n, d in base_parts()[:6]] + [("xl/worksheets/sheet1.xml", plain_sheet(wide)), ("xl/worksheets/sheet2.xml", plain_sheet([])), ("xl/worksheets/sheet3.xml", plain_sheet([]))])

    stale = base_parts()
    stale[2] = ("xl/workbook.xml", workbook([("Close", None), ("Detail", None), ("Hidden calc", "hidden")]).replace("</sheets>", "</sheets><calcPr calcId=\"124519\" fullCalcOnLoad=\"1\"/>"))
    write(p("synthetic-stale.xlsx"), stale)
    with open(p("bad-not-zip.xlsx"), "w") as f:
        f.write("this is not a workbook\n" * 4)
    data = open(p("synthetic-close.xlsx"), "rb").read()
    with open(p("bad-truncated.xlsx"), "wb") as f:
        f.write(data[: len(data) // 2])
    write(p("bad-docx.xlsx"), [("[Content_Types].xml", CT), ("word/document.xml", "<w:document/>")])
    with open(p("synthetic.csv"), "wb") as f:
        f.write("\ufeffAccount,Amount,Memo,Code\r\nRevenue,\"125,000.00\",\"Synthetic \"\"Co.\"\" Nov\",007\r\nCost of goods,-48250.5,\"two\nlines\",=SUM(A1:A2)\r\nCafé & Crème,(1234.50),,0042\r\n".encode("utf-8"))
    with open(p("synthetic-semi.csv"), "wb") as f:
        f.write("Konto;Betrag;Datum\r\nUmsatz;125.000,00;30.11.2024\r\nKosten;-48.250,50;01.12.2024\r\n".encode("utf-8"))
    with open(p("synthetic-1252.csv"), "wb") as f:
        f.write("Name,Amount\r\nCaf\u00e9 \u2013 Cr\u00e8me,10\r\n".encode("cp1252"))
    with open(p("synthetic.tsv"), "wb") as f:
        f.write("Account\tAmount\nRevenue\t125000\nRent, utilities\t-900\n".encode("utf-8"))
    with open(p("zip-named.csv"), "wb") as f:
        f.write(open(p("synthetic-close.xlsx"), "rb").read())
    bomb = base_parts()
    bomb[6] = ("xl/worksheets/sheet1.xml", b"\0" * (64 * 1024 * 1024 + 1))
    write(p("bomb.xlsx"), bomb)


if __name__ == "__main__":
    main()
