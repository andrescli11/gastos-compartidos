import { test, expect } from "@playwright/test";

const csrf = "a".repeat(43);
const dashboard = (admin: boolean) => ({
  dashboard: {
    admin,
    displayName: "Fixture",
    spaces: [],
    expenses: [],
    balances: [],
  },
  csrfToken: csrf,
});

test("la administración reúne usuarios, PIN y liquidación", async ({
  page,
}) => {
  const keys: string[] = [];
  await page.route("**/api/spaces**", (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return route.fulfill({ json: dashboard(true) });
    keys.push(request.headers()["idempotency-key"]);
    expect(request.headers()["x-csrf-token"]).toBe(csrf);
    expect(request.postDataJSON()).toEqual({
      operation: "account",
      name: "Nueva persona",
      pin: "007",
    });
    return keys.length === 1
      ? route.abort()
      : route.fulfill({ json: { id: "ok" } });
  });
  await page.goto("/administrar");
  await expect(
    page.getByRole("link", { name: "Gestionar PIN" }),
  ).toHaveAttribute("href", "/administrar/pines");
  await expect(
    page.getByRole("link", { name: "Configurar liquidación" }),
  ).toHaveAttribute("href", "/administrar/liquidacion");
  await page.getByLabel("Nombre").fill("Nueva persona");
  await page.getByLabel("PIN de tres dígitos").fill("007");
  const submit = page.getByRole("button", { name: "Crear usuario" });
  await submit.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Reintenta sin cambiar los datos",
  );
  await submit.click();
  await expect(page.getByRole("status")).toHaveText("Usuario creado.");
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await expect(page.getByLabel("PIN de tres dígitos")).toHaveValue("");
});

test("la administración se deniega a participantes", async ({ page }) => {
  await page.route("**/api/spaces**", (route) =>
    route.fulfill({ json: dashboard(false) }),
  );
  await page.goto("/administrar");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Solo el administrador",
  );
  await expect(page.getByRole("button", { name: "Crear usuario" })).toHaveCount(
    0,
  );
});

test("los endpoints anteriores no emiten ni canjean enlaces", async ({
  request,
}) => {
  for (const endpoint of ["links", "exchange", "revoke"]) {
    expect(
      (await request.post("/api/access/" + endpoint, { data: {} })).status(),
    ).toBe(410);
  }
});
