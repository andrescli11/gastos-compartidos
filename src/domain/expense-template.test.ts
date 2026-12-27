import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv";
import {
  isTemplate,
  templateRows,
  type TemplateContext,
} from "./expense-template";
const context: TemplateContext = {
  participants: [
    { id: "a", displayName: "Ana Pérez" },
    { id: "l", displayName: "Luis" },
    { id: "m", displayName: "Marta Ruiz" },
    { id: "n", displayName: "Marta Soto" },
  ],
  participantId: "a",
  canPay: (id) => id !== "l",
};
const read = (text: string) => templateRows(parseCsv(text, ";"), context);
const head = "descripción;fecha;importe;moneda;pagado por;repartir entre\n";
describe("expense template", () => {
  it("recognizes both versions, in any order, and nothing else", () => {
    const is = (text: string) => isTemplate(parseCsv(text, ";"));
    expect(is("descripción;fecha;importe;moneda")).toBe(true);
    expect(is("Moneda;Importe;FECHA; descripcion ;Notas")).toBe(true);
    expect(is("fecha;importe;moneda")).toBe(false);
    expect(is("descripción;fecha;importe;moneda;importe")).toBe(false);
    expect(is("")).toBe(false);
  });
  it("keeps the previous template working: own expense, everyone shares", () => {
    expect(
      read("descripción;fecha;importe;moneda\nCena;2026-12-26;186.00;PEN")[0],
    ).toMatchObject({
      description: "Cena",
      spentOn: "2026-12-26",
      amountMinor: "18600",
      currency: "PEN",
      payerId: "a",
      beneficiaries: ["a", "l", "m", "n"],
      notes: [],
      warnings: [],
    });
  });
  it("matches full and unique first names, without accents or case", () => {
    const rows = read(
      head +
        "Taxi;26/12/2026;24;soles;ANA;Luis, ana perez\nPeaje;2026-12-27;9.60;USD;Marta Ruiz;Todos\nPan;2026-12-27;3;PEN;;Ana y Luis",
    );
    expect(rows[0]).toMatchObject({
      spentOn: "2026-12-26",
      currency: "PEN",
      payerId: "a",
      beneficiaries: ["a", "l"],
      notes: [],
    });
    expect(rows[1]).toMatchObject({ payerId: "m", notes: [] });
    expect(rows[1].beneficiaries).toHaveLength(4);
    expect(rows[2]).toMatchObject({ payerId: "a", beneficiaries: ["a", "l"] });
  });
  it("flags misspelled, ambiguous and unauthorized people instead of guessing", () => {
    const rows = read(
      head +
        "A;2026-12-26;1;PEN;Luiz;Todos\nB;2026-12-26;1;PEN;Marta;Ana, Luiz\nC;2026-12-26;1;PEN;Luis;Todos",
    );
    expect(rows.map((row) => row.payerId)).toEqual(["", "", ""]);
    expect(rows[0].notes[0]).toContain("No encontré a «Luiz»");
    expect(rows[1].notes[0]).toContain("más de una persona llamada «Marta»");
    expect(rows[1].beneficiaries).toEqual([]);
    expect(rows[2].notes[0]).toContain("Solo Luis puede registrar");
  });
  it("leaves invalid data empty and keeps what was written", () => {
    expect(read(head + ";31/02/2026;S/ 20;euros;;")[0]).toMatchObject({
      description: "",
      spentOn: "",
      amountText: "S/ 20",
      amountMinor: "",
      currency: "",
    });
  });
});
