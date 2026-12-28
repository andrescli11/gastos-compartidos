import { test, expect } from "@playwright/test";

const csrf = "a".repeat(43);
const hugo = {
  id: "50000000-0000-4000-8000-000000000001",
  name: "Hugo Ríos",
  username: "hugo_rios",
  phone: null,
  admin: false,
  own: false,
  active: true,
  pending: true,
};

test("el administrador crea usuarios, corrige datos y da enlaces para el PIN", async ({
  page,
}) => {
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/users", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          users: [
            { ...hugo, id: "x", name: "Inés Paz", admin: true, own: true },
            hugo,
          ],
          csrfToken: csrf,
        },
      });
    expect(route.request().headers()["x-csrf-token"]).toBe(csrf);
    commands.push(route.request().postDataJSON());
    // The first result is unknown: the retry must be the same person.
    return commands.length === 1
      ? route.abort()
      : route.fulfill({ json: { token: "T".repeat(43) } });
  });
  await page.goto("/administrar");
  await expect(
    page.getByRole("link", { name: "Configurar liquidación" }),
  ).toHaveAttribute("href", "/administrar/liquidacion");
  await page.getByRole("button", { name: "+ Crear usuario" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre y apellido").fill("Zoé Luna");
  await expect(dialog.getByLabel("Nombre de usuario")).toHaveValue("zoe_luna");
  await dialog.getByLabel("Celular").fill("900000104");
  const submit = dialog.getByRole("button", { name: "Crear usuario" });
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("No se pudo conectar");
  await submit.click();
  await expect(dialog.getByRole("status")).toContainText("zoe_luna");
  expect(commands[0]).toMatchObject({
    operation: "create",
    name: "Zoé Luna",
    username: "zoe_luna",
    phone: "900000104",
  });
  expect(commands[1]).toEqual(commands[0]);
  expect(JSON.stringify(commands)).not.toContain("pin");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /Hugo Ríos/ }).click();
  await dialog.getByLabel("Celular (opcional)").fill("900000101");
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByText("Usuario actualizado.")).toBeVisible();
  await page.getByRole("button", { name: /Hugo Ríos/ }).click();
  await dialog
    .getByRole("button", { name: "Crear enlace para un PIN nuevo" })
    .click();
  await expect(dialog.getByLabel("Enlace personal")).toHaveValue(
    /\/invitacion#T+$/,
  );
  expect(commands.slice(2)).toEqual([
    {
      operation: "edit",
      id: hugo.id,
      username: "hugo_rios",
      phone: "900000101",
    },
    { operation: "link", id: hugo.id },
  ]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Inés Paz/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Desactivar usuario" }),
  ).toHaveCount(0);
});

test("la administración se deniega a participantes", async ({ page }) => {
  await page.route("**/api/users", (route) =>
    route.fulfill({ status: 403, json: { error: "No permitido" } }),
  );
  await page.goto("/administrar");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Solo el administrador",
  );
  await expect(page.getByRole("button", { name: /Crear usuario/ })).toHaveCount(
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
