import { expect, test, type Page } from "@playwright/test";

const csrf = "a".repeat(43);
const personal = "10000000-0000-4000-8000-000000000000";
const own = "20000000-0000-4000-8000-000000000001";
const configuration = {
  context: {
    actor: { id: "admin", role: "admin", participantId: null },
    ledgerVersion: 7,
    configuration: { mode: "separate" },
    configurationChosenBy: "admin",
    participants: [],
    expenses: [],
    payments: [],
  },
  summary: {
    configurationLocked: false,
    configurationChosen: true,
    pendingCount: 0,
    confirmedCount: 0,
  },
};
/** The month grows by one expense every time something is saved. */
async function serve(page: Page) {
  let expenses = 40;
  await page.route("**/api/spaces?**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).searchParams.has("detail")
        ? {
            csrfToken: csrf,
            expenses: Array.from({ length: expenses }, (_, index) => ({
              id: `30000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              version: 1,
              state: "active",
              payerId: own,
              description: `Taxi ${index + 1}`,
              spentOn: "2026-12-26",
              currency: "PEN",
              amountMinor: "1000",
              splits: [{ participantId: own, amountMinor: "1000" }],
              spaceId: personal,
              spaceName: "Personal",
              me: own,
              names: { [own]: "Inés" },
              canEdit: true,
            })),
          }
        : {
            csrfToken: csrf,
            dashboard: {
              displayName: "Inés Paz",
              admin: true,
              expenses: [],
              balances: [],
              spaces: [
                {
                  id: personal,
                  name: "Personal",
                  kind: "personal",
                  owner: true,
                  role: "creator",
                },
              ],
            },
          },
    }),
  );
  await page.route("**/api/contacts", (route) =>
    route.fulfill({ json: { contacts: [], csrfToken: csrf } }),
  );
  await page.route("**/api/users", (route) =>
    route.fulfill({ json: { users: [], csrfToken: csrf } }),
  );
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "admin",
        participantId: own,
        csrfToken: csrf,
        participants: [{ id: own, displayName: "Inés Paz" }],
      },
    }),
  );
  await page.route("**/api/payments", (route) =>
    route.fulfill({ json: configuration }),
  );
  await page.route("**/api/chat", (route) =>
    route.fulfill({ json: { enabled: false } }),
  );
  await page.route("**/api/imports", (route) => {
    const command = route.request().postDataJSON();
    const confirm = command.operation === "confirm";
    if (confirm) expenses++;
    return route.fulfill({
      json: {
        job: {
          id: "40000000-0000-4000-8000-000000000001",
          version: confirm ? 2 : 1,
          state: confirm ? "persisted" : "preview",
          sourceType: "manual",
          rows: confirm
            ? []
            : command.rows.map((row: object) => ({
                ...row,
                warnings: [],
                duplicateExpenseIds: [],
              })),
          results: [],
        },
      },
    });
  });
}

for (const [path, title] of [
  ["/", "Gastos"],
  ["/detalle?mes=2026-12", "Detalle de gastos"],
  ["/contactos", "Contactos"],
  ["/administrar", "Administración"],
  ["/administrar/liquidacion", "Configuración de liquidación"],
])
  test(`el header está completo en ${path}`, async ({ page }) => {
    await serve(page);
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    const header = page.getByRole("banner");
    await expect(header).toContainText("Gastos compartidos");
    await expect(header).toContainText("Inés Paz");
    for (const name of ["Contactos", "Administración"])
      await expect(header.getByRole("link", { name })).toBeVisible();
    await expect(
      header.getByRole("button", { name: "Cerrar sesión" }),
    ).toBeVisible();
    // It stays in view however long the page is.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(header).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const add = header.getByRole("button", { name: "Ingresar gasto" });
    // Only where expenses are seen; the others keep their own main action.
    if (path !== "/" && !path.startsWith("/detalle"))
      return void (await expect(add).toHaveCount(0));
    await add.click();
    const entry = page.getByRole("dialog", { name: "Ingresar gasto" });
    await expect(entry).toBeVisible();
    await entry.getByRole("button", { name: "Cerrar" }).click();
    await expect(entry).toHaveCount(0);
    await expect(add).toBeFocused();
  });

test("un gasto ingresado desde el header aparece en el detalle abierto", async ({
  page,
}) => {
  await serve(page);
  await page.goto("/detalle?mes=2026-12");
  await expect(page.getByText("40 gastos")).toBeVisible();
  await page.getByRole("button", { name: "Ingresar gasto" }).click();
  const entry = page.getByRole("dialog");
  await entry.getByLabel("Descripción").fill("Pan");
  await entry.getByLabel("Importe").fill("10.00");
  await entry.getByRole("button", { name: "Revisar y agregar" }).click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByText("Gastos guardados.")).toBeVisible();
  await expect(page.getByText("41 gastos")).toBeVisible();
});

test("el header no saca de una configuración en revisión", async ({ page }) => {
  await serve(page);
  await page.goto("/administrar/liquidacion");
  await page.getByLabel("Modo", { exact: true }).selectOption("consolidated");
  await page.getByLabel("PEN por USD", { exact: true }).fill("3.75");
  await page.getByRole("button", { name: "Revisar configuración" }).click();
  const header = page.getByRole("banner");
  await header.getByRole("link", { name: "Gastos compartidos" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Termina la revisión",
  );
  expect(page.url()).toContain("/administrar/liquidacion");
});
