import { expect, test, type Page } from "@playwright/test";
import type {
  ChatExpense,
  ChatReply,
  ChatRequest,
} from "../src/domain/expense-chat";

const [ana, bruno, carla] = ["a", "b", "c"].map(
  (end) => `10000000-0000-4000-8000-00000000000${end}`,
);
const session = {
  role: "participant",
  participantId: ana,
  participants: [
    { id: ana, displayName: "Ana" },
    { id: bruno, displayName: "Bruno", managed: true },
    { id: carla, displayName: "Carla", managed: true },
  ],
  csrfToken: "A".repeat(43),
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const photos = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    name: `boleta${index + 1}.png`,
    mimeType: "image/png",
    buffer: png,
  }));
/** One receipt per photo, with an item each. */
const receipt = (n: number, over: Partial<ChatExpense> = {}): ChatExpense => ({
  description: `Compra ${n}`,
  spentOn: "2026-12-26",
  amount: `${n}.50`,
  currency: "PEN",
  payerId: ana,
  items: [
    {
      name: "Pan",
      amount: `${n}.50`,
      marked: false,
      extra: false,
      who: "EVERYONE",
      people: [],
    },
  ],
  byItem: false,
  parts: [{ what: "todo", amount: null, who: "EVERYONE", people: [] }],
  told: { payer: false, split: false },
  warnings: [],
  files: [n],
  ...over,
});
type Row = {
  id: string;
  description: string;
  payerId: string;
  reviewed: boolean;
  keepBoth: boolean;
  warnings: string[];
  splits: { participantId: string }[];
};
async function open(
  page: Page,
  reply: (turn: ChatRequest) => ChatReply | null | Promise<ChatReply | null>,
) {
  const turns: ChatRequest[] = [];
  const commands: { operation: string; rows: Row[] }[] = [];
  await page.addInitScript(() =>
    localStorage.setItem("gastos-chat-aviso-1", "si"),
  );
  await page.route("**/api/session", (r) => r.fulfill({ json: session }));
  await page.route("**/api/chat", async (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { enabled: true } });
    const turn = r.request().postDataJSON() as ChatRequest;
    turns.push(turn);
    const value = await reply(turn);
    await (
      value
        ? r.fulfill({ json: value })
        : r.fulfill({
            status: 504,
            json: { error: "El asistente tardó demasiado." },
          })
    ).catch(() => {});
  });
  let rows: Row[] = [];
  await page.route("**/api/imports**", (r) => {
    const command = r.request().postDataJSON();
    commands.push(command);
    const confirmed = command.operation === "confirm";
    // Same rule as the database for expenses that look alike.
    if (!confirmed)
      rows = command.rows.map((row: Row & Record<string, string>) => {
        const twin = command.rows.some(
          (other: Row & Record<string, string>) =>
            other.id !== row.id &&
            other.amountMinor === row.amountMinor &&
            other.spentOn === row.spentOn,
        );
        const known = row.warnings.includes("DUPLICATE_IN_BATCH");
        return twin && !known
          ? { ...row, warnings: ["DUPLICATE_IN_BATCH"], reviewed: false }
          : row;
      });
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
  await page.getByRole("button", { name: /^Asistente IA/ }).click();
  return { turns, commands };
}
const attach = (page: Page, files: ReturnType<typeof photos>) =>
  page.getByLabel("Adjuntar fotos o archivos").setInputFiles(files);
const press = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true }).click();
const title = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
const each = (turn: ChatRequest): ChatReply => ({
  reply: "Listo.",
  expenses: turn.files.map((file) => receipt(file.n!)),
});
const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test("veinte fotos se leen por grupos y quién pagó y el reparto se preguntan una vez", async ({
  page,
}) => {
  const { turns, commands } = await open(page, each);
  await attach(page, photos(20));
  await expect(title(page, "20 archivos listos")).toBeVisible();
  await expect(page.getByText("Puedes sumar 10 más")).toBeVisible();
  expect(await fits(page)).toBe(true);
  await press(page, "Leer los 20 archivos");
  await expect(
    title(page, "Encontré 20 gastos. ¿Quién los pagó?"),
  ).toBeVisible();
  expect(turns).toHaveLength(5);
  expect(turns.every((turn) => turn.files.length <= 4)).toBe(true);
  expect(turns.every((turn) => turn.reading === "part")).toBe(true);
  expect(
    turns
      .flatMap((turn) => turn.files.map((file) => file.n!))
      .sort((a, b) => a - b),
  ).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  await page.getByRole("radio", { name: "Bruno" }).check();
  await press(page, "Continuar");
  await expect(title(page, "¿Entre quiénes se reparten?")).toBeVisible();
  await press(page, "Volver");
  await expect(page.getByRole("radio", { name: "Bruno" })).toBeChecked();
  await page.getByRole("radio", { name: "Yo", exact: true }).check();
  await press(page, "Continuar");
  await page.getByRole("radio", { name: "Elegir a las personas" }).check();
  await page.getByRole("checkbox", { name: "Carla" }).uncheck();
  await press(page, "Ver los 20 gastos");
  await expect(title(page, "20 gastos listos")).toBeVisible();
  await expect(page.getByText("Compra 6", { exact: true })).toHaveCount(0);
  await press(page, "Ver los 15 restantes");
  await expect(page.getByText("Compra 20", { exact: true })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await press(page, "Agregar los 20 gastos");
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0].rows).toHaveLength(20);
  for (const row of commands[0].rows) {
    expect(row.payerId).toBe(ana);
    expect(row.splits.map((part) => part.participantId)).toEqual([ana, bruno]);
  }
});

test("si lo dices antes de leer no lo pregunta, y lo pendiente sale primero", async ({
  page,
}) => {
  const { turns } = await open(page, (turn) =>
    turn.reading
      ? {
          reply: "Listo.",
          expenses: turn.files.map((file) =>
            receipt(file.n!, {
              told: { payer: true, split: true },
              ...(file.n === 9 ? { spentOn: "" } : {}),
            }),
          ),
        }
      : { reply: "Quité uno.", expenses: turn.drafts.slice(1) },
  );
  await attach(page, photos(12));
  await page
    .getByLabel("¿Algo que deba saber? (opcional)")
    .fill("Pagué yo, entre todos");
  await press(page, "Leer los 12 archivos");
  await expect(title(page, "12 gastos. A uno le falta algo")).toBeVisible();
  expect(turns[0].messages.at(-1)!.text).toContain("Pagué yo, entre todos");
  await expect(
    page.getByRole("button", { name: /Compra \d/ }).first(),
  ).toContainText("Falta la fecha");
  await expect(page.getByText("11 completos")).toBeVisible();
  await press(page, "Completar «Compra 9»");
  await page.getByRole("radio", { name: "Hoy" }).check();
  await press(page, "Listo, ver los 12");
  await expect(title(page, "12 gastos listos")).toBeVisible();
  await page.getByLabel("Mensaje", { exact: true }).fill("Quita el primero");
  await press(page, "Enviar");
  await expect(title(page, "11 gastos listos")).toBeVisible();
  const last = turns.at(-1)!;
  expect(last.files).toHaveLength(0);
  expect(last.earlier).toHaveLength(12);
  expect(last.drafts).toHaveLength(12);
});

test("«distintas personas» y «decidir en cada gasto» lo piden en cada uno", async ({
  page,
}) => {
  const { commands } = await open(page, (turn) => ({
    reply: "Listo.",
    expenses: turn.files.map((file) => receipt(file.n!, { items: [] })),
  }));
  await attach(page, photos(2));
  await press(page, "Leer los 2 archivos");
  await page
    .getByRole("radio", { name: "Los pagaron distintas personas" })
    .check();
  await press(page, "Continuar");
  await page.getByRole("radio", { name: "Decidir en cada gasto" }).check();
  await press(page, "Ver los 2 gastos");
  await expect(title(page, "2 gastos. A 2 les falta algo")).toBeVisible();
  await expect(page.getByText("Falta quién pagó")).toHaveCount(2);
  for (const n of [1, 2]) {
    await press(page, `Completar «Compra ${n}»`);
    await page.getByText("Otra persona", { exact: true }).click();
    await page.getByLabel("Persona que pagó").selectOption({ label: "Bruno" });
    await press(page, "Continuar");
    await press(page, /^En partes iguales/);
    await press(page, "Listo, ver los 2");
  }
  await press(page, "Agregar los 2 gastos");
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[0].rows.every((row) => row.payerId === bruno)).toBe(true);
});

test("quita archivos, limita la cantidad y avisa del que pesa mucho", async ({
  page,
}) => {
  await open(page, each);
  await attach(page, [
    ...photos(34),
    {
      name: "Reporte.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.alloc(7 * 1024 * 1024),
    },
  ]);
  await expect(title(page, "30 archivos listos")).toBeVisible();
  await expect(page.getByText("Llegaste al máximo")).toBeVisible();
  await expect(page.getByRole("alert").first()).toContainText(
    "Quedaron fuera 5 archivos. Se leen hasta 30 por vez",
  );
  await press(page, "Ver todos");
  await press(page, "Quitar archivo 30, boleta30.png");
  await expect(title(page, "29 archivos")).toBeVisible();
  await press(page, "Listo");
  await attach(page, [
    {
      name: "Reporte.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.alloc(7 * 1024 * 1024),
    },
  ]);
  await expect(page.getByRole("alert").first()).toContainText(
    "«Reporte.pdf» pesa 7 MB. El máximo por archivo es 3 MB.",
  );
  await expect(title(page, "29 archivos listos")).toBeVisible();
  expect(await fits(page)).toBe(true);
});

test("si un grupo falla, lo demás se conserva y se reintenta solo ese", async ({
  page,
}) => {
  let broken = true;
  const { turns } = await open(page, (turn) =>
    broken && turn.files.some((file) => file.n === 6) ? null : each(turn),
  );
  await attach(page, photos(12));
  await press(page, "Leer los 12 archivos");
  await expect(title(page, "Leí 8 de 12 archivos")).toBeVisible();
  await expect(
    page.getByText("Cuatro archivos no se pudieron leer."),
  ).toBeVisible();
  await expect(page.getByText("8 gastos encontrados")).toBeVisible();
  const before = turns.length;
  broken = false;
  await press(page, "Intentar con esos 4");
  await expect(
    title(page, "Encontré 12 gastos. ¿Quién los pagó?"),
  ).toBeVisible();
  expect(
    turns.slice(before).flatMap((turn) => turn.files.map((file) => file.n)),
  ).toEqual([5, 6, 7, 8]);
});

test("si todo falla, se vuelve a los archivos sin perder nada", async ({
  page,
}) => {
  await open(page, () => null);
  await attach(page, photos(6));
  await page.getByLabel("¿Algo que deba saber? (opcional)").fill("Pagué yo");
  await press(page, "Leer los 6 archivos");
  await expect(title(page, "Leí 0 de 6 archivos")).toBeVisible();
  await press(page, "Volver");
  await expect(title(page, "6 archivos listos")).toBeVisible();
  await expect(page.getByLabel("¿Algo que deba saber? (opcional)")).toHaveValue(
    "Pagué yo",
  );
});

test("detener o cerrar mientras lee pregunta qué hacer con lo encontrado", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await open(page, async (turn) => {
    if (turn.files.some((file) => file.n! > 4)) await held;
    return each(turn);
  });
  await attach(page, photos(8));
  await press(page, "Leer los 8 archivos");
  await expect(title(page, "Leyendo 4 de 8 archivos")).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "4",
  );
  await page.getByRole("button", { name: "Cerrar registro de gastos" }).click();
  await expect(title(page, "¿Dejar de leer?")).toBeVisible();
  await expect(
    page.getByText("Ya se leyeron 4 de 8 archivos y hay 4 gastos encontrados."),
  ).toBeVisible();
  await press(page, "Seguir leyendo");
  await press(page, "Detener");
  await press(page, "Quedarme con esos 4 gastos");
  await expect(
    title(page, "Encontré 4 gastos. ¿Quién los pagó?"),
  ).toBeVisible();
  release();
});

test("descartar al detener devuelve los archivos sin agregar gastos", async ({
  page,
}) => {
  await open(page, () => new Promise(() => {}));
  await attach(page, photos(8));
  await press(page, "Leer los 8 archivos");
  await press(page, "Detener");
  await press(page, "Descartar todo");
  await expect(title(page, "8 archivos listos")).toBeVisible();
});

test("la misma boleta dos veces: deja una o conserva las dos sin volver a preguntar", async ({
  page,
}) => {
  const { commands } = await open(page, (turn) => ({
    reply: "Listo.",
    expenses: turn.files.map((file) =>
      receipt(file.n!, {
        told: { payer: true, split: true },
        ...([2, 5].includes(file.n!)
          ? { description: "Mercado", amount: "80.00", items: [] }
          : [3, 6].includes(file.n!)
            ? { description: "Peaje", amount: "7.00", items: [] }
            : {}),
      }),
    ),
  }));
  await attach(page, photos(6));
  await press(page, "Leer los 6 archivos");
  await expect(title(page, "¿Son el mismo gasto?")).toBeVisible();
  await expect(page.getByText("foto 5", { exact: true })).toBeVisible();
  await expect(page.getByAltText("boleta2.png")).toBeVisible();
  await press(page, "Sí, dejar uno solo");
  await expect(page.getByText("foto 6", { exact: true })).toBeVisible();
  await press(page, "No, son dos compras");
  await expect(title(page, "5 gastos listos")).toBeVisible();
  await press(page, "Agregar los 5 gastos");
  await expect.poll(() => commands.length).toBe(3);
  expect(commands.map((command) => command.operation)).toEqual([
    "create",
    "save",
    "confirm",
  ]);
  const twins = commands[1].rows.filter((row) => row.description === "Peaje");
  expect(twins).toHaveLength(2);
  expect(twins.every((row) => row.keepBoth && row.reviewed)).toBe(true);
});

test("una boleta en dos fotos de grupos distintos se vuelve a leer junta", async ({
  page,
}) => {
  const { turns } = await open(page, (turn) =>
    turn.reading === "join"
      ? { reply: "Listo.", expenses: [receipt(4, { files: [4, 5] })] }
      : {
          reply: "Listo.",
          expenses: turn.files.map((file) =>
            receipt(
              file.n!,
              file.n === 4
                ? { amount: "" }
                : file.n === 5
                  ? { warnings: ["INCONSISTENT_TOTALS"] }
                  : {},
            ),
          ),
        },
  );
  await attach(page, photos(6));
  await press(page, "Leer los 6 archivos");
  await expect(
    title(page, "Encontré 5 gastos. ¿Quién los pagó?"),
  ).toBeVisible();
  expect(turns.at(-1)!.files.map((file) => file.n)).toEqual([4, 5]);
});

test("se elige con el teclado y el título recibe el foco", async ({ page }) => {
  await open(page, each);
  await attach(page, photos(6));
  await page.getByRole("button", { name: "Leer los 6 archivos" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    title(page, "Encontré 6 gastos. ¿Quién los pagó?"),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "Bruno" })).toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(title(page, "¿Entre quiénes se reparten?")).toBeFocused();
});
