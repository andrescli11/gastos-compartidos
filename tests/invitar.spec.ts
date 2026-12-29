import { expect, test, type Page } from "@playwright/test";

const id = (n: number) =>
  `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bruno, carla] = [1, 2, 3].map(id);
const expenseId = id(21);
const token = "A".repeat(43);
const csrf = "C".repeat(43);
const expense = {
  description: "Cena en el muelle",
  place: null,
  spentOn: "2026-01-02",
  amountMinor: "24000",
  currency: "PEN",
  items: [
    { name: "Ceviche", amountMinor: "9900", extra: false },
    { name: "Lomo", amountMinor: "5400", extra: false },
    { name: "Jarra", amountMinor: "6300", extra: false },
    { name: "Propina", amountMinor: "2400", extra: true },
  ],
};
type Person = Record<string, unknown> & { id: string };
const person = (key: string, name: string, more = {}): Person => ({
  id: key,
  name,
  owner: key === ana,
  me: false,
  joined: true,
  ready: false,
  choice: null,
  putMinor: null,
  putState: null,
  shareMinor: null,
  debts: null,
  ...more,
});
const base = (list: Person[], more = {}) => ({
  mode: "items",
  people: null,
  revision: 4,
  state: "open",
  expired: false,
  expiresAt: "2099-01-08T00:00:00Z",
  owner: "Ana",
  list,
  expense,
  takenMinor: null,
  ...more,
});
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).filter({ visible: true });

async function owner(page: Page, first: object | null) {
  const commands: Record<string, unknown>[] = [];
  let invite = first as Record<string, unknown> | null;
  await page.route("**/api/spaces?**", (r) =>
    r.fulfill({
      json: {
        dashboard: { displayName: "Ana", admin: false, spaces: [] },
        csrfToken: csrf,
      },
    }),
  );
  await page.route("**/api/repartos**", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { invite, csrfToken: csrf } });
    const body = r.request().postDataJSON();
    expect(r.request().headers()["x-csrf-token"]).toBe(csrf);
    commands.push(body);
    if (body.operation === "open")
      invite = own([person(ana, "Ana", { me: true })], {
        mode: body.mode,
        people: body.people,
      });
    if (body.operation === "confirmPut")
      invite = {
        ...invite,
        revision: 5,
        list: (invite!.list as Person[]).map((one) =>
          one.id === body.person ? { ...one, putState: "confirmed" } : one,
        ),
      };
    if (body.operation === "finish") {
      invite = { ...invite, state: "saved" };
      return r.fulfill({ json: { expenseId, spaceId: id(40) } });
    }
    return r.fulfill({ json: { invite } });
  });
  return commands;
}
const own = (list: Person[], more = {}) =>
  base(list, {
    id: id(30),
    expenseId,
    changed: false,
    token,
    url: "https://example.test/unirse#" + token,
    space: {
      id: id(9),
      name: "Casa",
      personal: false,
      canAdd: true,
      expenses: 14,
    },
    ...more,
  });

test("quien registró el gasto invita con un enlace y un QR", async ({
  page,
}) => {
  const commands = await owner(page, { state: "none", expense });
  await page.goto("/reparto?gasto=" + expenseId);
  await expect(page.getByLabel(/^Por ítem/)).toBeChecked();
  await expect(page.getByLabel(/^Aún no lo sé/)).toBeChecked();
  await page.getByRole("button", { name: "Una persona menos" }).click();
  await expect(page.getByLabel("Somos")).toBeChecked();
  await button(page, "Crear invitación").click();
  await expect(
    page.getByRole("img", { name: "Código QR del gasto" }),
  ).toBeVisible();
  await expect(page.getByLabel("Enlace del gasto")).toHaveValue(
    "https://example.test/unirse#" + token,
  );
  expect(commands).toEqual([
    { operation: "open", expense: expenseId, mode: "items", people: 3 },
  ]);
  expect(await fits(page)).toBe(true);
});

test("revisa lo que falta, confirma lo que pusieron y elige dónde guardarlo", async ({
  page,
}) => {
  const commands = await owner(
    page,
    own([
      person(ana, "Ana", { me: true, ready: true, choice: { items: [2] } }),
      person(bruno, "Bruno", {
        user: true,
        member: true,
        ready: true,
        choice: { items: [0, 2] },
        putMinor: "10000",
        putState: "said",
      }),
      person(carla, "Carla", {
        user: false,
        member: false,
        known: [{ id: id(50), name: "Carla", user: false, member: false }],
      }),
    ]),
  );
  await page.goto("/reparto?gasto=" + expenseId);
  await expect(
    page.getByRole("heading", { name: "Reparto abierto" }),
  ).toBeVisible();
  await expect(page.getByText("Faltan S/ 60.00:")).toBeVisible();
  await expect(page.getByText("lomo y propina")).toBeVisible();
  await expect(page.getByText("Está eligiendo")).toBeVisible();
  // Lo que alguien dice que puso no cuenta hasta confirmarlo.
  await expect(button(page, "Terminar el reparto")).toBeDisabled();
  await expect(page.getByText("tú pusiste S/ 140.00")).toBeVisible();
  await button(page, "Sí, es correcto").click();
  await button(page, "Terminar el reparto").click();
  await expect(button(page, "Continuar")).toBeDisabled();
  await page.getByLabel(/^Es de Carla/).check();
  await expect(page.getByText("Le tocarían S/ 60.00.")).toBeVisible();
  await button(page, "Continuar").click();
  await page.getByLabel(/^No, es otra persona/).check();
  await page.getByLabel("Nombre para distinguirla").fill("Carla");
  await expect(button(page, "Continuar")).toBeDisabled();
  await page.getByLabel("Nombre para distinguirla").fill("Carla P.");
  await button(page, "Continuar").click();
  await expect(
    page.getByRole("heading", { name: "Revisar reparto" }),
  ).toBeVisible();
  await expect(page.getByText("Quién le debe a quién")).toBeVisible();
  await button(page, "Continuar").click();
  await expect(
    page.getByText(
      "Carla P. se unió al gasto, pero no está en Casa. Bruno sí.",
    ),
  ).toBeVisible();
  expect(await fits(page)).toBe(true);
  await page.getByRole("button", { name: /^Agregar a Carla P\./ }).click();
  await expect(page.getByText(/Los 14 gastos de Casa/)).toBeVisible();
  await button(page, "Elegir otra opción").click();
  await page.getByRole("button", { name: /^Crear un espacio nuevo/ }).click();
  await expect(page.getByLabel("Nombre del espacio")).toHaveValue(
    "Cena en el muelle",
  );
  await expect(page.getByText(/Sin cuenta: podrá entrar/)).toBeVisible();
  await button(page, "Crear espacio y guardar").click();
  await expect(
    page.getByRole("heading", { name: "Reparto guardado" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Ver el gasto" }),
  ).toHaveAttribute("href", "/espacios/" + id(40));
  expect(commands.at(-1)).toMatchObject({
    operation: "finish",
    invite: id(30),
    revision: 5,
    place: "new",
    name: "Cena en el muelle",
    parts: [
      { person: ana, shareMinor: "3500" },
      { person: bruno, shareMinor: "14500" },
      { person: carla, shareMinor: "6000", name: "Carla P." },
    ],
  });
});

test("una persona sin cuenta se une y marca lo que consumió", async ({
  page,
}) => {
  const bodies: Record<string, unknown>[] = [];
  let invite: Record<string, unknown> = {
    ...base([person(ana, "Ana", { ready: true, choice: { items: [2] } })]),
    known: false,
    mine: false,
    session: null,
  };
  await page.route("**/api/unirse", (r) => {
    const body = r.request().postDataJSON();
    expect(r.request().headers()["x-csrf-token"]).toBeUndefined();
    if (body.operation !== "view") bodies.push(body);
    if (body.operation === "join")
      invite = {
        ...invite,
        known: true,
        list: [
          ...(invite.list as Person[]),
          person(bruno, body.name, { me: true }),
        ],
      };
    if (body.operation === "choose")
      invite = {
        ...invite,
        list: (invite.list as Person[]).map((one) =>
          one.me
            ? {
                ...one,
                ...(body.choice ? { choice: body.choice } : {}),
                ...(body.ready ? { ready: true } : {}),
                ...(body.putMinor
                  ? { putMinor: body.putMinor, putState: "said" }
                  : {}),
              }
            : one,
        ),
      };
    return r.fulfill({ json: { invite } });
  });
  await page.goto("/unirse#" + token);
  await expect(page.getByText("Ana pagó S/ 240.00 · 2 ene.")).toBeVisible();
  await page.getByLabel("¿Cómo te llamas?").fill("Bruno");
  await button(page, "Unirme").click();
  await page.getByLabel("Sí, puse una parte").check();
  await page.getByLabel(/^¿Cuánto pusiste/).fill("240");
  await expect(button(page, "Continuar")).toBeDisabled();
  await page.getByLabel(/^¿Cuánto pusiste/).fill("100");
  await button(page, "Continuar").click();
  await expect(button(page, "Listo")).toBeDisabled();
  await page.getByLabel(/^Ceviche/).check();
  await page.getByLabel(/^Jarra/).check();
  await expect(page.getByText("Ana y tú")).toBeVisible();
  await expect(page.getByText("S/ 145.00")).toBeVisible();
  expect(await fits(page)).toBe(true);
  await button(page, "Listo").click();
  await expect(
    page.getByRole("heading", { name: "Listo, Bruno" }),
  ).toBeVisible();
  await expect(page.getByText(/Falta que Ana lo confirme/)).toBeVisible();
  const [join, put, choose] = bodies;
  expect(join).toMatchObject({ operation: "join", token, name: "Bruno" });
  expect(join.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(put).toMatchObject({ key: join.key, putMinor: "10000" });
  expect(choose).toMatchObject({
    key: join.key,
    choice: { items: [0, 2] },
    ready: true,
  });
  // El mismo teléfono se reconoce al volver a abrir el enlace.
  invite = {
    ...invite,
    state: "saved",
    list: (invite.list as Person[]).map((one) =>
      one.me
        ? {
            ...one,
            shareMinor: "14500",
            debts: [{ other: "Ana", fromMe: true, amountMinor: "4500" }],
          }
        : one,
    ),
  };
  await page.reload();
  await expect(page.getByText("Le debes a Ana")).toBeVisible();
  await expect(page.getByText("S/ 45.00")).toBeVisible();
});

test("con la sesión abierta se une con su usuario", async ({ page }) => {
  let sent: string | undefined;
  await page.route("**/api/unirse", (r) => {
    const joined = r.request().postDataJSON().operation === "join";
    if (joined) sent = r.request().headers()["x-csrf-token"];
    return r.fulfill({
      json: {
        invite: {
          ...base(
            [
              person(ana, "Ana", { ready: true }),
              ...(joined
                ? [person(bruno, "Bruno", { me: true, ready: true })]
                : []),
            ],
            { mode: "equal" },
          ),
          known: joined,
          mine: false,
          session: "Bruno",
        },
        csrfToken: csrf,
      },
    });
  });
  await page.goto("/unirse#" + token);
  await button(page, "No soy Bruno").click();
  await expect(page.getByLabel("¿Cómo te llamas?")).toBeVisible();
  await page.reload();
  await button(page, "Unirme como Bruno").click();
  await expect(page.getByText("¿Pusiste dinero en esta cuenta?")).toBeVisible();
  expect(sent).toBe(csrf);
});

test("un enlace terminado, lleno o incompleto lo dice sin mostrar el gasto", async ({
  page,
}) => {
  let answer: object = { invite: { closed: "saved", owner: "Ana" } };
  await page.route("**/api/unirse", (r) => r.fulfill({ json: answer }));
  await page.goto("/unirse#" + token);
  await expect(
    page.getByRole("heading", { name: "Este reparto ya terminó" }),
  ).toBeVisible();
  answer = {
    invite: {
      ...base([person(ana, "Ana"), person(carla, "Carla")], { people: 2 }),
      known: false,
      mine: false,
      session: null,
    },
  };
  await page.reload();
  await expect(page.getByText("Ya se unieron las 2 personas.")).toBeVisible();
  answer = { invite: null };
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Este enlace no funciona" }),
  ).toBeVisible();
});

test("al ingresar un gasto se guarda como propio y se invita", async ({
  page,
}) => {
  const sent: Record<string, unknown>[] = [];
  await owner(page, null);
  await page.unroute("**/api/repartos**");
  await page.route("**/api/session", (r) =>
    r.fulfill({
      json: {
        role: "participant",
        participantId: ana,
        participants: ["Ana", "Bruno", "Carla"].map((displayName, n) => ({
          id: id(n + 1),
          displayName,
        })),
        csrfToken: csrf,
      },
    }),
  );
  await page.route("**/api/spaces?hints=1", (r) =>
    r.fulfill({ json: { hints: [] } }),
  );
  await page.route("**/api/chat", (r) =>
    r.fulfill({ json: { enabled: true } }),
  );
  await page.route("**/api/expenses", (r) => {
    sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { expense: { id: expenseId } } });
  });
  await page.route("**/api/repartos**", (r) => {
    if (r.request().method() === "POST") sent.push(r.request().postDataJSON());
    return r.fulfill({
      json: {
        invite: own([person(ana, "Ana", { me: true })]),
        csrfToken: csrf,
      },
    });
  });
  await page.goto("/gastos/nuevo");
  await page.getByRole("button", { name: /^Manual/ }).click();
  await expect(page.getByText("Invitar a unirse al gasto")).toHaveCount(0);
  await page.getByLabel("Importe gasto 1").fill("240");
  await page
    .getByRole("button", { name: "Pagaron varias personas gasto 1" })
    .click();
  await page.getByLabel("Cuánto puso Ana gasto 1").fill("140");
  await page.getByLabel("Bruno pagó gasto 1").check();
  await page.getByRole("button", { name: "Listo", exact: true }).click();
  await button(page, "Invitar a unirse al gasto").click();
  await expect(page.getByLabel(/^Por ítem/)).toBeDisabled();
  await button(page, "Volver").click();
  await expect(page.getByLabel("Importe gasto 1")).toHaveValue("240");
  await button(page, "Invitar a unirse al gasto").click();
  await page.getByLabel(/^Por monto/).check();
  await button(page, "Crear invitación").click();
  await page.waitForURL("**/reparto?gasto=" + expenseId);
  expect(sent[0]).toMatchObject({
    operation: "create",
    payerId: ana,
    amountMinor: "24000",
    splits: [{ participantId: ana, amountMinor: "24000" }],
  });
  expect(sent[0]).not.toHaveProperty("payers");
  expect(sent[1]).toEqual({
    operation: "open",
    expense: expenseId,
    mode: "amount",
    people: null,
    payers: [{ participantId: bruno, amountMinor: "10000" }],
  });
});
