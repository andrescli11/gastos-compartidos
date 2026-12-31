import { expect, test } from "@playwright/test";
const a = "10000000-0000-4000-8000-000000000001",
  b = "10000000-0000-4000-8000-000000000002",
  id = "30000000-0000-4000-8000-000000000001";
const context = {
  role: "participant",
  participantId: a,
  csrfToken: "A".repeat(43),
  participants: [
    { id: a, displayName: "Fixture A" },
    { id: b, displayName: "Fixture B" },
  ],
};
const expense = {
  id,
  payerId: a,
  description: "Cena fixture",
  spentOn: "2026-01-01",
  amountMinor: "1000",
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 1,
  splits: [
    { participantId: a, amountMinor: "500" },
    { participantId: b, amountMinor: "500" },
  ],
};
async function mockSession(page: import("@playwright/test").Page) {
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: context }),
  );
  await page.route("**/api/summary", (route) =>
    route.fulfill({
      json: {
        summary: {
          PEN: {
            totalMinor: "0",
            balances: [],
            transfers: [],
            minimumProven: true,
          },
          USD: {
            totalMinor: "0",
            balances: [],
            transfers: [],
            minimumProven: true,
          },
        },
      },
    }),
  );
}
test("el encabezado reúne identidad y acciones accesibles según el rol", async ({
  page,
}) => {
  await mockSession(page);
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [] } }),
  );
  for (const role of ["participant", "admin"] as const) {
    await page.route("**/api/session", (route) =>
      route.fulfill({
        json: { ...context, role, participantId: role === "admin" ? null : a },
      }),
    );
    await page.goto("/gastos");
    await expect(
      page.getByRole("heading", { name: "Adiós Yacolino", exact: true }),
    ).toBeVisible();
    const header = page.locator("header");
    await expect(
      header.getByRole("link", { name: "Inicio", exact: true }),
    ).toHaveAttribute("href", "/");
    await expect(
      header.getByRole("button", { name: "Cerrar sesión", exact: true }),
    ).toBeVisible();
    const administration = header.getByRole("link", {
      name: "Administración",
      exact: true,
    });
    if (role === "admin") {
      await expect(administration).toBeVisible();
      await expect(administration).toHaveAttribute("href", "/administrar");
    } else {
      await expect(administration).toHaveCount(0);
      await expect(
        header.getByText("Fixture A", { exact: true }),
      ).toBeVisible();
    }
    await expect(
      page.getByRole("button", { name: "Ingresar gasto", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Saldos", exact: true }),
    ).toHaveAttribute("href", "/pagos");
    await expect(
      page.getByRole("link", { name: "Pagos y cierre", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Resumen por moneda", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Totales del espacio", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.unroute("**/api/session");
  }
});

test("los filtros del home usan un rango de fechas y permiten restaurar todos los gastos", async ({
  page,
}) => {
  await mockSession(page);
  const second = {
    ...expense,
    id: "30000000-0000-4000-8000-000000000002",
    description: "Taxi fixture",
    spentOn: "2026-01-02",
  };
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [expense, second] } }),
  );
  await page.goto("/gastos");
  const filterToggle = page.getByLabel("Buscar y filtrar", { exact: true });
  await expect(filterToggle.locator("svg")).toHaveCount(1);
  await expect(filterToggle).not.toContainText("Buscar y filtrar");
  await expect(page.getByLabel("Buscar", { exact: true })).not.toBeVisible();
  await filterToggle.click();
  await expect(page.getByLabel("Buscar", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Buscar", { exact: true })).toHaveAttribute(
    "placeholder",
    "Buscar por nombre o lugar",
  );
  await expect(page.getByLabel("Quién pagó", { exact: true })).toBeVisible();
  const date = page.getByLabel("Desde", { exact: true });
  const until = page.getByLabel("Hasta", { exact: true });
  await expect(date).toBeVisible();
  const money = page.getByLabel("Moneda", { exact: true });
  await money.selectOption("USD");
  await expect(
    page.getByText("No hay movimientos con estos filtros."),
  ).toBeVisible();
  await expect(filterToggle).toContainText("1");
  await money.selectOption("PEN");
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toBeVisible();
  await money.selectOption("");
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Taxi fixture", exact: true }),
  ).toBeVisible();
  await date.fill("2026-01-02");
  await expect(filterToggle).toContainText("Filtros activos: 1");
  await filterToggle.click();
  await expect(date).not.toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Taxi fixture", exact: true }),
  ).toBeVisible();
  await filterToggle.click();
  await expect(date).toHaveValue("2026-01-02");
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Taxi fixture", exact: true }),
  ).toBeVisible();
  // Both ends count as one filter and are included.
  await until.fill("2026-01-02");
  await expect(filterToggle).toContainText("Filtros activos: 1");
  await expect(
    page.getByRole("heading", { name: "Taxi fixture", exact: true }),
  ).toBeVisible();
  await date.fill("2026-01-01");
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toBeVisible();
  await date.fill("");
  await until.fill("2026-01-01");
  await expect(
    page.getByRole("heading", { name: "Taxi fixture", exact: true }),
  ).toHaveCount(0);
  await until.fill("");
  await date.fill("2026-01-03");
  await expect(
    page.getByText("No hay movimientos con estos filtros.", { exact: true }),
  ).toBeVisible();
  await date.fill("");
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Taxi fixture", exact: true }),
  ).toBeVisible();
});

test("un gasto editado conserva su lugar en la lista", async ({ page }) => {
  await mockSession(page);
  const taxi = {
    ...expense,
    id: "30000000-0000-4000-8000-000000000002",
    description: "Taxi fixture",
    spentOn: "2026-01-02",
  };
  const updated = { ...expense, description: "Cena corregida", version: 2 };
  let saved = false;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "GET")
      // The refresh after saving fails: the place comes from the page itself.
      return saved
        ? route.abort()
        : route.fulfill({ json: { expenses: [taxi, expense] } });
    saved = true;
    return route.fulfill({ json: { expense: updated } });
  });
  await page.goto("/gastos");
  await page
    .getByRole("button", { name: "Editar", exact: true })
    .nth(1)
    .click();
  await page.getByLabel("Nombre", { exact: true }).fill("Cena corregida");
  await page.getByRole("button", { name: "Revisar antes de guardar" }).click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: /^(Taxi fixture|Cena corregida)$/ }),
  ).toHaveText(["Taxi fixture", "Cena corregida"]);
});

test("edición revisada, guardado explícito y búsqueda", async ({ page }) => {
  await mockSession(page);
  let writes = 0;
  const updated = { ...expense, description: "Cena corregida", version: 2 };
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: { expenses: [writes ? updated : expense] },
      });
    writes++;
    expect(route.request().headers()["x-csrf-token"]).toBe(context.csrfToken);
    expect(route.request().postDataJSON()).toMatchObject({
      operation: "update",
      amountMinor: "1000",
      expectedVersion: 1,
    });
    return route.fulfill({ json: { expense: updated } });
  });
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Cena corregida");
  await page.getByRole("button", { name: "Revisar antes de guardar" }).click();
  expect(writes).toBe(0);
  await expect(
    page.getByRole("heading", { name: "Confirmar cambios" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByText("Gasto guardado.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Cena corregida", exact: true }),
  ).toBeVisible();
  expect(writes).toBe(1);
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByLabel("Buscar", { exact: true }).fill("sin coincidencia");
  await expect(
    page.getByText("No hay movimientos con estos filtros."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test("edición incierta mantiene la clave incluso tras un 429", async ({
  page,
}) => {
  await mockSession(page);
  const keys: string[] = [];
  let writes = 0;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { expenses: [expense] } });
    keys.push(route.request().headers()["idempotency-key"]);
    expect(route.request().postDataJSON().operation).toBe("update");
    writes++;
    if (writes === 1)
      return route.fulfill({ status: 503, json: { error: "No disponible" } });
    if (writes === 2)
      return route.fulfill({ status: 429, json: { error: "Límite" } });
    return route.fulfill({ json: { expense: { ...expense, version: 2 } } });
  });
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByRole("button", { name: "Revisar antes de guardar" }).click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Volver", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Reintentar la misma operación" })
    .click();
  await expect(page.getByText("Límite", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Volver", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Reintentar la misma operación" })
    .click();
  await expect(
    page.getByText("Gasto guardado.", { exact: true }),
  ).toBeVisible();
  expect(writes).toBe(3);
  expect(new Set(keys).size).toBe(1);
});
test("recarga recupera la clave pendiente sin guardar automáticamente", async ({
  page,
}) => {
  await mockSession(page);
  const keys: string[] = [];
  let writes = 0;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { expenses: [expense] } });
    writes++;
    keys.push(route.request().headers()["idempotency-key"]);
    return writes === 1
      ? route.fulfill({ status: 503, json: { error: "No disponible" } })
      : route.fulfill({ json: { expense } });
  });
  // Token CSRF sintético con longitud real para el diario cifrado.
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { ...context, csrfToken: "A".repeat(43) } }),
  );
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByRole("button", { name: "Revisar antes de guardar" }).click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Reintentar la misma operación" }),
  ).toBeVisible();
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(
    page.getByText("Se recuperó una operación pendiente.", { exact: false }),
  ).toBeVisible();
  expect(writes).toBe(1);
  await page
    .getByRole("button", { name: "Reintentar la misma operación" })
    .click();
  await expect(
    page.getByText("Gasto guardado.", { exact: true }),
  ).toBeVisible();
  expect(keys[0]).toBe(keys[1]);
});
test("un primer rechazo inequívoco no deja una operación incierta recuperable", async ({
  page,
}) => {
  await mockSession(page);
  await page.route("**/api/expenses", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { expenses: [expense] } })
      : route.fulfill({
          status: 400,
          json: { error: "Revisa los datos del gasto." },
        }),
  );
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByRole("button", { name: "Revisar antes de guardar" }).click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByText("Revisa los datos del gasto.", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => sessionStorage.getItem("cusco.pending.v1")),
  ).toBeNull();
  await expect(
    page.getByRole("button", { name: "Volver", exact: true }),
  ).toBeEnabled();
});

test("home lleva directamente al gasto inicial y no muestra la lista total en el ingreso", async ({
  page,
}) => {
  await mockSession(page);
  let financialWrites = 0;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() !== "GET") financialWrites++;
    return route.fulfill({ json: { expenses: [expense] } });
  });
  await page.route("**/api/imports", (route) =>
    route.fulfill({ json: { jobs: [] } }),
  );
  await page.goto("/gastos");
  await expect(
    page.getByRole("region", { name: "Resumen por moneda" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Ingresar gasto", exact: true })
    .click();
  await expect(page).toHaveURL(/\/gastos$/);
  await expect(
    page.getByRole("heading", { name: "Ingresar gasto", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Nombre gasto 1", { exact: true }),
  ).toBeVisible();
  const entryModal = page.getByRole("region", {
    name: "Ingresar gasto",
    exact: true,
  });
  await expect(
    entryModal.getByRole("heading", {
      name: "Movimientos",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    entryModal.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toHaveCount(0);
  await expect(entryModal.getByRole("table")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Agregar otro gasto", exact: true }),
  ).toBeVisible();
  expect(financialWrites).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("dashboard permite editar y anular con revisión explícita", async ({
  page,
}) => {
  await mockSession(page);
  let writes = 0;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { expenses: [expense] } });
    writes++;
    expect(route.request().postDataJSON().operation).toBe("void");
    return route.fulfill({
      json: { expense: { ...expense, state: "voided" } },
    });
  });
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue(
    expense.description,
  );
  await expect(page.getByLabel("Nombre", { exact: true })).toBeFocused();
  const editor = page.getByRole("dialog", { name: "Editar gasto" });
  await expect(editor).toBeVisible();
  // Nothing changed: Escape closes it and returns to where it was opened.
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  const trigger = page.getByRole("button", { name: "Editar", exact: true });
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByLabel("Nombre", { exact: true }).fill("Otra");
  page.once("dialog", (dialog) => dialog.dismiss());
  await editor.getByRole("button", { name: "Cerrar", exact: true }).click();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue("Otra");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancelar edición" }).click();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Anular", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Confirmar anulación" }),
  ).toBeVisible();
  expect(writes).toBe(0);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByText("Gasto guardado.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Cena fixture", exact: true }),
  ).toHaveCount(0);
  expect(writes).toBe(1);
});

test("salir del ingreso protege los gastos sin guardar", async ({ page }) => {
  await mockSession(page);
  await page.route("**/api/imports", (route) =>
    route.fulfill({ json: { jobs: [] } }),
  );
  await page.goto("/gastos/nuevo");
  await page
    .getByLabel("Nombre gasto 1", { exact: true })
    .fill("Borrador local");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page
    .getByRole("button", { name: "Cerrar registro de gastos", exact: true })
    .click();
  await expect(page.getByLabel("Nombre gasto 1", { exact: true })).toHaveValue(
    "Borrador local",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Cerrar registro de gastos", exact: true })
    .click();
  await expect(page).toHaveURL("/gastos");
});

test("enlaces anteriores llevan al ingreso unificado", async ({ page }) => {
  await mockSession(page);
  await page.route("**/api/imports", (route) =>
    route.fulfill({ json: { jobs: [] } }),
  );
  for (const path of [
    "/gastos/nuevo/individual",
    "/gastos/nuevo/lote",
    "/importar",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/gastos\/nuevo$/);
    await expect(
      page.getByLabel("Nombre gasto 1", { exact: true }),
    ).toBeVisible();
  }
});

test("tabla en escritorio y tarjetas en móvil conservan reparto y acciones", async ({
  page,
  isMobile,
}) => {
  await mockSession(page);
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [expense] } }),
  );
  await page.goto("/gastos");
  const table = page.locator(".expense-table-wrap");
  const cards = page.locator(".expense-mobile");
  if (isMobile) {
    await expect(cards.locator("article")).toBeVisible();
    await expect(table).not.toBeVisible();
  } else {
    await expect(table).toBeVisible();
    await expect(cards).not.toBeVisible();
    await expect(table.getByRole("columnheader")).toHaveText([
      "Reparto",
      "Movimiento",
      "Fecha",
      "Pagó",
      "Tu parte",
      "Importe",
      "Acciones",
    ]);
    await expect(table.getByRole("rowheader")).toHaveText("Cena fixture");
  }
  const visible = isMobile ? cards : table;
  await visible
    .getByRole("button", {
      name: "Mostrar reparto de Cena fixture",
      exact: true,
    })
    .click();
  await expect(visible.getByText("Fixture B", { exact: true })).toBeVisible();
  await visible.getByRole("button", { name: "Editar", exact: true }).click();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveValue(
    "Cena fixture",
  );
  await page
    .getByRole("button", { name: "Cancelar edición", exact: true })
    .click();
  await expect(page.getByLabel("Nombre", { exact: true })).toHaveCount(0);
});

test("repartos individuales y generales conservan importes, moneda y selección al filtrar", async ({
  page,
  isMobile,
}) => {
  await mockSession(page);
  const rows = [
    {
      ...expense,
      amountMinor: "1001",
      splits: [
        { participantId: a, amountMinor: "667" },
        { participantId: b, amountMinor: "334" },
      ],
    },
    {
      ...expense,
      id: "30000000-0000-4000-8000-000000000002",
      description: "Alojamiento fixture",
      payerId: b,
      currency: "USD",
      amountMinor: "12589",
      splits: [{ participantId: a, amountMinor: "12589" }],
    },
  ];
  let writes = 0;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() !== "GET") writes++;
    return route.fulfill({ json: { expenses: rows } });
  });
  await page.goto("/gastos");
  const surface = page.locator(
    isMobile ? ".expense-mobile" : ".expense-table-wrap",
  );
  const first = surface.getByRole("button", {
    name: /^(Mostrar|Ocultar) reparto de Cena fixture$/,
  });
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(
    surface.getByLabel("Reparto de Cena fixture", { exact: true }),
  ).not.toBeVisible();
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await expect(first).toHaveAccessibleName("Ocultar reparto de Cena fixture");
  const firstParts = surface.getByLabel("Reparto de Cena fixture", {
    exact: true,
  });
  await expect(firstParts).toBeVisible();
  await expect(firstParts).toContainText("6.67");
  await expect(firstParts).toContainText("3.34");
  await expect(firstParts.locator('[data-self="true"]').first()).toContainText(
    "Fixture A",
  );
  if (!isMobile) {
    await expect(firstParts.locator("caption")).toHaveText("Reparto · PEN");
    await expect(
      firstParts.locator("xpath=ancestor::tr[1]/preceding-sibling::tr[1]"),
    ).toContainText("Cena fixture");
  }
  await page
    .getByRole("button", { name: "Mostrar repartos", exact: true })
    .click();
  const second = surface.getByRole("button", {
    name: "Ocultar reparto de Alojamiento fixture",
    exact: true,
  });
  await expect(second).toHaveAttribute("aria-expanded", "true");
  const secondParts = surface.getByLabel("Reparto de Alojamiento fixture", {
    exact: true,
  });
  await expect(secondParts).toContainText("125.89");
  await expect(secondParts).toContainText("No participa");
  await expect(page.getByText("— No participa")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Ocultar repartos", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByLabel("Buscar", { exact: true }).fill("Cena");
  await page
    .getByRole("button", { name: "Ocultar repartos", exact: true })
    .click();
  await expect(
    surface.getByRole("button", {
      name: "Mostrar reparto de Cena fixture",
      exact: true,
    }),
  ).toHaveAttribute("aria-expanded", "false");
  await page.getByLabel("Buscar", { exact: true }).fill("");
  await expect(second).toHaveAttribute("aria-expanded", "true");
  await page
    .getByRole("button", { name: "Mostrar repartos", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Ocultar repartos", exact: true })
    .click();
  await expect(surface.locator('button[aria-expanded="true"]')).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("siete participantes y filtros activos caben en laptop y móvil", async ({
  page,
}) => {
  await mockSession(page);
  const participants = Array.from({ length: 7 }, (_, index) => ({
    id: index === 0 ? a : `participant-${index}`,
    displayName: `Participante ${index + 1}`,
  }));
  await page.route("**/api/session", (route) =>
    route.fulfill({ json: { ...context, participants } }),
  );
  await page.route("**/api/expenses", (route) =>
    route.fulfill({
      json: {
        expenses: [
          {
            ...expense,
            amountMinor: "700",
            splits: participants.map((p) => ({
              participantId: p.id,
              amountMinor: "100",
            })),
          },
        ],
      },
    }),
  );
  await page.goto("/gastos");
  await page
    .getByRole("button", { name: "Mostrar repartos", exact: true })
    .click();
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByLabel("Buscar", { exact: true }).fill("Cena");
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  for (const width of [1440, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const surface = page.locator(
      width >= 900 ? ".expense-table-wrap" : ".expense-mobile",
    );
    const reparto = surface.getByLabel("Reparto de Cena fixture", {
      exact: true,
    });
    await expect(reparto).toBeVisible();
    await expect(reparto.locator(width >= 900 ? "thead th" : "dt")).toHaveCount(
      7,
    );
    await expect(reparto.locator(width >= 900 ? "tbody td" : "dd")).toHaveText(
      // On wide screens what is known of each part goes under its amount.
      [width >= 900 ? "1.00Pagó la cuenta" : "1.00", ...Array(6).fill("1.00")],
    );
    await expect(
      page.getByRole("button", { name: "Ocultar repartos", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel("Buscar y filtrar", { exact: true }),
    ).toContainText("Filtros activos: 1");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const disclosure = surface.getByRole("button", {
      name: "Ocultar reparto de Cena fixture",
      exact: true,
    });
    const box = await disclosure.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
});

test("Gastos reserva los totales para el viaje y no muestra saldos personales", async ({
  page,
}) => {
  await mockSession(page);
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [expense] } }),
  );
  await page.route("**/api/summary", (route) =>
    route.fulfill({
      json: {
        summary: {
          PEN: {
            totalMinor: "1000",
            balances: [
              { participantId: a, amountMinor: "500" },
              { participantId: b, amountMinor: "-500" },
            ],
            transfers: [],
            minimumProven: true,
          },
          USD: {
            totalMinor: "0",
            balances: [
              { participantId: a, amountMinor: "-700" },
              { participantId: b, amountMinor: "700" },
            ],
            transfers: [],
            minimumProven: true,
          },
        },
      },
    }),
  );
  await page.goto("/gastos");
  await expect(
    page.getByRole("region", { name: "Resumen por moneda", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".personal-balance-totals")).toHaveCount(0);
  await expect(page.getByText("Te deben", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Debes", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Totales del espacio", exact: true }),
  ).toContainText("S/ 10.00");
});

test("los totales del viaje quedan debajo de movimientos y no cambian al filtrar", async ({
  page,
}) => {
  await mockSession(page);
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [expense] } }),
  );
  await page.route("**/api/summary", (route) =>
    route.fulfill({
      json: {
        settlementMode: "consolidated",
        originalExpenseTotals: { PEN: "27000", USD: "66100" },
        summary: {
          PEN: {
            totalMinor: "999999",
            balances: [
              { participantId: a, amountMinor: "17000" },
              { participantId: b, amountMinor: "-17000" },
            ],
            transfers: [],
            minimumProven: true,
          },
          USD: {
            totalMinor: "0",
            balances: [],
            transfers: [],
            minimumProven: true,
          },
        },
      },
    }),
  );
  await page.goto("/gastos");
  const movements = page.getByRole("region", {
    name: "Movimientos",
    exact: true,
  });
  const totals = page.getByRole("region", {
    name: "Totales del espacio",
    exact: true,
  });
  await expect(
    page.getByRole("heading", { name: "Total de gastos del espacio" }),
  ).toBeVisible();
  await expect(totals).toContainText("S/ 270.00");
  await expect(totals).toContainText("US$ 661.00");
  const movementBox = await movements.boundingBox();
  const totalBox = await totals.boundingBox();
  expect(movementBox).not.toBeNull();
  expect(totalBox).not.toBeNull();
  expect(totalBox!.y).toBeGreaterThanOrEqual(
    movementBox!.y + movementBox!.height,
  );
  await expect(page.getByLabel("Buscar", { exact: true })).not.toBeVisible();
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByLabel("Buscar", { exact: true }).fill("sin coincidencia");
  await expect(
    page.getByText("No hay movimientos con estos filtros.", { exact: true }),
  ).toBeVisible();
  await expect(totals).toContainText("S/ 270.00");
  await expect(totals).toContainText("US$ 661.00");
});

test("editar permite escribir importes personalizados y exige un reparto exacto", async ({
  page,
}) => {
  await mockSession(page);
  let writes = 0;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { expenses: [expense] } });
    writes++;
    expect(route.request().postDataJSON()).toMatchObject({
      operation: "update",
      expectedVersion: 1,
      amountMinor: "1000",
      splits: [
        { participantId: a, amountMinor: "400" },
        { participantId: b, amountMinor: "600" },
      ],
    });
    return route.fulfill({ json: { expense: { ...expense, version: 2 } } });
  });
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  const mode = page.getByLabel("Tipo de reparto", { exact: true });
  const first = page.getByLabel("Parte de Fixture A", { exact: true });
  const second = page.getByLabel("Parte de Fixture B", { exact: true });
  const review = page.getByRole("button", { name: "Revisar antes de guardar" });
  // Equal parts open as such, not as amounts somebody typed.
  await expect(mode).toHaveValue("equal");
  await expect(first).toHaveValue("5.00");
  await expect(first).not.toBeEditable();
  await mode.selectOption("custom");
  await expect(first).toBeEditable();
  const box = await first.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(112);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  // Type through the actual field; a collapsed content box must not pass.
  await first.click();
  await expect(first).toBeFocused();
  await first.fill("");
  await first.pressSequentially("4,00");
  await expect(first).toHaveValue("4,00");
  await second.fill("5.99");
  await expect(
    page.getByRole("status").filter({ hasText: "Falta repartir: S/ 0.01" }),
  ).toBeVisible();
  await expect(review).toBeDisabled();
  await second.fill("6.01");
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "El reparto excede el gasto en: S/ 0.01" }),
  ).toBeVisible();
  await expect(review).toBeDisabled();
  for (const invalid of ["", "0", "-1", "6.001", "texto"]) {
    await second.fill(invalid);
    await expect(review).toBeDisabled();
  }
  await second.fill("6.00");
  await expect(review).toBeEnabled();
  await page.getByLabel("Fixture B", { exact: true }).uncheck();
  await expect(second).toBeDisabled();
  await expect(review).toBeDisabled();
  await page.getByLabel("Fixture B", { exact: true }).check();
  await expect(second).toBeEditable();
  await expect(second).toHaveValue("6.00");
  expect(writes).toBe(0);
  await review.click();
  await expect(first).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("S/ 6.00");
  await page.getByRole("button", { name: "Volver", exact: true }).click();
  await expect(first).toBeEditable();
  await expect(first).toHaveValue("4,00");
  await mode.selectOption("equal");
  await expect(first).toHaveAttribute("readonly", "");
  await expect(first).toHaveValue("5.00");
  await expect(second).toHaveValue("5.00");
  await page.getByLabel("Seleccionar todos", { exact: true }).uncheck();
  await expect(first).toHaveValue("");
  await expect(review).toBeDisabled();
  await page.getByLabel("Fixture A", { exact: true }).check();
  await expect(first).toHaveValue("10.00");
  await page.getByLabel("Seleccionar todos", { exact: true }).check();
  await expect(first).toHaveValue("5.00");
  await mode.selectOption("custom");
  await expect(first).toHaveValue("5.00");
  await expect(first).toBeEditable();
  await first.fill("4.00");
  await second.fill("6.00");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await review.click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(
    page.getByText("Gasto guardado.", { exact: true }),
  ).toBeVisible();
  expect(writes).toBe(1);
});

test("siete importes personalizados caben y se editan en una pantalla de 320 px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await mockSession(page);
  const participants = Array.from({ length: 7 }, (_, index) => ({
    id:
      index === 0
        ? a
        : `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    displayName:
      index === 0
        ? "Participante de nombre compuesto"
        : `Persona fixture ${index + 1}`,
  }));
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: { ...context, participants },
    }),
  );
  await page.route("**/api/expenses", (route) =>
    route.fulfill({
      json: {
        expenses: [
          {
            ...expense,
            amountMinor: "700",
            splits: participants.map((p) => ({
              participantId: p.id,
              amountMinor: "100",
            })),
          },
        ],
      },
    }),
  );
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByLabel("Tipo de reparto").selectOption("custom");
  for (const person of participants) {
    const input = page.getByLabel(`Parte de ${person.displayName}`, {
      exact: true,
    });
    await expect(input).toBeEditable();
    await input.fill("1,00");
    const box = await input.boundingBox();
    const label = await input.locator("..").locator("label").boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(112);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(label!.x + label!.width).toBeLessThanOrEqual(box!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  }
  await expect(
    page.getByRole("button", { name: "Revisar antes de guardar" }),
  ).toBeEnabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("un gasto con ítems muestra quién paga cada uno y se corrige al editar", async ({
  page,
}) => {
  await mockSession(page);
  const [one, other] = expense.splits.map((part) => part.participantId);
  const itemized = {
    ...expense,
    amountMinor: "1000",
    splits: [
      { participantId: one, amountMinor: "700" },
      { participantId: other, amountMinor: "300" },
    ],
    items: [
      { name: "Ceviche", amountMinor: "400", participantIds: [one] },
      { name: "Chicha", amountMinor: "600", participantIds: [one, other] },
    ],
  };
  let sent: Record<string, unknown> | null = null;
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() === "POST") {
      sent = route.request().postDataJSON();
      return route.fulfill({
        json: { expense: { ...itemized, ...sent, version: 2 } },
      });
    }
    return route.fulfill({ json: { expenses: [itemized] } });
  });
  await page.goto("/gastos");
  await page
    .getByRole("button", { name: /^Mostrar reparto de/ })
    .filter({ visible: true })
    .click();
  await page.getByText("Ver los 2 ítems").filter({ visible: true }).click();
  await expect(
    page.getByText("Ocultar los 2 ítems").filter({ visible: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Ceviche").filter({ visible: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Editar", exact: true })
    .filter({ visible: true })
    .click();
  await expect(page.getByLabel("Tipo de reparto")).toHaveValue("items");
  // An amount that the items do not add up to cannot be saved.
  const save = page.getByRole("button", { name: "Revisar antes de guardar" });
  await page.getByLabel("Importe", { exact: true }).fill("11.00");
  await expect(save).toBeDisabled();
  await expect(page.getByText(/faltan S\/ 1.00/)).toBeVisible();
  await page.getByRole("button", { name: "Corregir ítems" }).click();
  await page.getByLabel("Importe de Ceviche").fill("5");
  await page.getByRole("button", { name: "Terminar de corregir" }).click();
  await page.getByRole("button", { name: /^Ceviche/ }).click();
  await page
    .getByRole("group", { name: "Quiénes pagan Ceviche" })
    .getByRole("button", { name: "Todos", exact: true })
    .click();
  await save.click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByText("Gasto guardado.")).toBeVisible();
  expect(sent).toMatchObject({
    amountMinor: "1100",
    splits: [{ amountMinor: "550" }, { amountMinor: "550" }],
    items: [
      { name: "Ceviche", amountMinor: "500", participantIds: [one, other] },
      { name: "Chicha", amountMinor: "600" },
    ],
  });
});

test("un reparto desigual se abre como personalizado, con sus importes", async ({
  page,
}) => {
  await mockSession(page);
  await page.route("**/api/expenses", (route) =>
    route.fulfill({
      json: {
        expenses: [
          {
            ...expense,
            splits: [
              { participantId: a, amountMinor: "499" },
              { participantId: b, amountMinor: "501" },
            ],
          },
        ],
      },
    }),
  );
  await page.goto("/gastos");
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await expect(page.getByLabel("Tipo de reparto")).toHaveValue("custom");
  await expect(page.getByLabel("Parte de Fixture A")).toHaveValue("4.99");
});

test("un gasto individual no muestra reparto en la lista del espacio", async ({
  page,
}) => {
  await mockSession(page);
  const own = {
    ...expense,
    id: "30000000-0000-4000-8000-000000000009",
    description: "Libro fixture",
    splits: [{ participantId: a, amountMinor: "1000" }],
  };
  let expenses = [own, expense];
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses } }),
  );
  await page.goto("/gastos");
  const toggles = page.getByRole("button", { name: /^Mostrar reparto de/ });
  await expect(toggles).toHaveCount(1);
  await expect(toggles).toHaveAccessibleName("Mostrar reparto de Cena fixture");
  await page.getByRole("button", { name: "Mostrar repartos" }).click();
  await expect(
    page.getByRole("button", { name: "Ocultar repartos" }),
  ).toBeVisible();
  // Paid entirely for somebody else: that is a split.
  expenses = [{ ...own, splits: [{ participantId: b, amountMinor: "1000" }] }];
  await page.reload();
  await expect(toggles).toHaveCount(1);
  expenses = [own];
  await page.reload();
  await expect(page.getByText("1 movimiento", { exact: true })).toBeVisible();
  await expect(toggles).toHaveCount(0);
  await expect(page.getByRole("button", { name: /repartos/ })).toHaveCount(0);
  await expect(
    page.getByRole("columnheader", { name: "Reparto", includeHidden: true }),
  ).toHaveCount(0);
});
