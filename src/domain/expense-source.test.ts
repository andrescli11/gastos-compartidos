import { describe, expect, it } from "vitest";
import {
  boughtIn,
  cleanBank,
  cleanConcept,
  conceptKey,
  guessPlace,
  suggestName,
  validBank,
  type Hint,
} from "./expense-source";

const hint = (values: Partial<Hint>): Hint => ({
  place: null,
  concept: null,
  recipient: null,
  name: null,
  ...values,
});
const caleta = hint({ place: "La Caleta", concept: "IZI*LACALETA 0012" });
const spentOn = "2026-12-29";

describe("bank concept", () => {
  it("ignores what changes between purchases of the same place", () => {
    for (const concept of [
      "IZI*LACALETA 0012",
      "izi* La Caleta",
      "COMPRA IZI*LA CALETA 998877 LIMA PE",
    ])
      expect(conceptKey(concept)).toBe("lacaleta");
    for (const nothing of ["YAPE", "COMPRA POS 123456", "", null])
      expect(conceptKey(nothing)).toBe("");
  });
  it("reads as a name", () => {
    expect(cleanConcept("IZI*LA CALETA DEL MAR 0012")).toBe(
      "La Caleta del Mar",
    );
    expect(cleanConcept("VISA COMPRA 4433")).toBe("");
  });
});

describe("place", () => {
  it("is filled when the same concept always was one place", () => {
    expect(guessPlace({ concept: "IZI*LA CALETA 77" }, [caleta])).toEqual({
      place: "La Caleta",
      sure: true,
    });
    expect(
      guessPlace({ recipient: "Rosa M." }, [
        hint({ place: "Bodega Rosita", recipient: "ROSA M" }),
      ]),
    ).toEqual({ place: "Bodega Rosita", sure: true });
  });
  it("is only asked when the concept is similar or new", () => {
    expect(
      guessPlace({ concept: "IZI*LA CALETA MIRAFLORES" }, [caleta]),
    ).toEqual({ place: "La Caleta", sure: false });
    expect(guessPlace({ concept: "NIUBIZ*EL BUCHE" }, [caleta])).toEqual({
      place: "El Buche",
      sure: false,
    });
  });
  it("is not guessed from two places or from nothing", () => {
    expect(
      guessPlace({ concept: "IZI*LACALETA" }, [
        caleta,
        hint({ place: "La Caleta Norte", concept: "IZI*LACALETA" }),
      ]),
    ).toBeNull();
    expect(guessPlace({ concept: "YAPE" }, [caleta])).toBeNull();
    expect(guessPlace({ recipient: "Hugo" }, [caleta])).toBeNull();
    expect(guessPlace(undefined, [caleta])).toBeNull();
  });
});

describe("name", () => {
  it("always exists, from the best to the last resort", () => {
    const bank = { recipient: "Rosa M.", method: "Yape" };
    const name = (values: object, hints: Hint[] = []) =>
      suggestName({ spentOn, ...values }, hints);
    expect(name({ what: "Almuerzo", place: "La Caleta", bank })).toBe(
      "Almuerzo en La Caleta",
    );
    expect(name({ what: "Cena La Caleta", place: "La caleta" })).toBe(
      "Cena La Caleta",
    );
    expect(name({ place: "La Caleta", bank })).toBe("La Caleta");
    expect(name({ bank })).toBe("Yape a Rosa M.");
    expect(name({ bank: { concept: "IZI*EL BUCHE" } })).toBe("El Buche");
    expect(name({ bank: { concept: "POS 1" } })).toBe("Gasto del 29 dic.");
    expect(name({ spentOn: "" })).toBe("Gasto sin nombre");
  });
  it("is the usual one only when it was written twice", () => {
    const once = [hint({ place: "La Caleta", name: "Almuerzo de equipo" })];
    const expense = { place: "la caleta", spentOn };
    expect(suggestName(expense, once)).toBe("la caleta");
    expect(suggestName(expense, [...once, ...once])).toBe("Almuerzo de equipo");
  });
  it("gives back what was bought", () => {
    const expense = { place: "La Caleta", spentOn };
    expect(boughtIn("Almuerzo en La Caleta", expense, [])).toBe("Almuerzo");
    expect(boughtIn("La Caleta", expense, [])).toBe("");
    expect(boughtIn("Taxi", { spentOn }, [])).toBe("Taxi");
  });
});

describe("bank data", () => {
  it("never keeps a card or an account", () => {
    expect(
      cleanBank({
        concept: " IZI*LACALETA  4111 1111 1111 1234 ",
        time: "9:05 p. m.",
        operation: "0012345",
        note: "",
      }),
    ).toEqual({
      concept: "IZI*LACALETA ••••1234",
      time: "21:05",
      operation: "0012345",
    });
    expect(cleanBank({ time: "25:00", note: null })).toBeUndefined();
    expect(validBank({ concept: "4111-1111-1111-1234" })).toBe(false);
    expect(validBank({ concept: "IZI*LACALETA" })).toBe(true);
    for (const wrong of [{}, null, [], { other: "x" }, { note: " " }])
      expect(validBank(wrong)).toBe(false);
  });
});
