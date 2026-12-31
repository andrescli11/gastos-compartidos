import { expect, test, type Page } from "@playwright/test";

const space = "10000000-0000-4000-8000-000000000002";
const [ana, bruno, carla] = [1, 2, 3].map(
  (n) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
);
const names: Record<string, string> = {
  [ana]: "Ana",
  [bruno]: "Bruno",
  [carla]: "Carla",
};
const empty = {
  totalMinor: "0",
  balances: [],
  transfers: [],
  minimumProven: true,
};
const expense = (
  n: number,
  description: string,
  day: string,
  hour: string,
) => ({
  id: `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  payerId: n === 3 ? bruno : ana,
  description,
  spentOn: day,
  createdAt: `2026-02-10T${hour}:00:00Z`,
  amountMinor: "10000",
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 1,
  splits: [ana, bruno].map((participantId) => ({
    participantId,
    amountMinor: "5000",
  })),
  covers: [],
  settled: [],
});
const expenses = [
  expense(1, "Hotel", "2026-02-01", "09"),
  expense(2, "Cena", "2026-02-03", "10"),
  expense(3, "Taxi", "2026-02-03", "14"),
];
const paid = {
  id: "event-1",
  paymentId: "payment-1",
  participantId: ana,
  counterpartyId: bruno,
  currency: "PEN",
  kind: "net",
  expenseId: null,
  state: "confirmed",
  version: 1,
  paidOn: "2026-02-03",
  createdAt: "2026-02-10T12:00:00Z",
  senderId: bruno,
  receiverId: ana,
  amountMinor: "4000",
  offsetMinor: "0",
  allocations: [
    {
      expenseId: expenses[0].id,
      senderId: bruno,
      receiverId: ana,
      amountMinor: "4000",
    },
  ],
};
const home = {
  receiptId: "40000000-0000-4000-8000-000000000001",
  senderId: bruno,
  receiverId: ana,
  currency: "PEN",
  amountMinor: "1000",
  appliedOn: "2026-02-05",
  createdAt: "2026-02-10T16:00:00Z",
};
const surface = (page: Page, isMobile: boolean) =>
  page.locator(isMobile ? ".expense-mobile" : ".expense-table-wrap");
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function serve(page: Page, payments = true) {
  await page.route("**/api/session", (r) =>
    r.fulfill({
      json: {
        role: "participant",
        participantId: ana,
        participants: Object.entries(names).map(([id, displayName]) => ({
          id,
          displayName,
        })),
        csrfToken: "A".repeat(43),
      },
    }),
  );
  await page.route("**/api/expenses", (r) =>
    r.fulfill({ json: { expenses: [...expenses].reverse() } }),
  );
  await page.route("**/api/summary", (r) =>
    r.fulfill({
      json: {
        settlementMode: "separate",
        originalExpenseTotals: { PEN: "30000", USD: "0" },
        summary: { PEN: empty, USD: empty },
      },
    }),
  );
  await page.route("**/api/payments", (r) =>
    payments
      ? r.fulfill({
          json: {
            context: {
              actor: { id: "x", role: "participant", participantId: ana },
              ledgerVersion: 1,
              configuration: { mode: "separate" },
              configurationChosenBy: "x",
              participants: [ana, bruno, carla],
              expenses,
              positions: [],
              payments: [],
              bilateralEvents: [
                paid,
                // Between other people: not in my list.
                {
                  ...paid,
                  id: "event-2",
                  paymentId: "payment-2",
                  participantId: carla,
                  receiverId: carla,
                },
              ],
              crossSpaceMovements: [home],
            },
            summary: { configurationChosen: true, books: {} },
            warnings: [],
          },
        })
      : r.fulfill({ status: 503, json: { error: "Temporal" } }),
  );
  await page.route("**/api/spaces?receipt=*", (r) =>
    r.fulfill({
      json: {
        receipt: {
          amountMinor: "2500",
          currency: "PEN",
          confirmedBy: "Ana",
          createdAt: "2026-02-10T16:00:00Z",
          spaces: [
            { name: "Casa", amountMinor: "1000" },
            { name: "Viaje", amountMinor: "1500" },
          ],
        },
      },
    }),
  );
}

test("los pagos van entre los gastos, por fecha y luego por ingreso a la app", async ({
  page,
  isMobile,
}) => {
  await serve(page);
  await page.goto("/gastos");
  const list = surface(page, isMobile);
  const titles = isMobile
    ? list.locator("article h3, article button strong:has(+ small)")
    : list.locator("tbody th[scope=row]");
  await expect(titles).toHaveText([
    /Bruno te pagó/,
    /Taxi/,
    /Bruno te pagó/,
    /Cena/,
    /Hotel/,
  ]);
  await expect(page.getByText("5 movimientos", { exact: true })).toBeVisible();
  const totals = page.getByRole("region", { name: "Totales del espacio" });
  await expect(totals).toContainText("S/ 300.00");
  await expect(totals).toContainText("Tu parte: S/ 150.00");
  await expect(totals).toContainText("Los pagos no se suman aquí.");
  expect(await fits(page)).toBe(true);

  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByRole("radio", { name: "Pagos", exact: true }).check();
  await expect(titles).toHaveCount(2);
  await expect(page.getByText("2 de 5", { exact: true })).toBeVisible();
  await page.getByRole("radio", { name: "Gastos", exact: true }).check();
  await expect(titles).toHaveCount(3);
  await page.getByRole("radio", { name: "Todos", exact: true }).check();
  await page.getByLabel("Quién pagó", { exact: true }).selectOption(bruno);
  await expect(titles).toHaveText([/Bruno te pagó/, /Taxi/, /Bruno te pagó/]);
  await expect(totals).toContainText("S/ 300.00");
});

test("el detalle de un pago dice qué cubrió y dónde se aplicó", async ({
  page,
  isMobile,
}) => {
  await serve(page);
  await page.goto("/gastos");
  const payments = surface(page, isMobile).locator(
    '[data-movement="payment"] button',
  );
  await expect(payments).toHaveCount(2);
  await payments.nth(1).click();
  const window = page.getByRole("dialog", { name: "Bruno te pagó" });
  await expect(window).toContainText("Qué cubrió");
  await expect(window).toContainText("Hotel");
  await expect(window).toContainText("S/ 40.00");
  await expect(
    window.getByRole("link", { name: "Marcar como no recibido" }),
  ).toHaveAttribute("href", /pagos\?negar=event/);
  await page.keyboard.press("Escape");
  await expect(payments.nth(1)).toBeFocused();

  await payments.nth(0).click();
  await expect(window).toContainText("Desde Inicio");
  await expect(window).toContainText("En qué espacios se aplicó");
  await expect(window).toContainText("Viaje");
  await expect(window).toContainText("S/ 25.00");
  await expect(window.getByRole("link")).toHaveCount(0);
});

test("si los pagos no cargan, los gastos se ven igual y se avisa", async ({
  page,
  isMobile,
}) => {
  await serve(page, false);
  await page.goto("/gastos");
  await expect(
    surface(page, isMobile).getByText("Hotel", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/No se pudieron cargar los pagos/)).toBeVisible();
});

test("el inicio muestra la cuenta con cada persona, también con quien está al día", async ({
  page,
}) => {
  const row = (more: object) => ({ spaceId: space, currency: "PEN", ...more });
  const account = {
    id: space,
    name: "Casa",
    me: [ana],
    names,
    rows: [
      row({
        key: "home:1",
        kind: "payment",
        source: "home",
        id: home.receiptId,
        senderId: bruno,
        receiverId: ana,
        people: [bruno, ana],
        amountMinor: "2000",
        effectMinor: "-2000",
        state: "confirmed",
        date: "2026-02-05",
        createdAt: home.createdAt,
        covers: [],
      }),
      row({
        key: "expense:1",
        kind: "expense",
        expenseId: expenses[0].id,
        description: "Hotel",
        date: "2026-02-01",
        createdAt: null,
        amountMinor: "5000",
        remainingMinor: "3000",
        effectMinor: "5000",
      }),
    ],
  };
  await page.route("**/api/spaces?*", (r) => {
    const query = new URL(r.request().url()).searchParams;
    if (query.has("movements"))
      return r.fulfill({
        json: {
          movements:
            query.get("movements") === bruno
              ? [account]
              : [{ ...account, names: { ...names, [bruno]: "Carla" } }],
        },
      });
    if (query.has("owed")) return r.fulfill({ json: { options: [] } });
    if (query.has("receipt"))
      return r.fulfill({
        json: {
          receipt: {
            amountMinor: "2000",
            currency: "PEN",
            confirmedBy: "Ana",
            createdAt: home.createdAt,
            spaces: [{ name: "Casa", amountMinor: "2000" }],
          },
        },
      });
    if (query.has("person"))
      return r.fulfill({
        json: {
          review: {
            currency: "PEN",
            otherId: bruno,
            netMinor: "3000",
            blocked: false,
            spaces: [{ id: space, name: "Casa", amountMinor: "3000" }],
          },
        },
      });
    return r.fulfill({
      json: {
        dashboard: {
          spaces: [{ id: space, name: "Casa", kind: "shared", owner: true }],
          balances: [
            {
              id: bruno,
              name: "Bruno",
              PEN: "3000",
              USD: "0",
              spaceCount: 1,
              spaceName: "Casa",
            },
          ],
          settled: [{ id: carla, name: "Carla", since: "2026-02-07" }],
          admin: false,
          displayName: "Ana",
          expenses: [],
        },
        csrfToken: "a".repeat(43),
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /^Te debe S\/ 30\.00/ }).click();
  const window = page.getByRole("dialog");
  await expect(window).toContainText("+ a tu favor · − a favor de Bruno");
  await expect(window).toContainText("Casa · Te debe S/ 30.00");
  await expect(window.getByRole("listitem").nth(0)).toContainText("− S/ 20.00");
  await expect(window.getByRole("listitem").nth(1)).toContainText("+ S/ 50.00");
  expect(await fits(page)).toBe(true);
  await window.getByRole("button", { name: /Bruno te pagó/ }).click();
  await expect(window).toContainText("En qué espacios se aplicó");
  await window
    .getByRole("button", { name: "Volver a los movimientos" })
    .click();
  await expect(window).toContainText("Hotel");
  await window.getByRole("button", { name: "Cerrar" }).click();

  await page.getByRole("button", { name: "Ver saldados (1)" }).click();
  await expect(page.getByText("Al día desde el 07/02/2026")).toBeVisible();
  await page.getByRole("button", { name: /^Ver movimientos/ }).click();
  await expect(window).toContainText("Hotel");
  await expect(
    window.getByRole("button", { name: "Confirmar recepción" }),
  ).toHaveCount(0);
});
