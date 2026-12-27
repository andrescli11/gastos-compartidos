import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { ChatReply, ChatRequest } from "../src/domain/expense-chat";
const session = {
  role: "participant",
  participantId: "a",
  participants: [
    { id: "a", displayName: "Ana" },
    { id: "b", displayName: "Bruno" },
  ],
  csrfToken: "A".repeat(43),
};
const taxi: ChatReply["expenses"][number] = {
  description: "Taxi",
  spentOn: "2026-12-26",
  amount: "80.01",
  currency: "PEN",
  payerId: "a",
  beneficiaries: ["a", "b"],
  customAmounts: null,
  warnings: [],
};
const choose = (page: Page, name: "Manual" | "Asistente IA") =>
  page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
async function open(
  page: Page,
  replies: (ChatReply | { status: number; error: string })[],
  enabled = true,
) {
  const turns: ChatRequest[] = [];
  const commands: Record<string, never>[] = [];
  await page.route("**/api/session", (r) => r.fulfill({ json: session }));
  await page.route("**/api/chat", (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { enabled } });
    turns.push(r.request().postDataJSON());
    const reply = replies.shift()!;
    return "status" in reply
      ? r.fulfill({ status: reply.status, json: { error: reply.error } })
      : r.fulfill({ json: reply });
  });
  await page.route("**/api/imports**", (r) => {
    const command = r.request().postDataJSON();
    commands.push(command);
    return r.fulfill({
      json: {
        job: {
          id: "10000000-0000-4000-8000-000000000001",
          version: commands.length,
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

test("el chat avisa, prepara el borrador y nada se guarda sin revisar", async ({
  page,
}) => {
  const { turns, commands } = await open(page, [
    {
      reply: "¿En qué moneda?",
      expenses: [{ ...taxi, currency: "" }],
    },
    { reply: "Listo, revisa el taxi.", expenses: [taxi] },
  ]);
  await expect(page.getByText(/guarda datos en China/)).toBeVisible();
  await expect(page.getByLabel("Mensaje", { exact: true })).toHaveCount(0);
  await accept(page);
  await say(page, "Ayer pagué 80.01 de taxi");
  await expect(page.getByText("¿En qué moneda?")).toBeVisible();
  const review = page.getByRole("button", { name: "Revisar y agregar" });
  await expect(review).toBeDisabled();
  // Changes made in the form reach the assistant with the next message.
  await page.getByRole("button", { name: "Editar", exact: true }).click();
  await expect(
    page.getByLabel("Descripción gasto 1", { exact: true }),
  ).toBeFocused();
  await page
    .getByLabel("Descripción gasto 1", { exact: true })
    .fill("Taxi al hotel");
  await choose(page, "Asistente IA");
  await expect(page.getByText("¿En qué moneda?")).toBeVisible();
  await say(page, "Soles");
  await expect(page.getByText("Listo, revisa el taxi.")).toBeVisible();
  expect(turns[1].messages.map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "user",
  ]);
  expect(turns[1].drafts[0]).toMatchObject({
    description: "Taxi al hotel",
    currency: "",
  });
  await expect(page.getByText("S/ 80.01")).toBeVisible();
  expect(commands).toHaveLength(0);
  await review.click();
  const modal = page.getByRole("dialog", { name: "Confirmar gasto" });
  await expect(modal).toContainText("Todos, en partes iguales");
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    operation: "create",
    rows: [
      {
        amountMinor: "8001",
        splits: [{ amountMinor: "4001" }, { amountMinor: "4000" }],
      },
    ],
  });
});

test("adjunta una foto reducida y un archivo, y los conserva en la conversación", async ({
  page,
}) => {
  const { turns } = await open(page, [
    { reply: "Uno", expenses: [taxi] },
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
  await expect(page.getByLabel("Archivos adjuntos")).toContainText(
    "gastos.csv",
  );
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(page.getByText("Uno", { exact: false }).last()).toBeVisible();
  expect(turns[0].messages[0].text).toContain("yacolino.png, gastos.csv");
  const [photo, csv] = turns[0].files;
  expect(Buffer.from(photo.data, "base64").subarray(0, 3).toString("hex")).toBe(
    "ffd8ff",
  );
  expect(csv).toMatchObject({ kind: "text" });
  expect(Buffer.from(csv.data, "base64").toString()).toBe("Taxi;80");
  await say(page, "Quita el segundo");
  await expect.poll(() => turns.length).toBe(2);
  expect(turns[1].files).toHaveLength(2);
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
  await say(page, "Fueron 20 soles");
  await expect(page.getByText("El asistente no tiene saldo.")).toBeVisible();
  await expect(page.getByLabel("Mensaje", { exact: true })).toHaveValue(
    "Fueron 20 soles",
  );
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
      reply: "<img src=x onerror=alert(1)> " + "a".repeat(300),
      expenses: [{ ...taxi, description: "<b>Taxi</b>", payerId: "" }],
    },
  ]);
  await accept(page);
  await say(page, "Hola");
  await expect(page.getByText("<img src=x")).toBeVisible();
  await expect(page.locator("[role=log] img")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Revisar y agregar" }),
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
  await expect(page.getByText(/Arrastra tus archivos/)).toBeVisible({
    visible: !isMobile,
  });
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
  await expect(page.getByText(/Leí la plantilla: 1 gasto/)).toBeVisible();
  await expect(page.getByText("S/ 12.00")).toBeVisible();
  await expect(page.getByLabel("Archivos adjuntos")).toHaveCount(0);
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
