import { test, expect, type Page } from "@playwright/test";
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
const session = {
  role: "participant",
  participantId: "a",
  participants,
  csrfToken: csrf,
};
function position(
  expenseId = "expense-1",
  amountMinor = "1000",
  senderId = "a",
  receiverId = "b",
  currency = "PEN",
) {
  return {
    expenseId,
    senderId,
    receiverId,
    currency,
    amountMinor,
    confirmedMinor: "0",
    pendingMinor: "0",
    remainingMinor: amountMinor,
    description: expenseId === "expense-1" ? "Cena" : "Taxi",
    spentOn: "2026-01-01",
  };
}
function snapshot(positions = [position()]) {
  return {
    context: {
      actor: { id: "actor", role: "participant", participantId: "a" },
      ledgerVersion: 1,
      configuration: { mode: "separate" },
      configurationChosenBy: "admin",
      participants: participants.map((person) => person.id),
      expenses: [],
      positions,
      reconciliationRequired: [],
      payments: [],
      bilateralEvents: [],
    },
    summary: {
      ledgerVersion: 1,
      configurationChosen: true,
      configuration: { mode: "separate" },
      originalExpenseTotals: { PEN: "1000", USD: "0" },
      pendingCount: 0,
      confirmedCount: 0,
      configurationLocked: false,
      closed: false,
      books: Object.fromEntries(
        ["PEN", "USD"].map((currency) => [
          currency,
          {
            totalMinor: currency === "PEN" ? "1000" : "0",
            balances: [],
            transfers: [],
            minimumProven: true,
          },
        ]),
      ),
    },
    warnings: [],
  };
}
async function mock(
  page: Page,
  data: unknown = snapshot(),
  actor: unknown = session,
) {
  await page.route("**/api/session", (route) => route.fulfill({ json: actor }));
  await page.route("**/api/payments", (route) => route.fulfill({ json: data }));
}
const pair = (page: Page, name = "Bruno") =>
  page.getByRole("article", { name, exact: true });
/** The account with one person, which starts closed when there are more. */
async function openPair(page: Page, name = "Bruno") {
  const toggle = pair(page, name).getByRole("button", {
    name: /^(?:Ver|Ocultar) movimientos/,
  });
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
}
const lines = (page: Page, name = "Bruno") =>
  pair(page, name).getByRole("listitem");
async function openPayment(page: Page, label = "Registrar pago PEN") {
  await openPair(page);
  await page.getByRole("button", { name: label, exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}
const confirmPayment = (page: Page) =>
  page
    .getByRole("dialog")
    .getByRole("button", { name: "Registrar pago", exact: true })
    .click();

test("una tarjeta por contraparte muestra seis personas sin moneda cero ni controles administrativos", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/pagos");
  for (const person of participants.slice(1))
    await expect(
      page
        .locator(".settlement-pair-heading")
        .filter({ hasText: person.displayName }),
    ).toHaveCount(1);
  await openPair(page);
  await expect(
    page.getByRole("button", { name: "Registrar pago PEN", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: /Registrar (?:pago|cobro) USD/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Configuración de liquidación" }),
  ).toHaveCount(0);
  await expect(
    page.getByLabel("Participante para liquidar", { exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("revisa antes de escribir, fecha opcional vacía y CSRF/versiones/idempotencia en el comando", async ({
  page,
}) => {
  await mock(page);
  const requests: { key: string | undefined; body: Record<string, unknown> }[] =
    [];
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: snapshot() });
    expect(route.request().headers()["x-csrf-token"]).toBe(csrf);
    requests.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    return route.fulfill({ json: {} });
  });
  await page.goto("/pagos");
  await openPayment(page);
  await expect(
    page.getByLabel("Fecha del pago (opcional)", { exact: true }),
  ).toHaveValue("");
  expect(requests).toHaveLength(0);
  await confirmPayment(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests).toHaveLength(1);
  expect(requests[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[0].body).toEqual({
    operation: "settle",
    participantId: "a",
    counterpartyId: "b",
    currency: "PEN",
    kind: "net",
    expectedLedgerVersion: 1,
    expectedAmountMinor: "1000",
  });
});

test("una fecha explícita se conserva en el comando y cancelar devuelve el foco sin escrituras", async ({
  page,
}) => {
  await mock(page);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: snapshot() });
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/pagos");
  await openPair(page);
  const trigger = page.getByRole("button", {
    name: "Registrar pago PEN",
    exact: true,
  });
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancelar", exact: true })
    .click();
  await expect(trigger).toBeFocused();
  expect(commands).toHaveLength(0);
  await trigger.click();
  await page
    .getByLabel("Fecha del pago (opcional)", { exact: true })
    .fill("2026-12-01");
  await confirmPayment(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(commands[0].paidOn).toBe("2026-12-01");
});

test("respuesta incierta bloquea cierre, sobrevive recarga y reintenta la misma clave y payload", async ({
  page,
}) => {
  await mock(page);
  const requests: { key: string | undefined; body: unknown }[] = [];
  let release = () => {};
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/payments", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: snapshot() });
    requests.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    if (requests.length === 1) await first;
    return route.fulfill(
      requests.length === 1
        ? { status: 503, json: { error: "Temporal" } }
        : { json: {} },
    );
  });
  await page.goto("/pagos");
  await openPayment(page);
  await confirmPayment(page);
  const modal = page.getByRole("dialog");
  await expect(
    modal.getByRole("button", { name: "Cerrar", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(modal).toBeVisible();
  release();
  await expect(
    modal.getByRole("button", { name: "Reintentar la misma operación" }),
  ).toBeVisible();
  await expect(
    modal.getByRole("button", { name: "Cerrar", exact: true }),
  ).toBeDisabled();
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page
    .getByRole("button", { name: "Reintentar la misma operación" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
});

for (const proven of [false, true]) {
  test(`conflicto ${proven ? "de versión resuelve" : "genérico conserva"} una operación incierta`, async ({
    page,
  }) => {
    await mock(page);
    const keys: string[] = [];
    await page.route("**/api/payments", (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: snapshot() });
      keys.push(route.request().headers()["idempotency-key"]);
      return route.fulfill(
        keys.length === 1
          ? { status: 503, json: { error: "Temporal" } }
          : {
              status: 409,
              json: {
                error: "El libro cambió.",
                ...(proven ? { code: "STALE_VERSION" } : {}),
              },
            },
      );
    });
    await page.goto("/pagos");
    await openPayment(page);
    await confirmPayment(page);
    await page
      .getByRole("button", { name: "Reintentar la misma operación" })
      .click();
    if (proven) {
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await openPair(page);
      await expect(
        page.getByRole("button", { name: "Registrar pago PEN", exact: true }),
      ).toBeEnabled();
    } else {
      await expect(
        page.getByRole("button", { name: "Reintentar la misma operación" }),
      ).toBeEnabled();
      await expect(
        page.getByRole("button", {
          name: "Registrar pago PEN",
          exact: true,
          includeHidden: true,
        }),
      ).toBeDisabled();
    }
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(
      (await page.evaluate(() =>
        sessionStorage.getItem("cusco.pending.payments.v1"),
      )) === null,
    ).toBe(proven);
  });
}

for (const status of [401, 403]) {
  test(`una mutación denegada ${status} no muestra éxito ni deja sesión recuperable`, async ({
    page,
  }) => {
    await mock(page);
    await page.route("**/api/payments", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: snapshot() })
        : route.fulfill({ status, json: { error: "No permitido." } }),
    );
    await page.goto("/pagos");
    await openPayment(page);
    await confirmPayment(page);
    await expect(
      page.getByRole("alert").filter({
        hasText: status === 401 ? /La sesión terminó/ : /No permitido/,
      }),
    ).toBeVisible();
    await expect(
      page.getByText("Pago registrado.", { exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("cusco.pending.payments.v1"),
      ),
    ).toBeNull();
  });
}

test("un saldo bilateral neto descuenta ambos sentidos y mantiene cada gasto con su signo", async ({
  page,
}) => {
  const data = snapshot([
    position("expense-1", "10000", "b", "a"),
    position("expense-2", "6000", "a", "b"),
  ]);
  await mock(page, data);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: data });
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/pagos");
  await openPair(page, "Bruno");
  await expect(
    page.getByRole("button", { name: "Registrar cobro PEN", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Registrar pago PEN", exact: true }),
  ).toHaveCount(0);
  await expect(pair(page).locator(".settlement-currency-total")).toContainText(
    "Te debe S/ 40.00",
  );
  await expect(lines(page).filter({ hasText: "Cena" })).toContainText(
    "+ S/ 100.00",
  );
  await expect(lines(page).filter({ hasText: "Taxi" })).toContainText(
    "− S/ 60.00",
  );
  await openPayment(page, "Registrar cobro PEN");
  expect(commands).toHaveLength(0);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Registrar cobro", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(commands).toEqual([
    {
      operation: "settle",
      participantId: "a",
      counterpartyId: "b",
      currency: "PEN",
      kind: "net",
      expectedLedgerVersion: 1,
      expectedAmountMinor: "4000",
    },
  ]);
  expect(commands[0]).not.toHaveProperty("amountMinor");
  expect(commands[0]).not.toHaveProperty("senderId");
});

test("un cobro puede ser por una parte del saldo y explica lo que se descuenta", async ({
  page,
}, info) => {
  const data = snapshot([
    position("expense-1", "10000", "b", "a"),
    position("expense-2", "6000", "a", "b"),
  ]);
  await mock(page, data);
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: data });
    commands.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/pagos");
  await openPayment(page, "Registrar cobro PEN");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "Bruno te debe S/ 100.00 y tú le debes S/ 60.00. Se descuenta una deuda de la otra: quedan S/ 40.00.",
  );
  await expect(dialog.getByLabel(/^Todo el saldo/)).toBeChecked();
  const send = dialog.getByRole("button", {
    name: "Registrar cobro",
    exact: true,
  });
  await dialog.getByLabel("Otro monto").check();
  const amount = dialog.getByLabel("Monto recibido (S/)");
  await expect(amount).toBeFocused();
  await send.click();
  await expect(dialog.getByRole("alert")).toHaveText("Escribe el monto.");
  await amount.fill("40.01");
  await expect(dialog).toContainText("No puede ser mayor que S/ 40.00.");
  await send.click();
  expect(commands).toHaveLength(0);
  await amount.fill("15,5");
  await expect(dialog).toContainText("Quedarán pendientes S/ 24.50.");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("parcial.png") });
  await send.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Lo que falta sigue pendiente.")).toBeVisible();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    kind: "net",
    expectedAmountMinor: "4000",
    amountMinor: "1550",
  });
  // The next one starts again with the whole balance.
  await openPayment(page, "Registrar cobro PEN");
  await expect(dialog.getByLabel(/^Todo el saldo/)).toBeChecked();
});

test("un pago parcial incierto se reintenta con el mismo monto", async ({
  page,
}) => {
  await mock(page);
  const sent: { key?: string; body: Record<string, unknown> }[] = [];
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: snapshot() });
    sent.push({
      key: route.request().headers()["idempotency-key"],
      body: route.request().postDataJSON(),
    });
    return sent.length === 1
      ? route.fulfill({ status: 503, json: { error: "x" } })
      : route.fulfill({ json: {} });
  });
  await page.goto("/pagos");
  await openPayment(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Otro monto").check();
  await dialog.getByLabel("Monto pagado (S/)").fill("4");
  await confirmPayment(page);
  await dialog
    .getByRole("button", { name: "Reintentar la misma operación" })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0].body.amountMinor).toBe("400");
});

test("los gastos del mismo día siguen el orden que envía el servidor", async ({
  page,
}) => {
  const named = (id: string, description: string) => ({
    ...position(id, "1000", "b", "a"),
    description,
  });
  await mock(
    page,
    snapshot([
      { ...named("z", "Desayuno"), spentOn: "2026-01-02" },
      { ...named("m", "Almuerzo"), spentOn: "2026-01-02" },
      { ...named("a1", "Cena"), spentOn: "2026-01-02" },
      { ...named("b1", "Taxi"), spentOn: "2026-01-03" },
    ]),
  );
  await page.goto("/pagos");
  await openPair(page);
  const rows = lines(page);
  await expect(rows).toHaveCount(4);
  for (const [index, name] of [
    "Taxi",
    "Cena",
    "Almuerzo",
    "Desayuno",
  ].entries())
    await expect(rows.nth(index)).toContainText(name);
});

test("un gasto pagado en parte muestra lo que falta", async ({ page }) => {
  await mock(
    page,
    snapshot([
      {
        ...position("expense-1", "10000", "b", "a"),
        confirmedMinor: "3000",
        remainingMinor: "7000",
      },
    ]),
  );
  await page.goto("/pagos");
  await openPair(page);
  const rows = lines(page);
  await expect(rows.filter({ hasText: "Cena" })).toContainText(
    "Faltan S/\u00a070.00",
  );
  await expect(rows.filter({ hasText: "Cena" })).toContainText("+ S/ 100.00");
  // Whatever no payment explains is one line, so the account still adds up.
  await expect(rows.last()).toContainText("Ajuste por pagos anteriores");
  await expect(rows.last()).toContainText("− S/ 30.00");
  await expect(pair(page)).toContainText("Te debe S/ 70.00");
});

function settledEvent() {
  return {
    id: "event-1",
    paymentId: "payment-1",
    participantId: "a",
    counterpartyId: "b",
    currency: "PEN",
    kind: "net",
    expenseId: null,
    state: "confirmed",
    version: 2,
    paidOn: "2026-12-01",
    createdAt: "2026-12-02T12:30:00.000Z",
    senderId: "b",
    receiverId: "a",
    amountMinor: "4000",
    offsetMinor: "6000",
    allocations: [
      {
        expenseId: "expense-1",
        senderId: "b",
        receiverId: "a",
        amountMinor: "10000",
      },
      {
        expenseId: "expense-2",
        senderId: "a",
        receiverId: "b",
        amountMinor: "6000",
      },
    ],
  };
}
function settledSnapshot(rejected = false) {
  const data = snapshot([
    position("expense-1", "10000", "b", "a"),
    position("expense-2", "6000", "a", "b"),
  ]);
  const event = settledEvent();
  return {
    ...data,
    context: {
      ...data.context,
      ledgerVersion: rejected ? 3 : 2,
      positions: data.context.positions.map((row) => ({
        ...row,
        confirmedMinor: rejected ? "0" : row.amountMinor,
        remainingMinor: rejected ? row.amountMinor : "0",
      })),
      bilateralEvents: [
        {
          ...event,
          state: rejected ? "rejected" : "confirmed",
          version: rejected ? 3 : 2,
        },
      ],
      payments: [
        {
          id: "payment-1",
          senderId: "b",
          receiverId: "a",
          currency: "PEN",
          amountMinor: "4000",
          state: rejected ? "rejected" : "confirmed",
          version: 2,
          createdBy: "actor",
          confirmedBy: "actor",
          rejectedBy: rejected ? "actor" : null,
          voidedBy: null,
          voidReason: null,
          paidOn: event.paidOn,
          createdAt: event.createdAt,
          expenseAllocations: [{ expenseId: "expense-1", amountMinor: "4000" }],
        },
      ],
    },
  };
}

test("lo pagado sigue en la cuenta y el detalle dice qué cubrió y cuándo se registró", async ({
  page,
}) => {
  await mock(page, settledSnapshot());
  await page.goto("/pagos");
  await openPair(page, "Bruno");
  const rows = lines(page);
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Bruno te pagó");
  await expect(rows.nth(0)).toContainText("− S/ 40.00");
  await expect(rows.filter({ hasText: "Cena" })).toContainText("Pagado");
  await expect(rows.filter({ hasText: "Cena" })).toContainText("+ S/ 100.00");
  await expect(rows.filter({ hasText: "Taxi" })).toContainText(
    "Pagó Bruno · Pagado",
  );
  await expect(pair(page).locator("s")).toHaveCount(0);
  await expect(pair(page)).toContainText("Están al día");
  await expect(pair(page)).toContainText("Saldo S/ 0.00");
  await expect(
    page.getByRole("button", { name: /Registrar (?:cobro|pago) PEN/ }),
  ).toHaveCount(0);
  const open = rows.nth(0).getByRole("button");
  await open.click();
  const modal = page.getByRole("dialog", {
    name: "Bruno te pagó",
    exact: true,
  });
  await expect(modal).toContainText("01/12/2026");
  await expect(modal).toContainText("Cena");
  await expect(modal).toContainText("Taxi, que pagó Bruno");
  await expect(modal).toContainText("Se descontó");
  await expect(modal).toContainText("− S/ 60.00");
  await expect(modal).toContainText(/Dinero recibido\s*S\/ 40\.00/);
  await expect(modal).toContainText("Se registró en la app el 02/12/2026.");
  await expect(
    modal.getByRole("button", { name: "Marcar como no recibido", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
});

test("la cuenta muestra los últimos movimientos y resume los anteriores", async ({
  page,
}) => {
  const data = settledSnapshot();
  const [event] = data.context.bilateralEvents;
  await mock(page, {
    ...data,
    context: {
      ...data.context,
      bilateralEvents: [
        event,
        ...["02", "03", "04", "05"].map((day, index) => ({
          ...event,
          id: `event-${day}`,
          paymentId: `payment-${day}`,
          paidOn: `2026-12-${day}`,
          amountMinor: `${index + 1}00`,
          offsetMinor: "0",
          state: day === "05" ? "rejected" : "confirmed",
        })),
      ],
      crossSpaceMovements: [
        ["b", "a", "900"],
        ["a", "b", "200"],
      ].map(([senderId, receiverId, amountMinor]) => ({
        receiptId: "receipt",
        senderId,
        receiverId,
        currency: "PEN",
        amountMinor,
        appliedOn: "2026-12-20",
      })),
    },
  });
  await page.goto("/pagos");
  await openPair(page);
  const rows = lines(page);
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("Bruno te pagó");
  await expect(rows.nth(0)).toContainText("Desde Inicio");
  await expect(rows.nth(0)).toContainText("− S/ 7.00");
  await expect(rows.nth(1)).toContainText("No recibido");
  await expect(rows.nth(1).locator("s")).toHaveText("S/ 4.00");
  const more = pair(page).getByRole("button", { name: "Ver 4 anteriores" });
  // 40.00 paid, 100.00 and 60.00 spent, and what the mock leaves unexplained.
  await expect(more.locator("..")).toContainText("+ S/ 13.00");
  await more.click();
  await expect(rows).toHaveCount(9);
  await pair(page).getByRole("button", { name: "Ver menos" }).click();
  await expect(rows).toHaveCount(5);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("entre dos personas la cuenta ya está abierta y no repite los totales", async ({
  page,
}) => {
  const data = settledSnapshot();
  await mock(
    page,
    { ...data, context: { ...data.context, participants: ["a", "b"] } },
    { ...session, participants: participants.slice(0, 2) },
  );
  await page.goto("/pagos");
  await expect(lines(page)).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: /^Ver movimientos/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Tus saldos por moneda" }),
  ).toHaveCount(0);
});

test("solo receptor o administrador pueden negar un pago y el rechazo restituye el saldo con etiqueta", async ({
  page,
}) => {
  let rejected = false;
  let actor = session;
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/session", (route) => route.fulfill({ json: actor }));
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: settledSnapshot(rejected) });
    commands.push(route.request().postDataJSON());
    rejected = true;
    return route.fulfill({ json: {} });
  });
  await page.goto("/pagos");
  await openPair(page, "Bruno");
  await lines(page).nth(0).getByRole("button").click();
  await page
    .getByRole("button", { name: "Marcar como no recibido", exact: true })
    .click();
  expect(commands).toHaveLength(0);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirmar pago no recibido", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(commands[0]).toMatchObject({
    operation: "deny",
    expectedLedgerVersion: 2,
  });
  await expect(lines(page).nth(0)).toContainText("No recibido");
  await expect(
    page.getByRole("button", { name: "Registrar cobro PEN", exact: true }),
  ).toBeVisible();
  actor = { ...session, participantId: "b" };
  rejected = false;
  await page.reload();
  await openPair(page, "Ana");
  await lines(page, "Ana").nth(0).getByRole("button").click();
  await expect(page.getByRole("dialog")).toContainText("Dinero pagado");
  await expect(
    page.getByRole("button", { name: "Marcar como no recibido", exact: true }),
  ).toHaveCount(0);
});

test("compensación completa no se presenta como transferencia real ni necesita moneda sin saldo", async ({
  page,
}) => {
  const commands: Record<string, unknown>[] = [];
  const data = snapshot([
    position("expense-1", "6000", "b", "a"),
    position("expense-2", "6000", "a", "b"),
  ]);
  await mock(page, data);
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "POST")
      commands.push(route.request().postDataJSON());
    return route.fulfill({ json: data });
  });
  await page.goto("/pagos");
  await openPair(page);
  await expect(
    page.getByRole("button", { name: /Registrar (?:cobro|pago) PEN/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Consolidar gastos PEN", exact: true }),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: /USD/ })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Consolidar gastos PEN", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Sin transferencia de dinero",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Consolidar gastos", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(commands).toEqual([
    {
      operation: "settle",
      participantId: "a",
      counterpartyId: "b",
      currency: "PEN",
      kind: "net",
      expectedLedgerVersion: 1,
      expectedAmountMinor: "0",
    },
  ]);
});

test("el administrador puede consultar otra persona y no ofrece configuración en la vista de saldos", async ({
  page,
}) => {
  await mock(page, snapshot(), {
    ...session,
    role: "admin",
    participantId: null,
  });
  await page.goto("/pagos");
  await expect(
    page.getByLabel("Participante para liquidar", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Participante para liquidar", { exact: true })
    .selectOption("b");
  await expect(
    page.locator(".settlement-pair-heading").filter({ hasText: "Ana" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Revisar configuración", exact: true }),
  ).toHaveCount(0);
});

test("pagos anteriores pendientes conservan revisión de advertencias y no se confirman sin reconocimiento", async ({
  page,
}) => {
  const data = snapshot();
  const payment = {
    id: "legacy-payment",
    senderId: "a",
    receiverId: "b",
    amountMinor: "1200",
    currency: "PEN",
    state: "pending",
    version: 2,
    createdBy: "actor",
    confirmedBy: null,
    rejectedBy: null,
    voidedBy: null,
    voidReason: null,
    expenseAllocations: [{ expenseId: "expense-1", amountMinor: "1000" }],
  };
  const commands: Record<string, unknown>[] = [];
  await mock(page, data, { ...session, participantId: "b" });
  await page.route("**/api/payments", (route) => {
    if (route.request().method() === "POST") {
      commands.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    }
    return route.fulfill({
      json: {
        ...data,
        context: { ...data.context, payments: [payment] },
        warnings: [{ paymentId: payment.id, codes: ["EXCEEDS_NET_DEBT"] }],
      },
    });
  });
  await page.goto("/pagos");
  // It is open already: somebody has to review it.
  await lines(page, "Ana")
    .filter({ hasText: "Por revisar" })
    .getByRole("button")
    .click();
  await page
    .getByRole("button", { name: "Cerrar pago anterior recibido", exact: true })
    .click();
  const modal = page.getByRole("dialog");
  const confirm = modal.getByRole("button", {
    name: "Cerrar pago anterior recibido",
    exact: true,
  });
  await expect(confirm).toBeDisabled();
  await expect(modal).toContainText("El pago supera la deuda neta del emisor.");
  expect(commands).toHaveLength(0);
  await modal.getByRole("checkbox").check();
  await confirm.click();
  await expect(modal).toHaveCount(0);
  expect(commands).toEqual([
    {
      operation: "confirm",
      id: payment.id,
      expectedPaymentVersion: 2,
      expectedLedgerVersion: 1,
      reviewedLedgerVersion: 1,
    },
  ]);
});

test("sin elección administrativa se bloquea el registro y un participante no configura el libro", async ({
  page,
}) => {
  const data = snapshot();
  await mock(page, {
    ...data,
    context: { ...data.context, configurationChosenBy: null },
    summary: { ...data.summary, configurationChosen: false },
  });
  await page.goto("/pagos");
  await openPair(page);
  await expect(
    page.getByRole("button", { name: "Registrar pago PEN", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("link", { name: "Configurar liquidación", exact: true }),
  ).toHaveCount(0);
});

test("una moneda pagada sigue en la cuenta pero no ofrece pagarla", async ({
  page,
}) => {
  const paidUsd = {
    ...position("expense-usd", "1500", "a", "b", "USD"),
    confirmedMinor: "1500",
    remainingMinor: "0",
  };
  await mock(page, snapshot([position(), paidUsd]));
  await page.goto("/pagos");
  await expect(
    pair(page).locator(".settlement-currency-total"),
  ).not.toContainText("US");
  await openPair(page);
  await expect(lines(page).filter({ hasText: "US$ 15.00" })).toHaveCount(2);
  await expect(pair(page)).toContainText("Le debes S/ 10.00");
  await expect(pair(page)).toContainText("Saldo US$ 0.00");
  await expect(
    pair(page).getByRole("button", { name: /Registrar (pago|cobro) USD/ }),
  ).toHaveCount(0);
});

test("los saldos personales quedan al final por moneda y omiten monedas sin pendiente", async ({
  page,
  isMobile,
}) => {
  let pen = "1234";
  function data() {
    const value = snapshot([
      ...(pen === "0" ? [] : [position("income", pen, "b", "a")]),
      position("dollars", "5678", "a", "b", "USD"),
    ]);
    return {
      ...value,
      summary: {
        ...value.summary,
        books: {
          PEN: {
            ...value.summary.books.PEN,
            balances: [
              { participantId: "a", amountMinor: pen },
              { participantId: "b", amountMinor: (-BigInt(pen)).toString() },
            ],
          },
          USD: {
            ...value.summary.books.USD,
            balances: [
              { participantId: "a", amountMinor: "-5678" },
              { participantId: "b", amountMinor: "5678" },
            ],
          },
        },
      },
    };
  }
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: session }),
  );
  await page.route("**/api/payments", (route) =>
    route.fulfill({ json: data() }),
  );
  await page.goto("/pagos");
  const footer = page.getByRole("region", {
    name: "Tus saldos por moneda",
    exact: true,
  });
  const cards = footer.locator(".personal-balance-total");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("PEN · Te deben");
  await expect(cards.nth(0).locator("strong")).toHaveText("S/ 12.34");
  await expect(cards.nth(1)).toContainText("USD · Debes");
  await expect(cards.nth(1).locator("strong")).toHaveText("US$ 56.78");
  await expect(footer).not.toContainText("-US$");
  const listBox = await page.locator(".settlement-pair-list").boundingBox();
  const footerBox = await footer.boundingBox();
  expect(listBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  expect(footerBox!.y).toBeGreaterThanOrEqual(listBox!.y + listBox!.height);
  if (isMobile) {
    const left = await cards.nth(0).boundingBox(),
      right = await cards.nth(1).boundingBox();
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(Math.abs(left!.y - right!.y)).toBeLessThan(2);
    expect(right!.x).toBeGreaterThan(left!.x);
  }
  pen = "0";
  await page.reload();
  await expect(cards).toHaveCount(1);
  await expect(footer).not.toContainText("PEN");
  await page
    .getByRole("navigation", { name: "Vistas de saldos", exact: true })
    .getByRole("button", { name: "Consolidado", exact: true })
    .click();
  await expect(footer).toHaveCount(0);
});

test("la consolidación aparece en un espacio desde la tercera persona", async ({
  page,
}) => {
  const id = "20000000-0000-4000-8000-000000000071";
  let count = 2;
  await page.route("**/api/spaces?**", (route) =>
    route.fulfill({
      json: {
        dashboard: {
          account: { name: "Ana", isAdmin: false },
          spaces: [
            {
              id,
              name: "Casa",
              kind: "shared",
              role: "creator",
              balanceType: "pair",
            },
          ],
          balances: [],
        },
        csrfToken: csrf,
      },
    }),
  );
  await page.route("**/api/session**", (route) =>
    route.fulfill({
      json: { ...session, participants: participants.slice(0, count) },
    }),
  );
  await page.route("**/api/payments**", (route) => {
    const value = snapshot();
    value.context.participants = value.context.participants.slice(0, count);
    return route.fulfill({ json: value });
  });
  // Not even by its address.
  await page.goto(`/espacios/${id}/pagos?vista=consolidado&moneda=PEN`);
  await expect(page.locator(".settlement-pair-list")).toBeVisible();
  const views = page.getByRole("navigation", { name: "Vistas de saldos" });
  const type = page.getByRole("button", {
    name: "Cambiar tipo de liquidación",
  });
  await expect(views).toHaveCount(0);
  await expect(type).toHaveCount(0);
  await expect(page.getByText("Consolidado")).toHaveCount(0);
  count = 3;
  await page.goto(`/espacios/${id}/pagos`);
  await expect(
    views.getByRole("button", { name: "Consolidado" }),
  ).toBeVisible();
  await type.click();
  await expect(page.getByLabel(/^Consolidado/)).toBeVisible();
});
