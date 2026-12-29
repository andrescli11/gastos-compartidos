import { expect, test, type Page } from "@playwright/test";
import type { ChatReply } from "../src/domain/expense-chat";
const ana = "10000000-0000-4000-8000-00000000000a";
const bruno = "10000000-0000-4000-8000-00000000000b";
const session = {
  role: "participant",
  participantId: ana,
  participants: [
    { id: ana, displayName: "Ana" },
    { id: bruno, displayName: "Bruno" },
  ],
  csrfToken: "A".repeat(43),
};
const hints = [
  {
    place: "La Caleta",
    concept: "IZI*LACALETA 0012",
    recipient: null,
    name: null,
  },
  { place: "Mercado Sur", concept: null, recipient: "Rosa M.", name: null },
];
const read: ChatReply["expenses"][number] = {
  description: "Almuerzo",
  spentOn: "2026-12-26",
  amount: "80.00",
  currency: "PEN",
  payerId: ana,
  items: [],
  byItem: false,
  parts: [{ what: "todo", amount: null, who: "EVERYONE", people: [] }],
  told: { payer: true, split: true },
  warnings: [],
  bank: {
    concept: "IZI*LACALETA 0077",
    time: "13:05",
    method: "Tarjeta de crédito",
    operation: "0012345",
  },
};
type Command = { operation: string; rows?: Record<string, unknown>[] };
async function open(
  page: Page,
  replies: ChatReply[] = [],
  known: object[] | null = hints,
) {
  const commands: Command[] = [];
  const turns: { drafts: object[] }[] = [];
  let rows: { id: string }[] = [];
  await page.route("**/api/session", (r) => r.fulfill({ json: session }));
  await page.route("**/api/spaces?hints=1", (r) =>
    known
      ? r.fulfill({ json: { hints: known } })
      : r.fulfill({ status: 500, json: { error: "No disponible" } }),
  );
  await page.route("**/api/chat", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { enabled: true } });
    turns.push(r.request().postDataJSON());
    return r.fulfill({ json: replies.shift() });
  });
  await page.route("**/api/imports**", (r) => {
    const command = r.request().postDataJSON();
    commands.push(command);
    const confirmed = command.operation === "confirm";
    if (!confirmed) rows = command.rows;
    return r.fulfill({
      json: {
        job: {
          id: "10000000-0000-4000-8000-000000000001",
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
  const ready = page.waitForResponse("**/api/spaces?hints=1");
  await page.goto("/gastos/nuevo");
  await ready;
  return { commands, turns };
}
const chat = async (page: Page) => {
  await page.getByRole("button", { name: /^Asistente IA/ }).click();
  await page
    .getByRole("button", { name: "Entiendo, usar el asistente" })
    .click();
  await say(page, "Registra esta constancia");
};
const say = async (page: Page, text: string) => {
  await page.getByLabel("Mensaje", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
};
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const add = (page: Page) =>
  page.getByRole("button", { name: "Agregar gasto", exact: true }).click();

test("un concepto conocido propone el lugar y el nombre, y todo se guarda por separado", async ({
  page,
}) => {
  const { commands } = await open(page, [
    { reply: "Listo.", expenses: [read] },
  ]);
  await chat(page);
  await expect(
    page.getByRole("heading", { name: "Listo. ¿Lo agrego así?" }),
  ).toBeVisible();
  await expect(
    page.getByText("Almuerzo en La Caleta", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Lugar (sugerido)")).toBeVisible();
  await page.getByText("Datos del banco", { exact: true }).click();
  for (const text of ["IZI*LACALETA 0077", "13:05", "0012345"])
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await add(page);
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0].rows).toMatchObject([
    {
      description: "Almuerzo en La Caleta",
      nameAuto: true,
      place: "La Caleta",
      bank: read.bank,
    },
  ]);
});

test("un concepto nuevo se pregunta una vez y no impide guardar", async ({
  page,
}) => {
  const unknown = {
    ...read,
    description: "",
    bank: { concept: "PYU*BODEGA NORTE LIMA" },
  };
  const { commands, turns } = await open(page, [
    { reply: "Listo.", expenses: [unknown] },
    { reply: "Ya está.", expenses: [unknown] },
  ]);
  await chat(page);
  await expect(page.getByText(/^¿Fue en Bodega Norte/)).toBeVisible();
  await page.getByRole("button", { name: /^No fue en/ }).click();
  await expect(page.getByText(/^¿Fue en/)).toHaveCount(0);
  // Another message does not bring the question back.
  await say(page, "Está bien");
  await expect(
    page.getByText("Ya está.").filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByText(/^¿Fue en/)).toHaveCount(0);
  // What was learned before never leaves the app.
  expect(JSON.stringify(turns)).not.toContain("Caleta");
  await add(page);
  await expect.poll(() => commands.length).toBe(2);
  const [row] = commands[0].rows!;
  expect(row.nameAuto).toBe(true);
  expect(String(row.description)).toMatch(/^Bodega Norte/);
  expect(row).not.toHaveProperty("place");
});

test("al cambiar el gasto se cambia el nombre, el lugar y lo mal leído del banco", async ({
  page,
}) => {
  const { commands } = await open(page, [
    { reply: "Listo.", expenses: [read] },
  ]);
  await chat(page);
  await page.getByRole("button", { name: "Cambiar gasto" }).click();
  const name = page.getByLabel("Nombre", { exact: true });
  await expect(name).toHaveValue("Almuerzo en La Caleta");
  await expect(
    page.getByText("Sugerido por tus gastos anteriores."),
  ).toBeVisible();
  await page.getByLabel("Lugar", { exact: true }).fill("Mercado Sur");
  await expect(name).toHaveValue("Almuerzo en Mercado Sur");
  await name.fill("");
  await expect(name).toHaveValue("");
  await name.fill("Aniversario");
  await page.getByText("Datos del banco", { exact: true }).click();
  await page.getByRole("button", { name: "Corregir lectura" }).click();
  await page.getByLabel("Concepto del banco").fill("IZI*MERCADOSUR");
  await page.getByLabel("Hora", { exact: true }).fill("");
  expect(await fits(page)).toBe(true);
  await page.getByRole("button", { name: /^(Listo|Guardar)/ }).click();
  await expect(page.getByText("Aniversario", { exact: true })).toBeVisible();
  await add(page);
  await expect.poll(() => commands.length).toBe(2);
  const [row] = commands[0].rows!;
  expect(row).toMatchObject({
    description: "Aniversario",
    place: "Mercado Sur",
    bank: {
      concept: "IZI*MERCADOSUR",
      method: "Tarjeta de crédito",
      operation: "0012345",
    },
  });
  expect(row.bank).not.toHaveProperty("time");
  expect(row).not.toHaveProperty("nameAuto");
});

test("a mano, ni el nombre ni el lugar son obligatorios, aunque falle lo aprendido", async ({
  page,
}) => {
  const { commands } = await open(page, [], null);
  await page.getByRole("button", { name: /^Manual/ }).click();
  await page.getByLabel("Fecha", { exact: false }).first().fill("2026-12-20");
  await page.getByLabel("Importe gasto 1").fill("12.00");
  await expect(page.getByLabel("Nombre gasto 1")).toHaveValue("");
  await expect(page.getByText(/^Opcional\. Si no escribes uno/)).toBeVisible();
  await page.getByRole("button", { name: "Revisar y agregar" }).click();
  await expect.poll(() => commands.length).toBeGreaterThan(0);
  const [row] = commands[0].rows!;
  expect(row).toMatchObject({
    description: "Gasto del 20 dic.",
    nameAuto: true,
  });
  expect(row).not.toHaveProperty("place");
});

test("al editar se conserva lo que no se toca y la lista muestra y busca el lugar", async ({
  page,
}) => {
  const id = "30000000-0000-4000-8000-000000000001";
  const saved = {
    id,
    payerId: ana,
    description: "Aniversario",
    place: "La Caleta",
    bank: read.bank,
    spentOn: "2026-01-01",
    amountMinor: "1000",
    currency: "PEN",
    source: "manual",
    state: "active",
    version: 1,
    splits: [
      { participantId: ana, amountMinor: "500" },
      { participantId: bruno, amountMinor: "500" },
    ],
  };
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/session", (r) => r.fulfill({ json: session }));
  await page.route("**/api/spaces?hints=1", (r) =>
    r.fulfill({ json: { hints } }),
  );
  const empty = {
    totalMinor: "0",
    balances: [],
    transfers: [],
    minimumProven: true,
  };
  await page.route("**/api/summary", (r) =>
    r.fulfill({ json: { summary: { PEN: empty, USD: empty } } }),
  );
  await page.route("**/api/expenses", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { expenses: [saved] } });
    sent.push(r.request().postDataJSON());
    return r.fulfill({
      json: { expense: { ...saved, place: undefined, version: 2 } },
    });
  });
  await page.goto("/gastos");
  await expect(
    page.getByText("En La Caleta", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await page.getByLabel("Buscar y filtrar", { exact: true }).click();
  await page.getByLabel("Buscar", { exact: true }).fill("caleta");
  await expect(
    page.getByRole("heading", { name: "Aniversario", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await page.getByLabel("Lugar", { exact: true }).fill("");
  // Removing it on purpose is not a reason to propose it again.
  await expect(page.getByText(/^¿Fue en/)).toHaveCount(0);
  await page.getByRole("button", { name: "Revisar antes de guardar" }).click();
  await page.getByRole("button", { name: "Confirmar", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({
    description: "Aniversario",
    place: null,
    bank: read.bank,
  });
  expect(sent[0]).not.toHaveProperty("nameAuto");
});
