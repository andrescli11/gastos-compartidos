import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { pinExportWorkbook } from "../src/server/pin-export-workbook.ts";
const rows = [
  { displayName: "Yácole & <amigos>", role: "participant", pin: "007" },
  { displayName: '=HYPERLINK("fixture")', role: "admin", pin: "000" },
];
const bytes = pinExportWorkbook(rows);
const result = spawnSync(
  "python3",
  [
    "-c",
    `
import io,sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
 assert z.testzip() is None
 for path in z.namelist(): E.fromstring(z.read(path))
 ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
 root=E.fromstring(z.read('xl/worksheets/sheet1.xml'))
 cells={c.attrib['r']:''.join(c.itertext()) for c in root.findall('.//s:c',ns)}
 assert cells['A2']=='Yácole & <amigos>'
 assert cells['C2']=='007' and cells['C3']=='000'
 assert cells['A3']=='=HYPERLINK("fixture")'
 assert not root.findall('.//s:f',ns)
 assert all(c.attrib.get('t')=='inlineStr' for c in root.findall('.//s:c',ns))
`,
  ],
  { input: bytes, encoding: "utf8", timeout: 10000 },
);
assert.equal(
  result.status,
  0,
  "Workbook ZIP/XML check failed (data withheld).",
);
for (const pin of ["7", "0000", "a00", " 01", "١٢٣"])
  assert.throws(() => pinExportWorkbook([{ ...rows[0], pin }]));
assert.throws(() => pinExportWorkbook([]));
console.log(
  "OK: PIN workbook ZIP/XML, escaped names, literal formula-like text and exact leading-zero codes.",
);
