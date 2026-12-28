import { expect, test, type Page } from "@playwright/test";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bruno, carla, diego, elsa, cena, space] = [1, 2, 3, 4, 5, 6, 7].map(
  id,
);
const names = {
  [ana]: "Ana",
  [bruno]: "Bruno",
  [carla]: "Carla",
  [diego]: "Diego",
  [elsa]: "Elsa",
};
const csrfToken = "A".repeat(43);
const dinner = {
  id: cena,
  payerId: bruno,
  description: "Cena",
  spentOn: "2026-12-27",
  amountMinor: "88450",
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 1,
  splits: [ana, bruno, carla, diego, elsa].map((participantId) => ({
    participantId,
    amountMinor: "17690",
  })),
  settled: [elsa],
  spaceId: space,
  spaceName: "Casa",
  me: ana,
  names,
  canEdit: false,
};
type Dinner = typeof dinner & {
  covers?: { participantId: string; byId: string; gift: boolean }[];
};
const person = (who: string, beforeMinor: string, afterMinor: string) => ({
  id: who,
  name: names[who],
  beforeMinor,
  afterMinor,
});

/** The month detail, which changes as the server would change it. */
async function detail(page: Page, start: Partial<Dinner> = {}) {
  let expense: Dinner = { ...dinner, ...start };
  const writes: { key: string; body: Record<string, unknown> }[] = [];
  const answers: number[] = [];
  await page.route("**/api/spaces**", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push({ key: request.headers()["idempotency-key"], body });
      const status = answers.shift() ?? 200;
      if (status !== 200)
        return route.fulfill({ status, json: { error: "No disponible." } });
      expense = {
        ...expense,
        version: expense.version + 1,
        covers: body.undo
          ? []
          : [{ participantId: carla, byId: ana, gift: body.gift }],
      };
      return route.fulfill({ json: { currency: "PEN", amountMinor: "17690" } });
    }
    const query = new URL(request.url()).searchParams;
    if (query.has("cover")) {
      const { gift, undo } = JSON.parse(query.get("cover")!);
      const people = undo
        ? [person(bruno, "-3005", "14685"), person(carla, "40065", "22375")]
        : [
            person(bruno, "14685", "-3005"),
            person(carla, "22375", gift ? "22375" : "40065"),
          ];
      return route.fulfill({
        json: {
          preview: {
            currency: "PEN",
            balanceCurrency: "PEN",
            amountMinor: "17690",
            people,
          },
        },
      });
    }
    return route.fulfill({ json: { expenses: [expense], csrfToken } });
  });
  await page.goto("/detalle?mes=2026-12");
  await page.getByRole("button", { name: "Mostrar repartos" }).click();
  return { writes, answers };
}

test("pagar por otra persona desde el gasto y deshacerlo, con teclado", async ({
  page,
}) => {
  const { writes, answers } = await detail(page);
  const split = page
    .locator("dl:visible")
    .filter({ has: page.getByText("Carla") });
  await expect(split.getByText("Pagó la cuenta")).toHaveCount(1);
  await expect(split.getByText("Ya pagó su parte")).toHaveCount(1);
  await expect(split.getByRole("button")).toHaveCount(2);
  const pay = split.getByRole("button", { name: "Pagar por Carla en Cena" });
  await pay.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Pagar por Carla" });
  await expect(dialog).toContainText("Cena · S/ 176.90");
  await expect(dialog.getByLabel(/Me lo debe/)).toBeChecked();
  await expect(dialog).toContainText("Le debes S/ 30.05");
  await expect(dialog).toContainText("antes: te debe S/ 146.85");
  await expect(dialog).toContainText("Tu gasto del mes no cambia.");
  await dialog.getByLabel(/Me lo debe/).focus();
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByLabel(/Yo invito/)).toBeChecked();
  await expect(dialog).toContainText("Tu gasto del mes sube S/ 176.90.");
  await expect(dialog.getByText("no cambia", { exact: true })).toBeVisible();
  // The first answer is lost: the same operation is sent again.
  answers.push(503);
  const save = dialog.getByRole("button", { name: "Pagar por Carla" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("no se duplicará");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].body).toEqual({
    operation: "cover",
    parts: [{ expense: cena, person: carla, version: 1 }],
    gift: true,
    undo: false,
  });
  await expect(
    page.getByRole("status").filter({ hasText: "Invitas a Carla: S/ 176.90" }),
  ).toBeVisible();
  await expect(split.getByText("Invitas tú")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Total de tus gastos" }),
  ).toContainText("S/ 353.80");
  const undo = split.getByRole("button", { name: /^Deshacer/ });
  await expect(undo).toBeFocused();
  await page.keyboard.press("Enter");
  const back = page.getByRole("dialog", {
    name: "¿Dejar de pagar por Carla?",
  });
  await expect(back).toContainText(
    "Carla volverá a deberle esta parte a Bruno.",
  );
  await expect(back).toContainText("Tu gasto del mes baja S/ 176.90.");
  await page.keyboard.press("Escape");
  await expect(back).toBeHidden();
  await expect(undo).toBeFocused();
  await undo.click();
  await back.getByRole("button", { name: "Dejar de pagar por Carla" }).click();
  await expect(pay).toBeVisible();
  expect(writes[2].body).toEqual({
    operation: "cover",
    parts: [{ expense: cena, person: carla, version: 2 }],
    undo: true,
  });
});

test("cada participante entiende quién paga y qué ya no se puede cambiar", async ({
  page,
}) => {
  await detail(page, {
    settled: [carla],
    covers: [
      { participantId: carla, byId: ana, gift: false },
      { participantId: diego, byId: elsa, gift: false },
    ],
  });
  const split = page
    .locator("dl:visible")
    .filter({ has: page.getByText("Carla") });
  await expect(split).toContainText("Pagas tú · te lo debe");
  await expect(split).toContainText("Ya se liquidó: no se puede deshacer");
  await expect(split).toContainText("Paga Elsa · se lo debe");
  await expect(split.getByRole("button")).toHaveCount(0);
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(wide).toBe(false);
});

test("desde el saldo se elige por quién pagar y el desglose lo explica", async ({
  page,
}) => {
  let paid = false;
  const writes: unknown[] = [];
  await page.route("**/api/spaces**", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      writes.push(request.postDataJSON());
      paid = true;
      return route.fulfill({ json: { currency: "PEN", amountMinor: "35380" } });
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
              person(bruno, "14685", "-3005"),
              ...JSON.parse(query.get("cover")!).parts.map(
                (part: { person: string }) => person(part.person, "0", "17690"),
              ),
            ],
          },
        },
      });
    if (query.has("owed"))
      return route.fulfill({
        json: {
          options: [carla, diego, elsa, ana].map((who) => ({
            expense: cena,
            version: 1,
            person: who,
            name: who === ana ? "Fabio" : names[who],
            description: "Cena",
            spentOn: "2026-12-27",
            amountMinor: "17690",
          })),
        },
      });
    if (query.has("person"))
      return route.fulfill({
        json: {
          review: {
            currency: "PEN",
            otherId: bruno,
            netMinor: paid ? "-3005" : "14685",
            blocked: false,
            revision: "r",
            spaces: [
              {
                id: space,
                name: "Casa",
                amountMinor: paid ? "-3005" : "14685",
                expenses: paid
                  ? [
                      {
                        description: "Cena",
                        spentOn: "2026-12-27",
                        amountMinor: "-17690",
                        own: true,
                      },
                      {
                        description: "Cena",
                        spentOn: "2026-12-27",
                        amountMinor: "-17690",
                        partOf: "Carla",
                      },
                      {
                        description: "Taxi",
                        spentOn: "2026-12-26",
                        amountMinor: "500",
                        own: true,
                        paidTo: "Diego",
                      },
                    ]
                  : [],
              },
            ],
          },
        },
      });
    return route.fulfill({
      json: {
        csrfToken,
        dashboard: {
          displayName: "Ana",
          admin: false,
          expenses: [],
          spaces: [
            {
              id: space,
              name: "Casa",
              kind: "shared",
              owner: true,
              role: "creator",
            },
          ],
          balances: [
            {
              id: bruno,
              name: "Bruno",
              PEN: "14685",
              USD: "0",
              spaceCount: 1,
              spaceName: "Casa",
            },
          ],
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Te debe S/ 146.85" }).click();
  await page.getByRole("button", { name: "Pagar por otra persona" }).click();
  const dialog = page.getByRole("dialog", { name: "¿Por quién pagas?" });
  await expect(
    dialog.getByRole("button", { name: "Elige por quién pagas" }),
  ).toBeDisabled();
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  await dialog.getByRole("button", { name: "Ver 1 persona más" }).click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(4);
  await dialog.getByRole("checkbox", { name: /Carla/ }).check();
  await dialog.getByRole("checkbox", { name: /Diego/ }).check();
  await expect(dialog).toContainText("Diego y tú");
  await dialog.getByRole("button", { name: "Pagar por Carla y Diego" }).click();
  const balance = page.getByRole("dialog", { name: "Bruno" });
  await expect(
    balance
      .getByRole("status")
      .filter({ hasText: "Pagarás por Carla y Diego: S/ 353.80" }),
  ).toBeVisible();
  await expect(balance).toContainText("Cena · tu parte");
  await expect(balance).toContainText("Cena · parte de Carla");
  await expect(balance).toContainText("Pagas tú por Carla");
  await expect(balance).toContainText("Taxi · su parte");
  await expect(balance).toContainText("Se la pagas tú a Diego");
  expect(writes).toEqual([
    {
      operation: "cover",
      parts: [carla, diego].map((who) => ({
        expense: cena,
        person: who,
        version: 1,
      })),
      gift: false,
      undo: false,
    },
  ]);
});
