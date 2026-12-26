import { expect, test } from "@playwright/test";

const spaces = Array.from({ length: 11 }, (_, index) => ({
  id: "10000000-0000-4000-8000-" + String(index).padStart(12, "0"),
  name: ["Personal", "Adiós Yacolino", "Casa"][index] ?? "Espacio " + index,
  kind: index === 0 ? "personal" : "shared",
  owner: true,
}));
const balances = Array.from({ length: 6 }, (_, index) => ({
  id: "30000000-0000-4000-8000-" + String(index).padStart(12, "0"),
  name: "Persona " + (index + 1),
  PEN: "6000",
  USD: "0",
  spaceCount: 2,
  spaceName: "Adiós Yacolino",
}));

test("el inicio mide el espacio disponible y expande ambas listas en la misma página", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "La comprobación de área visible corresponde a laptop.");
  await page.setViewportSize({ width: 1366, height: 650 });
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: {
        dashboard: {
          spaces,
          balances,
          admin: false,
          displayName: "Fixture",
          expenses: [],
        },
        csrfToken: "a".repeat(43),
      },
    }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Adiós Yacolino Compartido" }),
  ).toBeVisible();
  const summary = page.getByRole("button", { name: "Ver detalle de gastos" });
  const expandSpaces = page.getByRole("button", {
    name: "Mostrar más espacios",
  });
  const expandBalances = page.getByRole("button", {
    name: "Mostrar más saldos",
  });
  const baseHeight = () =>
    page.evaluate(() => document.documentElement.scrollHeight);
  expect(await baseHeight()).toBe(650);
  for (const [title, button] of [
    ["Mis gastos", summary],
    ["Tus espacios", expandSpaces],
    ["Saldos", expandBalances],
  ] as const) {
    const heading = page.getByRole("heading", { name: title, exact: true });
    const bounds = await heading.boundingBox(),
      action = await button.boundingBox();
    expect(action!.x - bounds!.x - bounds!.width).toBeLessThan(24);
  }
  await summary.click();
  await expect(page.getByRole("dialog")).toContainText(
    "Sin gastos en este mes.",
  );
  await page.getByRole("button", { name: "Cerrar", exact: true }).click();
  await expandSpaces.click();
  await expandBalances.click();
  await expect(
    page.getByRole("link", { name: "Espacio 10 Compartido" }),
  ).toBeVisible();
  await expect(page.getByText("Persona 6", { exact: true })).toBeVisible();
  expect(await baseHeight()).toBeGreaterThan(650);
  await expect(page).toHaveURL("/");
  await page.getByRole("button", { name: "Mostrar menos saldos" }).click();
  await page.getByRole("button", { name: "Mostrar menos espacios" }).click();
  expect(await baseHeight()).toBe(650);
});

test("las listas cortas no necesitan controles de expansión", async ({
  page,
}) => {
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: {
        dashboard: {
          spaces: spaces.slice(0, 1),
          balances: balances.slice(0, 1),
          admin: false,
          displayName: "Fixture",
          expenses: [],
        },
        csrfToken: "a".repeat(43),
      },
    }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Personal Privado" }),
  ).toBeVisible();
  await expect(page.getByText("Persona 1", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Mostrar.*(espacios|saldos)/ }),
  ).toHaveCount(0);
});
