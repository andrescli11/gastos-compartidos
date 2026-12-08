import { storedZipArchive } from "./excel-template.ts";

type ExportRow = {
  displayName: string;
  role: "admin" | "participant";
  pin: string;
};
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function xml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function cell(address: string, value: string, style = 1) {
  return `<c r="${address}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}
/** In-memory admin download: codes are text cells, never formulae or numbers. */
export function pinExportWorkbook(rows: readonly ExportRow[]): Buffer {
  if (
    !rows.length ||
    rows.length > 200 ||
    rows.some(
      (row) =>
        !row.displayName.trim() ||
        row.displayName.length > 100 ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(row.displayName) ||
        !["admin", "participant"].includes(row.role) ||
        !/^[0-9]{3}$/.test(row.pin),
    )
  )
    throw new Error("Unable to create PIN workbook.");
  const header = `<row r="1">${["Usuario", "Rol", "PIN"].map((value, i) => cell(`${"ABC"[i]}1`, value, 2)).join("")}</row>`;
  const body = rows
    .map(
      (row, i) =>
        `<row r="${i + 2}">${cell(`A${i + 2}`, row.displayName)}${cell(`B${i + 2}`, row.role === "admin" ? "Administrador" : "Participante")}${cell(`C${i + 2}`, row.pin)}</row>`,
    )
    .join("");
  return storedZipArchive([
    [
      "[Content_Types].xml",
      declaration +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      declaration +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      declaration +
        `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="PIN vigentes" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      declaration +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      declaration +
        `<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ],
    [
      "xl/worksheets/sheet1.xml",
      declaration +
        `<worksheet xmlns="${ns}"><dimension ref="A1:C${rows.length + 1}"/><cols><col min="1" max="1" width="36" customWidth="1" style="1"/><col min="2" max="2" width="22" customWidth="1" style="1"/><col min="3" max="3" width="12" customWidth="1" style="1"/></cols><sheetData>${header}${body}</sheetData><autoFilter ref="A1:C${rows.length + 1}"/></worksheet>`,
    ],
  ]);
}
