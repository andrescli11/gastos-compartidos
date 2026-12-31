import { expect, test, type Page } from "@playwright/test";
import type { ExpenseRecord } from "../src/server/expense-repository";
import type {
  PaymentContext,
  GroupSettlementEvent,
} from "../src/server/payment-repository";

const csrf = "A".repeat(43);
const participants = [
  { id: "a", displayName: "Ana" },
  { id: "b", displayName: "Bruno" },
  { id: "c", displayName: "Carla" },
  { id: "d", displayName: "Diego" },
  { id: "e", displayName: "Elena" },
  { id: "f", displayName: "Fabio" },
  { id: "g", displayName: "Gina" },
];
function session(participantId: string | null = "a", role = "participant") {
  return { role, participantId, participants, csrfToken: csrf };
}
function expense(
  id: string,
  payerId: string,
  beneficiary: string,
  amountMinor: string,
  currency: "PEN" | "USD" = "PEN",
): ExpenseRecord {
  return {
    id,
    payerId,
    description: `Gasto ${id}`,
    spentOn: "2026-10-30",
    currency,
    amountMinor,
    source: "manual",
    state: "active",
    version: 1,
    splits: [{ participantId: beneficiary, amountMinor }],
  };
}
function initialContext(
  participantId: string | null = "a",
  role: "participant" | "admin" = "participant",
): PaymentContext {
  const expenses = [
    expense("uno", "b", "a", "10000"),
    expense("dos", "c", "b", "15000"),
    expense("tres", "a", "c", "8000"),
    expense("dolares", "b", "a", "12345", "USD"),
  ];
  return {
    actor: { id: "actor", role, participantId },
    ledgerVersion: 7,
    configuration: { mode: "separate" },
    configurationChosenBy: "admin",
    participants: participants.map((p) => p.id),
    expenses,
    payments: [],
    bilateralEvents: [],
    positions: expenses.map((e) => ({
      expenseId: e.id,
      senderId: e.splits[0].participantId,
      receiverId: e.payerId,
      currency: e.currency,
      amountMinor: e.amountMinor,
      confirmedMinor: "0",
      pendingMinor: "0",
      remainingMinor: e.amountMinor,
      description: e.description,
      spentOn: e.spentOn,
    })),
    reconciliationRequired: [],
    groupEvents: [],
    groupCredits: [],
    groupApplications: [],
    groupCycles: [],
  };
}
function snapshot(context = initialContext()) {
  const balances = {
    PEN: new Map<string, bigint>(),
    USD: new Map<string, bigint>(),
  };
  for (const e of context.expenses) {
    const book = balances[e.currency];
    book.set(e.payerId, (book.get(e.payerId) ?? 0n) + BigInt(e.amountMinor));
    for (const s of e.splits)
      book.set(
        s.participantId,
        (book.get(s.participantId) ?? 0n) - BigInt(s.amountMinor),
      );
  }
  for (const p of context.payments)
    if (p.state === "confirmed") {
      const book = balances[p.currency];
      book.set(
        p.senderId,
        (book.get(p.senderId) ?? 0n) + BigInt(p.amountMinor),
      );
      book.set(
        p.receiverId,
        (book.get(p.receiverId) ?? 0n) - BigInt(p.amountMinor),
      );
    }
  return {
    context,
    warnings: [],
    summary: {
      ledgerVersion: context.ledgerVersion,
      configurationChosen: !!context.configurationChosenBy,
      configuration: context.configuration,
      originalExpenseTotals: { PEN: "33000", USD: "12345" },
      pendingCount: context.payments.filter((p) => p.state === "pending")
        .length,
      confirmedCount: context.payments.filter((p) => p.state === "confirmed")
        .length,
      configurationLocked: context.payments.some(
        (p) => p.state === "confirmed",
      ),
      closed: false,
      books: Object.fromEntries(
        (["PEN", "USD"] as const).map((currency) => [
          currency,
          {
            totalMinor: currency === "PEN" ? "33000" : "12345",
            balances: context.participants.map((participantId) => ({
              participantId,
              amountMinor: (
                balances[currency].get(participantId) ?? 0n
              ).toString(),
            })),
            transfers: [],
            minimumProven: true,
          },
        ]),
      ),
    },
  };
}
async function mock(page: Page, context = initialContext()) {
  await page.route("**/api/session", (r) =>
    r.fulfill({
      json: session(context.actor.participantId, context.actor.role),
    }),
  );
  await page.route("**/api/payments", (r) =>
    r.fulfill({ json: snapshot(context) }),
  );
}
const panel = (page: Page) =>
  page.getByRole("region", { name: "Saldos consolidados", exact: true });
const payments = (page: Page) =>
  page.getByRole("region", { name: "Pagos consolidados", exact: true });
async function openGroup(page: Page) {
  await page
    .getByRole("navigation", { name: "Vistas de saldos", exact: true })
    .getByRole("button", { name: "Consolidado", exact: true })
    .click();
  await expect(panel(page)).toBeVisible();
}
function transfer(page: Page, sender: string, receiver: string) {
  return payments(page)
    .locator(".group-transfer")
    .filter({ hasText: sender })
    .filter({ hasText: receiver });
}
function firstGroupEvent(): GroupSettlementEvent {
  return {
    id: "group-event",
    paymentId: "group-payment",
    kind: "payment",
    senderId: "a",
    receiverId: "c",
    currency: "PEN",
    amountMinor: "2000",
    state: "confirmed",
    version: 1,
    paidOn: "2026-11-01",
    createdAt: "2026-12-09T12:00:00Z",
    actorParticipantId: "a",
    involvedParticipants: ["a", "b", "c"],
    sources: initialContext()
      .expenses.filter((e) => e.currency === "PEN")
      .map((e) => ({
        expenseId: e.id,
        version: e.version,
        description: e.description,
        spentOn: e.spentOn,
      })),
    allocations: [
      {
        eventId: "group-event",
        expenseId: "uno",
        senderId: "a",
        receiverId: "b",
        currency: "PEN",
        amountMinor: "2000",
      },
      {
        eventId: "group-event",
        expenseId: "dos",
        senderId: "b",
        receiverId: "c",
        currency: "PEN",
        amountMinor: "2000",
      },
    ],
  };
}
function withHistory(
  participantId: string | null = "c",
  role: "participant" | "admin" = "participant",
) {
  const context = initialContext(participantId, role),
    event = firstGroupEvent();
  context.ledgerVersion = 8;
  context.groupEvents = [event];
  context.groupApplications = event.allocations;
  context.positions = context.positions!.map((p) =>
    event.allocations.some((a) => a.expenseId === p.expenseId)
      ? {
          ...p,
          confirmedMinor: "2000",
          remainingMinor: (BigInt(p.amountMinor) - 2000n).toString(),
        }
      : p,
  );
  context.payments = [
    {
      id: event.paymentId!,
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
      groupEventId: event.id,
      paidOn: event.paidOn,
      createdAt: event.createdAt,
    },
  ];
  return context;
}

function zeroContext(participantId = "a") {
  const context = initialContext(participantId);
  context.expenses = [
    expense("cycle1", "b", "a", "100"),
    expense("cycle2", "c", "b", "100"),
    expense("cycle3", "a", "c", "100"),
  ];
  context.positions = context.expenses.map((e) => ({
    expenseId: e.id,
    senderId: e.splits[0].participantId,
    receiverId: e.payerId,
    currency: e.currency,
    amountMinor: e.amountMinor,
    confirmedMinor: "0",
    pendingMinor: "0",
    remainingMinor: e.amountMinor,
    description: e.description,
    spentOn: e.spentOn,
  }));
  context.groupCycles = [{ currency: "PEN", participantIds: ["a", "b", "c"] }];
  return context;
}

test("Consolidado conserva URL/moneda y explica ambos importes de cada persona por teclado", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/pagos");
  const nav = page.getByRole("navigation", {
    name: "Vistas de saldos",
    exact: true,
  });
  await expect(
    nav.getByRole("button", { name: "Por persona", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".settlement-pair-list")).not.toContainText(
    "Liquidación con",
  );
  await openGroup(page);
  await expect(page).toHaveURL(/vista=consolidado/);
  const summary = panel(page).getByRole("table", {
    name: "Resumen de saldos",
    exact: true,
  });
  await expect(summary.getByRole("columnheader")).toHaveText([
    "Persona",
    "Por cobrar",
    "Por pagar",
    "Saldo final",
  ]);
  const ana = summary.getByRole("row").filter({ hasText: "Ana" });
  await expect(ana).toContainText("80.00");
  await expect(ana).toContainText("100.00");
  await expect(ana).toContainText("Debe");
  await expect(ana).toContainText("20.00");
  for (const kind of ["cobrar", "pagar"] as const) {
    const button = ana.getByRole("button", {
      name: `Ver detalle por ${kind} de Ana`,
      exact: true,
    });
    await button.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveCount(1);
    await expect(
      dialog.getByRole("heading", { name: `Por ${kind} de Ana`, exact: true }),
    ).toBeVisible();
    await expect(dialog).toContainText(
      kind === "cobrar" ? "Gasto tres" : "Gasto uno",
    );
    await expect(dialog).toContainText("30/10/2026");
    await expect(dialog).toContainText(kind === "cobrar" ? "Carla" : "Bruno");
    await expect(dialog).toContainText(kind === "cobrar" ? "80.00" : "100.00");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(button).toBeFocused();
  }
  await panel(page)
    .getByRole("button", { name: "Dólares (USD)", exact: true })
    .click();
  await expect(page).toHaveURL(/moneda=USD/);
  await page.reload();
  await expect(
    nav.getByRole("button", { name: "Consolidado", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    panel(page).getByRole("button", { name: "Dólares (USD)", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(payments(page)).toContainText("123.45");
  await expect(
    page.getByRole("button", { name: "Ver cuentas originales", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

for (const identity of ["a", "c", "admin"] as const)
  test(`pagos consolidados muestran acciones solo a implicados: ${identity}`, async ({
    page,
  }) => {
    const context = initialContext(
      identity === "admin" ? null : identity,
      identity === "admin" ? "admin" : "participant",
    );
    await mock(page, context);
    await page.goto("/pagos?vista=consolidado&moneda=PEN");
    const own = transfer(page, "Ana", "Carla"),
      other = transfer(page, "Bruno", "Carla");
    await expect(own).toHaveCount(1);
    await expect(other).toHaveCount(1);
    await expect(own).toContainText("20.00");
    await expect(other).toContainText("50.00");
    const label = identity === "c" ? "Registrar cobro" : "Registrar pago";
    await expect(
      own.getByRole("button", { name: label, exact: true }),
    ).toBeEnabled();
    if (identity === "a")
      await expect(other.getByRole("button")).toHaveCount(0);
    else
      await expect(
        other.getByRole("button", { name: label, exact: true }),
      ).toBeEnabled();
  });

test("un pago consolidado exige modal y envía fecha, saldo vigente y clave idempotente", async ({
  page,
}) => {
  await mock(page);
  const commands: { body: Record<string, unknown>; key?: string }[] = [];
  await page.route("**/api/payments", (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: snapshot() });
    expect(r.request().headers()["x-csrf-token"]).toBe(csrf);
    commands.push({
      body: r.request().postDataJSON(),
      key: r.request().headers()["idempotency-key"],
    });
    return r.fulfill({
      json: {
        eventId: "group-event",
        paymentId: "group-payment",
        ledgerVersion: 8,
      },
    });
  });
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  const trigger = transfer(page, "Ana", "Carla").getByRole("button", {
    name: "Registrar pago",
    exact: true,
  });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCount(1);
  await expect(
    dialog.getByRole("heading", {
      name: "Registrar pago consolidado",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByLabel("Fecha del pago (opcional)", { exact: true }),
  ).toHaveValue("");
  await dialog
    .getByLabel("Fecha del pago (opcional)", { exact: true })
    .fill("2026-11-01");
  expect(commands).toHaveLength(0);
  await dialog.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(trigger).toBeFocused();
  expect(commands).toHaveLength(0);
  await trigger.click();
  await dialog
    .getByLabel("Fecha del pago (opcional)", { exact: true })
    .fill("2026-11-01");
  await dialog
    .getByRole("button", { name: "Confirmar pago consolidado", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(commands[0].body).toEqual({
    operation: "group-settle",
    senderId: "a",
    receiverId: "c",
    currency: "PEN",
    amountMinor: "2000",
    expectedLedgerVersion: 7,
    paidOn: "2026-11-01",
  });
});

test("un pago consolidado puede ser por una parte", async ({ page }) => {
  await mock(page);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: snapshot() });
    commands.push(r.request().postDataJSON());
    return r.fulfill({ json: {} });
  });
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await transfer(page, "Ana", "Carla")
    .getByRole("button", { name: "Registrar pago", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Otro monto").check();
  await dialog.getByLabel("Monto pagado (S/)").fill("7.25");
  await expect(dialog).toContainText("Quedarán pendientes S/ 12.75.");
  await dialog
    .getByRole("button", { name: "Confirmar pago consolidado", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    operation: "group-settle",
    amountMinor: "725",
  });
});

test("un cobro consolidado lo declara el receptor sin confirmación posterior", async ({
  page,
}) => {
  const context = initialContext("c");
  await mock(page, context);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: snapshot(context) });
    commands.push(r.request().postDataJSON());
    return r.fulfill({ json: { eventId: "group-event", ledgerVersion: 8 } });
  });
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await transfer(page, "Ana", "Carla")
    .getByRole("button", { name: "Registrar cobro", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", {
      name: "Registrar cobro consolidado",
      exact: true,
    }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Confirmar cobro consolidado", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toEqual([
    {
      operation: "group-settle",
      senderId: "a",
      receiverId: "c",
      currency: "PEN",
      amountMinor: "2000",
      expectedLedgerVersion: 7,
    },
  ]);
  await expect(
    page.getByRole("button", { name: "Confirmar recepción", exact: true }),
  ).toHaveCount(0);
});

test("grupo incierto mantiene vista, versión y clave tras recarga y cuota", async ({
  page,
}) => {
  await mock(page);
  const attempts: { key?: string; body: unknown }[] = [];
  await page.route("**/api/payments", (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: snapshot() });
    attempts.push({
      key: r.request().headers()["idempotency-key"],
      body: r.request().postDataJSON(),
    });
    return r.fulfill(
      attempts.length < 3
        ? {
            status: attempts.length === 1 ? 503 : 429,
            json: { error: "Temporal" },
          }
        : { json: { eventId: "group-event", ledgerVersion: 8 } },
    );
  });
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await transfer(page, "Ana", "Carla")
    .getByRole("button", { name: "Registrar pago", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirmar pago consolidado", exact: true })
    .click();
  const retry = page.getByRole("dialog").getByRole("button", {
    name: "Reintentar la misma operación",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Vistas de saldos", exact: true })
      .getByRole("button", { name: "Por persona", exact: true }),
  ).toBeDisabled();
  await page.reload();
  await expect(retry).toBeVisible();
  expect(attempts).toHaveLength(1);
  await expect(panel(page)).toBeVisible();
  await retry.click();
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(attempts).toHaveLength(3);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[2]).toEqual(attempts[0]);
});

for (const status of [401, 409] as const)
  test(`rechazo ${status} limpia revisión de grupo y exige estado actual`, async ({
    page,
  }) => {
    await mock(page);
    let posts = 0;
    await page.route("**/api/payments", (r) => {
      if (r.request().method() === "GET")
        return r.fulfill({ json: snapshot() });
      posts++;
      return r.fulfill({
        status,
        json:
          status === 409
            ? { error: "Los datos cambiaron.", code: "STALE_VERSION" }
            : { error: "La sesión terminó." },
      });
    });
    await page.goto("/pagos?vista=consolidado&moneda=PEN");
    await transfer(page, "Ana", "Carla")
      .getByRole("button", { name: "Registrar pago", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Confirmar pago consolidado", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(posts).toBe(1);
    if (status === 401) {
      await expect(panel(page)).toHaveCount(0);
      await expect(page.locator(".trip-header")).toHaveCount(0);
    } else {
      await expect(panel(page)).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Reintentar la misma operación",
          exact: true,
        }),
      ).toHaveCount(0);
    }
  });

for (const identity of ["a", "c", "admin"] as const)
  test(`historial conserva fechas y permite negar solo al receptor/admin: ${identity}`, async ({
    page,
  }) => {
    const context = withHistory(
      identity === "admin" ? null : identity,
      identity === "admin" ? "admin" : "participant",
    );
    await mock(page, context);
    let posts = 0;
    await page.route("**/api/payments", (r) => {
      if (r.request().method() === "GET")
        return r.fulfill({ json: snapshot(context) });
      posts++;
      expect(r.request().postDataJSON()).toEqual({
        operation: "group-deny",
        id: "group-event",
        expectedPaymentVersion: 1,
        expectedLedgerVersion: 8,
      });
      context.groupEvents![0].state = "rejected";
      context.groupEvents![0].version = 2;
      context.groupApplications = [];
      context.payments[0].state = "rejected";
      context.positions = initialContext().positions;
      context.ledgerVersion = 9;
      return r.fulfill({ json: { eventId: "group-event", ledgerVersion: 9 } });
    });
    await page.goto("/pagos?vista=consolidado&moneda=PEN");
    await panel(page)
      .getByRole("button", { name: "Ver pago consolidado", exact: true })
      .click();
    const detail = page.getByRole("dialog");
    await expect(
      detail.getByRole("heading", {
        name: {
          a: "Pagaste a Carla",
          c: "Ana te pagó",
          admin: "Ana pagó a Carla",
        }[identity],
        exact: true,
      }),
    ).toBeVisible();
    await expect(detail).toContainText("30/10/2026");
    await expect(detail).toContainText("01/11/2026");
    const deny = detail.getByRole("button", {
      name: "Marcar como no recibido",
      exact: true,
    });
    if (identity === "a") {
      await expect(deny).toHaveCount(0);
      expect(posts).toBe(0);
    } else {
      await deny.click();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await expect(
        page.getByRole("dialog").getByRole("heading", {
          name: "Revisar pago no recibido",
          exact: true,
        }),
      ).toBeVisible();
      expect(posts).toBe(0);
      await page
        .getByRole("dialog")
        .getByRole("button", {
          name: "Confirmar pago no recibido",
          exact: true,
        })
        .click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(posts).toBe(1);
      await expect(transfer(page, "Ana", "Carla")).toContainText("20.00");
      await expect(panel(page)).toContainText("Pago no recibido");
    }
  });

test("ciclos sin efectivo necesitan consolidación explícita y nunca crean pago cero", async ({
  page,
}) => {
  const context = zeroContext();
  await mock(page, context);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: snapshot(context) });
    commands.push(r.request().postDataJSON());
    return r.fulfill({ json: { eventId: "zero-event", ledgerVersion: 8 } });
  });
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await expect(payments(page).locator(".group-transfer")).toHaveCount(0);
  expect(commands).toHaveLength(0);
  await panel(page)
    .getByRole("button", { name: "Consolidar saldos", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", {
      name: "Consolidar saldos sin transferencia",
      exact: true,
    }),
  ).toBeVisible();
  await expect(dialog).not.toContainText("Fecha del pago");
  await dialog
    .getByRole("button", { name: "Consolidar saldos", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toEqual([
    {
      operation: "group-consolidate",
      currency: "PEN",
      expectedLedgerVersion: 7,
    },
  ]);
});

test("reservas pendientes bloquean solo su moneda", async ({ page }) => {
  const context = initialContext();
  context.payments = [
    {
      id: "pending",
      senderId: "b",
      receiverId: "c",
      currency: "PEN",
      amountMinor: "100",
      state: "pending",
      version: 1,
      createdBy: "other",
      confirmedBy: null,
      rejectedBy: null,
      voidedBy: null,
      voidReason: null,
    },
  ];
  context.positions = context.positions!.map((p) =>
    p.expenseId === "dos" ? { ...p, pendingMinor: "100" } : p,
  );
  await mock(page, context);
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await expect(
    transfer(page, "Ana", "Carla").getByRole("button", {
      name: "Registrar pago",
      exact: true,
    }),
  ).toBeDisabled();
  await panel(page)
    .getByRole("button", { name: "Dólares (USD)", exact: true })
    .click();
  await expect(
    transfer(page, "Ana", "Bruno").getByRole("button", {
      name: "Registrar pago",
      exact: true,
    }),
  ).toBeEnabled();
});

test("una persona fuera del ciclo consulta el consolidado pero no lo registra", async ({
  page,
}) => {
  await mock(page, zeroContext("g"));
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await expect(panel(page)).toContainText("Neto cero");
  await expect(
    panel(page).getByRole("button", { name: "Consolidar saldos", exact: true }),
  ).toHaveCount(0);
  await expect(payments(page).locator(".group-transfer")).toHaveCount(0);
});

test("una consolidación sin efectivo se revierte por un implicado sin crear pagos", async ({
  page,
}) => {
  const context = zeroContext("b");
  const event: GroupSettlementEvent = {
    id: "zero-event",
    paymentId: null,
    kind: "consolidation",
    senderId: null,
    receiverId: null,
    currency: "PEN",
    amountMinor: "0",
    state: "confirmed",
    version: 1,
    paidOn: "2026-11-01",
    createdAt: "2026-12-09T12:00:00Z",
    actorParticipantId: "a",
    involvedParticipants: ["a", "b", "c"],
    sources: context.expenses.map((e) => ({
      expenseId: e.id,
      version: e.version,
      description: e.description,
      spentOn: e.spentOn,
    })),
    allocations: context.positions!.map((p) => ({
      eventId: "zero-event",
      expenseId: p.expenseId,
      senderId: p.senderId,
      receiverId: p.receiverId,
      currency: p.currency,
      amountMinor: p.amountMinor,
    })),
  };
  context.ledgerVersion = 8;
  context.groupEvents = [event];
  context.groupApplications = event.allocations;
  context.groupCycles = [];
  context.positions = context.positions!.map((p) => ({
    ...p,
    confirmedMinor: p.amountMinor,
    remainingMinor: "0",
  }));
  await mock(page, context);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: snapshot(context) });
    commands.push(r.request().postDataJSON());
    context.groupEvents![0].state = "rejected";
    context.ledgerVersion = 9;
    context.groupApplications = [];
    context.positions = zeroContext().positions;
    context.groupCycles = zeroContext().groupCycles;
    return r.fulfill({ json: { eventId: "zero-event", ledgerVersion: 9 } });
  });
  await page.goto("/pagos?vista=consolidado&moneda=PEN");
  await panel(page)
    .getByRole("button", { name: "Ver pago consolidado", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Sin transferencia");
  await expect(
    dialog.getByRole("button", {
      name: "Marcar como no recibido",
      exact: true,
    }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Revertir consolidación", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", {
      name: "Revertir consolidación",
      exact: true,
    }),
  ).toBeVisible();
  expect(commands).toHaveLength(0);
  await dialog
    .getByRole("button", { name: "Confirmar reversión", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toEqual([
    {
      operation: "group-deny",
      id: "zero-event",
      expectedPaymentVersion: 1,
      expectedLedgerVersion: 8,
    },
  ]);
  expect(context.payments).toHaveLength(0);
  await expect(
    panel(page).getByRole("button", { name: "Consolidar saldos", exact: true }),
  ).toBeEnabled();
});
