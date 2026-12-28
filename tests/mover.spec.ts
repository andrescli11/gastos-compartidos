import { expect, test, type Page } from "@playwright/test";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bruno, elsa] = [1, 2, 3].map(id);
const [home, trip, office] = [11, 12, 13].map(id);
const [taxi, dinner, hotel, tickets] = [21, 22, 23, 24].map(id);
const csrfToken = "A".repeat(43);
const names = { [ana]: "Ana", [bruno]: "Bruno", [elsa]: "Elsa" };
const expense = (
  key: string,
  description: string,
  amount: number,
  people: string[],
  more: object = {},
) => ({
  id: key,
  payerId: ana,
  description,
  spentOn: "2026-12-27",
  amountMinor: String(amount * people.length),
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 1,
  splits: people.map((participantId) => ({
    participantId,
    amountMinor: String(amount),
  })),
  spaceId: home,
  spaceName: "Casa",
  me: ana,
  names,
  canEdit: true,
  ...more,
});
const all = [
  expense(taxi, "Taxi", 1500, [ana, bruno]),
  expense(dinner, "Cena", 6000, [ana, bruno, elsa]),
  expense(hotel, "Hotel", 20000, [ana, bruno], { settled: [bruno] }),
  expense(tickets, "Entradas", 4000, [ana, bruno], {
    payerId: bruno,
    canEdit: false,
  }),
];

/** The server as the page sees it: what moves is no longer in this space. */
async function serve(page: Page) {
  let expenses = [...all];
  const writes: { key: string; body: Record<string, unknown> }[] = [];
  const answers: number[] = [];
  await page.route("**/api/spaces**", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push({ key: request.headers()["idempotency-key"], body });
      const status = answers.shift() ?? 200;
      if (status === 409)
        return route.fulfill({
          status,
          json: { error: "Cambió.", code: "STALE_VERSION" },
        });
      if (status !== 200)
        return route.fulfill({ status, json: { error: "No disponible." } });
      const gone = body.parts.map((part: { expense: string }) => part.expense);
      expenses = expenses.filter((e) => !gone.includes(e.id));
      return route.fulfill({ json: { expenses: gone } });
    }
    const query = new URL(request.url()).searchParams;
    if (query.has("movable")) {
      const ids = query.get("movable")!.split(",");
      const missing = ids.includes(dinner)
        ? [{ id: elsa, name: "Elsa", canAdd: true, expenses: [dinner] }]
        : [];
      const destination = (key: string, name: string, balanceType: string) => ({
        id: key,
        name,
        kind: "shared",
        balanceType,
        image: null,
        members: 3,
        missing,
        payer: [],
        covers: [],
      });
      return route.fulfill({
        json: {
          options: {
            settled: ids.filter((one) => one === hotel),
            spaces: [
              destination(office, "Oficina", "group"),
              destination(trip, "Viaje", "pair"),
            ],
          },
        },
      });
    }
    if (query.has("move"))
      return route.fulfill({
        json: {
          people:
            JSON.parse(query.get("move")!).target === office
              ? [
                  {
                    id: bruno,
                    name: "Bruno",
                    currency: "PEN",
                    beforeMinor: "7500",
                    afterMinor: "6000",
                  },
                ]
              : [],
        },
      });
    if (query.has("detail"))
      return route.fulfill({ json: { expenses, csrfToken } });
    return route.fulfill({
      json: {
        csrfToken,
        dashboard: {
          displayName: "Ana",
          admin: false,
          expenses: [],
          balances: [],
          spaces: [
            {
              id: home,
              name: "Casa",
              kind: "shared",
              owner: true,
              role: "creator",
            },
          ],
        },
      },
    });
  });
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "participant",
        participantId: ana,
        csrfToken,
        participants: Object.entries(names).map(([key, displayName]) => ({
          id: key,
          displayName,
        })),
      },
    }),
  );
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses } }),
  );
  const totals = {
    totalMinor: "0",
    balances: [],
    transfers: [],
    minimumProven: true,
  };
  await page.route("**/api/summary", (route) =>
    route.fulfill({ json: { summary: { PEN: totals, USD: totals } } }),
  );
  return { writes, answers };
}
const row = (page: Page, name: string) =>
  page.locator("article:visible, tbody tr:visible").filter({ hasText: name });
const fits = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

test("mover un gasto con teclado, sin duplicarlo al reintentar", async ({
  page,
}) => {
  const { writes, answers } = await serve(page);
  await page.goto("/detalle?mes=2026-12");
  // Only what I may change offers it.
  await expect(
    page.getByRole("button", { name: "Mover Entradas" }),
  ).toHaveCount(0);
  const open = page.getByRole("button", { name: "Mover Taxi" });
  await open.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Mover a otro espacio" });
  await expect(dialog).toContainText("Taxi · S/ 30.00");
  // Where nothing else changes comes chosen.
  await expect(dialog.getByRole("radio", { name: /Viaje/ })).toBeChecked();
  await expect(dialog).toContainText("Lo que debe cada uno no cambia");
  await dialog.getByRole("radio", { name: /Viaje/ }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(dialog).toContainText("las deudas se compensan entre todos");
  await expect(dialog).toContainText("Te debe S/ 60.00");
  await expect(dialog).toContainText("antes: te debe S/ 75.00");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  await open.click();
  answers.push(503);
  const save = dialog.getByRole("button", { name: "Mover a Viaje" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("no se duplicará");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].body).toEqual({
    operation: "move",
    parts: [{ expense: taxi, version: 1 }],
    target: trip,
    add: [],
  });
  await expect(
    page.getByRole("status").filter({ hasText: "Taxi se movió a Viaje" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Ver", exact: true }),
  ).toHaveAttribute("href", `/espacios/${trip}`);
  await expect(open).toHaveCount(0);
  await expect(page.locator("#month-title")).toBeFocused();
  await page.getByRole("button", { name: "Cerrar aviso" }).click();
  await expect(
    page.getByRole("link", { name: "Ver", exact: true }),
  ).toHaveCount(0);
});

test("un gasto liquidado o que cambió explica por qué no se mueve", async ({
  page,
}) => {
  const { answers } = await serve(page);
  await page.goto("/detalle?mes=2026-12");
  await page.getByRole("button", { name: "Mover Hotel" }).click();
  const paid = page.getByRole("dialog", { name: "Todavía no se puede mover" });
  await expect(paid).toContainText("Ya se liquidó la parte de Bruno.");
  await expect(paid.getByRole("link", { name: "Ver saldos" })).toHaveAttribute(
    "href",
    `/espacios/${home}/pagos`,
  );
  await paid.getByRole("button", { name: "Volver" }).click();
  await page.getByRole("button", { name: "Mover Taxi" }).click();
  answers.push(409);
  await page.getByRole("button", { name: "Mover a Viaje" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "El gasto cambió. Revísalo" }),
  ).toBeVisible();
});

test("mover varios: se eligen, y quien falta se agrega o su gasto se queda", async ({
  page,
}) => {
  const { writes } = await serve(page);
  await page.goto("/espacios/" + home);
  await page.getByRole("button", { name: "Mover varios" }).click();
  await expect(
    page.getByRole("heading", { name: "Elige los gastos" }),
  ).toBeFocused();
  await expect(row(page, "Hotel")).toContainText("Ya se liquidó una parte");
  await expect(row(page, "Entradas")).toContainText("Solo Bruno puede moverlo");
  for (const name of ["Hotel", "Entradas"])
    await expect(row(page, name).getByRole("checkbox")).toBeDisabled();
  const move = page.getByRole("button", { name: "Mover", exact: true });
  await expect(move).toBeDisabled();
  for (const name of ["Taxi", "Cena"])
    await row(page, name).getByRole("checkbox").check();
  await expect(
    page.getByRole("status").filter({ hasText: /2 gastos · S\/\s210.00/ }),
  ).toBeVisible();
  await fits(page);
  await move.click();
  const dialog = page.getByRole("dialog", { name: "Mover 2 gastos" });
  await expect(dialog).toContainText("Elsa no está en Viaje.");
  await expect(
    dialog.getByRole("button", { name: "Agregar a Elsa y mover 2 gastos" }),
  ).toBeEnabled();
  await dialog.getByRole("radio", { name: /Dejar Cena en Casa/ }).check();
  await fits(page);
  await dialog.getByRole("button", { name: "Mover 1 gasto" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Taxi se movió a Viaje" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Gastos registrados" }),
  ).toBeFocused();
  // With somebody missing, one expense can also have its split changed.
  await row(page, "Cena").getByRole("button", { name: "Mover" }).click();
  await page.getByRole("radio", { name: /Cambiar el reparto/ }).check();
  await page.getByRole("button", { name: "Cambiar el reparto" }).click();
  await expect(
    page.getByRole("heading", { name: "Editar gasto" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancelar edición" }).click();
  await row(page, "Cena").getByRole("button", { name: "Mover" }).click();
  await page.getByRole("button", { name: "Agregar a Elsa y mover" }).click();
  await expect(row(page, "Cena")).toHaveCount(0);
  expect(writes.map((one) => one.body)).toEqual([
    {
      operation: "move",
      parts: [{ expense: taxi, version: 1 }],
      target: trip,
      add: [],
    },
    {
      operation: "move",
      parts: [{ expense: dinner, version: 1 }],
      target: trip,
      add: [elsa],
    },
  ]);
});
