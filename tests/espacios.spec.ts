import { expect, test, type Page } from "@playwright/test";

const spaces = Array.from({ length: 11 }, (_, index) => ({
  id: "10000000-0000-4000-8000-" + String(index).padStart(12, "0"),
  name: ["Personal", "Adiós Yacolino", "Casa"][index] ?? "Espacio " + index,
  kind: index === 0 ? "personal" : "shared",
  owner: true,
  role: "creator",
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
  await expect(page).toHaveTitle("Gastos compartidos");
  await expect(
    page.getByRole("link", { name: "Adiós Yacolino Compartido" }),
  ).toBeVisible();
  const summary = page.getByRole("link", { name: "Ver detalle de gastos" });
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
    ["Gastos", summary],
    ["Espacios", expandSpaces],
    ["Saldos", expandBalances],
  ] as const) {
    const heading = page.getByRole("heading", { name: title, exact: true });
    const bounds = await heading.boundingBox(),
      action = await button.boundingBox();
    expect(action!.x - bounds!.x - bounds!.width).toBeLessThan(24);
  }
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

test("un espacio fijado va primero y siempre se ve", async ({ page }) => {
  // So low that no space fits by itself.
  await page.setViewportSize({ width: 390, height: 420 });
  let pinned: string[] = [];
  const commands: unknown[] = [];
  await page.route("**/api/spaces**", (route) => {
    if (route.request().method() === "POST") {
      const command = route.request().postDataJSON();
      commands.push(command);
      pinned = command.pinned
        ? [...pinned, command.space]
        : pinned.filter((id) => id !== command.space);
      return route.fulfill({ json: { pinned: command.pinned } });
    }
    const listed = spaces.map((space) => ({
      ...space,
      pinned: pinned.includes(space.id),
    }));
    return route.fulfill({
      json: {
        dashboard: {
          spaces: [
            ...listed.filter((space) => space.pinned),
            ...listed.filter((space) => !space.pinned),
          ],
          balances,
          admin: false,
          displayName: "Fixture",
          expenses: [],
        },
        csrfToken: "a".repeat(43),
      },
    });
  });
  await page.goto("/");
  const cards = page.getByRole("link", { name: /(Compartido|Privado)$/ });
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "Mostrar espacios" }).click();
  for (const name of ["Casa", "Espacio 7"]) {
    const button = page.getByRole("button", { name: `Fijar ${name}` });
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toBeFocused();
  }
  await page.getByRole("button", { name: "Mostrar menos espacios" }).click();
  await expect(cards).toHaveText(["CCasaCompartido", "EEspacio 7Compartido"]);
  await page.getByRole("button", { name: "Fijar Casa" }).press("Enter");
  await expect(cards).toHaveText(["EEspacio 7Compartido"]);
  expect(commands).toEqual([
    { operation: "pin", space: spaces[2].id, pinned: true },
    { operation: "pin", space: spaces[7].id, pinned: true },
    { operation: "pin", space: spaces[2].id, pinned: false },
  ]);
  // The expense still starts in Personal.
  await page.route("**/api/session", (route) =>
    route.fulfill({ status: 503, json: { error: "Sin servicio" } }),
  );
  await page.getByRole("button", { name: "Ingresar gasto" }).click();
  await expect(page.getByLabel("Espacio", { exact: true })).toHaveValue(
    spaces[0].id,
  );
});

const own = "40000000-0000-4000-8000-000000000001";
const guest = "40000000-0000-4000-8000-000000000002";
const friend = "40000000-0000-4000-8000-000000000003";
const csrf = "a".repeat(43);
const home = (over: object = {}) => ({
  dashboard: {
    spaces: spaces.slice(0, 3),
    balances: [],
    admin: false,
    displayName: "Fixture",
    expenses: [],
    ...over,
  },
  csrfToken: csrf,
});

for (const admin of [false, true])
  test(`el inicio conserva nombre, sesión y engranaje solo para administrador (${admin})`, async ({
    page,
  }) => {
    await page.route("**/api/spaces?month=*", (route) =>
      route.fulfill({ json: home({ admin }) }),
    );
    let logouts = 0;
    await page.route("**/api/access/logout", (route) => {
      logouts++;
      expect(route.request().headers()["x-csrf-token"]).toBe(csrf);
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto("/");
    await expect(page.getByText("Fixture", { exact: true })).toBeVisible();
    const gear = page.getByRole("link", {
      name: "Administración",
      exact: true,
    });
    if (admin) await expect(gear).toHaveAttribute("href", "/administrar");
    else await expect(gear).toHaveCount(0);
    await page
      .getByRole("button", { name: "Cerrar sesión", exact: true })
      .click();
    await expect(page).toHaveURL("/entrar");
    expect(logouts).toBe(1);
  });

test("crear un espacio incluye contactos y abre el libro nuevo", async ({
  page,
}) => {
  const saved: Record<string, unknown>[] = [];
  await page.route("**/api/contacts", (route) => {
    if (route.request().method() === "POST") {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: "ok" } });
    }
    return route.fulfill({
      json: {
        contacts: [
          { id: guest, name: "Inés", phone: null, own: true, state: "none" },
          { id: friend, name: "Zoé", phone: null, own: true, state: "linked" },
        ],
        csrfToken: csrf,
      },
    });
  });
  await page.route("**/api/spaces**", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: home() });
    expect(route.request().postDataJSON()).toEqual({
      operation: "create",
      name: "Oficina",
      people: [friend, saved[0].id],
      type: "group",
    });
    return route.fulfill({ json: { id: spaces[2].id } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "+ Crear espacio" }).click();
  await page.getByLabel("Nombre", { exact: true }).fill("Oficina");
  await page.getByLabel("Zoé", { exact: true }).check();
  // Between two people there is nothing to net.
  await expect(page.getByLabel(/^Consolidado/)).toHaveCount(0);
  await page.getByRole("button", { name: "+ Nuevo contacto" }).click();
  await page.getByLabel("Nombre y apellido").fill("Íñigo Sol");
  await page.getByLabel("Celular (opcional)").fill("900000103");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Íñigo Sol", { exact: true })).toBeChecked();
  await expect(page.getByText("2 elegidos")).toBeVisible();
  await page.getByLabel(/^Consolidado/).check();
  expect(saved).toMatchObject([
    { operation: "save", name: "Íñigo Sol", phone: "900000103" },
  ]);
  await page
    .getByRole("button", { name: "Crear espacio", exact: true })
    .click();
  await expect(page).toHaveURL(`/espacios/${spaces[2].id}/pagos`);
});

for (const managed of [false, true])
  test(`una deuda propia solo se confirma por alguien sin acceso (${managed})`, async ({
    page,
  }) => {
    const review = {
      currency: "PEN",
      otherId: balances[0].id,
      netMinor: "-5000",
      blocked: false,
      revision: "r",
      spaces: [
        {
          id: spaces[2].id,
          name: "Casa",
          amountMinor: "-5000",
          expenses: [
            {
              description: "Cena",
              spentOn: "2026-12-20",
              amountMinor: "-6000",
            },
            { description: null, spentOn: null, amountMinor: "1000" },
          ],
        },
      ],
    };
    const writes: unknown[] = [];
    await page.route("**/api/spaces**", (route) => {
      if (route.request().method() === "POST") {
        writes.push(route.request().postDataJSON());
        return route.fulfill({ json: { id: "ok" } });
      }
      return route.fulfill({
        json: new URL(route.request().url()).searchParams.has("person")
          ? { review }
          : home({
              balances: writes.length
                ? []
                : [{ ...balances[0], PEN: "-5000", managed }],
            }),
      });
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Le debes/ }).click();
    const confirm = page.getByRole("button", { name: "Confirmar recepción" });
    if (!managed) {
      await expect(page.getByRole("dialog")).toContainText(
        "la registra quien creó el espacio",
      );
      await expect(confirm).toHaveCount(0);
      return;
    }
    await expect(page.getByRole("dialog")).toContainText(
      /Casa.*Cena20\/12\/2026− S\/ 60.00Ajuste por pagos anterioresS\/ 10.00/,
    );
    await expect(page.getByRole("dialog")).toContainText(
      "Confirma en su nombre",
    );
    const date = page.getByLabel("Fecha del pago (opcional)");
    await expect(date).toHaveValue("");
    await date.fill("2026-12-22");
    await confirm.click();
    await expect(page.getByText("Liquidación registrada.")).toBeVisible();
    expect(writes).toEqual([
      {
        operation: "settle",
        person: balances[0].id,
        currency: "PEN",
        review,
        paidOn: "2026-12-22",
      },
    ]);
  });

for (const role of ["creator", "organizer", "participant"])
  test(`cada rol ve y gestiona lo suyo entre los participantes (${role})`, async ({
    page,
  }) => {
    const commands: unknown[] = [];
    let friendRole = "participant";
    await page.route("**/api/spaces**", (route) => {
      if (route.request().method() === "POST") {
        const command = route.request().postDataJSON();
        commands.push(command);
        friendRole = command.organizer ? "organizer" : "participant";
        return route.fulfill({ json: { organizer: command.organizer } });
      }
      const person = { member: true, guest: false };
      return route.fulfill({
        json: new URL(route.request().url()).searchParams.has("space")
          ? {
              people: [
                { ...person, id: own, name: "Hugo", role: "creator" },
                { ...person, id: friend, name: "Zoé", role: friendRole },
                {
                  ...person,
                  id: guest,
                  name: "Inés",
                  guest: true,
                  role: "participant",
                },
              ],
            }
          : home({
              spaces: [{ ...spaces[2], owner: role === "creator", role }],
            }),
      });
    });
    await page.route("**/api/session", (route) =>
      route.fulfill({
        json: {
          role: "participant",
          participantId: own,
          csrfToken: csrf,
          participants: [{ id: own, displayName: "Hugo" }],
        },
      }),
    );
    await page.route("**/api/expenses", (route) =>
      route.fulfill({ json: { expenses: [] } }),
    );
    await page.goto("/espacios/" + spaces[2].id);
    await page
      .getByRole("button", { name: "Participantes", exact: true })
      .click();
    const people = page.getByRole("dialog", { name: "Participantes" });
    await expect(people.getByRole("listitem")).toHaveCount(3);
    await expect(people.getByRole("listitem").first()).toHaveText(
      "HugoCreador",
    );
    await expect(
      people.getByRole("button", { name: "Agregar al espacio" }),
    ).toHaveCount(role === "participant" ? 0 : 1);
    await expect(page.locator("button.space-image-edit")).toHaveCount(
      role === "participant" ? 0 : 1,
    );
    const name = people.getByRole("button", { name: /organizador: / });
    if (role !== "creator") return void (await expect(name).toHaveCount(0));
    // Only somebody with access can be one.
    await expect(name).toHaveCount(1);
    await name.click();
    await expect(people.getByText("Zoé ahora es organizador.")).toBeVisible();
    await expect(people.getByRole("listitem").nth(1)).toContainText(
      "ZoéOrganizador",
    );
    await expect(name).toBeFocused();
    await name.click();
    await expect(people.getByText("Zoé ya no es organizador.")).toBeVisible();
    expect(commands).toEqual([
      {
        operation: "organizer",
        space: spaces[2].id,
        person: friend,
        organizer: true,
      },
      {
        operation: "organizer",
        space: spaces[2].id,
        person: friend,
        organizer: false,
      },
    ]);
  });

test("quien creó el espacio agrega personas y registra sus gastos, no los de otros", async ({
  page,
}) => {
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/spaces**", async (route) => {
    if (route.request().method() === "POST") {
      commands.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    }
    // Once added, the list is slow to arrive: the window closes all the same.
    if (commands.length) await new Promise((done) => setTimeout(done, 700));
    return route.fulfill({
      json: new URL(route.request().url()).searchParams.has("space")
        ? {
            people: [
              {
                id: own,
                name: "Dueña",
                member: true,
                guest: false,
                role: "creator",
              },
              {
                id: guest,
                name: "Inés",
                member: false,
                guest: true,
                role: null,
              },
              {
                id: friend,
                name: "Persona 2",
                member: false,
                guest: true,
                role: null,
              },
            ],
          }
        : home(),
    });
  });
  await page.route("**/api/session", (route) => {
    expect(route.request().headers()["x-space-id"]).toBe(spaces[2].id);
    return route.fulfill({
      json: {
        role: "participant",
        participantId: own,
        csrfToken: csrf,
        participants: [
          { id: own, displayName: "Dueña" },
          { id: guest, displayName: "Invitada", managed: true },
          { id: friend, displayName: "Amigo" },
        ],
      },
    });
  });
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [] } }),
  );
  await page.route("**/api/imports**", (route) =>
    route.fulfill({ json: { jobs: [] } }),
  );
  await page.goto("/espacios/" + spaces[2].id);
  await page
    .getByRole("button", { name: "Participantes", exact: true })
    .click();
  // Whoever has no name belongs to a one-off expense, not to a space.
  const window = page.getByRole("dialog", { name: "Participantes" });
  await expect(window.getByRole("checkbox")).toHaveCount(1);
  const add = window.getByRole("button", { name: "Agregar al espacio" });
  await expect(add).toBeDisabled();
  await window.getByLabel("Inés", { exact: true }).check();
  await add.click();
  await expect(page.getByText("Participante agregado.")).toBeVisible();
  const participants = page.getByRole("dialog", { name: "Participantes" });
  await expect(participants.getByRole("listitem").first()).toHaveText(
    "DueñaCreador",
  );
  // It closes with the keyboard and returns to the icon beside the name.
  await page.keyboard.press("Escape");
  await expect(participants).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Participantes", exact: true }),
  ).toBeFocused();
  expect(commands[0]).toMatchObject({
    operation: "members",
    space: spaces[2].id,
    people: [guest],
  });
  await page
    .getByRole("button", { name: "Ingresar gasto", exact: true })
    .click();
  const payer = page.getByLabel("Pagado por gasto 1");
  await expect(payer).toBeEnabled();
  await payer.selectOption(guest);
  await expect(payer).toHaveValue(guest);
  await expect(payer.locator("option", { hasText: "Amigo" })).toHaveAttribute(
    "disabled",
    "",
  );
});

async function openSpace(page: Page, over: object = {}) {
  let image: string | null = null;
  const commands: Record<string, unknown>[] = [];
  await page.route("**/api/spaces**", (route) => {
    if (route.request().method() === "POST") {
      const command = route.request().postDataJSON();
      commands.push(command);
      image = command.data ? "50000000-0000-4000-8000-000000000001" : null;
      return route.fulfill({ json: { image } });
    }
    if (new URL(route.request().url()).searchParams.has("image"))
      return route.fulfill({
        contentType: "image/jpeg",
        path: "public/images/yacolino-256.jpg",
      });
    return route.fulfill({
      json: home({ spaces: [{ ...spaces[2], image, ...over }] }),
    });
  });
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "participant",
        participantId: own,
        csrfToken: csrf,
        participants: [{ id: own, displayName: "Dueña" }],
      },
    }),
  );
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses: [] } }),
  );
  await page.route("**/api/imports**", (route) =>
    route.fulfill({ json: { jobs: [] } }),
  );
  await page.goto("/espacios/" + spaces[2].id);
  return commands;
}

test("la ruta del espacio regresa al inicio y protege los cambios sin guardar", async ({
  page,
}) => {
  await openSpace(page, { name: "Un espacio con un nombre largo ".repeat(2) });
  const trail = page.getByRole("navigation", { name: "Ruta" });
  await expect(trail.locator("[aria-current=page]")).toHaveText("Movimientos");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.goto("/espacios/" + spaces[2].id + "/nuevo");
  await page.getByLabel("Nombre gasto 1", { exact: true }).fill("Cena");
  page.once("dialog", (dialog) => dialog.dismiss());
  await trail.getByRole("link", { name: "Inicio", exact: true }).click();
  await expect(page).toHaveURL(/nuevo$/);
  page.once("dialog", (dialog) => dialog.accept());
  await trail.getByRole("link", { name: "Inicio", exact: true }).click();
  await expect(page).toHaveURL("/");
});

test("quien creó el espacio cambia su imagen, reducida en el dispositivo", async ({
  page,
}) => {
  const commands = await openSpace(page);
  const logo = page.locator(".trip-logo");
  await expect(logo).toHaveText("C");
  await expect(page.getByLabel("Imagen del espacio")).toBeHidden();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Agregar imagen" }).click();
  await (await chooser).setFiles("public/images/yacolino.png");
  await expect(page.getByText("Imagen guardada.")).toBeVisible();
  const sent = Buffer.from(commands[0].data as string, "base64");
  expect(sent.subarray(0, 3).toString("hex")).toBe("ffd8ff");
  expect(sent.length).toBeLessThan(65536);
  await expect(logo).toHaveAttribute("src", /image=.*&v=5/);
  expect(
    await logo.evaluate((item: HTMLImageElement) => item.naturalWidth),
  ).toBe(256);
  await page.getByLabel("Imagen del espacio").setInputFiles({
    name: "foto.png",
    mimeType: "image/png",
    buffer: Buffer.from("no es una imagen"),
  });
  await expect(page.getByText(/No se pudo leer la imagen/)).toBeVisible();
  expect(commands).toHaveLength(1);
  const edit = page.getByRole("button", { name: "Editar imagen" });
  const remove = page.getByRole("button", { name: "Quitar imagen" });
  await expect(remove).toHaveCount(0);
  await edit.focus();
  await page.keyboard.press("Enter");
  await expect(remove).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(remove).toHaveCount(0);
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(
    page.getByRole("button", { name: "Cambiar imagen" }),
  ).toBeVisible();
  await remove.click();
  await expect(logo).toHaveText("C");
  expect(commands[1]).toEqual({
    operation: "image",
    space: spaces[2].id,
    data: null,
  });
});

test("un miembro que no creó el espacio no ve controles de imagen", async ({
  page,
}) => {
  await openSpace(page, { owner: false, role: "participant" });
  await expect(page.locator(".trip-logo")).toBeVisible();
  await expect(page.getByRole("button", { name: /imagen/i })).toHaveCount(0);
});

test("si falla la imagen al crear, el espacio no se vuelve a crear", async ({
  page,
}) => {
  const operations: string[] = [];
  await page.route("**/api/spaces**", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: home() });
    const { operation } = route.request().postDataJSON();
    operations.push(operation);
    return operation === "create"
      ? route.fulfill({ json: { id: spaces[2].id } })
      : route.fulfill({ status: 503, json: { error: "Falla" } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "+ Crear espacio" }).click();
  await page.getByLabel("Nombre").fill("Oficina");
  await page
    .getByLabel("Imagen (opcional)")
    .setInputFiles("public/images/yacolino.png");
  await page
    .getByRole("button", { name: "Crear espacio", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "Abrir espacio" }),
  ).toHaveAttribute("href", `/espacios/${spaces[2].id}/pagos`);
  expect(operations).toEqual(["create", "image"]);
});

test("ingresar gastos es la misma acción desde el inicio y desde un espacio", async ({
  page,
}) => {
  await openSpace(page);
  const action = page.getByRole("button", {
    name: "Ingresar gasto",
    exact: true,
  });
  const look = () =>
    action.evaluate((element) => {
      const { color, backgroundColor, borderRadius, fontWeight } =
        getComputedStyle(element);
      return { color, backgroundColor, borderRadius, fontWeight };
    });
  const entry = page.getByRole("heading", {
    name: "Ingresar gasto",
    exact: true,
  });
  await expect(action).toBeVisible();
  await expect(entry).toBeHidden();
  const inSpace = await look();

  await page.goto("/");
  await expect(action).toBeVisible();
  expect(await look()).toEqual(inSpace);
  await action.click();
  // It opens on the home page itself, with the space as one more field.
  await expect(entry).toBeFocused();
  await expect(page).toHaveURL("/");
  const window = page.getByRole("dialog", { name: "Ingresar gasto" });
  await expect(window).toBeVisible();
  // Dismissing the file picker is not closing the window.
  await window
    .locator("input[type=file]")
    .first()
    .evaluate((field) =>
      field.dispatchEvent(new Event("cancel", { bubbles: true })),
    );
  await expect(entry).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(entry).toBeHidden();
  await expect(action).toBeFocused();
  await action.click();
  // Unsaved work survives even a second Escape.
  await page.getByLabel("Nombre gasto 1", { exact: true }).fill("Luz");
  page.on("dialog", (dialog) => dialog.dismiss());
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Nombre gasto 1", { exact: true })).toHaveValue(
    "Luz",
  );
  await expect(window).toBeVisible();
  page.removeAllListeners("dialog");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cerrar registro de gastos" }).click();
  await expect(entry).toBeHidden();
  await expect(action).toBeFocused();
});

test("cambiar de espacio conserva lo escrito y usa las personas del nuevo", async ({
  page,
}) => {
  await page.route("**/api/spaces**", (route) =>
    route.fulfill({ json: home() }),
  );
  await page.route("**/api/session", (route) => {
    const shared = route.request().headers()["x-space-id"] === spaces[2].id;
    return route.fulfill({
      json: {
        role: "participant",
        participantId: own,
        csrfToken: csrf,
        participants: [
          { id: own, displayName: "Dueña" },
          ...(shared ? [{ id: friend, displayName: "Amigo" }] : []),
        ],
      },
    });
  });
  const saved: { space: string; command: Record<string, never> }[] = [];
  await page.route("**/api/imports**", (route) => {
    const command = route.request().postDataJSON();
    saved.push({ space: route.request().headers()["x-space-id"], command });
    return route.fulfill({
      json: {
        job: {
          id: "10000000-0000-4000-8000-000000000001",
          version: 1,
          state: "preview",
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: "2099-01-08T00:00:00Z",
          sourceType: "manual",
          rows: command.rows,
          results: [],
        },
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Ingresar gasto", exact: true })
    .click();
  await page.getByLabel("Nombre gasto 1", { exact: true }).fill("Luz");
  await page.getByLabel("Importe gasto 1", { exact: true }).fill("10.01");
  await page.getByLabel("Espacio", { exact: true }).selectOption(spaces[2].id);
  await expect(page.getByLabel("Espacio", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Nombre gasto 1", { exact: true })).toHaveValue(
    "Luz",
  );
  // Leaving through a space card asks before discarding.
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("link", { name: spaces[0].name }).dispatchEvent("click");
  await expect(page).toHaveURL("/");
  await page.getByRole("button", { name: "Revisar y agregar" }).click();
  await expect(
    page.getByRole("dialog", { name: "Confirmar gasto" }),
  ).toContainText(spaces[2].name);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    space: spaces[2].id,
    command: {
      rows: [
        {
          splits: [
            { participantId: own, amountMinor: "501" },
            { participantId: friend, amountMinor: "500" },
          ],
        },
      ],
    },
  });
});

test("un gasto de Personal es solo mío o repartido: basta con cuántos son, los nombres son opcionales y admite guardar solo mi parte", async ({
  page,
  isMobile,
  context,
}) => {
  if (!isMobile)
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const guests: { id: string; displayName: string; managed: true }[] = [];
  const marta = "10000000-0000-4000-8000-0000000003aa";
  const asked: unknown[] = [];
  const guest = (number: number) => ({
    id: `10000000-0000-4000-8000-0000000001${String(number).padStart(2, "0")}`,
    displayName: `Persona ${number}`,
    managed: true as const,
  });
  await page.route("**/api/spaces**", (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body.operation).toBe("people");
      asked.push(body.unnamed ?? body.names);
      const found = body.unnamed
        ? Array.from({ length: body.unnamed }, (_, index) => guest(index + 2))
        : body.names.map((displayName: string) => ({
            id: friend,
            displayName,
            managed: true,
          }));
      for (const person of found)
        if (!guests.some(({ id }) => id === person.id)) guests.push(person);
      return route.fulfill({
        json: { people: found.map(({ id }: { id: string }) => id) },
      });
    }
    return route.fulfill({ json: home() });
  });
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "participant",
        participantId: own,
        csrfToken: csrf,
        participants: [
          { id: own, displayName: "Dueña" },
          { id: marta, displayName: "Marta" },
          ...guests,
        ],
      },
    }),
  );
  await page.route("**/api/chat", (route) =>
    route.fulfill({ json: { enabled: true } }),
  );
  const saved: { space: string; rows: Record<string, unknown>[] }[] = [];
  await page.route("**/api/imports**", (route) => {
    const command = route.request().postDataJSON();
    const cancelled = command.operation === "cancel";
    if (!cancelled)
      saved.push({
        space: route.request().headers()["x-space-id"],
        rows: command.rows,
      });
    return route.fulfill({
      json: {
        job: {
          id: "10000000-0000-4000-8000-000000000001",
          version: 1,
          state: cancelled ? "cancelled" : "preview",
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: "2099-01-08T00:00:00Z",
          sourceType: "manual",
          rows: cancelled ? saved.at(-1)!.rows : command.rows,
          results: [],
        },
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Ingresar gasto", exact: true })
    .click();
  await expect(
    page.getByLabel("Espacio", { exact: true }).locator("option"),
  ).toHaveCount(3);
  await page.getByRole("button", { name: /^Manual/ }).click();
  // Only mine until told otherwise: nobody else is offered.
  await expect(page.getByLabel("Solo mío")).toBeChecked();
  await expect(page.getByLabel("Pagado por gasto 1")).toBeHidden();
  await page.getByLabel("Repartir con otras personas").check();
  const count = page.getByLabel(/¿Entre cuántas personas\?/);
  await expect(count).toHaveValue("2");
  await page.getByLabel("Nombre gasto 1", { exact: true }).fill("Almuerzo");
  await page.getByLabel("Importe gasto 1", { exact: true }).fill("90.00");
  await count.fill("8");
  await expect(page.getByText("Reparto: entre los 8")).toBeVisible();
  await page.getByRole("button", { name: "Una persona menos" }).click();
  await expect(page.getByText("Reparto: entre los 7")).toBeVisible();
  await count.fill("3");
  await expect(page.getByText("Reparto: entre los 3")).toBeVisible();
  expect(asked).toEqual([1, 7]);
  // A name given later keeps the part that person already had.
  await page.getByLabel("Cambiar reparto gasto 1").click();
  await page.getByLabel("Tipo de reparto gasto 1").selectOption("custom");
  await page.getByLabel("Parte de Dueña gasto 1").fill("50");
  await page.getByLabel("Parte de Persona 3 gasto 1").fill("10");
  await page.getByText("Poner nombres (opcional)").click();
  await page.getByLabel("Nombre de Persona 3").fill("Luis");
  await page.getByLabel("Nombre de Persona 3").press("Enter");
  await expect(page.getByLabel("Parte de Luis gasto 1")).toHaveValue("10");
  await expect(page.getByLabel("Parte de Persona 2 gasto 1")).toHaveValue(
    "30.00",
  );
  // The same name twice is one person.
  await page.getByLabel("Nombre de Persona 2").fill("Luis");
  await page.getByLabel("Nombre de Persona 2").press("Enter");
  await expect(page.getByText("Luis ya está en este gasto")).toBeVisible();
  await expect(page.getByLabel("Nombre de Persona 2")).toHaveValue("");
  await page.getByLabel("Tipo de reparto gasto 1").selectOption("equal");
  if (!isMobile) {
    await page.getByRole("button", { name: "Copiar resumen" }).click();
    await expect(page.getByText("Resumen copiado")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "Luis: S/ 30.00",
    );
  }
  await page.getByRole("button", { name: "Revisar y agregar" }).click();
  const modal = page.getByRole("dialog", { name: "Confirmar gasto" });
  await expect(modal).toContainText("Personal");
  expect(saved.at(-1)!.space).toBe(spaces[0].id);
  await modal.getByRole("button", { name: "Volver" }).click();
  await page.getByRole("button", { name: /guardar solo mi parte/ }).click();
  await expect(modal).toContainText("S/ 30.00");
  await expect(modal).toContainText("Personal");
  expect(saved.at(-1)).toMatchObject({
    space: spaces[0].id,
    rows: [
      {
        description: "Almuerzo (mi parte)",
        amountMinor: "3000",
        splits: [{ participantId: own, amountMinor: "3000" }],
      },
    ],
  });
});

test("Personal solo muestra en cada gasto a sus personas y suma mi parte", async ({
  page,
  isMobile,
}) => {
  await openSpace(page, { name: "Personal", kind: "personal" });
  const person = (number: number, displayName: string) => ({
    id: `10000000-0000-4000-8000-0000000002${String(number).padStart(2, "0")}`,
    displayName,
    managed: true,
  });
  const [luis, marta, ines, unused, active] = [
    person(1, "Luis"),
    person(2, "Marta"),
    person(3, "Inés"),
    person(4, "Persona 2"),
    person(5, "Persona 3"),
  ];
  const participants = [
    { id: own, displayName: "Dueña" },
    luis,
    marta,
    ines,
    unused,
    active,
  ];
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "participant",
        participantId: own,
        csrfToken: csrf,
        participants,
      },
    }),
  );
  const expense = (id: number, description: string, people: string[]) => ({
    id: `30000000-0000-4000-8000-00000000000${id}`,
    version: 1,
    state: "active",
    payerId: own,
    description,
    spentOn: "2026-12-26",
    currency: "PEN",
    amountMinor: String(1000 * people.length),
    splits: people.map((participantId) => ({
      participantId,
      amountMinor: "1000",
    })),
    ...(people.length > 1
      ? { ledgerId: `40000000-0000-4000-8000-00000000000${id}` }
      : {}),
  });
  const expenses = [
    expense(1, "Almuerzo", [own, luis.id, active.id]),
    expense(2, "Taxi", [own, marta.id]),
    expense(3, "Libro", [own]),
    { ...expense(4, "Cena", [own, marta.id]), payerId: marta.id },
  ];
  await page.route("**/api/expenses", (route) =>
    route.fulfill({ json: { expenses } }),
  );
  const totals = {
    totalMinor: "5000",
    balances: [],
    transfers: [],
    minimumProven: true,
  };
  await page.route("**/api/summary", (route) =>
    route.fulfill({ json: { summary: { PEN: totals, USD: totals } } }),
  );
  await page.goto("/espacios/" + spaces[2].id);
  await page
    .getByRole("button", { name: /Mostrar reparto de Almuerzo/ })
    .click();
  const split = page.getByLabel("Reparto de Almuerzo", { exact: true });
  const shown = split.filter({ visible: true });
  await expect(shown).toContainText("Luis");
  await expect(shown).not.toContainText("Marta");
  await expect(shown).not.toContainText("Persona 2");
  await page
    .getByRole("button", { name: /^Editar/ })
    .filter({ visible: true })
    .first()
    .click();
  const parts = page.getByRole("group", { name: "Repartir entre" });
  // «Todos» and the three who share it.
  await expect(parts.getByRole("checkbox")).toHaveCount(4);
  for (const name of ["Dueña", "Luis", "Persona 3"])
    await expect(parts.getByLabel(name, { exact: true })).toBeChecked();
  // Unticking keeps the person in sight.
  await parts.getByLabel("Luis", { exact: true }).uncheck();
  await expect(parts.getByRole("checkbox")).toHaveCount(4);
  const other = page.getByLabel("Agregar a otra persona");
  await expect(other.locator("option")).toHaveText([
    "Agregar a otra persona",
    "Inés",
    "Marta",
  ]);
  await other.selectOption({ label: "Inés" });
  await expect(parts.getByLabel("Inés", { exact: true })).toBeChecked();
  if (isMobile)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancelar edición" }).click();
  // Only my part counts, whoever paid.
  await expect(page.getByLabel("Totales del espacio")).toContainText(
    /Tu gasto total.*S\/ 40.00/,
  );
  // What somebody else paid is only seen; its balances have their own page.
  const visible = (label: string) =>
    page.getByLabel(label, { exact: true }).filter({ visible: true });
  await expect(visible("Saldos de Cena")).toHaveAttribute(
    "href",
    "/espacios/40000000-0000-4000-8000-000000000004/pagos",
  );
  await expect(visible("Saldos de Libro")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Editar/ }).filter({ visible: true }),
  ).toHaveCount(4);
  // Mine alone has nobody to share with.
  await page
    .getByRole("button", { name: /^Editar/ })
    .filter({ visible: true })
    .nth(2)
    .click();
  await expect(page.getByLabel("Nombre")).toHaveValue("Libro");
  await expect(page.getByLabel("Agregar a otra persona")).toHaveCount(0);
});

test("el detalle del mes muestra cada gasto con su espacio, mi parte y su reparto", async ({
  page,
}) => {
  const luis = "10000000-0000-4000-8000-000000000201";
  const expense = (
    id: number,
    description: string,
    space: number,
    over: object = {},
  ) => ({
    id: `30000000-0000-4000-8000-00000000000${id}`,
    version: 1,
    state: "active",
    source: "manual",
    payerId: own,
    description,
    spentOn: "2026-12-26",
    currency: "PEN",
    amountMinor: "1000",
    splits: [{ participantId: own, amountMinor: "1000" }],
    spaceId: spaces[space].id,
    spaceName: spaces[space].name,
    me: own,
    names: { [own]: "Dueña", [luis]: "Luis" },
    canEdit: true,
    ...over,
  });
  const shared = {
    amountMinor: "5000",
    splits: [
      { participantId: luis, amountMinor: "3500" },
      { participantId: own, amountMinor: "1500" },
    ],
  };
  await openSpace(page);
  await page.route("**/api/spaces?**", (route) => {
    const month = new URL(route.request().url()).searchParams.get("detail");
    return route.fulfill({
      json: !month
        ? home()
        : {
            expenses:
              month === "2026-12"
                ? [
                    expense(1, "Taxi", 2, shared),
                    expense(2, "Cena", 2, {
                      ...shared,
                      payerId: luis,
                      canEdit: false,
                    }),
                    expense(3, "Libro", 0, {
                      items: [
                        {
                          name: "Novela",
                          amountMinor: "1000",
                          participantIds: [own],
                        },
                      ],
                    }),
                    expense(4, "Hotel", 2, {
                      currency: "USD",
                      amountMinor: "700",
                      splits: [{ participantId: own, amountMinor: "700" }],
                    }),
                  ]
                : [],
          },
    });
  });
  await page.goto("/");
  await page.getByLabel("Mes de gastos").selectOption("2026-12");
  await page.getByRole("link", { name: "Ver detalle de gastos" }).click();
  await page.waitForURL("**/detalle?mes=2026-12");
  await expect(page.getByText("4 gastos")).toBeVisible();
  const total = page.getByLabel("Total de tus gastos");
  await expect(total).toContainText(/Tu gasto del mes.*S\/ 40.00/);
  const seen = (label: string) =>
    page.getByLabel(label, { exact: true }).filter({ visible: true });
  await page.getByRole("button", { name: "Mostrar repartos" }).click();
  await expect(seen("Reparto de Taxi")).toContainText(
    /Dueña.*S\/ 15.00.*Luis.*S\/ 35.00/,
  );
  // What is only mine has no split; its items stay at hand.
  await expect(seen("Ocultar reparto de Taxi")).toHaveCount(1);
  await expect(page.getByLabel(/reparto de Libro/i)).toHaveCount(0);
  await page.getByText("Ver 1 ítem").filter({ visible: true }).click();
  await expect(
    page.getByText("Novela").filter({ visible: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Ocultar repartos" }).click();
  await expect(seen("Reparto de Taxi")).toHaveCount(0);
  // Only what I may change offers it.
  await expect(seen("Editar Cena")).toHaveCount(0);
  await expect(seen("Editar Taxi")).toHaveAttribute(
    "href",
    `/espacios/${spaces[2].id}?editar=30000000-0000-4000-8000-000000000001`,
  );
  await page.getByTitle("Buscar y filtrar").click();
  await page.getByLabel("Espacio", { exact: true }).selectOption("Personal");
  await expect(page.getByText("1 gasto", { exact: true })).toBeVisible();
  // With nothing shared in sight, not even the column.
  await expect(
    page.getByText(/reparto/i).filter({ visible: true }),
  ).toHaveCount(0);
  await expect(total).toContainText(/con estos filtros.*S\/ 10.00/);
  await page.getByLabel("Espacio", { exact: true }).selectOption("");
  const money = page.getByLabel("Moneda", { exact: true });
  await money.selectOption("USD");
  await expect(page.getByText("1 gasto", { exact: true })).toBeVisible();
  await expect(total).toContainText("US$ 7.00");
  await expect(total).not.toContainText("S/");
  await money.selectOption("PEN");
  await expect(page.getByText("3 gastos")).toBeVisible();
  // Every field that shares a line starts and ends at the same height.
  const boxes = await page
    .locator(".filters")
    .locator("input, select")
    .evaluateAll((fields) =>
      fields.map((field) => {
        const { top, bottom } = field.getBoundingClientRect();
        return { top: Math.round(top), bottom: Math.round(bottom) };
      }),
    );
  expect(boxes).toHaveLength(6);
  if (test.info().project.name === "desktop")
    for (const box of boxes) expect(box).toEqual(boxes[0]);
  else {
    expect(boxes[1]).toEqual(boxes[2]);
    expect(boxes[4]).toEqual(boxes[5]);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByLabel("Mes de gastos").selectOption("2026-11");
  await expect(page.getByText("Sin gastos en este mes.")).toBeVisible();
  expect(page.url()).toContain("mes=2026-11");
  // Without a month in the address it is the current one.
  await page.goto("/detalle");
  await expect(page.getByLabel("Mes de gastos")).not.toHaveValue("2026-11");
});

for (const [action, title] of [
  ["editar", "Editar gasto"],
  ["anular", "Confirmar anulación"],
])
  test(`${action} desde el detalle del mes abre su ventana en el espacio`, async ({
    page,
  }) => {
    await openSpace(page);
    const id = "30000000-0000-4000-8000-000000000001";
    await page.route("**/api/expenses", (route) =>
      route.fulfill({
        json: {
          expenses: [
            {
              id,
              version: 1,
              state: "active",
              payerId: own,
              description: "Taxi",
              spentOn: "2026-12-26",
              currency: "PEN",
              amountMinor: "1000",
              splits: [{ participantId: own, amountMinor: "1000" }],
            },
          ],
        },
      }),
    );
    const totals = {
      totalMinor: "1000",
      balances: [],
      transfers: [],
      minimumProven: true,
    };
    await page.route("**/api/summary", (route) =>
      route.fulfill({ json: { summary: { PEN: totals, USD: totals } } }),
    );
    await page.goto(`/espacios/${spaces[2].id}?${action}=${id}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    expect(page.url()).not.toContain(action);
  });

test("los saldos de un gasto de Personal vuelven a Personal", async ({
  page,
}) => {
  const id = "40000000-0000-4000-8000-000000000001";
  await openSpace(page);
  await page.route("**/api/spaces?**", (route) =>
    route.fulfill({
      json: home({
        spaces: [
          spaces[0],
          { ...spaces[2], id, name: "Taxi al centro", loose: true },
        ],
      }),
    }),
  );
  await page.goto(`/espacios/${id}/pagos`);
  await expect(
    page.getByRole("heading", { name: "Taxi al centro" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Personal", exact: true }),
  ).toHaveAttribute("href", `/espacios/${spaces[0].id}`);
  await expect(
    page.getByRole("button", { name: "Ingresar gasto", exact: true }),
  ).toHaveCount(0);
  await page.goto(`/espacios/${id}`);
  await page.waitForURL(`**/espacios/${spaces[0].id}`);
});

test("en un gasto repartido de Personal el asistente cuenta a las personas y confirma paso a paso", async ({
  page,
}) => {
  const key = (number: number) => `10000000-0000-4000-8000-0000000001${number}`;
  const guests: { id: string; displayName: string; managed: true }[] = [];
  const add = (id: string, displayName: string) => {
    if (!guests.some((person) => person.id === id))
      guests.push({ id, displayName, managed: true });
    return id;
  };
  await page.route("**/api/spaces**", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: home() });
    const body = route.request().postDataJSON();
    return route.fulfill({
      json: {
        people: body.unnamed
          ? Array.from({ length: body.unnamed }, (_, index) =>
              add(key(10 + index), `Persona ${index + 2}`),
            )
          : body.names.map((name: string, index: number) =>
              add(key(50 + index), name),
            ),
      },
    });
  });
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "participant",
        participantId: own,
        csrfToken: csrf,
        participants: [{ id: own, displayName: "Dueña" }, ...guests],
      },
    }),
  );
  const dish = {
    amount: "40.00",
    marked: true,
    extra: false,
    who: "EVERYONE",
    people: [],
  };
  const turns: { people: string[] }[] = [];
  await page.route("**/api/chat", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: { enabled: true } });
    turns.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        reply: "Listo",
        group: { total: 5, names: ["Hugo", "Inés"], removed: [] },
        expenses: [
          {
            description: "Almuerzo",
            spentOn: "2026-12-26",
            amount: "90.00",
            currency: "PEN",
            payerId: own,
            byItem: true,
            parts: [],
            items: [
              {
                ...dish,
                name: "Ceviche",
                amount: "30.00",
                who: "EVERYONE_EXCEPT",
                people: ["nuevo:0", "nuevo:1"],
              },
              { ...dish, name: "Lomo", amount: "60.00", marked: false },
            ],
            told: { payer: true, split: true },
            warnings: [],
          },
        ],
      },
    });
  });
  const saved: { items: { participantIds: string[] }[]; splits: unknown[] }[] =
    [];
  await page.route("**/api/imports**", (route) => {
    const command = route.request().postDataJSON();
    if (command.rows) saved.push(...command.rows);
    return route.fulfill({
      json: {
        job: {
          id: key(99),
          version: 1,
          state: command.operation === "confirm" ? "persisted" : "preview",
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: "2099-01-08T00:00:00Z",
          sourceType: "manual",
          rows: saved,
          results: [],
        },
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Ingresar gasto", exact: true })
    .click();
  await page.getByLabel("Repartir con otras personas").check();
  await expect.poll(() => guests.length).toBe(1);
  await page.getByRole("button", { name: /^Asistente IA/ }).click();
  await page
    .getByRole("button", { name: "Entiendo, usar el asistente" })
    .click();
  await page
    .getByLabel("Mensaje", { exact: true })
    .fill("Fuimos 5, pagué yo. Hugo e Inés no comieron ceviche");
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await page.getByRole("button", { name: "Empezar" }).click();
  const yes = page.getByRole("button", { name: "Sí, está bien", exact: true });
  await yes.click();
  await expect(
    page.getByRole("heading", { name: "Fueron 5 y pagaste tú. ¿Correcto?" }),
  ).toBeVisible();
  await expect(page.getByText("2 sin nombre")).toBeVisible();
  // Correcting how many they were works the split out again without asking.
  await page.getByRole("button", { name: "Corregir", exact: true }).click();
  await page.getByRole("button", { name: "Una persona más" }).click();
  await page.getByRole("button", { name: "Continuar", exact: true }).click();
  await expect(page.getByText("Todos menos Hugo e Inés")).toBeVisible();
  await yes.click();
  await expect(page.getByText("S/ 10.00 cada uno")).toBeVisible();
  await expect(page.getByText("S/ 17.50 cada uno")).toBeVisible();
  await page.getByRole("button", { name: "Agregar gasto" }).click();
  await expect(page.getByText("Gastos guardados.")).toBeVisible();
  expect(turns).toHaveLength(1);
  expect(saved[0].splits).toHaveLength(6);
  expect(saved[0].items.map((item) => item.participantIds.length)).toEqual([
    4, 6,
  ]);
});

test("un saldo consolidado lleva a su espacio, no a liquidar por persona", async ({
  page,
}) => {
  await page.route("**/api/spaces**", (route) => {
    expect(new URL(route.request().url()).searchParams.has("person")).toBe(
      false,
    );
    return route.fulfill({
      json: home({
        balances: [
          {
            ...balances[0],
            name: "Zoé",
            PEN: "0",
            USD: "-12590",
            spaceCount: 1,
            apart: spaces[1].id,
            consolidated: true,
          },
        ],
      }),
    });
  });
  await page.goto("/");
  await expect(page.locator("#dashboard-balances li")).toContainText(
    "Adiós Yacolino · consolidado",
  );
  await page.getByRole("button", { name: /^Le debes/ }).click();
  await expect(page).toHaveURL(
    `/espacios/${spaces[1].id}/pagos?vista=consolidado&moneda=USD`,
  );
});

test("los saldos se totalizan en un solo monto por moneda", async ({
  page,
}) => {
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: home({
        balances: [
          { ...balances[0], id: "a", PEN: "18385", USD: "-12590" },
          { ...balances[0], id: "b", PEN: "10015", USD: "0" },
          { ...balances[0], id: "c", PEN: "-1314", USD: "0" },
        ],
      }),
    }),
  );
  await page.goto("/");
  const totals = page.getByRole("region", { name: "Saldos" });
  await expect(totals.locator("dt")).toHaveText(["Te deben", "Debes"]);
  await expect(totals.locator("dd")).toHaveText([
    /^S\/\s?270\.86$/,
    /^US\$\s?125\.90$/,
  ]);
});

test("un solo botón oculta los gastos y saldos del inicio y se recuerda", async ({
  page,
}, info) => {
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: home({
        expenses: [
          {
            id: "gasto",
            spaceId: spaces[0].id,
            spaceName: "Personal",
            description: "Cena",
            date: "2026-12-01",
            currency: "PEN",
            amountMinor: "123456",
            shareMinor: "123456",
          },
        ],
        balances: [
          { ...balances[0], id: "a", name: "Zoé", PEN: "18385", USD: "0" },
          { ...balances[0], id: "b", name: "Leo", PEN: "0", USD: "-12590" },
        ],
      }),
    }),
  );
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main).toContainText("S/ 1234.56");
  const hide = page.getByRole("button", { name: "Ocultar montos" });
  await hide.focus();
  await page.keyboard.press("Enter");
  const show = page.getByRole("button", { name: "Mostrar montos" });
  await expect(show).toBeFocused();
  await expect(main).not.toContainText(/\d\.\d\d/);
  await expect(main.locator("dt")).toHaveText(["Te deben", "Debes"]);
  await expect(
    page.getByRole("button", { name: "Te debe monto oculto en soles" }),
  ).toBeAttached();
  // On a phone the second person may not fit until the list is expanded.
  const more = page.getByRole("button", { name: /^Mostrar (más )?saldos$/ });
  if (await more.count()) await more.click();
  await expect(
    page.getByRole("button", { name: "Le debes monto oculto en dólares" }),
  ).toBeAttached();
  await page.screenshot({ path: info.outputPath("ocultos.png") });

  await page.reload();
  await expect(show).toBeVisible();
  await expect(main).not.toContainText(/\d\.\d\d/);
  await show.click();
  await expect(main).toContainText("S/ 1234.56");
  await expect(main).toContainText("US$ 125.90");
  await page.screenshot({ path: info.outputPath("visibles.png") });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);
});

test("una moneda compensada muestra saldo cero", async ({ page }) => {
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: home({
        balances: [
          { ...balances[0], id: "a", PEN: "1000", USD: "0" },
          { ...balances[0], id: "b", PEN: "-1000", USD: "500" },
        ],
      }),
    }),
  );
  await page.goto("/");
  const totals = page.getByRole("region", { name: "Saldos" });
  await expect(totals.locator("dt")).toHaveText(["Saldo", "Te deben"]);
  await expect(totals.locator("dd")).toHaveText([
    /^S\/\s?0\.00$/,
    /^US\$\s?5\.00$/,
  ]);
});

test("al esconderse la barra del navegador la página no salta", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.route("**/api/spaces?month=*", (route) =>
    route.fulfill({
      json: home({
        balances: Array.from({ length: 14 }, (_, index) => ({
          ...balances[0],
          id: String(index),
        })),
      }),
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: /^(Mostrar|Ver) .*saldos/ }).click();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(300);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});
