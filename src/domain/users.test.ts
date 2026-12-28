import { expect, test } from "vitest";
import {
  loginName,
  normalizePhone,
  proposedUsername,
  weakPin,
} from "./users.ts";

test("el usuario propuesto es nombre y apellido, sin tildes", () => {
  expect(proposedUsername("Hugo Ríos")).toBe("hugo_rios");
  expect(proposedUsername("  Íñigo   Peña Ríos ")).toBe("inigo_pena");
  expect(proposedUsername("Ana María Ríos Paz")).toBe("ana_rios");
  expect(proposedUsername("Zoé")).toBe("zoe");
  expect(proposedUsername("李")).toBe("");
});
test("reconoce el celular con o sin código de país", () => {
  for (const value of ["900 000 101", "51900000101", "+51 900-000-101"])
    expect(normalizePhone(value)).toBe("+51900000101");
  expect(normalizePhone("+34 600 000 101")).toBe("+34600000101");
  for (const value of ["", "12345", "+51 90000010", "hugo_rios", "100000101"])
    expect(normalizePhone(value)).toBeNull();
});
test("se entra con usuario o celular", () => {
  expect(loginName(" Hugo_Rios ")).toEqual({
    phone: null,
    username: "hugo_rios",
  });
  expect(loginName("900000101")).toEqual({
    phone: "+51900000101",
    username: null,
  });
  expect(loginName("a b")).toBeNull();
});
test("rechaza los PIN fáciles de adivinar", () => {
  for (const pin of ["000101", "900000", "111111", "123456", "654321"])
    expect(weakPin(pin, "+51900000101")).toBe(true);
  expect(weakPin("482913", "+51900000101")).toBe(false);
  expect(weakPin("482913", null)).toBe(false);
});
