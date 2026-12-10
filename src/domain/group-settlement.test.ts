import { describe, expect, it } from "vitest";
import type { PaymentContext } from "../server/payment-repository";
import { groupSettlementBooks } from "./group-settlement";

const contextFor = (
  edges: [string, string, string, "PEN" | "USD"][],
): PaymentContext => ({
  actor: { id: "actor", role: "participant", participantId: "a" },
  ledgerVersion: 1,
  configuration: { mode: "separate" },
  configurationChosenBy: "admin",
  participants: ["a", "b", "c"],
  payments: [],
  expenses: edges.map(
    ([senderId, receiverId, amountMinor, currency], index) => ({
      id: `expense-${index}`,
      payerId: receiverId,
      amountMinor,
      currency,
      description: `Gasto ${index}`,
      spentOn: "2026-10-29",
      state: "active",
      source: "manual",
      version: 1,
      splits: [{ participantId: senderId, amountMinor }],
    }),
  ),
  positions: edges.map(
    ([senderId, receiverId, amountMinor, currency], index) => ({
      expenseId: `expense-${index}`,
      senderId,
      receiverId,
      amountMinor,
      currency,
      confirmedMinor: "0",
      pendingMinor: "0",
      remainingMinor: amountMinor,
      description: `Gasto ${index}`,
      spentOn: "2026-10-29",
    }),
  ),
});
describe("Resumen consolidado del grupo", () => {
  it("explica los pendientes exactos y reduce el ciclo de tres personas a dos transferencias", () => {
    const context = contextFor([
      ["a", "b", "10000", "PEN"],
      ["b", "c", "15000", "PEN"],
      ["c", "a", "8000", "PEN"],
    ]);
    const book = groupSettlementBooks(context).PEN;
    expect(
      book.rows.map((row) => [
        row.participantId,
        row.receivableMinor,
        row.payableMinor,
        row.balanceMinor,
      ]),
    ).toEqual([
      ["a", 8000n, 10000n, -2000n],
      ["b", 10000n, 15000n, -5000n],
      ["c", 15000n, 8000n, 7000n],
    ]);
    expect(book.transfers).toEqual([
      { senderId: "a", receiverId: "c", currency: "PEN", amountMinor: 2000n },
      { senderId: "b", receiverId: "c", currency: "PEN", amountMinor: 5000n },
    ]);
    for (const row of book.rows) {
      expect(
        row.receivables.reduce((total, item) => total + item.amountMinor, 0n),
      ).toBe(row.receivableMinor);
      expect(
        row.payables.reduce((total, item) => total + item.amountMinor, 0n),
      ).toBe(row.payableMinor);
    }
    expect(book.blocked).toBe(false);
    expect(book.minimumProven).toBe(true);
  });
  it("mantiene un crédito de efectivo confirmado pendiente de aplicar sin recontar el pago", () => {
    const context = contextFor([
      ["a", "b", "10000", "PEN"],
      ["b", "c", "15000", "PEN"],
      ["c", "a", "8000", "PEN"],
    ]);
    context.payments = [
      {
        id: "cash",
        senderId: "a",
        receiverId: "c",
        currency: "PEN",
        amountMinor: "2000",
        state: "confirmed",
        version: 1,
        createdBy: "actor",
        confirmedBy: "actor",
        rejectedBy: null,
        voidedBy: null,
        voidReason: null,
        groupEventId: "group",
      },
    ];
    context.groupCredits = [
      {
        eventId: "group",
        senderId: "c",
        receiverId: "a",
        currency: "PEN",
        amountMinor: "2000",
      },
    ];
    const book = groupSettlementBooks(context).PEN;
    expect(
      book.rows.find((row) => row.participantId === "a")?.balanceMinor,
    ).toBe(0n);
    expect(
      book.rows
        .find((row) => row.participantId === "a")
        ?.receivables.find((item) => item.kind === "credit")?.amountMinor,
    ).toBe(2000n);
    expect(book.transfers).toEqual([
      { senderId: "b", receiverId: "c", currency: "PEN", amountMinor: 5000n },
    ]);
    expect(book.blocked).toBe(false);
  });
  it("no confunde un ciclo pendiente de consolidar con un cierre sin obligaciones", () => {
    const context = contextFor([
      ["a", "b", "100", "PEN"],
      ["b", "c", "100", "PEN"],
      ["c", "a", "100", "PEN"],
    ]);
    context.groupCycles = [
      { currency: "PEN", participantIds: ["a", "b", "c"] },
    ];
    const book = groupSettlementBooks(context).PEN;
    expect(book.rows.every((row) => row.balanceMinor === 0n)).toBe(true);
    expect(book.transfers).toEqual([]);
    expect(book.needsConsolidation).toBe(true);
    expect(book.visible).toBe(true);
    expect(book.eligibleForZeroConsolidation).toEqual(["a", "b", "c"]);
    expect(groupSettlementBooks(contextFor([])).PEN.needsConsolidation).toBe(
      false,
    );
  });
  it("separa monedas y bloquea solo la moneda con reservas o conciliación", () => {
    const context = contextFor([
      ["a", "b", "10000", "PEN"],
      ["a", "c", "9007199254740993", "USD"],
    ]);
    context.payments = [
      {
        id: "pending",
        senderId: "a",
        receiverId: "b",
        currency: "PEN",
        amountMinor: "1000",
        state: "pending",
        version: 1,
        createdBy: "actor",
        confirmedBy: null,
        rejectedBy: null,
        voidedBy: null,
        voidReason: null,
      },
    ];
    context.positions![0].remainingMinor = "9000";
    context.positions![0].pendingMinor = "1000";
    const books = groupSettlementBooks(context);
    expect(books.PEN.blockReasons).toContain("pending");
    expect(books.USD.blocked).toBe(false);
    expect(books.USD.transfers[0].amountMinor).toBe(9007199254740993n);
    expect(
      books.USD.rows.reduce((total, row) => total + row.balanceMinor, 0n),
    ).toBe(0n);
  });
  it("expone una discrepancia como ajuste por revisar y conserva la atribución original", () => {
    const context = contextFor([["a", "b", "10000", "PEN"]]);
    context.positions![0].remainingMinor = "9000";
    const book = groupSettlementBooks(context).PEN;
    expect(book.blockReasons).toContain("mismatch");
    expect(
      book.rows
        .find((row) => row.participantId === "a")
        ?.payables.some((item) => item.kind === "adjustment"),
    ).toBe(true);
    expect(
      book.rows.find((row) => row.participantId === "a")?.balanceMinor,
    ).toBe(-10000n);
  });
});
