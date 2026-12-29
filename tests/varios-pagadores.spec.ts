import { expect, test, type Page } from "@playwright/test";
import type { ChatReply } from "../src/domain/expense-chat";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bruno, carla, diego] = [1, 2, 3, 4].map(id);
const session = {
  role: "participant",
  participantId: ana,
  participants: ["Ana", "Bruno", "Carla", "Diego"].map((displayName, n) => ({
    id: id(n + 1),
    displayName,
  })),
  csrfToken: "A".repeat(43),
};
const parts = (...values: string[]) =>
  Array.from({ length: values.length / 2 }, (_, n) => ({
    participantId: values[n * 2],
    amountMinor: values[n * 2 + 1],
  }));
const dinner = {
  id: id(21),
  payerId: ana,
  payers: parts(ana, "14000", bruno, "10000"),
  description: "Cena en el muelle",
  spentOn: "2026-01-02",
  amountMinor: "24000",
  currency: "PEN",
  source: "manual",
  state: "active",
  version: 3,
  splits: parts(ana, "7000", bruno, "8000", carla, "7000", diego, "2000"),
  covers: [],
  settled: [],
};
const empty = {
  totalMinor: "0",
  balances: [],
  transfers: [],
  minimumProven: true,
};
type Command = Record<string, unknown> & { rows?: Record<string, unknown>[] };
async function serve(
  page: Page,
  { me = ana, replies = [] as ChatReply[] } = {},
) {
  const commands: Command[] = [];
  let rows: { id: string }[] = [];
  await page.route("**/api/session", (r) =>
    r.fulfill({ json: { ...session, participantId: me } }),
  );
  await page.route("**/api/spaces?hints=1", (r) =>
    r.fulfill({ json: { hints: [] } }),
  );
  await page.route("**/api/summary", (r) =>
    r.fulfill({ json: { summary: { PEN: empty, USD: empty } } }),
  );
  await page.route("**/api/expenses", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { expenses: [dinner] } });
    commands.push(r.request().postDataJSON());
    return r.fulfill({ json: { expense: dinner } });
  });
  await page.route("**/api/chat", (r) =>
    r.fulfill({
      json:
        r.request().method() === "GET" ? { enabled: true } : replies.shift(),
    }),
  );
  await page.route("**/api/imports**", (r) => {
    const command = r.request().postDataJSON();
    commands.push(command);
    const confirmed = command.operation === "confirm";
    if (!confirmed) rows = command.rows;
    return r.fulfill({
      json: {
        job: {
          id: id(31),
          version: commands.length,
          state: confirmed ? "persisted" : "preview",
          createdAt: "2026-01-01T00:00:00Z",
          expiresAt: "2099-01-08T00:00:00Z",
          sourceType: "manual",
          rows,
          results: confirmed
            ? rows.map((row) => ({ rowId: row.id, status: "persisted" }))
            : [],
        },
      },
    });
  });
  return commands;
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("a mano se marca quiénes pagaron y cuánto puso cada uno", async ({
  page,
}) => {
  const commands = await serve(page);
  await page.goto("/gastos/nuevo");
  await page.getByRole("button", { name: /^Manual/ }).click();
  await page.getByLabel("Importe gasto 1").fill("240");
  await page
    .getByRole("button", { name: "Pagaron varias personas gasto 1" })
    .click();
  await page.getByLabel("Cuánto puso Ana gasto 1").fill("140");
  await page.getByLabel("Bruno pagó gasto 1").check();
  // Lo que falta se propone para la última persona.
  await expect(page.getByLabel("Cuánto puso Bruno gasto 1")).toHaveValue(
    "100.00",
  );
  await page.getByLabel("Cuánto puso Bruno gasto 1").fill("80");
  const missing = page.getByText(
    "Faltan S/ 20.00. Lo que puso cada uno debe sumar S/ 240.00.",
  );
  await expect(missing.first()).toBeVisible();
  await page.getByRole("button", { name: "Listo", exact: true }).click();
  await expect(page.getByLabel("Cuánto puso Bruno gasto 1")).toBeVisible();
  await page.getByLabel("Cuánto puso Bruno gasto 1").fill("100");
  await page.getByRole("button", { name: "Listo", exact: true }).click();
  const block = page.getByRole("group", { name: "Pagado por gasto 1" });
  await expect(block).toContainText("Ana (tú)S/ 140.00");
  await expect(block).toContainText("BrunoS/ 100.00");
  expect(await fits(page)).toBe(true);
  // Con otro importe deja de cuadrar y no se guarda.
  await page.getByLabel("Importe gasto 1").fill("200");
  await expect(block).toContainText("Sobran S/ 40.00");
  await page.getByLabel("Importe gasto 1").fill("240");
  await page.getByRole("button", { name: "Revisar y agregar" }).click();
  await expect(page.getByText("Pagado por Ana y Bruno")).toBeVisible();
  await page
    .getByRole("button", { name: /^(Confirmar|Agregar|Guardar)/ })
    .last()
    .click();
  await expect
    .poll(() => commands.find((c) => c.rows)?.rows?.[0])
    .toMatchObject({
      payerId: ana,
      payers: parts(ana, "14000", bruno, "10000"),
      splits: parts(ana, "6000", bruno, "6000", carla, "6000", diego, "6000"),
    });
});

test("todos pusieron lo mismo, y volver a un solo pagador", async ({
  page,
}) => {
  await serve(page);
  await page.goto("/gastos/nuevo");
  await page.getByRole("button", { name: /^Manual/ }).click();
  await page.getByLabel("Importe gasto 1").fill("100");
  await page.getByRole("button", { name: /^Pagaron varias personas/ }).click();
  await page.getByLabel("Carla pagó gasto 1").check();
  await page.getByLabel("Diego pagó gasto 1").check();
  await page.getByRole("button", { name: "Todos pusieron lo mismo" }).click();
  await expect(page.getByLabel("Cuánto puso Ana gasto 1")).toHaveValue("33.34");
  await expect(page.getByLabel("Cuánto puso Diego gasto 1")).toHaveValue(
    "33.33",
  );
  // Si quien registra no puso dinero, no puede guardarlo.
  await page.getByLabel("Ana pagó gasto 1").uncheck();
  await page.getByLabel("Cuánto puso Carla gasto 1").fill("66.67");
  await expect(
    page.getByText("debe registrarlo alguien que sí pagó").first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Pagó una sola persona" }).click();
  await expect(page.getByLabel("Pagado por gasto 1")).toBeVisible();
});

test("la lista nombra a todos y la edición muestra quién le debe a quién", async ({
  page,
}) => {
  const commands = await serve(page);
  await page.goto("/gastos");
  await expect(
    page
      .getByText(/Pagaron Ana y Bruno|Ana y Bruno/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^Editar/ })
    .filter({ visible: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Cambiar quién pagó" }).click();
  await page.getByLabel("Cuánto puso Ana").fill("130");
  await page.getByLabel("Cuánto puso Bruno").fill("110");
  await page.getByRole("button", { name: "Revisar" }).click();
  const window = page.getByRole("dialog");
  await expect(window).toContainText("Quién le debe a quién");
  await expect(window).toContainText("Puso 130.00 · le toca 70.00");
  await expect(window).toContainText("Carla a tiS/ 60.00");
  await expect(window).toContainText("Diego a BrunoS/ 20.00");
  expect(await fits(page)).toBe(true);
  await window.getByRole("button", { name: /^(Guardar|Confirmar)/ }).click();
  await expect
    .poll(() => commands.at(-1))
    .toMatchObject({
      operation: "update",
      payerId: ana,
      payers: parts(ana, "13000", bruno, "11000"),
    });
});

test("otro de los pagadores no puede editarlo", async ({ page }) => {
  await serve(page, { me: bruno });
  await page.goto("/gastos");
  await expect(
    page.getByText("Cena en el muelle").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Editar/ }).filter({ visible: true }),
  ).toHaveCount(0);
});

test("el asistente entiende lo que puso cada uno y pregunta si no cuadra", async ({
  page,
}) => {
  const said = (second: string): ChatReply => ({
    reply: "Listo.",
    expenses: [
      {
        description: "Taxi",
        named: true,
        spentOn: "2026-01-02",
        amount: "120.00",
        currency: "PEN",
        payerId: ana,
        payers: parts(ana, "8000", bruno, second),
        items: [],
        byItem: false,
        parts: [{ what: "todo", amount: null, who: "EVERYONE", people: [] }],
        told: { payer: true, split: true },
        warnings: [],
      },
    ],
  });
  await serve(page, { replies: [said("3000"), said("4000")] });
  await page.goto("/gastos/nuevo");
  await page.getByRole("button", { name: /^Asistente IA/ }).click();
  await page
    .getByRole("button", { name: "Entiendo, usar el asistente" })
    .click();
  const say = async (text: string) => {
    await page.getByLabel("Mensaje", { exact: true }).fill(text);
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
  };
  await say("Taxi 120, yo puse 80 y Bruno 30");
  await expect(page.getByText(/^Faltan S\/ 10\.00/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continuar" })).toBeDisabled();
  await say("Perdón, Bruno puso 40");
  await expect(page.getByText("Pagaron tú y Bruno")).toBeVisible();
  await expect(page.getByText("Carla a tiS/ 30.00")).toBeVisible();
  expect(await fits(page)).toBe(true);
});
