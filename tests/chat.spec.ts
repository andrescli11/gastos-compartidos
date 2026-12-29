import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ChatReply, ChatRequest } from "../src/domain/expense-chat";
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
const taxi: ChatReply["expenses"][number] = {
  description: "Taxi",
  spentOn: "2026-12-26",
  amount: "80.01",
  currency: "PEN",
  payerId: ana,
  items: [],
  byItem: false,
  parts: [{ what: "todo", amount: null, who: "EVERYONE", people: [] }],
  told: { payer: true, split: true },
  warnings: [],
};
const dish = (name: string, amount: string, marked = false) => ({
  name,
  amount,
  marked,
  extra: false,
  who: "EVERYONE" as const,
  people: [],
});
const lunch: ChatReply["expenses"][number] = {
  ...taxi,
  description: "Almuerzo",
  amount: "100.00",
  items: [dish("Ceviche", "40.00", true), dish("Lomo", "60.00")],
  told: { payer: false, split: false },
};
const choose = (page: Page, name: "Manual" | "Asistente IA") =>
  page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
type Answer = ChatReply | { status: number; error: string };
async function open(
  page: Page,
  replies:
    | Answer[]
    /** For several requests at once, whose order does not matter. */
    | ((turn: ChatRequest) => Answer | Promise<Answer>),
  enabled = true,
  members: object = session,
) {
  const turns: ChatRequest[] = [];
  const commands: Record<string, never>[] = [];
  let rows: { id: string }[] = [];
  await page.route("**/api/session", (r) => r.fulfill({ json: members }));
  await page.route("**/api/chat", async (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { enabled } });
    const turn = r.request().postDataJSON() as ChatRequest;
    turns.push(turn);
    const reply =
      typeof replies === "function" ? await replies(turn) : replies.shift()!;
    return "status" in reply
      ? r.fulfill({ status: reply.status, json: { error: reply.error } })
      : r.fulfill({ json: reply });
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
  await page.goto("/gastos/nuevo");
  if (enabled) await choose(page, "Asistente IA");
  return { turns, commands };
}
const accept = (page: Page) =>
  page.getByRole("button", { name: "Entiendo, usar el asistente" }).click();
const say = async (page: Page, text: string) => {
  await page.getByLabel("Mensaje", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
};

const press = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true }).click();

test("el asistente avisa, pregunta solo lo que falta y guarda al agregar", async ({
  page,
}) => {
  const { turns, commands } = await open(page, [
    {
      reply: "Me falta la moneda.",
      expenses: [{ ...taxi, currency: "", spentOn: "" }],
    },
    { reply: "Listo, sin el hotel.", expenses: [taxi] },
  ]);
  await expect(page.getByText(/guarda datos en China/)).toBeVisible();
  await expect(page.getByLabel("Mensaje", { exact: true })).toHaveCount(0);
  await accept(page);
  await say(page, "Pagué 80.01 de taxi");
  await expect(
    page.getByRole("heading", { name: "Me faltan dos datos" }),
  ).toBeVisible();
  const next = page.getByRole("button", { name: "Continuar", exact: true });
  await expect(next).toBeDisabled();
  for (const option of ["Soles", "Dólares", "Hoy", "Ayer"])
    await expect(page.getByRole("radio", { name: option })).not.toBeChecked();
  await page.getByRole("radio", { name: "Soles" }).check();
  await expect(next).toBeDisabled();
  await page.getByRole("radio", { name: "Ayer" }).check();
  await next.click();
  const heading = page.getByRole("heading", { name: "Listo. ¿Lo agrego así?" });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  for (const amount of ["S/ 40.01", "S/ 40.00"])
    await expect(page.getByText(amount, { exact: true })).toBeVisible();
  // What was chosen by hand reaches the assistant with the next message.
  await say(page, "Quita el hotel");
  await expect.poll(() => turns.length).toBe(2);
  expect(turns[1].messages.map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "user",
  ]);
  expect(turns[1].drafts[0]).toMatchObject({
    description: "Taxi",
    currency: "PEN",
  });
  expect(commands).toHaveLength(0);
  await press(page, "Agregar gasto");
  await expect(page.getByText("Gastos guardados.")).toBeVisible();
  expect(commands.map((command) => command.operation)).toEqual([
    "create",
    "confirm",
  ]);
  expect(commands[0]).toMatchObject({
    rows: [
      {
        amountMinor: "8001",
        splits: [{ amountMinor: "4001" }, { amountMinor: "4000" }],
      },
    ],
  });
});

test("una boleta se confirma por pasos y cada ítem lo paga quien corresponde", async ({
  page,
  isMobile,
}) => {
  const { commands } = await open(page, [
    { reply: "Leí la boleta.", expenses: [lunch] },
  ]);
  await accept(page);
  await say(page, "Registra la boleta");
  await expect(
    page.getByRole("heading", { name: "Leí 2 ítems. ¿Están bien?" }),
  ).toBeVisible();
  await expect(page.getByText("Los 2 ítems suman el total")).toBeVisible();
  // On a phone only the question is there, with the last answer as a note.
  await expect(page.getByRole("log")).toBeVisible({ visible: !isMobile });
  await expect(
    page.getByText("Leí la boleta.").filter({ visible: true }),
  ).toBeVisible();
  await press(page, "Sí, está bien");
  await expect(
    page.getByRole("heading", { name: "¿Quiénes participaron?" }),
  ).toBeVisible();
  await press(page, "Continuar");
  await expect(
    page.getByRole("heading", { name: "¿Cómo lo repartimos?" }),
  ).toBeVisible();
  await press(page, /^Por ítem/);
  // The one pointed out on the receipt is open, to choose its people there.
  const dish = page.getByRole("button", { name: /^Ceviche/ });
  await expect(dish).toHaveAttribute("aria-expanded", "true");
  await expect(dish).toContainText("Señalado en la boleta");
  const people = page.getByRole("group", { name: "Quiénes pagan Ceviche" });
  const everybody = people.getByRole("button", { name: "Todos", exact: true });
  const nobody = people.getByRole("button", { name: "Ninguno", exact: true });
  await expect(people.getByText("2 de 2 personas")).toBeVisible();
  await expect(everybody).toHaveAttribute("aria-disabled", "true");
  await nobody.click();
  await expect(nobody).toBeFocused();
  await expect(people.getByText("0 de 2 personas")).toBeVisible();
  await everybody.click();
  await expect(people.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await nobody.press("Enter");
  await expect(page.getByText("Elige al menos una persona")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continuar", exact: true }),
  ).toBeDisabled();
  await people.getByRole("checkbox", { name: "Tú", exact: true }).check();
  await expect(people.getByText("1 de 2 personas")).toBeVisible();
  await expect(page.getByText("1 persona: S/ 40.00")).toBeVisible();
  await press(page, "Siguiente ítem");
  await expect(dish).toHaveAttribute("aria-expanded", "false");
  const last = page.getByRole("button", { name: /^Lomo/ });
  await expect(last).toBeFocused();
  await expect(
    page.getByRole("group", { name: "Quiénes pagan Lomo" }),
  ).toBeVisible();
  await press(page, "Listo");
  await expect(last).toBeFocused();
  await press(page, "Continuar");
  await expect(
    page.getByRole("heading", { name: "Todo listo. Revisa y agrega" }),
  ).toBeVisible();
  // 40 of the first one and half of the second.
  await expect(page.getByText("S/ 70.00")).toBeVisible();
  await expect(page.getByText("S/ 30.00")).toBeVisible();
  await press(page, "Agregar gasto");
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0]).toMatchObject({
    rows: [
      {
        amountMinor: "10000",
        splits: [
          { participantId: ana, amountMinor: "7000" },
          { participantId: bruno, amountMinor: "3000" },
        ],
        items: [
          { name: "Ceviche", amountMinor: "4000", participantIds: [ana] },
          { name: "Lomo", amountMinor: "6000", participantIds: [ana, bruno] },
        ],
      },
    ],
  });
});

test("si los ítems no suman el total, pregunta qué es la diferencia", async ({
  page,
}) => {
  const { commands } = await open(page, [
    {
      reply: "Listo",
      expenses: [
        { ...lunch, amount: "110.00", warnings: ["INCONSISTENT_TOTALS"] },
      ],
    },
  ]);
  await accept(page);
  await say(page, "Registra la boleta");
  await expect(
    page.getByRole("heading", { name: "Los ítems no suman el total" }),
  ).toBeVisible();
  await press(page, /^Propina o servicio/);
  await expect(page.getByText("Los 3 ítems suman el total")).toBeVisible();
  // It can still be corrected, and never goes on while it does not add up.
  await press(page, "Corregir");
  await page.getByLabel("Importe de Lomo").fill("50");
  await expect(page.getByText(/faltan S\/ 10.00/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Listo", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("Importe de Lomo").fill("60");
  await press(page, "Listo");
  await press(page, "Continuar");
  await press(page, /^En partes iguales/);
  await expect(page.getByText("S/ 55.00 cada uno")).toBeVisible();
  // Going back to a step only asks that step again.
  await press(page, "Reparto, listo. Cambiar");
  await press(page, /^Cada uno con su monto/);
  await page.getByLabel("Monto de Tú").fill("100");
  await expect(page.getByText(/Falta repartir S\/ 10.00/)).toBeVisible();
  await page.getByLabel("Monto de Bruno").fill("10");
  await press(page, "Continuar");
  await expect(
    page.getByRole("heading", { name: "Todo listo. Revisa y agrega" }),
  ).toBeVisible();
  await press(page, "Agregar gasto");
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0]).toMatchObject({
    rows: [
      {
        warnings: [],
        splits: [{ amountMinor: "10000" }, { amountMinor: "1000" }],
        items: [
          { participantIds: [] },
          { participantIds: [] },
          { name: "Propina o servicio", participantIds: [] },
        ],
      },
    ],
  });
});

test("la propina se reparte según lo consumido o entre quienes se elija", async ({
  page,
}) => {
  const { commands } = await open(page, [
    {
      reply: "Listo",
      expenses: [
        {
          ...lunch,
          amount: "110.00",
          items: [
            ...lunch.items,
            {
              ...lunch.items[1],
              name: "Propina",
              amount: "10.00",
              extra: true,
            },
          ],
        },
      ],
    },
  ]);
  await accept(page);
  await say(page, "Registra la boleta");
  await press(page, "Sí, está bien");
  await press(page, "Continuar");
  await press(page, /^Por ítem/);
  await page.getByRole("button", { name: /^Propina/ }).click();
  const tip = page.getByRole("group", { name: "Quiénes pagan Propina" });
  await expect(
    tip.getByRole("radio", { name: "Según lo consumido" }),
  ).toBeChecked();
  await expect(tip.getByRole("checkbox")).toHaveCount(0);
  await tip.getByRole("radio", { name: "En partes iguales" }).check();
  await expect(tip.getByText("Entre 2: S/ 5.00 cada uno")).toBeVisible();
  await tip.getByRole("checkbox", { name: "Tú" }).uncheck();
  await expect(tip.getByText("1 persona: S/ 10.00")).toBeVisible();
  await tip.getByRole("radio", { name: "Según lo consumido" }).check();
  await expect(page.getByText("Según lo que consumió cada uno")).toBeVisible();
  await tip.getByRole("radio", { name: "En partes iguales" }).check();
  await tip.getByRole("checkbox", { name: "Tú" }).uncheck();
  await press(page, "Continuar");
  await expect(
    page.getByRole("heading", { name: "Todo listo. Revisa y agrega" }),
  ).toBeVisible();
  await press(page, "Agregar gasto");
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0]).toMatchObject({
    rows: [
      {
        items: [{}, {}, { name: "Propina", participantIds: [bruno] }],
        splits: [{ amountMinor: "5000" }, { amountMinor: "6000" }],
      },
    ],
  });
});

test("todo en un mensaje: solo confirma cada paso", async ({ page }) => {
  const { commands } = await open(page, [
    {
      reply: "Listo",
      expenses: [
        {
          ...lunch,
          byItem: true,
          parts: [],
          items: [
            { ...lunch.items[0], who: "ONLY", people: [bruno] },
            lunch.items[1],
          ],
          told: { payer: true, split: true },
        },
      ],
    },
  ]);
  await accept(page);
  await say(page, "Almuerzo, pagué yo, el ceviche es de Bruno");
  await expect(
    page.getByRole("heading", { name: "Entendí todo. Solo confírmalo" }),
  ).toBeVisible();
  await press(page, "Empezar");
  await press(page, "Sí, está bien");
  await expect(
    page.getByRole("heading", { name: "Fueron 2 y pagaste tú. ¿Correcto?" }),
  ).toBeVisible();
  await press(page, "Sí, está bien");
  await expect(
    page.getByRole("heading", { name: "¿Cada ítem está bien asignado?" }),
  ).toBeVisible();
  await press(page, "Sí, está bien");
  await press(page, "Agregar gasto");
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0]).toMatchObject({
    rows: [{ splits: [{ amountMinor: "3000" }, { amountMinor: "7000" }] }],
  });
});

test("varios gastos: completa el que falta y agrega todos", async ({
  page,
}) => {
  const { commands } = await open(page, [
    {
      reply: "Encontré dos.",
      expenses: [taxi, { ...taxi, description: "Peaje", spentOn: "" }],
    },
  ]);
  await accept(page);
  await say(page, "Taxi y peaje");
  await expect(
    page.getByRole("heading", { name: "2 gastos. A uno le falta algo" }),
  ).toBeVisible();
  await expect(page.getByText("Falta la fecha")).toBeVisible();
  await press(page, "Completar «Peaje»");
  await page.getByRole("radio", { name: "Hoy" }).check();
  await press(page, "Listo, ver los 2");
  await press(page, "Agregar los 2 gastos");
  await expect.poll(() => commands.length).toBe(2);
  expect((commands[0] as unknown as { rows: unknown[] }).rows).toHaveLength(2);
});

test("adjunta una foto reducida y un archivo, y no los vuelve a enviar", async ({
  page,
}) => {
  const { turns } = await open(page, [
    { reply: "Uno", expenses: [{ ...taxi, files: [2] }] },
    { reply: "", expenses: [], readAgain: [2] },
    { reply: "Dos", expenses: [taxi] },
  ]);
  await accept(page);
  await page.getByLabel("Adjuntar fotos o archivos").setInputFiles([
    {
      name: "yacolino.png",
      mimeType: "image/png",
      buffer: readFileSync("public/images/yacolino.png"),
    },
    {
      name: "gastos.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Taxi;80"),
    },
  ]);
  await expect(
    page.getByLabel("Archivos adjuntos").getByRole("listitem"),
  ).toHaveCount(2);
  await press(page, "Leer los 2 archivos");
  await expect(page.getByText("Uno", { exact: false }).last()).toBeVisible();
  expect(turns[0].messages[0].text).toContain("yacolino.png, gastos.csv");
  const [photo, csv] = turns[0].files;
  expect(Buffer.from(photo.data, "base64").subarray(0, 3).toString("hex")).toBe(
    "ffd8ff",
  );
  expect(csv).toMatchObject({ kind: "text" });
  expect(Buffer.from(csv.data, "base64").toString()).toBe("Taxi;80");
  await say(page, "¿Qué hora dice el archivo?");
  await expect.poll(() => turns.length).toBe(3);
  // Only names, until the assistant needs to see one again.
  expect(turns[1].files).toHaveLength(0);
  expect(turns[1].earlier).toEqual([
    { n: 1, name: "yacolino.png" },
    { n: 2, name: "gastos.csv" },
  ]);
  expect(turns[1].drafts[0].files).toEqual([2]);
  expect(turns[2].files).toMatchObject([{ n: 2, name: "gastos.csv" }]);
  expect(turns[2].earlier).toEqual([{ n: 1, name: "yacolino.png" }]);
  await expect(
    page.getByText(/(^|: )Dos$/).filter({ visible: true }),
  ).toBeVisible();
  await page.getByLabel("Adjuntar fotos o archivos").setInputFiles({
    name: "malo.png",
    mimeType: "image/png",
    buffer: Buffer.from("no"),
  });
  await expect(page.getByRole("alert").first()).toContainText(
    "No se pudo leer malo.png",
  );
});

test("un fallo devuelve el mensaje y conserva el formulario", async ({
  page,
}) => {
  await open(page, [{ status: 503, error: "El asistente no tiene saldo." }]);
  await accept(page);
  await choose(page, "Manual");
  await page.getByLabel("Descripción gasto 1", { exact: true }).fill("Cena");
  await choose(page, "Asistente IA");
  await expect(
    page.getByRole("heading", { name: "Me falta un dato" }),
  ).toBeVisible();
  await say(page, "Fueron 20 soles");
  await expect(page.getByText("El asistente no tiene saldo.")).toBeVisible();
  await expect(page.getByLabel("Mensaje", { exact: true })).toHaveValue(
    "Fueron 20 soles",
  );
  await press(page, /^Cambiar método/);
  await choose(page, "Manual");
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toHaveValue("Cena");
});

test("muestra las instrucciones de un archivo como texto y cabe en pantalla", async ({
  page,
}) => {
  await open(page, [
    {
      reply: "<img src=x onerror=alert(1)> " + ana.repeat(300),
      expenses: [{ ...taxi, description: "<b>Taxi</b>", payerId: "" }],
    },
  ]);
  await accept(page);
  await say(page, "Hola");
  await expect(
    page.getByText("<img src=x").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("<b>Taxi</b>").first()).toBeVisible();
  await expect(page.locator("[role=log] img")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Yo" })).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Continuar", exact: true }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("sin configurar, el chat no aparece y el formulario funciona", async ({
  page,
}) => {
  await open(page, [], false);
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Asistente IA")).toHaveCount(0);
});

test("la caja de mensaje es amplia y el selector de archivos no se ve", async ({
  page,
}) => {
  await open(page, []);
  await accept(page);
  await expect(page.getByLabel("Adjuntar fotos o archivos")).toBeHidden();
  const form = (await page
    .locator("form")
    .filter({ has: page.getByLabel("Mensaje", { exact: true }) })
    .last()
    .boundingBox())!;
  const area = (await page
    .getByLabel("Mensaje", { exact: true })
    .boundingBox())!;
  expect(area.width).toBeGreaterThan(form.width * 0.5);
});

test("ambos métodos se ofrecen por igual y ninguno viene elegido", async ({
  page,
  isMobile,
}) => {
  await page.route("**/api/session", (r) => r.fulfill({ json: session }));
  await page.route("**/api/chat", (r) =>
    r.fulfill({ json: { enabled: true } }),
  );
  await page.goto("/gastos/nuevo");
  const manual = page.getByRole("button", { name: /^Manual/ });
  const ai = page.getByRole("button", { name: /^Asistente IA/ });
  await expect(ai).toContainText("Conversa y adjunta");
  for (const option of [manual, ai])
    await expect(option).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByLabel("Descripción gasto 1")).toHaveCount(0);
  await expect(page.getByLabel("Asistente IA")).toHaveCount(0);
  const [a, b] = [(await manual.boundingBox())!, (await ai.boundingBox())!];
  expect([b.width, b.height, b.y]).toEqual([a.width, a.height, a.y]);
  const titles = await page
    .locator("[aria-pressed] strong")
    .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().y));
  expect(titles[0]).toBe(titles[1]);
  await ai.click();
  await accept(page);
  await expect(page.getByRole("button", { name: "Tomar foto" })).toBeVisible({
    visible: isMobile,
  });
  await expect(
    page.getByRole("button", { name: "Adjuntar", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Descripción gasto 1")).toHaveCount(0);
});

test("la plantilla adjunta no pasa por la IA; otro archivo se le puede pasar", async ({
  page,
}) => {
  const { turns } = await open(page, [{ reply: "Listo", expenses: [taxi] }]);
  await accept(page);
  await page.getByLabel("Adjuntar fotos o archivos").setInputFiles({
    name: "plantilla.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "descripción,fecha,importe,moneda\nCena,2026-10-30,12.00,PEN",
    ),
  });
  await expect(
    page.getByText(/Leí la plantilla: 1 gasto/).filter({ visible: true }),
  ).toBeVisible();
  await expect(
    page.getByText("S/ 12.00", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByLabel("Archivos adjuntos")).toHaveCount(0);
  await press(page, /^Cambiar método/);
  await choose(page, "Manual");
  await page.getByLabel("Subir plantilla Excel").setInputFiles({
    name: "banco.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Fecha,Cargo\n2026-10-30,12"),
  });
  await page.getByRole("button", { name: "Pasarlo al asistente IA" }).click();
  await expect(page.getByLabel("Archivos adjuntos")).toContainText("banco.csv");
  expect(turns).toHaveLength(0);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect.poll(() => turns.length).toBe(1);
  expect(turns[0].drafts).toHaveLength(1);
});

test("escribir de quién es un ítem lo cambia en la lista y conserva lo elegido a mano", async ({
  page,
}) => {
  const { turns } = await open(page, [
    { reply: "Leí la boleta.", expenses: [lunch] },
    {
      reply: "Listo: el lomo es de Bruno.",
      expenses: [
        {
          ...lunch,
          byItem: true,
          parts: [],
          items: [
            { ...lunch.items[0], who: "ONLY", people: [ana] },
            { ...lunch.items[1], who: "ONLY", people: [bruno] },
          ],
          told: { payer: false, split: true },
        },
      ],
    },
  ]);
  await accept(page);
  await say(page, "Registra la boleta");
  await press(page, "Sí, está bien");
  await press(page, "Continuar");
  await press(page, /^Por ítem/);
  await page.getByRole("checkbox", { name: "Bruno", exact: true }).uncheck();
  await say(page, "El lomo es de Bruno");
  await expect(
    page.getByRole("heading", { name: "¿Cada ítem está bien asignado?" }),
  ).toBeVisible();
  expect(turns[1].drafts[0].items[0].people).toEqual(
    turns[1].drafts[0].items[0].who === "ONLY" ? [ana] : [bruno],
  );
  const changed = page.getByRole("button", { name: /^Lomo/ });
  await expect(changed).toContainText("Bruno");
  await expect(changed).toContainText("Actualizado");
  await expect(
    page.getByRole("button", { name: /^Ceviche/ }),
  ).not.toContainText("Actualizado");
  await press(page, "Sí, está bien");
  await expect(
    page.getByRole("heading", { name: "Todo listo. Revisa y agrega" }),
  ).toBeVisible();
});

const table = {
  ...session,
  participants: "Ana Bruno Carla Diego Elsa Fidel Gala Hugo"
    .split(" ")
    .map((displayName, index) => ({
      id: `10000000-0000-4000-8000-00000000000${"abcdef12"[index]}`,
      displayName,
      ...(index ? { managed: true } : {}),
    })),
};
type Saved = { splits: { participantId: string; amountMinor: string }[] }[];
test("quienes consumieron lo mismo pagan igual, sin céntimos de diferencia", async ({
  page,
}) => {
  const six = table.participants.slice(0, 6).map((person) => person.id);
  const { commands } = await open(
    page,
    [
      {
        reply: "Listo",
        expenses: [
          {
            ...lunch,
            amount: "1309.00",
            byItem: true,
            parts: [],
            items: [
              dish("Para todos", "991.00"),
              { ...dish("Para seis", "318.00"), who: "ONLY", people: six },
            ],
            told: { payer: true, split: true },
          },
        ],
      },
    ],
    true,
    table,
  );
  await accept(page);
  await say(page, "Almuerzo de 8");
  await press(page, "Empezar");
  for (let step = 0; step < 3; step++) await press(page, "Sí, está bien");
  await expect(page.getByText("S/ 176.90 cada uno")).toBeVisible();
  await expect(page.getByText("S/ 123.80 cada uno")).toBeVisible();
  await expect(page.getByText(/^Ajustado unos céntimos/)).toBeVisible();
  await press(page, "Agregar gasto");
  await expect.poll(() => commands.length).toBe(2);
  const [{ splits }] = commands[0].rows as unknown as Saved;
  expect(
    table.participants.map(
      ({ id }) => splits.find((part) => part.participantId === id)?.amountMinor,
    ),
  ).toEqual([...six.map(() => "17690"), "12380", "12380"]);
});
test("la diferencia de céntimos sigue a quien pagó", async ({ page }) => {
  const { commands } = await open(page, [], true, {
    ...table,
    participants: table.participants.slice(0, 3),
  });
  await choose(page, "Manual");
  await page.getByLabel("Descripción gasto 1", { exact: true }).fill("Cena");
  await page.getByLabel("Importe gasto 1", { exact: true }).fill("100");
  await page.getByLabel("Pagado por gasto 1").selectOption({ label: "Carla" });
  await press(page, "Revisar y agregar");
  await press(page, "Confirmar");
  await expect.poll(() => commands.length).toBe(2);
  const [{ splits }] = commands[0].rows as unknown as Saved;
  expect(splits.map((part) => part.amountMinor)).toEqual([
    "3333",
    "3333",
    "3334",
  ]);
});
