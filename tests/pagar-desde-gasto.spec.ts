import { expect, test, type Page } from "@playwright/test";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const people = ["Ana", "Bruno", "Carla", "Diego", "Elsa", "Fabio"];
const [ana, bruno, carla, diego, elsa, fabio] = people.map((_, n) => id(n + 1));
const names = Object.fromEntries(people.map((name, n) => [id(n + 1), name]));
const [space, dinner, taxi, lunch] = [11, 21, 22, 23].map(id);
const csrfToken = "A".repeat(43);
type Cover = { participantId: string; byId: string; gift: boolean };
const expense = (
  key: string,
  description: string,
  payerId: string,
  who: string[],
  more: { settled?: string[]; covers?: Cover[] } = {},
) => ({
  id: key,
  payerId,
  description,
  spentOn: "2026-12-27",
  amountMinor: String(17690 * who.length),
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 1,
  splits: who.map((participantId) => ({ participantId, amountMinor: "17690" })),
  settled: [] as string[],
  covers: [] as Cover[],
  spaceId: space,
  spaceName: "Casa",
  me: ana,
  names,
  canEdit: payerId !== diego,
  ...more,
});
const all = () => [
  expense(dinner, "Cena", bruno, [ana, bruno, carla, diego, elsa, fabio]),
  expense(taxi, "Taxi", ana, [ana, bruno]),
  expense(lunch, "Almuerzo", diego, [ana, bruno, carla, diego], {
    settled: [carla],
    covers: [{ participantId: carla, byId: ana, gift: false }],
  }),
];

/** Ana acts for Bruno, who has no account, and only takes part in the lunch. */
async function serve(page: Page) {
  let expenses = all();
  const covers: Record<string, unknown>[] = [];
  const edits: Record<string, unknown>[] = [];
  const change = (key: string, more: object) => {
    expenses = expenses.map((e) =>
      e.id === key ? { ...e, ...more, version: e.version + 1 } : e,
    );
    return expenses.find((e) => e.id === key)!;
  };
  await page.route("**/api/spaces**", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      covers.push(body);
      const key = body.parts[0].expense;
      const who: string[] = body.parts.map((p: { person: string }) => p.person);
      const rest = expenses
        .find((e) => e.id === key)!
        .covers.filter((one) => !who.includes(one.participantId));
      change(key, {
        covers: body.undo
          ? rest
          : [
              ...rest,
              ...who.map((participantId) => ({
                participantId,
                byId: ana,
                gift: body.gift,
              })),
            ],
      });
      return route.fulfill({
        json: { currency: "PEN", amountMinor: String(17690 * who.length) },
      });
    }
    const query = new URL(request.url()).searchParams;
    if (query.has("cover"))
      return route.fulfill({
        json: {
          preview: {
            currency: "PEN",
            balanceCurrency: "PEN",
            amountMinor: "17690",
            people: [
              { id: bruno, beforeMinor: "14685", afterMinor: "-3005" },
              ...JSON.parse(query.get("cover")!).parts.map(
                (part: { person: string }) => ({
                  id: part.person,
                  beforeMinor: "0",
                  afterMinor: "17690",
                }),
              ),
            ].map((one) => ({ ...one, name: "Otro nombre" })),
          },
        },
      });
    if (query.has("detail"))
      return route.fulfill({ json: { expenses, csrfToken } });
    return route.fulfill({
      json: {
        csrfToken,
        dashboard: {
          displayName: "Ana",
          admin: false,
          expenses: [],
          balances: [],
          spaces: [
            {
              id: space,
              name: "Casa",
              kind: "shared",
              owner: true,
              role: "creator",
            },
          ],
        },
      },
    });
  });
  await page.route("**/api/session", (route) =>
    route.fulfill({
      json: {
        role: "participant",
        participantId: ana,
        csrfToken,
        participants: people.map((displayName, n) => ({
          id: id(n + 1),
          displayName,
          managed: displayName === "Bruno",
        })),
      },
    }),
  );
  await page.route("**/api/expenses", (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({ json: { expenses } });
    const body = route.request().postDataJSON();
    edits.push(body);
    const { settled, ...saved } = change(body.id, {
      description: body.description,
    });
    // As the server answers: without what was settled.
    expect(settled).toBeDefined();
    return route.fulfill({ json: { expense: saved } });
  });
  const totals = {
    totalMinor: "0",
    balances: [],
    transfers: [],
    minimumProven: true,
  };
  await page.route("**/api/summary", (route) =>
    route.fulfill({ json: { summary: { PEN: totals, USD: totals } } }),
  );
  return { covers, edits };
}
const row = (page: Page, name: string) =>
  page.locator("article:visible, tbody tr:visible").filter({ hasText: name });
const fits = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

for (const [where, url] of [
  ["el espacio", `/espacios/${space}`],
  ["el detalle del mes", "/detalle?mes=2026-12"],
])
  test(`pagar por varios desde la lista en ${where}, con teclado`, async ({
    page,
  }) => {
    const { covers } = await serve(page);
    await page.goto(url);
    const open = page.getByRole("button", {
      name: "Pagar por otra persona en Cena",
    });
    await expect(open).toBeVisible();
    // I paid the taxi; at lunch, only the payer and Carla, already settled.
    await expect(
      row(page, "Taxi").getByRole("button", { name: /^Pagar por/ }),
    ).toHaveCount(0);
    const settled = row(page, "Almuerzo");
    await expect(settled).toContainText("Pagas por Carla · te lo debe");
    await expect(settled).toContainText("Ya se liquidó: no se puede deshacer");
    await expect(
      settled.getByRole("button", { name: /^Deshacer/ }),
    ).toHaveCount(0);
    // Without permission to edit it, somebody can still be paid for.
    await expect(
      settled.getByRole("button", { name: "Pagar por alguien más" }),
    ).toBeVisible();
    await expect(settled.getByText("Editar")).toHaveCount(0);
    await fits(page);
    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "¿Por quién pagas?" });
    await expect(dialog).toContainText("Cena · Pagó Bruno");
    await expect(
      dialog.getByRole("button", { name: "Elige por quién pagas" }),
    ).toBeDisabled();
    await expect(dialog.getByRole("checkbox")).toHaveCount(3);
    await dialog.getByRole("button", { name: "Ver 1 persona más" }).click();
    await expect(dialog.getByRole("checkbox", { name: /Fabio/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await page.keyboard.press("Enter");
    await dialog.getByRole("checkbox", { name: /Carla/ }).focus();
    await page.keyboard.press("Space");
    await dialog.getByRole("checkbox", { name: /Diego/ }).check();
    // Everybody is called as in the expense.
    await expect(dialog).toContainText("Bruno y tú");
    await expect(dialog).toContainText("Diego y tú");
    await expect(dialog).toContainText("Le debes S/ 30.05");
    await dialog
      .getByRole("button", { name: "Pagar por Carla y Diego" })
      .click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("status").filter({
        hasText: "Pagarás por Carla y Diego: S/ 353.80",
      }),
    ).toBeVisible();
    const saved = row(page, "Cena");
    await expect(saved).toContainText("Pagas por Carla · te lo debe");
    await expect(saved).toContainText("Pagas por Diego · te lo debe");
    await expect(
      saved.getByRole("button", { name: "Pagar por alguien más en Cena" }),
    ).toBeVisible();
    expect(covers).toEqual([
      {
        operation: "cover",
        parts: [carla, diego].map((person) => ({
          expense: dinner,
          person,
          version: 1,
        })),
        gift: false,
        undo: false,
      },
    ]);
    const undo = saved.getByRole("button", {
      name: "Deshacer: dejar de pagar por Carla en Cena",
    });
    await expect(undo).toBeFocused();
    await fits(page);
    await page.keyboard.press("Enter");
    await page
      .getByRole("dialog", { name: "¿Dejar de pagar por Carla?" })
      .getByRole("button", { name: "Dejar de pagar por Carla" })
      .click();
    await expect(undo).toHaveCount(0);
    await expect(saved).toContainText("Pagas por Diego");
    expect(covers[1]).toMatchObject({ undo: true, parts: [{ version: 2 }] });
  });

test("con la pantalla lenta, el foco también vuelve a «Pagar por otra persona»", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (run) =>
      window.setTimeout(() => frame(run), 400);
  });
  await serve(page);
  await page.goto(`/espacios/${space}`);
  await row(page, "Cena").getByRole("button", { name: "Editar" }).click();
  await page
    .getByRole("dialog", { name: "Editar gasto" })
    .getByRole("button", { name: /^Pagar por otra persona/ })
    .click();
  const picker = page.getByRole("dialog", { name: "¿Por quién pagas?" });
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  // Once everything that was waiting for a frame is done.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await expect(
    row(page, "Cena").getByRole("button", { name: /^Pagar por otra persona/ }),
  ).toBeFocused();
});
test("desde «Editar» se abre la misma ventana y se protege lo no guardado", async ({
  page,
}) => {
  const { covers, edits } = await serve(page);
  await page.goto(`/espacios/${space}`);
  const editor = page.getByRole("dialog", { name: "Editar gasto" });
  const picker = page.getByRole("dialog", { name: "¿Por quién pagas?" });
  const edit = async (name: string) =>
    row(page, name).getByRole("button", { name: "Editar" }).click();
  // Nobody to pay for in what I paid.
  await edit("Taxi");
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("button", { name: /^Pagar por/ })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  // Nothing changed: it opens at once.
  await edit("Cena");
  const pay = editor.getByRole("button", { name: /^Pagar por otra persona/ });
  await expect(editor).toContainText("¿Pagas la parte de alguien?");
  await pay.click();
  await expect(picker).toBeVisible();
  await expect(editor).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(
    row(page, "Cena").getByRole("button", { name: /^Pagar por otra persona/ }),
  ).toBeFocused();
  // Something changed: it asks first, and closing it keeps the work.
  await edit("Cena");
  await editor
    .getByLabel("Descripción", { exact: true })
    .fill("Cena de despedida");
  await pay.click();
  const ask = page.getByRole("dialog", { name: "Tienes cambios sin guardar" });
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor.getByLabel("Descripción", { exact: true })).toHaveValue(
    "Cena de despedida",
  );
  await expect(pay).toBeFocused();
  // Discarding goes on with the saved expense.
  await page.keyboard.press("Enter");
  await ask.getByRole("button", { name: "Descartarlos y continuar" }).click();
  await expect(picker).toContainText("Cena · Pagó Bruno");
  expect(edits).toHaveLength(0);
  await page.keyboard.press("Escape");
  // Going back from the review forgets what came after it.
  await edit("Cena");
  await editor
    .getByLabel("Descripción", { exact: true })
    .fill("Cena de despedida");
  await pay.click();
  await ask.getByRole("button", { name: "Revisar y guardar" }).click();
  const confirm = page.getByRole("dialog", { name: "Confirmar cambios" });
  await confirm.getByRole("button", { name: "Volver" }).click();
  await editor
    .getByRole("button", { name: "Revisar antes de guardar" })
    .click();
  await confirm.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(row(page, "Cena de despedida")).toBeVisible();
  await expect(picker).toHaveCount(0);
  expect(edits).toHaveLength(1);
  // What was settled is still known after saving.
  await edit("Cena de despedida");
  await editor.getByLabel("Descripción", { exact: true }).fill("Cena final");
  await pay.click();
  await ask.getByRole("button", { name: "Revisar y guardar" }).click();
  await confirm.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect(picker).toContainText("Cena final · Pagó Bruno");
  await picker.getByRole("checkbox", { name: /Elsa/ }).check();
  await picker.getByRole("radio", { name: /Yo invito/ }).check();
  await picker.getByRole("button", { name: "Pagar por Elsa" }).click();
  await expect(row(page, "Cena final")).toContainText("Invitas a Elsa");
  expect(covers[0]).toMatchObject({
    gift: true,
    parts: [{ person: elsa, version: 3 }],
  });
  // And it can be undone from there.
  await edit("Cena final");
  await expect(editor).toContainText("Invitas a Elsa");
  await fits(page);
  await editor.getByRole("button", { name: /^Deshacer/ }).click();
  await page
    .getByRole("dialog", { name: "¿Dejar de pagar por Elsa?" })
    .getByRole("button", { name: "Dejar de pagar por Elsa" })
    .click();
  await expect(row(page, "Cena final")).not.toContainText("Invitas a Elsa");
  expect(covers[1]).toMatchObject({ undo: true });
});
