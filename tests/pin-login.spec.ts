import { expect, test, type Page } from "@playwright/test";

const pinLabel = "PIN de 6 dígitos";
async function dashboard(page: Page, inside: () => boolean, name = "Hugo") {
  await page.route("**/api/spaces?month=*", (route) =>
    inside()
      ? route.fulfill({
          json: {
            dashboard: {
              displayName: name,
              admin: false,
              spaces: [],
              expenses: [],
              balances: [],
            },
            csrfToken: "A".repeat(43),
          },
        })
      : route.fulfill({ status: 401, json: { error: "Acceso privado" } }),
  );
}
const stored = (page: Page) =>
  page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
const home = (page: Page) =>
  expect(
    page.getByRole("heading", { name: "Gastos", exact: true }),
  ).toBeVisible();

test("se entra con celular o usuario y luego basta el PIN", async ({
  page,
}) => {
  let inside = false;
  const attempts: unknown[] = [];
  await dashboard(page, () => inside);
  await page.route("**/api/access/pin", (route) => {
    attempts.push(route.request().postDataJSON());
    inside = true;
    return route.fulfill({
      json: { name: "Hugo Ríos", username: "hugo_rios" },
    });
  });
  await page.goto("/entrar");
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await page.getByLabel("Usuario o celular").fill("900 000 101");
  const pin = page.getByLabel(pinLabel);
  await expect(pin).toHaveAttribute("type", "password");
  await expect(pin).toHaveAttribute("inputmode", "numeric");
  await pin.fill("007381");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await home(page);
  expect(await stored(page)).toContain("hugo_rios");
  expect(await stored(page)).not.toContain("007381");

  // The home asks for its data with the session it still has.
  await page.waitForLoadState("networkidle");
  inside = false;
  await page.goto("/entrar");
  await expect(page.getByRole("heading", { name: "Hola, Hugo" })).toBeVisible();
  await expect(page.getByLabel("Usuario o celular")).toHaveCount(0);
  await expect(page.getByLabel(pinLabel)).toBeFocused();
  await page.keyboard.type("007381");
  await home(page);
  expect(attempts).toEqual([
    { login: "900 000 101", pin: "007381" },
    { login: "hugo_rios", pin: "007381" },
  ]);
});

test("un PIN incorrecto se limpia, avisa del bloqueo y permite otro usuario", async ({
  page,
}) => {
  let posts = 0;
  await dashboard(page, () => false);
  await page.route("**/api/access/pin", (route) =>
    ++posts < 2
      ? route.fulfill({
          status: 401,
          json: { error: "Usuario o PIN incorrectos." },
        })
      : route.fulfill({
          status: 429,
          json: { error: "Demasiados intentos.", lockedMinutes: 15 },
        }),
  );
  await page.addInitScript(() =>
    localStorage.setItem(
      "gastos-compartidos:usuario",
      JSON.stringify({ login: "hugo_rios", name: "Hugo Ríos" }),
    ),
  );
  await page.goto("/entrar");
  const pin = page.getByLabel(pinLabel);
  const alert = page.getByRole("main").getByRole("alert");
  await pin.pressSequentially("111222");
  await expect(alert).toHaveText("Usuario o PIN incorrectos.");
  await expect(pin).toHaveValue("");
  await expect(pin).toBeFocused();
  await pin.pressSequentially("111222");
  await expect(alert).toContainText("en 15 minutos");
  expect(posts).toBe(2);
  await page
    .getByRole("button", { name: "No recordarme en este dispositivo" })
    .click();
  await expect(page.getByLabel("Usuario o celular")).toBeVisible();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  expect(await stored(page)).not.toContain("hugo_rios");
});

test("el PIN inicial obliga a elegir uno propio antes de entrar", async ({
  page,
}) => {
  let inside = false;
  const commands: Record<string, unknown>[] = [];
  await dashboard(page, () => inside);
  await page.route("**/api/access/pin", (route) =>
    route.fulfill({ json: { change: "T".repeat(43) } }),
  );
  await page.route("**/api/access/invitation", (route) => {
    const command = route.request().postDataJSON();
    commands.push(command);
    if (command.operation === "view")
      return route.fulfill({
        json: {
          invitation: {
            kind: "pin",
            name: "Zoé Luna",
            username: "zoe_luna",
            phone: null,
            needsPhone: true,
            inviter: null,
            spaces: null,
          },
        },
      });
    inside = true;
    return route.fulfill({ json: { name: "Zoé Luna", username: "zoe_luna" } });
  });
  await page.goto("/entrar");
  await page.getByLabel("Usuario o celular").fill("zoe_luna");
  await page.getByLabel(pinLabel).fill("007");
  await page.getByLabel("Recordarme en este dispositivo").uncheck();
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Elige tu PIN" }),
  ).toBeVisible();
  await page.getByLabel("Celular").fill("900000104");
  const pin = page.getByLabel("PIN nuevo de 6 dígitos");
  const again = page.getByLabel("Repite el PIN");
  const save = page.getByRole("button", { name: "Guardar y entrar" });
  const alert = page.getByRole("main").getByRole("alert");
  await pin.fill("123456");
  await again.fill("123456");
  await save.click();
  await expect(alert).toContainText("Elige otro PIN");
  await pin.fill("482913");
  await save.click();
  await expect(alert).toContainText("no coinciden");
  expect(commands).toHaveLength(1);
  await again.fill("482913");
  await save.click();
  await home(page);
  expect(commands[1]).toEqual({
    operation: "pin",
    token: "T".repeat(43),
    pin: "482913",
    phone: "900000104",
  });
  expect(await stored(page)).not.toContain("zoe_luna");
});

test("un enlace anterior lleva al ingreso sin canjear el fragmento", async ({
  page,
}) => {
  await dashboard(page, () => false);
  await page.route("**/api/access/exchange", () => {
    throw new Error("El fragmento ya no se canjea.");
  });
  await page.goto("/entrar#token=" + "A".repeat(43));
  await expect(page.getByLabel(pinLabel)).toBeVisible();
  await expect(page).toHaveURL("/entrar");
});
