import { describe, expect, it } from "vitest";
import {
  cutReceipts,
  groupFiles,
  lookAlike,
  readingSummary,
} from "./file-reading";

const photo = (n: number, bytes = 100) => ({
  n,
  kind: "image",
  name: `foto${n}.jpg`,
  bytes,
});
const found = (id: string, files: number[], over = {}) => ({
  id,
  files,
  description: "Taxi",
  spentOn: "2026-12-26",
  amount: "10.00",
  currency: "PEN",
  items: 0,
  incomplete: false,
  ...over,
});

describe("lectura de archivos por grupos", () => {
  it("agrupa en orden sin pasar la cantidad ni el peso", () => {
    const files = [1, 2, 3, 4, 5].map((n) => photo(n));
    const sizes = (limit: { files: number; bytes: number }) =>
      groupFiles(files, limit).map((group) => group.map((file) => file.n));
    expect(sizes({ files: 4, bytes: 1000 })).toEqual([[1, 2, 3, 4], [5]]);
    expect(sizes({ files: 4, bytes: 250 })).toEqual([[1, 2], [3, 4], [5]]);
    // One that fills the limit travels alone, and none is lost.
    expect(
      groupFiles([photo(1), photo(2, 300), photo(3)], {
        files: 4,
        bytes: 300,
      }).map((group) => group.length),
    ).toEqual([1, 1, 1]);
    expect(groupFiles([], { files: 4, bytes: 1 })).toEqual([]);
  });

  it("vuelve a juntar una boleta que quedó entre dos grupos", () => {
    const groups = [
      [photo(1), photo(2)],
      [photo(3), photo(4)],
    ];
    expect(
      cutReceipts(groups, [
        found("a", [1]),
        found("b", [2], { incomplete: true }),
        found("c", [3]),
      ]),
    ).toEqual([{ files: [2, 3], ids: ["b", "c"] }]);
    expect(cutReceipts(groups, [found("b", [2]), found("c", [3])])).toEqual([]);
    expect(cutReceipts(groups, [found("c", [3])])).toEqual([
      { files: [2, 3], ids: ["c"] },
    ]);
    // Another receipt in the first photo is read again, not repeated.
    expect(
      cutReceipts(groups, [
        found("a", [1]),
        found("b", [1, 2], { incomplete: true }),
        found("c", [3]),
      ]),
    ).toEqual([{ files: [1, 2, 3], ids: ["a", "b", "c"] }]);
    expect(
      cutReceipts(
        [[photo(1)], [{ ...photo(2), kind: "pdf" }]],
        [found("a", [1], { incomplete: true })],
      ),
    ).toEqual([]);
  });

  it("señala gastos iguales de archivos distintos y no los del mismo", () => {
    const ids = (list: ReturnType<typeof found>[]) =>
      lookAlike(list).map((group) => group.map((one) => one.id));
    expect(
      ids([
        found("a", [1]),
        found("b", [2], { amount: "10" }),
        found("c", [3], { amount: "11.00" }),
      ]),
    ).toEqual([["a", "b"]]);
    expect(ids([found("a", [1]), found("b", [1])])).toEqual([]);
    expect(
      ids([
        found("a", [1], { spentOn: "" }),
        found("b", [2], { spentOn: "" }),
        found("c", []),
        found("d", [3], { currency: "USD" }),
        found("e", [4]),
      ]),
    ).toEqual([]);
  });

  it("resume toda la lectura y dice lo que quedó sin gastos", () => {
    const read = [1, 2, 3].map((n) => photo(n));
    expect(
      readingSummary({
        read,
        total: 3,
        found: [found("a", [1, 2])],
        doubts: ["Listo.", "Dejé fuera un abono.", "Dejé fuera un abono."],
      }),
    ).toBe(
      "Leí los 3 archivos y encontré 1 gasto. Junté los archivos que eran de un mismo gasto. Sin gastos: foto3.jpg. Dejé fuera un abono.",
    );
    expect(
      readingSummary({
        read,
        total: 5,
        found: [found("a", [])],
        doubts: [],
      }),
    ).toBe("Leí 3 de 5 archivos y encontré 1 gasto.");
    expect(readingSummary({ read, total: 3, found: [], doubts: [] })).toBe(
      "Leí los 3 archivos y no encontré gastos.",
    );
  });
});
