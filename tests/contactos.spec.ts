import { expect, test, type Page } from "@playwright/test";

const csrf = "a".repeat(43);
const token = "T".repeat(43);
const base = "/api/access/invitation";
const invitation = {
  kind: "contact",
  name: "Zoé Luna",
  phone: "+51900000104",
  username: null,
  needsPhone: false,
  inviter: "Hugo Ríos",
  spaces: ["Casa de la playa"],
};
const people = [
  { name: "Hugo Ríos", phone: "+51900000101", state: "linked" },
  { name: "Íñigo Sol", phone: null, state: "none" },
].map((person, index) => ({
  id: `40000000-0000-4000-8000-00000000000${index}`,
  own: true,
  expiresAt: null,
  ...person,
}));
async function session(page: Page, inside: () => boolean) {
  await page.route("**/api/spaces?month=*", (route) =>
    inside()
      ? route.fulfill({
          json: {
            dashboard: {
              displayName: "Zoé Luna",
              admin: false,
              spaces: [],
              expenses: [],
              balances: [],
            },
            csrfToken: csrf,
          },
        })
      : route.fulfill({ status: 401, json: { error: "Acceso privado" } }),
  );
}

test("los contactos se buscan, se guardan y se invitan con un enlace personal", async ({
  page,
}) => {
  const commands: Record<string, unknown>[] = [];
  let list = people;
  await page.route("**/api/contacts", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { contacts: list, csrfToken: csrf } });
    expect(route.request().headers()["x-csrf-token"]).toBe(csrf);
    const command = route.request().postDataJSON();
    commands.push(command);
    if (command.operation === "save")
      list = [
        ...people,
        {
          ...people[1],
          id: command.id,
          name: "Zoé Luna",
          phone: "+51900000104",
          state: "invited",
          expiresAt: new Date(Date.now() + 4.5 * 86400000).toISOString(),
        } as never,
      ];
    return route.fulfill({ json: { token } });
  });
  await page.goto("/contactos");
  const rows = page.getByRole("main").getByRole("listitem");
  await expect(rows).toHaveCount(2);
  const search = page.getByLabel("Buscar por nombre o celular");
  await search.fill("inigo");
  await expect(rows).toHaveText([/Íñigo Sol.*Sin celular.*Sin usuario/]);
  await search.fill("900 000 101");
  await expect(rows).toHaveText([/Hugo Ríos.*\+51 900 000 101.*Vinculado/]);
  await search.fill("");
  await page.getByRole("button", { name: "+ Agregar contacto" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre y apellido").fill("Zoé Luna");
  await dialog.getByLabel("Celular (opcional)").fill("900000104");
  await dialog.getByRole("button", { name: "Guardar e invitar" }).click();
  const link = dialog.getByLabel("Enlace personal");
  await expect(link).toHaveValue(new RegExp(`/invitacion#${token}$`));
  await expect(
    dialog.getByRole("link", { name: /Enviar por WhatsApp/ }),
  ).toHaveAttribute("href", /^https:\/\/wa\.me\/51900000104\?text=/);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(rows.last()).toContainText("vence en 5 días");
  expect(commands.map((command) => command.operation)).toEqual([
    "save",
    "invite",
  ]);
  expect(commands[1].id).toBe(commands[0].id);
});

test("quien recibe la invitación crea su usuario con su propio PIN", async ({
  page,
}) => {
  let inside = false;
  const commands: Record<string, unknown>[] = [];
  await session(page, () => inside);
  await page.route(`**${base}`, (route) => {
    const command = route.request().postDataJSON();
    if (command.operation === "view")
      return route.fulfill({ json: { invitation } });
    commands.push(command);
    if (commands.length === 1)
      return route.fulfill({
        status: 409,
        json: { error: "Ese nombre ya existe.", suggestion: "zoe_luna2" },
      });
    inside = true;
    return route.fulfill({ json: { name: "Zoé Luna", username: "zoe_luna2" } });
  });
  await page.goto(`/invitacion#${token}`);
  await expect(page.getByText("Hugo Ríos te invitó")).toBeVisible();
  await expect(page.getByLabel("Nombre de usuario")).toHaveValue("zoe_luna");
  const pin = page.getByLabel("Crea tu PIN de 6 dígitos");
  const submit = page.getByRole("button", { name: "Crear mi usuario" });
  const again = page.getByLabel("Repite el PIN");
  await pin.fill("000104");
  await again.fill("000104");
  await submit.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Elige otro PIN",
  );
  expect(commands).toHaveLength(0);
  await pin.fill("482913");
  await submit.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "no coinciden",
  );
  expect(commands).toHaveLength(0);
  await again.fill("482913");
  await submit.click();
  await expect(page.getByLabel("Nombre de usuario")).toHaveValue("zoe_luna2");
  await submit.click();
  await expect(
    page.getByRole("heading", { name: "Gastos", exact: true }),
  ).toBeVisible();
  expect(commands[1]).toEqual({
    operation: "register",
    token,
    name: "Zoé Luna",
    username: "zoe_luna2",
    phone: "900 000 104",
    pin: "482913",
  });
  expect(
    await page.evaluate(() => JSON.stringify({ ...localStorage })),
  ).not.toContain("482913");
});

test("quien ya tiene usuario entra y acepta la invitación", async ({
  page,
}) => {
  let inside = false;
  const links: unknown[] = [];
  await session(page, () => inside);
  await page.route("**/api/access/pin", (route) => {
    inside = true;
    return route.fulfill({ json: { name: "Zoé Luna", username: "zoe_luna" } });
  });
  await page.route(`**${base}`, (route) => {
    const command = route.request().postDataJSON();
    if (command.operation === "view")
      return route.fulfill({ json: { invitation } });
    expect(route.request().headers()["x-csrf-token"]).toBe(csrf);
    links.push(command);
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(`/invitacion#${token}`);
  await page.getByRole("button", { name: "Ya tengo usuario" }).click();
  await page.getByLabel("Usuario o celular").fill("zoe_luna");
  await page.getByLabel("PIN de 6 dígitos").fill("482913");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "¿Aceptar como Zoé Luna?" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Aceptar invitación" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(links).toEqual([{ operation: "link", token }]);
});

test("un enlace vencido lo dice y no muestra datos", async ({ page }) => {
  await session(page, () => false);
  await page.route(`**${base}`, (route) =>
    route.fulfill({ status: 410, json: { error: "Este enlace ya venció." } }),
  );
  await page.goto(`/invitacion#${token}`);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "Este enlace ya venció.",
  );
  await expect(
    page.getByRole("link", { name: "Entrar con mi usuario" }),
  ).toHaveAttribute("href", "/entrar");
  await expect(page.getByRole("textbox")).toHaveCount(0);
});
