import { test, expect, type Page } from "@playwright/test";
import type { ImportJob } from "../src/server/import-contract";
const participants = [
  { id: "a", displayName: "Ana" },
  { id: "b", displayName: "Bruno" },
];
const session = {
  role: "admin",
  participantId: null,
  participants,
  csrfToken: "A".repeat(43),
};
const books = Object.fromEntries(
  ["PEN", "USD"].map((c) => [
    c,
    { totalMinor: "0", balances: [], transfers: [], minimumProven: true },
  ]),
);
async function mock(page: Page) {
  await page.route("**/api/session", (r) => r.fulfill({ json: session }));
  await page.route("**/api/expenses", (r) =>
    r.fulfill({ json: { expenses: [] } }),
  );
  await page.route("**/api/summary", (r) =>
    r.fulfill({ json: { summary: books } }),
  );
  await page.route("**/api/payments", (r) =>
    r.fulfill({
      json: {
        context: {
          actor: { id: "actor", role: "admin", participantId: null },
          ledgerVersion: 1,
          configuration: { mode: "separate" },
          configurationChosenBy: "admin",
          participants: ["a", "b"],
          expenses: [],
          positions: [],
          reconciliationRequired: [],
          payments: [],
          bilateralEvents: [],
        },
        summary: {
          ledgerVersion: 1,
          configurationChosen: true,
          configuration: { mode: "separate" },
          originalExpenseTotals: { PEN: "0", USD: "0" },
          pendingCount: 0,
          confirmedCount: 0,
          configurationLocked: false,
          closed: true,
          books,
        },
        warnings: [],
      },
    }),
  );
}
async function open(page: Page) {
  await page
    .getByRole("button", { name: "Ingresar gastos", exact: true })
    .click();
  const dialog = page.getByRole("region", {
    name: "Ingresar gastos",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toBeVisible();
  return dialog;
}
async function fill(page: Page) {
  await page
    .getByLabel("Descripción gasto 1", { exact: true })
    .fill("Cena compartida");
  await page.getByLabel("Fecha gasto 1", { exact: true }).fill("2026-10-30");
  await page.getByLabel("Importe gasto 1", { exact: true }).fill("10.00");
}
function mockImports(page: Page, interrupted = false) {
  let job: ImportJob = {
    id: "10000000-0000-4000-8000-000000000001",
    version: 1,
    state: "preview",
    createdAt: "2026-12-09T00:00:00Z",
    expiresAt: "2099-01-01T00:00:00Z",
    sourceType: "manual",
    rows: [],
    results: [],
  };
  const confirmations: string[] = [];
  const operations: string[] = [];
  void page.route("**/api/imports**", async (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { job } });
    const c = r.request().postDataJSON();
    operations.push(c.operation);
    if (c.operation === "create" || c.operation === "save")
      job = { ...job, rows: c.rows, version: job.version + 1 };
    if (c.operation === "cancel")
      job = { ...job, state: "cancelled", version: job.version + 1 };
    if (c.operation === "confirm") {
      confirmations.push(r.request().headers()["idempotency-key"]);
      if (interrupted && confirmations.length === 1) return r.abort("failed");
      job = {
        ...job,
        state: "persisted",
        version: job.version + 1,
        results: job.rows.map((row) => ({
          rowId: row.id,
          status: "persisted",
          expenseId: "20000000-0000-4000-8000-000000000001",
        })),
      };
    }
    return r.fulfill({ json: { job } });
  });
  return { confirmations, operations };
}

test("Las URLs del viaje conservan la vista y el encabezado persiste", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/pagos");
  await expect(page).toHaveURL(/\/pagos$/);
  const nav = page.getByRole("navigation", { name: "Vistas del viaje" });
  await expect(nav.getByRole("link")).toHaveText(["Saldos", "Gastos"]);
  await expect(
    nav.getByRole("link", { name: "Saldos", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page
    .locator(".trip-header")
    .evaluate((node) => node.setAttribute("data-persisted", "yes"));
  await nav.getByRole("link", { name: "Gastos", exact: true }).click();
  await expect(page).toHaveURL(/\/gastos$/);
  await expect(page.locator(".trip-header")).toHaveAttribute(
    "data-persisted",
    "yes",
  );
  await expect(
    page.getByRole("heading", { name: "Gastos registrados", exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    nav.getByRole("link", { name: "Gastos", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const geometry = await page.evaluate(() => {
    const logo = document.querySelector(".trip-logo")!;
    const size = logo.getBoundingClientRect();
    return {
      circle: getComputedStyle(logo).borderRadius,
      width: size.width,
      height: size.height,
      overflow: document.documentElement.scrollWidth > innerWidth,
      account: document.querySelector(".trip-account")!.getBoundingClientRect()
        .bottom,
      actions: document.querySelector(".trip-actions")!.getBoundingClientRect()
        .top,
      sticky: getComputedStyle(document.querySelector(".trip-header")!)
        .position,
    };
  });
  expect(geometry.circle).toBe("50%");
  expect(geometry.width).toBe(geometry.height);
  expect(geometry.account).toBeLessThanOrEqual(geometry.actions);
  expect(geometry.overflow).toBe(false);
  expect(geometry.sticky).toBe("sticky");
});

test("el ingreso se abre en la página, conserva filtros, protege cambios y devuelve foco al cerrar", async ({
  page,
}) => {
  await mock(page);
  await page.goto("/gastos");
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByLabel("Buscar", { exact: true }).fill("taxi");
  const dialog = await open(page);
  await expect(
    page.getByRole("heading", { name: "Ingresar gastos", exact: true }),
  ).toBeFocused();
  await expect(page.getByLabel("Buscar", { exact: true })).toBeVisible();
  await page
    .getByLabel("Descripción gasto 1", { exact: true })
    .fill("Sin guardar");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Cerrar registro de gastos" }).click();
  await expect(dialog).toBeVisible();
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toHaveValue("Sin guardar");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Cerrar registro de gastos" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Buscar", { exact: true })).toHaveValue("taxi");
  await expect(
    page.getByRole("button", { name: "Ingresar gastos", exact: true }),
  ).toBeFocused();
});

test("revisión y confirmación comparten un solo modal; guardar actualiza la vista", async ({
  page,
}) => {
  await mock(page);
  const state = mockImports(page);
  let reads = 0;
  await page.route("**/api/expenses", (r) => {
    reads++;
    return r.fulfill({ json: { expenses: [] } });
  });
  await page.goto("/gastos");
  await open(page);
  await fill(page);
  await page
    .getByRole("button", { name: "Agregar otro gasto", exact: true })
    .click();
  await expect(
    page.getByLabel("Descripción gasto 2", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Quitar gasto 2", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Revisar y agregar", exact: true })
    .click();
  const confirmation = page.getByRole("dialog", {
    name: "Confirmar gasto",
    exact: true,
  });
  await expect(confirmation).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  expect(state.confirmations).toHaveLength(0);
  await confirmation
    .getByRole("button", { name: "Volver", exact: true })
    .click();
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toHaveValue("Cena compartida");
  // Escape in the confirmation only goes back to the form.
  await page
    .getByRole("button", { name: "Revisar y agregar", exact: true })
    .click();
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Revisar y agregar", exact: true })
    .click();
  const before = reads;
  await confirmation
    .getByRole("button", { name: "Confirmar", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "Gastos guardados." }),
  ).toBeVisible();
  await expect.poll(() => reads).toBeGreaterThan(before);
  expect(state.confirmations).toHaveLength(1);
  await expect(page).toHaveURL(/\/gastos$/);
});

test("un resultado incierto se recupera al refrescar y reintenta la misma clave", async ({
  page,
}) => {
  await mock(page);
  const state = mockImports(page, true);
  await page.goto("/pagos");
  await open(page);
  await fill(page);
  await page
    .getByRole("button", { name: "Revisar y agregar", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Confirmación pendiente de comprobar" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Confirmación pendiente de comprobar" }),
  ).toBeVisible();
  await page
    .getByRole("button", {
      name: "Reintentar la misma confirmación",
      exact: true,
    })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(state.confirmations).toHaveLength(2);
  expect(state.confirmations[0]).toBe(state.confirmations[1]);
});

test("editar un gasto protege navegación, alta y cierre de sesión", async ({
  page,
}) => {
  await mock(page);
  await page.route("**/api/expenses", (r) =>
    r.fulfill({
      json: {
        expenses: [
          {
            id: "e",
            payerId: "a",
            description: "Cena",
            spentOn: "2026-10-30",
            amountMinor: "1000",
            currency: "PEN",
            source: "manual",
            state: "active",
            version: 1,
            splits: [
              { participantId: "a", amountMinor: "500" },
              { participantId: "b", amountMinor: "500" },
            ],
          },
        ],
      },
    }),
  );
  let logouts = 0;
  await page.route("**/api/access/logout", (r) => {
    logouts++;
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page
    .getByRole("button", { name: "Revisar antes de guardar", exact: true })
    .click();
  // The window covers these; the guard still holds if they are reached.
  await page
    .getByRole("link", { name: "Saldos", exact: true })
    .dispatchEvent("click");
  await expect(page).toHaveURL(/\/gastos$/);
  await page
    .getByRole("button", { name: "Ingresar gastos", exact: true })
    .dispatchEvent("click");
  await expect(
    page.getByRole("region", { name: "Ingresar gastos" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Cerrar sesión", exact: true })
    .dispatchEvent("click");
  expect(logouts).toBe(0);
});

test("una sesión vencida en el modal retira también el contenido subyacente", async ({
  page,
}) => {
  await mock(page);
  await page.route("**/api/access/pin/users", (r) =>
    r.fulfill({ json: { users: [] } }),
  );
  await page.route("**/api/imports", (r) =>
    r.fulfill({ status: 401, json: { error: "La sesión terminó." } }),
  );
  await page.goto("/gastos");
  await open(page);
  await fill(page);
  await page
    .getByRole("button", { name: "Revisar y agregar", exact: true })
    .click();
  await expect(page.locator(".trip-header")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Gastos registrados", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", {
      name: "Ingresa a tus espacios",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("alert").filter({ hasText: "La sesión terminó" }),
  ).toBeVisible();
});

test("descartar una edición para ingresar gastos limpia el editor anterior", async ({
  page,
}) => {
  await mock(page);
  await page.route("**/api/expenses", (r) =>
    r.fulfill({
      json: {
        expenses: [
          {
            id: "e",
            payerId: "a",
            description: "Cena",
            spentOn: "2026-10-30",
            amountMinor: "1000",
            currency: "PEN",
            source: "manual",
            state: "active",
            version: 1,
            splits: [
              { participantId: "a", amountMinor: "500" },
              { participantId: "b", amountMinor: "500" },
            ],
          },
        ],
      },
    }),
  );
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByLabel("Descripción", { exact: true }).fill("Otra");
  page.once("dialog", (d) => d.dismiss());
  await page
    .getByRole("button", { name: "Ingresar gastos", exact: true })
    .dispatchEvent("click");
  await expect(
    page.getByRole("region", { name: "Ingresar gastos" }),
  ).toHaveCount(0);
  page.once("dialog", (d) => d.accept());
  await page
    .getByRole("button", { name: "Ingresar gastos", exact: true })
    .dispatchEvent("click");
  await page.getByRole("button", { name: "Cerrar registro de gastos" }).click();
  await expect(
    page.getByRole("heading", { name: "Editar gasto", exact: true }),
  ).toHaveCount(0);
});

test("una lectura anterior no sobrescribe los gastos recargados después de guardar", async ({
  page,
}) => {
  await mock(page);
  const state = mockImports(page);
  let release: (() => void) | undefined;
  let reads = 0;
  const savedExpense = {
    id: "e",
    payerId: "a",
    description: "Gasto actualizado",
    spentOn: "2026-10-30",
    amountMinor: "1000",
    currency: "PEN",
    source: "manual",
    state: "active",
    version: 1,
    splits: [
      { participantId: "a", amountMinor: "500" },
      { participantId: "b", amountMinor: "500" },
    ],
  };
  await page.route("**/api/expenses", async (r) => {
    const old = ++reads === 1;
    if (old)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    await r.fulfill({ json: { expenses: old ? [] : [savedExpense] } });
  });
  await page.goto("/gastos");
  await expect.poll(() => reads).toBe(1);
  await open(page);
  await fill(page);
  await page
    .getByRole("button", { name: "Revisar y agregar", exact: true })
    .click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Gasto actualizado", exact: true }),
  ).toBeVisible();
  release?.();
  await expect(
    page.getByRole("heading", { name: "Gasto actualizado", exact: true }),
  ).toBeVisible();
  expect(state.confirmations).toHaveLength(1);
});

test("una cuenta ajena al viaje vuelve a su inicio en vez de abrir otro libro", async ({
  page,
}) => {
  await page.route("**/api/session", (route) => {
    expect(route.request().headers()["x-space-id"]).toBeUndefined();
    return route.fulfill({ status: 403, json: { error: "Sin permiso" } });
  });
  await page.route("**/api/{expenses,payments}", (route) =>
    route.fulfill({ status: 403, json: { error: "Sin permiso" } }),
  );
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: {
        dashboard: {
          spaces: [],
          balances: [],
          expenses: [],
          admin: false,
          displayName: "Fixture",
        },
        csrfToken: "a".repeat(43),
      },
    }),
  );
  for (const path of ["/gastos", "/pagos"]) {
    await page.goto(path);
    await expect(page).toHaveURL("/");
    await expect(
      page.getByRole("heading", { name: "Mis gastos", exact: true }),
    ).toBeVisible();
  }
});
