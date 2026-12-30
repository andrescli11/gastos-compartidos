import { expect, test, type Page } from "@playwright/test";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bruno, carla, home, ledger, casa, fresh] = [
  1, 2, 3, 11, 12, 13, 14,
].map(id);
const nameless = (n: number) => id(30 + n);
const own = {
  id: id(21),
  payerId: ana,
  description: "Cena en el muelle",
  place: "La Caleta",
  spentOn: "2026-01-02",
  amountMinor: "24000",
  currency: "PEN",
  source: "image",
  state: "active",
  version: 3,
  splits: [{ participantId: ana, amountMinor: "24000" }],
  items: [
    { name: "Ceviche", amountMinor: "9000", participantIds: [ana] },
    { name: "Jarra", amountMinor: "15000", participantIds: [ana] },
  ],
  covers: [],
  settled: [],
};
const zero = { PEN: "0", USD: "0" };
const empty = {
  totalMinor: "0",
  balances: [],
  transfers: [],
  minimumProven: true,
};
type Command = Record<string, unknown> & {
  to?: { place: string; name?: string };
};
const space = (key: string, name: string, kind: string, role: string) => ({
  id: key,
  name,
  kind,
  role,
  loose: false,
  image: null,
  pinned: false,
  totals: zero,
  balances: { receivable: zero, payable: zero },
});
async function serve(
  page: Page,
  {
    expense = own as Record<string, unknown>,
    role = "creator",
    answers = [] as { status: number; json: object }[],
  } = {},
) {
  const commands: Command[] = [];
  const keys: (string | undefined)[] = [];
  let listed = [expense];
  let people = [{ id: ana, displayName: "Ana" }];
  await page.route("**/api/session", (r) =>
    r.fulfill({
      json: {
        role: "participant",
        participantId: ana,
        // Personal lists whoever its expenses can be shared with.
        participants:
          r.request().headers()["x-space-id"] === home
            ? [people[0], { id: bruno, displayName: "Bruno" }]
            : people,
        csrfToken: "A".repeat(43),
      },
    }),
  );
  await page.route("**/api/contacts", (r) =>
    r.fulfill({
      json: {
        contacts: [
          { id: bruno, name: "Bruno", state: "linked", own: true, phone: null },
        ],
      },
    }),
  );
  await page.route("**/api/repartos", (r) => r.fulfill({ json: { open: {} } }));
  await page.route("**/api/spaces**", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({
        json: r.request().url().includes("hints")
          ? { hints: [] }
          : {
              csrfToken: "A".repeat(43),
              dashboard: {
                spaces: [
                  space(home, "Personal", "personal", "creator"),
                  space(casa, "Casa", "shared", role),
                  space(fresh, "Cena", "shared", "creator"),
                ],
              },
            },
      });
    const { names, unnamed = 0 } = r.request().postDataJSON();
    if (names[0] === "Diego")
      return r.fulfill({
        status: 409,
        json: { error: "Tienes más de un contacto llamado «Diego»." },
      });
    return r.fulfill({
      json: {
        people: [
          ...names.map((name: string) => (name === "Bruno" ? bruno : carla)),
          ...Array.from({ length: unnamed }, (_, n) => nameless(n + 2)),
        ],
      },
    });
  });
  await page.route("**/api/summary", (r) =>
    r.fulfill({ json: { summary: { PEN: empty, USD: empty } } }),
  );
  await page.route("**/api/expenses", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { expenses: listed } });
    const command = r.request().postDataJSON();
    commands.push(command);
    keys.push(r.request().headers()["idempotency-key"]);
    const answer = answers.shift();
    if (answer) return r.fulfill(answer);
    const place = command.to?.place;
    const saved = {
      ...expense,
      id: place === "add" ? own.id : id(22),
      splits: command.splits,
      items: command.items,
      ...(place === "personal" ? { ledgerId: ledger } : {}),
    };
    const here = r.request().headers()["x-space-id"];
    const spaceId =
      place === "personal" ? home : place === "new" ? fresh : casa;
    listed = spaceId === here ? [saved] : [];
    if (place === "add")
      people = [...people, { id: bruno, displayName: "Bruno" }];
    return r.fulfill({
      json: { expense: saved, ...(place ? { spaceId } : {}) },
    });
  });
  return { commands, keys };
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const window_ = (page: Page) => page.getByRole("dialog");
async function share(page: Page, where: string) {
  await page.goto(`/espacios/${where}?editar=${own.id}`);
  await expect(page.getByLabel("Solo mío")).toBeChecked();
  await expect(page.getByLabel("Tipo de reparto")).toBeHidden();
  await page.getByLabel("Repartir con otras personas").check();
  await expect(page.getByLabel("Parte de Persona 2")).toHaveValue("120.00");
}
async function call(page: Page, person: string, name: string) {
  const field = page.getByLabel(`Nombre de ${person}`, { exact: true });
  if (!(await field.isVisible()))
    await page.getByText("Poner nombres (opcional)").click();
  await field.fill(name);
  await field.blur();
}
const review = (page: Page) =>
  page.getByRole("button", { name: "Revisar antes de guardar" }).click();

test("un gasto solo mío de Personal se reparte por ítem desde Editar", async ({
  page,
}) => {
  const { commands } = await serve(page);
  await share(page, home);
  await page.getByRole("button", { name: "Una persona más" }).click();
  await expect(page.getByLabel("Parte de Persona 3")).toHaveValue("80.00");
  await call(page, "Persona 2", "Bruno");
  await expect(page.getByLabel("Parte de Bruno")).toHaveValue("80.00");
  // La misma persona no entra dos veces, y un nombre dudoso se explica.
  await call(page, "Persona 3", "Bruno");
  await expect(
    page.getByText("Bruno ya está en este gasto. Escribe otro nombre."),
  ).toBeVisible();
  await call(page, "Persona 3", "Diego");
  await expect(page.getByText(/más de un contacto llamado/)).toBeVisible();
  await page.getByLabel("Tipo de reparto").selectOption("items");
  await window_(page)
    .getByRole("button", { name: /^Jarra/ })
    .click();
  await window_(page).getByRole("checkbox", { name: "Bruno" }).last().uncheck();
  expect(await fits(page)).toBe(true);
  await review(page);
  await expect(window_(page).getByText("Persona 3")).toBeVisible();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByText("Gasto guardado.")).toBeVisible();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    operation: "update",
    id: own.id,
    expectedVersion: 3,
    to: { place: "personal" },
    payerId: ana,
    place: "La Caleta",
    splits: [
      { participantId: ana, amountMinor: "10500" },
      { participantId: bruno, amountMinor: "3000" },
      { participantId: nameless(3), amountMinor: "10500" },
    ],
  });
  // El gasto cambia de lugar por dentro, pero en la lista sigue siendo uno.
  await expect(page.getByText("1 gasto", { exact: true })).toBeVisible();
});

test("un gasto repartido de Personal vuelve a ser solo mío mientras nadie pagó", async ({
  page,
}) => {
  const shared = {
    ...own,
    items: undefined,
    ledgerId: ledger,
    splits: [
      { participantId: ana, amountMinor: "14000" },
      { participantId: bruno, amountMinor: "10000" },
    ],
  };
  const { commands } = await serve(page, { expense: shared });
  await page.goto(`/espacios/${home}?editar=${own.id}`);
  await expect(page.getByLabel("Repartir con otras personas")).toBeChecked();
  // Sus personas ya se conocen: no se vuelven a contar.
  await expect(page.getByText("¿Entre cuántas personas?")).toBeHidden();
  await page.getByLabel("Solo mío").check();
  await expect(page.getByLabel("Tipo de reparto")).toBeHidden();
  await page.getByLabel("Repartir con otras personas").check();
  await expect(page.getByLabel("Parte de Ana")).toHaveValue("140.00");
  await page.getByLabel("Solo mío").check();
  await review(page);
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(page.getByText("Gasto guardado.")).toBeVisible();
  expect(commands[0]).toMatchObject({
    splits: [{ participantId: ana, amountMinor: "24000" }],
  });
  expect(commands[0].to).toBeUndefined();

  await page.unrouteAll();
  await serve(page, { expense: { ...shared, settled: [bruno] } });
  await page.goto(`/espacios/${home}?editar=${own.id}`);
  await expect(page.getByLabel("Solo mío")).toBeDisabled();
  await expect(page.getByText(/ya hay partes pagadas/)).toBeVisible();
});

test("en un espacio donde estoy solo se elige dónde guardarlo", async ({
  page,
}) => {
  const { commands } = await serve(page);
  await share(page, casa);
  await page.getByRole("checkbox", { name: "Persona 2" }).uncheck();
  await review(page);
  await expect(page.getByText(/Marca al menos a otra persona/)).toBeVisible();
  await page.getByRole("checkbox", { name: "Persona 2" }).check();
  await review(page);
  await page.getByRole("button", { name: "Elegir dónde guardarlo" }).click();
  // Sin nombre no se agrega a nadie a un espacio.
  await expect(page.getByText(/vuelve y ponles nombre/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Crear un espacio nuevo/ }),
  ).toBeHidden();
  await page.getByRole("button", { name: "Volver al reparto" }).click();
  await page.getByRole("button", { name: "Volver", exact: true }).click();
  await call(page, "Persona 2", "Bruno");
  await expect(page.getByLabel("Parte de Bruno")).toHaveValue("120.00");
  await review(page);
  await page.getByRole("button", { name: "Elegir dónde guardarlo" }).click();
  await expect(
    page.getByRole("heading", { name: "¿Dónde guardamos este gasto?" }),
  ).toBeFocused();
  await expect(page.getByText("Bruno no está en Casa.")).toBeVisible();
  expect(await fits(page)).toBe(true);
  await page.getByRole("button", { name: /^Agregar a Bruno a Casa/ }).click();
  await expect(page.getByText("Bruno podrá ver")).toBeVisible();
  await expect(page.getByText("Bruno le debe a Ana")).toBeVisible();
  await page.getByRole("button", { name: "Elegir otra opción" }).click();
  await page.getByRole("button", { name: /^Crear un espacio nuevo/ }).click();
  const name = page.getByLabel("Nombre del espacio");
  await expect(name).toHaveValue("Cena en el muelle");
  await name.fill("Cena");
  expect(commands).toHaveLength(0);
  await page.getByRole("button", { name: "Crear espacio y guardar" }).click();
  await expect(page.getByText("Gasto guardado en Cena.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Ver el gasto" }),
  ).toHaveAttribute("href", `/espacios/${fresh}`);
  expect(commands[0]).toMatchObject({
    to: { place: "new", name: "Cena" },
    splits: [
      { participantId: ana, amountMinor: "12000" },
      { participantId: bruno, amountMinor: "12000" },
    ],
  });
});

test("al agregarlos al espacio la lista ya los conoce", async ({ page }) => {
  const { commands } = await serve(page);
  await share(page, casa);
  await call(page, "Persona 2", "Bruno");
  await expect(page.getByLabel("Parte de Bruno")).toHaveValue("120.00");
  await review(page);
  await page.getByRole("button", { name: "Elegir dónde guardarlo" }).click();
  await page.getByRole("button", { name: /^Agregar a Bruno a Casa/ }).click();
  await page.getByRole("button", { name: "Agregar a Bruno y guardar" }).click();
  await expect(page.getByText("Gasto guardado.")).toBeVisible();
  expect(commands[0].to).toEqual({ place: "add" });
  // Con más personas en el espacio, Editar es como siempre.
  await page
    .getByRole("button", { name: "Editar" })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByLabel("Parte de Bruno")).toHaveValue("120.00");
  await expect(page.getByText("¿De quién es el gasto?")).toBeHidden();
});

test("quien no administra el espacio no puede agregar, y un corte no duplica", async ({
  page,
}) => {
  const { commands, keys } = await serve(page, {
    role: "participant",
    answers: [
      { status: 403, json: { error: "Solo puedes agregar a tus contactos." } },
      { status: 503, json: { error: "No se pudo completar la operación." } },
    ],
  });
  await share(page, casa);
  await call(page, "Persona 2", "Bruno");
  await expect(page.getByLabel("Parte de Bruno")).toHaveValue("120.00");
  await review(page);
  await page.getByRole("button", { name: "Elegir dónde guardarlo" }).click();
  await expect(
    page.getByRole("button", { name: /^Agregar a Bruno/ }),
  ).toBeHidden();
  await page.getByRole("button", { name: /^Guardarlo en tu Personal/ }).click();
  const save = page.getByRole("button", { name: "Guardar en Personal" });
  await save.click();
  await expect(
    page.getByText("Solo puedes agregar a tus contactos."),
  ).toBeVisible();
  await save.click();
  await expect(page.getByText(/No se confirmó el resultado/)).toBeVisible();
  // Ni al recargar se pierde: se reintenta lo mismo, con los mismos nombres.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(window_(page).getByText("Bruno")).toBeVisible();
  await page
    .getByRole("button", { name: "Reintentar la misma operación" })
    .click();
  await expect(page.getByText("Gasto guardado en tu Personal.")).toBeVisible();
  expect(commands).toHaveLength(3);
  expect(commands[2]).toEqual(commands[1]);
  expect(keys[2]).toBe(keys[1]);
});
