// Browser → Next → PostgreSQL. Never run against a remote or real database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
let browser;
let database;
let stage = "environment";
// Only static stage labels are emitted; fixture identities and responses stay private.
const progress = setInterval(() => {
  console.log(`Real browser flow stage: ${stage}.`);
}, 30000).unref();
const deadline = setTimeout(() => {
  console.error(`Real browser flow timed out at ${stage} (details withheld).`);
  process.exit(1);
}, 300000).unref();
try {
  const env = process.env;
  assert(
    env.CI === "true" &&
      env.GITHUB_ACTIONS === "true" &&
      env.CUSCO_DB_TEST_DISPOSABLE === "yes",
  );
  assert(["127.0.0.1", "localhost", "::1", "[::1]"].includes(env.PGHOST));
  assert.equal(env.PGDATABASE, "cusco_test");
  assert.equal(env.APP_URL, "http://127.0.0.1:3000");
  const destination = new URL(env.DATABASE_URL);
  assert(
    ["127.0.0.1", "localhost", "::1", "[::1]"].includes(destination.hostname),
  );
  assert.equal(destination.pathname, "/cusco_test");
  assert.equal(destination.port, env.PGPORT || "5432");
  assert(typeof env.PIN_SECRET === "string" && env.PIN_SECRET.length >= 32);
  const { Client } = await import("pg");
  const { chromium } = await import("@playwright/test");
  const { hashPin } = await import("../src/server/pin-crypto.ts");
  database = new Client({
    host: env.PGHOST,
    port: Number(env.PGPORT || "5432"),
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
    ssl: false,
    connectionTimeoutMillis: 10000,
    statement_timeout: 30000,
    query_timeout: 35000,
  });
  await database.connect();
  browser = await chromium.launch({ headless: true });
  const base = env.APP_URL;

  async function command(page, path, click) {
    const label = stage;
    let timeout;
    try {
      return await Promise.race([
        (async () => {
          const pending = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === path &&
              response.request().method() === "POST",
            { timeout: 20000 },
          );
          const [response] = await Promise.all([pending, click()]);
          console.log(
            `Real browser command completed action: ${label}; HTTP ${response.status()}.`,
          );
          assert.equal(response.status(), 200);
          const body = await response.json();
          console.log(`Real browser command read response: ${label}.`);
          return body;
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Browser command timed out.")),
            30000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }
  async function enter(actor, viewport) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(`${base}/entrar`);
    await pinLogin(page, actor, actor.pin);
    await page.goto(`${base}/pagos`);
    await page.getByRole("heading", { name: "Adiós Yacolino" }).waitFor();
    assert.equal(new URL(page.url()).hash, "");
    const cookie = (await context.cookies()).find(
      (item) => item.name === "__Host-cusco_session",
    );
    assert(cookie?.secure && cookie.httpOnly && cookie.sameSite === "Lax");
    return { context, page };
  }
  async function browserJson(page, path) {
    let timeout;
    try {
      const result = await Promise.race([
        page.evaluate(async (url) => {
          const response = await fetch(url, {
            cache: "no-store",
            signal: AbortSignal.timeout(15000),
          });
          return {
            status: response.status,
            body: response.ok ? await response.json() : null,
          };
        }, path),
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Browser read timed out.")),
            20000,
          );
        }),
      ]);
      if (result.status !== 200)
        console.error(`Real browser read returned HTTP ${result.status}.`);
      assert.equal(result.status, 200);
      return result.body;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function pinLogin(page, actor, pin, expectedStatus = 200) {
    await page
      .getByLabel("Usuario", { exact: true })
      .selectOption(actor.linkId);
    await page.getByLabel("PIN de acceso", { exact: true }).fill(pin);
    const pending = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/access/pin" &&
        response.request().method() === "POST",
    );
    const [response] = await Promise.all([
      pending,
      page.getByRole("button", { name: "Ingresar", exact: true }).click(),
    ]);
    assert.equal(response.status(), expectedStatus);
    if (expectedStatus === 200) {
      await page
        .getByRole("heading", { name: "Mis gastos", exact: true })
        .waitFor();
      const cookie = (await page.context().cookies()).find(
        (item) => item.name === "__Host-cusco_session",
      );
      assert(cookie?.secure && cookie.httpOnly && cookie.sameSite === "Lax");
    } else {
      await page
        .getByRole("alert")
        .filter({ hasText: "Usuario o PIN incorrectos." })
        .waitFor();
      await page.waitForFunction(
        () => document.getElementById("login-pin")?.value === "",
      );
    }
  }

  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    stage = "fixtures";
    // Independent viewport fixtures share this one guarded disposable database.
    // Reset only their quota counters, rather than accumulating both full flows
    // inside a production-sized minute. Runtime limits remain unchanged.
    await database.query("delete from app_private.rate_limits");
    const suffix = randomUUID();
    const actors = [
      {
        id: randomUUID(),
        name: `Browser A ${suffix}`,
        token: randomBytes(32).toString("base64url"),
      },
      {
        id: randomUUID(),
        name: `Browser B ${suffix}`,
        token: randomBytes(32).toString("base64url"),
      },
      {
        id: randomUUID(),
        name: `Browser C ${suffix}`,
        token: randomBytes(32).toString("base64url"),
      },
      {
        id: null,
        name: "Browser admin",
        token: randomBytes(32).toString("base64url"),
      },
    ];
    const [a, b, c, admin] = actors;
    const trip = "00000000-0000-4000-8000-000000000001";
    await database.query("begin");
    for (const actor of actors) {
      if (actor.id)
        await database.query(
          "insert into app_private.participants(id,trip_id,display_name) values($1,$2,$3)",
          [actor.id, trip, actor.name],
        );
      const insertedLink = await database.query(
        "insert into app_private.access_links(trip_id,participant_id,role,token_hash) values($1,$2,$3,$4) returning id",
        [
          trip,
          actor.id,
          actor.id ? "participant" : "admin",
          createHash("sha256").update(actor.token).digest("hex"),
        ],
      );
      actor.linkId = insertedLink.rows[0].id;
      const account = await database.query(
        "insert into app_private.accounts(display_name,login_link_id) values($1,$2) returning id",
        [actor.name, actor.linkId],
      );
      await database.query(
        "insert into app_private.space_members values($1,$2,$3)",
        [account.rows[0].id, trip, actor.linkId],
      );
    }
    await database.query("commit");

    stage = "PIN fixtures";
    // Only this iteration's synthetic PINs are eligible for the complete export.
    // The guard above restricts this fixture update to ephemeral loopback CI.
    await database.query(
      "update app_private.pin_credentials set enabled=false where enabled",
    );
    for (const [actor, pin] of [
      [a, "007"],
      [b, "008"],
      [c, "009"],
      [admin, "000"],
    ]) {
      actor.pin = pin;
      const verifier = await hashPin(pin, actor.linkId, env.PIN_SECRET);
      await database.query(
        "insert into app_private.pin_credentials(link_id,verifier,enabled) values($1,$2,$3)",
        [actor.linkId, verifier, actor === a || actor === admin],
      );
    }
    stage = "public PIN login";
    const pinParticipantContext = await browser.newContext({ viewport });
    const pinParticipantPage = await pinParticipantContext.newPage();
    pinParticipantPage.setDefaultTimeout(15000);
    await pinParticipantPage.goto(base);
    await pinLogin(pinParticipantPage, a, "008", 401);
    await pinLogin(pinParticipantPage, a, "007");
    const pinParticipant = await browserJson(
      pinParticipantPage,
      "/api/session",
    );
    assert.equal(pinParticipant.role, "participant");
    assert.equal(pinParticipant.participantId, a.id);
    assert.equal(
      await pinParticipantPage.evaluate(
        () => localStorage.length + sessionStorage.length,
      ),
      0,
    );

    stage = "administrator PIN login";
    const pinAdminContext = await browser.newContext({ viewport });
    const pinAdminPage = await pinAdminContext.newPage();
    pinAdminPage.setDefaultTimeout(15000);
    await pinAdminPage.goto(`${base}/entrar`);
    await pinLogin(pinAdminPage, admin, "000");
    assert.equal(
      (await browserJson(pinAdminPage, "/api/session")).role,
      "admin",
    );
    const adminBrowser = { context: pinAdminContext, page: pinAdminPage };

    stage = "administrator resets PIN and invalidates old session";
    const managedPins = await browserJson(
      pinAdminPage,
      "/api/access/pin/manage",
    );
    const pinTarget = managedPins.users.find((user) => user.id === a.linkId);
    assert(pinTarget);
    const resetStatus = await pinAdminPage.evaluate(
      async (data) => {
        const response = await fetch("/api/access/pin/manage", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": data.csrf,
            "Idempotency-Key": data.key,
          },
          body: JSON.stringify(data.command),
        });
        return response.status;
      },
      {
        csrf: managedPins.csrfToken,
        key: randomUUID(),
        command: {
          operation: "set",
          id: a.linkId,
          expectedVersion: pinTarget.version,
          pin: "019",
        },
      },
    );
    assert.equal(resetStatus, 200);
    assert.equal(
      await pinParticipantPage.evaluate(
        async () => (await fetch("/api/session", { cache: "no-store" })).status,
      ),
      401,
    );
    await pinParticipantPage.goto(base);
    await pinLogin(pinParticipantPage, a, "007", 401);
    await pinLogin(pinParticipantPage, a, "019");
    a.pin = "019";
    assert.equal(
      (await browserJson(pinParticipantPage, "/api/session")).participantId,
      a.id,
    );
    stage = "PIN export authorization";
    const financialBefore = await database.query(
      "select (select count(*)::text from app_private.expenses) as expenses, (select count(*)::text from app_private.payments) as payments",
    );
    const updatedPins = await browserJson(
      pinAdminPage,
      "/api/access/pin/manage",
    );
    const enabledPins = updatedPins.users.filter((user) => user.pinEnabled);
    assert.equal(enabledPins.length, 2);
    assert(enabledPins.every((user) => user.hasExportCopy === true));
    for (const [page, csrf, expected] of [
      [
        pinParticipantPage,
        (await browserJson(pinParticipantPage, "/api/session")).csrfToken,
        403,
      ],
      [pinAdminPage, "", 403],
    ]) {
      const status = await page.evaluate(
        async (token) =>
          (
            await fetch("/api/access/pin/export", {
              method: "POST",
              headers: { "X-CSRF-Token": token },
            })
          ).status,
        csrf,
      );
      assert.equal(status, expected);
    }
    assert.equal(
      (
        await pinAdminPage.request.get(`${base}/api/access/pin/export`)
      ).status(),
      405,
    );
    stage = "administrator downloads current PIN workbook";
    await pinAdminPage.goto(`${base}/administrar/pines`);
    const exportResponse = pinAdminPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/access/pin/export" &&
        response.request().method() === "POST",
    );
    const downloaded = pinAdminPage.waitForEvent("download");
    await pinAdminPage
      .getByRole("button", { name: "Descargar PIN vigentes", exact: true })
      .click();
    const exportReply = await exportResponse;
    assert.equal(exportReply.status(), 200);
    assert.equal(
      exportReply.request().headers()["x-csrf-token"],
      updatedPins.csrfToken,
    );
    assert.match(exportReply.headers()["cache-control"], /private/);
    assert.match(exportReply.headers()["cache-control"], /no-store/);
    const download = await downloaded;
    assert.equal(download.suggestedFilename(), "pines-vigentes.xlsx");
    assert.equal(await download.failure(), null);
    const downloadStream = await download.createReadStream();
    assert(downloadStream);
    const chunks = [];
    for await (const chunk of downloadStream) chunks.push(Buffer.from(chunk));
    const workbookCheck = spawnSync(
      "python3",
      [
        "-c",
        `
import io,sys,zipfile,xml.etree.ElementTree as E
ns={"s":"http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
assert z.testzip() is None
for name in z.namelist():
 if name.endswith(".xml") or name.endswith(".rels"): E.fromstring(z.read(name))
book=E.fromstring(z.read("xl/workbook.xml"))
assert book.find("s:sheets/s:sheet",ns).attrib["name"]=="PIN vigentes"
sheet=E.fromstring(z.read("xl/worksheets/sheet1.xml"))
rows=sheet.findall("s:sheetData/s:row",ns)
assert len(rows)==3
values=[]
for row in rows:
 cells=row.findall("s:c",ns)
 assert len(cells)==3 and all(c.attrib.get("t")=="inlineStr" for c in cells)
 values.append(["".join(c.itertext()) for c in cells])
assert values[0]==["Usuario","Rol","PIN"]
assert sorted(row[2] for row in values[1:])==["000","019"]
`,
      ],
      { input: Buffer.concat(chunks), maxBuffer: 1024 * 1024, timeout: 15000 },
    );
    assert.equal(workbookCheck.status, 0);
    const financialAfter = await database.query(
      "select (select count(*)::text from app_private.expenses) as expenses, (select count(*)::text from app_private.payments) as payments",
    );
    assert.deepEqual(financialAfter.rows, financialBefore.rows);
    await pinParticipantContext.close();
    await database.query(
      "update app_private.pin_credentials set enabled=true where link_id=any($1::uuid[])",
      [[b.linkId, c.linkId]],
    );

    stage = "administrator browser session";
    await adminBrowser.page.goto(`${base}/administrar/liquidacion`);
    await adminBrowser.page.getByLabel("Modo", { exact: true }).waitFor();
    assert.equal(
      await adminBrowser.page.getByLabel("Modo", { exact: true }).inputValue(),
      "separate",
    );
    const context = await browserJson(adminBrowser.page, "/api/payments");
    if (!context.context.configurationChosenBy) {
      // Existing CI fixtures may have already chosen the same configuration.
      const configuration = adminBrowser.page.getByRole("button", {
        name: "Revisar configuración",
        exact: true,
      });
      if (await configuration.isEnabled()) {
        await configuration.click();
        await command(adminBrowser.page, "/api/payments", () =>
          adminBrowser.page
            .getByRole("button", {
              name: "Confirmar configuración",
              exact: true,
            })
            .click(),
        );
      }
    }

    // The existing private token remains usable after a PIN reset.
    stage = "private link after PIN reset";
    const aBrowser = await enter(a, viewport);
    await aBrowser.page
      .getByRole("button", { name: "Ingresar gastos", exact: true })
      .click();
    const description = `Browser expense ${suffix}`;
    await aBrowser.page
      .getByLabel("Descripción gasto 1", { exact: true })
      .fill(description);
    await aBrowser.page
      .getByLabel("Fecha gasto 1", { exact: true })
      .fill("2026-10-30");
    await aBrowser.page
      .getByLabel("Importe gasto 1", { exact: true })
      .fill("1.00");
    await aBrowser.page
      .getByLabel("Moneda gasto 1", { exact: true })
      .selectOption("PEN");
    const repartition = aBrowser.page.getByLabel("Repartir entre gasto 1", {
      exact: true,
    });
    await repartition.click();
    const beneficiaryDetails = aBrowser.page
      .locator("details")
      .filter({ has: repartition });
    const boxes = beneficiaryDetails.getByRole("checkbox");
    for (let i = 0; i < (await boxes.count()); i++)
      await boxes.nth(i).uncheck();
    await beneficiaryDetails
      .getByLabel(`${b.name} en gasto 1`, { exact: true })
      .check();
    stage = "expense review";
    const initialReview = await command(aBrowser.page, "/api/imports", () =>
      aBrowser.page
        .getByRole("button", { name: "Agregar", exact: true })
        .click(),
    );
    if (initialReview.job.rows.some((row) => row.selected && !row.reviewed)) {
      // Server-discovered warnings require a fresh, explicit acknowledgement.
      assert.equal(
        (await browserJson(aBrowser.page, "/api/expenses")).expenses.filter(
          (expense) => expense.payerId === a.id,
        ).length,
        0,
      );
      const row = initialReview.job.rows[0];
      if (
        row.duplicateExpenseIds.length ||
        row.warnings.includes("DUPLICATE_IN_BATCH")
      ) {
        await aBrowser.page
          .getByLabel("Mantener ambos en gasto 1", { exact: true })
          .check();
      }
      await aBrowser.page
        .getByLabel("He revisado gasto 1", { exact: true })
        .check();
      const canReview = await aBrowser.page
        .getByRole("button", { name: "Agregar", exact: true })
        .isEnabled();
      assert.equal(
        canReview,
        true,
        `Review blocked: warnings=${row.warnings.join(",")}; duplicates=${row.duplicateExpenseIds.length}`,
      );
      await command(aBrowser.page, "/api/imports", () =>
        aBrowser.page
          .getByRole("button", { name: "Agregar", exact: true })
          .click(),
      );
    }
    await aBrowser.page
      .getByRole("dialog", { name: "Confirmar gasto", exact: true })
      .waitFor();
    assert.equal(
      (await browserJson(aBrowser.page, "/api/expenses")).expenses.filter(
        (expense) => expense.payerId === a.id,
      ).length,
      0,
    );
    stage = "expense confirmation";
    await command(aBrowser.page, "/api/imports", () =>
      aBrowser.page
        .getByRole("button", { name: "Confirmar", exact: true })
        .click(),
    );
    await aBrowser.page
      .getByRole("status")
      .filter({ hasText: "Gastos guardados." })
      .waitFor();
    assert.equal(
      (await browserJson(aBrowser.page, "/api/expenses")).expenses.filter(
        (expense) => expense.payerId === a.id,
      ).length,
      1,
    );
    await aBrowser.page.goto(`${base}/gastos`);

    stage = "payment registration";
    const bBrowser = await enter(b, viewport);
    await bBrowser.page
      .getByRole("link", { name: "Saldos", exact: true })
      .click();
    await bBrowser.page
      .getByRole("heading", {
        name: "Saldos",
        exact: true,
      })
      .waitFor();
    const bilateralUi =
      (await bBrowser.page.locator("details.settlement-pair-card").count()) > 0;
    if (bilateralUi) {
      stage = "bilateral payment registration";
      const pair = bBrowser.page
        .locator("details.settlement-pair-card")
        .filter({
          has: bBrowser.page
            .locator(".settlement-pair-heading")
            .filter({ hasText: a.name }),
        });
      await pair.locator(".settlement-pair-heading").click();
      await pair
        .getByRole("button", { name: "Registrar pago PEN", exact: true })
        .click();
      const before = await browserJson(bBrowser.page, "/api/payments");
      assert.equal(
        before.context.payments.filter((payment) => payment.senderId === b.id)
          .length,
        0,
      );
      await command(bBrowser.page, "/api/payments", () =>
        bBrowser.page
          .getByRole("dialog")
          .getByRole("button", { name: "Registrar pago", exact: true })
          .click(),
      );
      const after = await browserJson(bBrowser.page, "/api/payments");
      assert.equal(
        after.context.payments.find((payment) => payment.senderId === b.id)
          ?.state,
        "confirmed",
      );
    } else {
      await bBrowser.page
        .getByRole("button", { name: "Saldar total PEN", exact: true })
        .click();
      await bBrowser.page
        .getByRole("button", { name: "Ya realicé el pago", exact: true })
        .click();
      const before = await browserJson(bBrowser.page, "/api/payments");
      assert.equal(
        before.context.payments.filter((payment) => payment.senderId === b.id)
          .length,
        0,
      );
      await command(bBrowser.page, "/api/payments", () =>
        bBrowser.page
          .getByRole("button", { name: "Confirmar operación", exact: true })
          .click(),
      );

      stage = "receiver confirmation";
      await aBrowser.page
        .getByRole("link", { name: "Saldos", exact: true })
        .click();
      const payment = aBrowser.page
        .locator("article.expense-card")
        .filter({ hasText: `${b.name} → ${a.name}` });
      await payment
        .getByRole("button", { name: "Revisar confirmación", exact: true })
        .click();
      const acknowledgement = aBrowser.page.getByRole("checkbox", {
        name: "He revisado las advertencias y los saldos vigentes.",
        exact: true,
      });
      if (await acknowledgement.count()) await acknowledgement.check();
      await command(aBrowser.page, "/api/payments", () =>
        aBrowser.page
          .getByRole("button", { name: "Confirmar operación", exact: true })
          .click(),
      );
    }
    stage = "settled browser summary";
    const { summary } = await browserJson(aBrowser.page, "/api/summary");
    for (const actor of [a, b])
      assert.equal(
        summary.PEN.balances.find(
          (balance) => balance.participantId === actor.id,
        )?.amountMinor,
        "0",
      );
    const final = await browserJson(aBrowser.page, "/api/payments");
    assert.equal(
      final.context.payments.find((payment) => payment.senderId === b.id)
        ?.state,
      "confirmed",
    );

    stage = "administration browser";
    await adminBrowser.page.goto(`${base}/administrar`);
    await adminBrowser.page
      .getByRole("heading", { name: "Gestionar PIN", exact: true })
      .waitFor();
    const links = await browserJson(
      adminBrowser.page,
      "/api/access/pin/manage",
    );
    assert(links.users.some((link) => link.displayName === a.name));
    assert(links.users.some((link) => link.displayName === b.name));
    assert(!JSON.stringify(links).includes(a.token));
    stage = "Excel template download";
    await aBrowser.page.goto(`${base}/gastos/nuevo`);
    await aBrowser.page
      .getByText("¿Prefieres usar Excel?", { exact: true })
      .click();
    await aBrowser.page
      .getByRole("link", { name: "Descargar plantilla Excel", exact: true })
      .waitFor();
    const template = await aBrowser.page.request.get(
      `${base}/api/imports/template`,
    );
    assert.equal(template.status(), 200);
    assert.match(
      template.headers()["content-disposition"],
      /plantilla-gastos-cusco\.xlsx/,
    );
    const importedDescription = `Browser Excel ${suffix}`;
    const filled = spawnSync(
      "python3",
      [
        "-c",
        `
import io,sys,zipfile,xml.etree.ElementTree as E
ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
E.register_namespace("",ns)
source=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
out=io.BytesIO()
with zipfile.ZipFile(out,"w",compression=zipfile.ZIP_STORED) as dest:
 for entry in source.infolist():
  data=source.read(entry.filename)
  if entry.filename=="xl/worksheets/sheet1.xml":
   root=E.fromstring(data)
   for col,text in zip("ABCD",[sys.argv[1],"2026-10-30",sys.argv[2],"PEN"]):
    cell=root.find(".//{%s}c[@r='%s2']"%(ns,col))
    cell.find("{%s}is/{%s}t"%(ns,ns)).text=text
   data=E.tostring(root,encoding="utf-8",xml_declaration=True)
  dest.writestr(entry.filename,data)
sys.stdout.buffer.write(out.getvalue())
`,
        importedDescription,
        viewport.width === 390 ? "1.04" : "1.03",
      ],
      { input: await template.body(), maxBuffer: 1024 * 1024, timeout: 15000 },
    );
    assert.equal(filled.status, 0);
    stage = "Excel source upload and review";
    const sourceReply = aBrowser.page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/imports/source" &&
        r.request().method() === "POST",
    );
    await aBrowser.page
      .getByLabel("Archivo CSV o Excel", { exact: true })
      .setInputFiles({
        name: "gastos.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: filled.stdout,
      });
    assert.equal((await sourceReply).status(), 200);
    await aBrowser.page
      .getByRole("button", { name: "Preparar hoja seleccionada", exact: true })
      .click();
    await aBrowser.page
      .getByLabel("Descripción gasto 1", { exact: true })
      .waitFor();
    assert.equal(
      await aBrowser.page
        .getByLabel("Descripción gasto 1", { exact: true })
        .inputValue(),
      importedDescription,
    );
    await aBrowser.page
      .getByLabel("Seleccionar gasto 1", { exact: true })
      .check();
    await aBrowser.page
      .getByLabel("He revisado gasto 1", { exact: true })
      .check();
    const excelReview = await command(aBrowser.page, "/api/imports", () =>
      aBrowser.page
        .getByRole("button", { name: "Agregar", exact: true })
        .click(),
    );
    assert.equal(
      (await browserJson(aBrowser.page, "/api/expenses")).expenses.filter(
        (e) => e.description === importedDescription,
      ).length,
      0,
    );
    if (excelReview.job.rows.some((row) => row.selected && !row.reviewed)) {
      const row = excelReview.job.rows[0];
      if (
        row.duplicateExpenseIds.length ||
        row.warnings.includes("DUPLICATE_IN_BATCH")
      )
        await aBrowser.page
          .getByLabel("Mantener ambos en gasto 1", { exact: true })
          .check();
      await aBrowser.page
        .getByLabel("He revisado gasto 1", { exact: true })
        .check();
      await command(aBrowser.page, "/api/imports", () =>
        aBrowser.page
          .getByRole("button", { name: "Agregar", exact: true })
          .click(),
      );
    }
    await aBrowser.page
      .getByRole("dialog", { name: "Confirmar gasto", exact: true })
      .waitFor();
    const confirmReply = aBrowser.page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/imports" &&
        r.request().method() === "POST",
    );
    await aBrowser.page
      .getByRole("button", {
        name: "Confirmar",
        exact: true,
      })
      .click();
    const confirmation = await confirmReply;
    assert.equal(confirmation.status(), 200);
    const confirmed = await confirmation.json();
    assert.equal(
      confirmed.job.results.filter((r) => r.status === "persisted").length,
      1,
    );
    stage = "Excel confirmation idempotency";
    const confirmRequest = confirmation.request();
    const sessionData = await browserJson(aBrowser.page, "/api/session");
    const replayStatus = await aBrowser.page.evaluate(
      async (data) => {
        const r = await fetch("/api/imports", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": data.csrf,
            "Idempotency-Key": data.key,
          },
          body: data.body,
        });
        return r.status;
      },
      {
        csrf: sessionData.csrfToken,
        key: confirmRequest.headers()["idempotency-key"],
        body: confirmRequest.postData(),
      },
    );
    assert.equal(replayStatus, 200);
    assert.equal(
      (await browserJson(aBrowser.page, "/api/expenses")).expenses.filter(
        (e) => e.description === importedDescription,
      ).length,
      1,
    );

    stage = "receiver initiated receipt review";
    await aBrowser.page.goto(`${base}/pagos`);
    const beforeReceipt = await browserJson(aBrowser.page, "/api/payments");
    const receiptPosition = beforeReceipt.context.positions.find(
      (position) =>
        position.senderId === b.id &&
        position.receiverId === a.id &&
        position.description === importedDescription,
    );
    assert(receiptPosition);
    const receiptAvailable =
      BigInt(receiptPosition.remainingMinor) -
      BigInt(receiptPosition.pendingMinor);
    assert(receiptAvailable > 0n);
    if (bilateralUi) {
      const pair = aBrowser.page
        .locator("details.settlement-pair-card")
        .filter({
          has: aBrowser.page
            .locator(".settlement-pair-heading")
            .filter({ hasText: b.name }),
        });
      await pair.locator(".settlement-pair-heading").click();
      const row = pair
        .getByRole("row")
        .filter({ hasText: importedDescription });
      await row
        .getByRole("button", { name: "Registrar cobro", exact: true })
        .click();
      assert.equal(
        (await browserJson(aBrowser.page, "/api/payments")).context.payments
          .length,
        beforeReceipt.context.payments.length,
      );
      stage = "bilateral receipt confirmation";
      await command(aBrowser.page, "/api/payments", () =>
        aBrowser.page
          .getByRole("dialog")
          .getByRole("button", { name: "Registrar cobro", exact: true })
          .click(),
      );
    } else {
      const debtorCard = aBrowser.page.getByRole("article", {
        name: `Cobros de ${b.name}`,
        exact: true,
      });
      await debtorCard
        .getByLabel(`Ver gastos que debe ${b.name}`, { exact: true })
        .click();
      const receiptExpense = debtorCard
        .locator("article")
        .filter({
          has: aBrowser.page.getByRole("heading", {
            name: importedDescription,
            exact: true,
          }),
        })
        .last();
      await receiptExpense
        .getByRole("button", { name: "Marcar gasto recibido", exact: true })
        .click();
      assert.equal(
        (await browserJson(aBrowser.page, "/api/payments")).context.payments
          .length,
        beforeReceipt.context.payments.length,
      );
      await aBrowser.page
        .getByRole("button", { name: "Ya recibí el pago", exact: true })
        .click();
      assert.equal(
        (await browserJson(aBrowser.page, "/api/payments")).context.payments
          .length,
        beforeReceipt.context.payments.length,
      );
      stage = "receiver initiated receipt confirmation";
      await command(aBrowser.page, "/api/payments", () =>
        aBrowser.page
          .getByRole("button", { name: "Confirmar recepción", exact: true })
          .click(),
      );
    }
    const afterReceipt = await browserJson(aBrowser.page, "/api/payments");
    const receiptPayment = afterReceipt.context.payments.find(
      (payment) =>
        !beforeReceipt.context.payments.some((old) => old.id === payment.id),
    );
    assert(receiptPayment);
    assert.equal(receiptPayment.state, "confirmed");
    assert.equal(receiptPayment.senderId, b.id);
    assert.equal(receiptPayment.receiverId, a.id);
    assert.equal(receiptPayment.amountMinor, receiptAvailable.toString());
    assert.deepEqual(receiptPayment.expenseAllocations, [
      {
        expenseId: receiptPosition.expenseId,
        amountMinor: receiptAvailable.toString(),
      },
    ]);
    const updatedPosition = afterReceipt.context.positions.find(
      (position) =>
        position.expenseId === receiptPosition.expenseId &&
        position.senderId === b.id,
    );
    assert(updatedPosition);
    assert.equal(updatedPosition.remainingMinor, "0");

    stage = "consolidated third participant session";
    console.log(`Real browser flow stage: ${stage}.`);
    const cBrowser = await enter(c, viewport);
    for (const [owner, opened, beneficiary, amountMinor] of [
      [b, bBrowser, a, "10000"],
      [c, cBrowser, b, "15000"],
      [a, aBrowser, c, "8000"],
    ]) {
      stage = "consolidated source actor session";
      console.log(`Real browser flow stage: ${stage}.`);
      const actorSession = await browserJson(opened.page, "/api/session");
      stage = "consolidated source expense confirmation";
      console.log(`Real browser flow stage: ${stage}.`);
      const created = await command(opened.page, "/api/expenses", () =>
        opened.page.evaluate(
          async (data) => {
            const response = await fetch("/api/expenses", {
              method: "POST",
              signal: AbortSignal.timeout(15000),
              headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token": data.csrf,
                "Idempotency-Key": crypto.randomUUID(),
              },
              body: JSON.stringify(data.command),
            });
            if (!response.ok)
              throw new Error("Fixture expense request failed.");
            // Drain the fetch body before Playwright independently reads its response.
            return response.json();
          },
          {
            csrf: actorSession.csrfToken,
            command: {
              operation: "create",
              payerId: owner.id,
              description: `Group source ${suffix} ${amountMinor}`,
              spentOn: "2026-10-30",
              currency: "PEN",
              amountMinor,
              splits: [{ participantId: beneficiary.id, amountMinor }],
            },
          },
        ),
      );
      assert.equal(created.expense.payerId, owner.id);
      assert.equal(created.expense.amountMinor, amountMinor);
    }
    stage = "consolidated balances read";
    console.log(`Real browser flow stage: ${stage}.`);
    const balancesBeforeGroup = await browserJson(
      adminBrowser.page,
      "/api/summary",
    );
    stage = "consolidated navigation";
    console.log(`Real browser flow stage: ${stage}.`);
    await adminBrowser.page.goto(`${base}/pagos?vista=consolidado&moneda=PEN`);
    const groupPanel = adminBrowser.page.getByRole("region", {
      name: "Saldos consolidados",
      exact: true,
    });
    stage = "consolidated panel ready";
    console.log(`Real browser flow stage: ${stage}.`);
    await groupPanel.waitFor();
    stage = "consolidated ledger read";
    console.log(`Real browser flow stage: ${stage}.`);
    const groupBefore = await browserJson(adminBrowser.page, "/api/payments");
    const groupTransfer = groupPanel
      .getByRole("region", { name: "Pagos consolidados", exact: true })
      .locator(".group-transfer")
      .filter({ hasText: a.name })
      .first();
    stage = "consolidated group payment review";
    await groupTransfer
      .getByRole("button", { name: "Registrar pago", exact: true })
      .click();
    const groupModal = adminBrowser.page.getByRole("dialog", {
      name: "Registrar pago consolidado",
      exact: true,
    });
    await groupModal.waitFor();
    assert.equal(
      (await browserJson(adminBrowser.page, "/api/payments")).context.payments
        .length,
      groupBefore.context.payments.length,
    );
    await groupModal
      .getByLabel("Fecha del pago (opcional)", { exact: true })
      .fill("2026-11-01");
    stage = "consolidated group payment confirmation";
    const groupResult = await command(adminBrowser.page, "/api/payments", () =>
      groupModal
        .getByRole("button", {
          name: "Confirmar pago consolidado",
          exact: true,
        })
        .click(),
    );
    const groupAfter = await browserJson(adminBrowser.page, "/api/payments");
    const groupEvent = groupResult.context.groupEvents.find(
      (event) =>
        !groupBefore.context.groupEvents.some(
          (before) => before.id === event.id,
        ),
    );
    assert(groupEvent && groupEvent.state === "confirmed");
    assert(
      groupAfter.context.groupEvents.some(
        (event) => event.id === groupEvent.id && event.state === "confirmed",
      ),
    );
    const groupCash = groupAfter.context.payments.find(
      (payment) => payment.id === groupEvent.paymentId,
    );
    assert(groupCash && groupCash.state === "confirmed");
    assert.equal(groupCash.senderId, a.id);
    assert.equal(groupCash.groupEventId, groupEvent.id);
    assert.equal(groupCash.paidOn, "2026-11-01");
    assert(
      BigInt(groupCash.amountMinor) > 0n &&
        BigInt(groupCash.amountMinor) <= 2000n,
    );
    assert.equal(
      groupAfter.context.payments.length,
      groupBefore.context.payments.length + 1,
    );
    assert(groupEvent.sources.length > 0);
    assert(
      !groupAfter.context.reconciliationRequired.some(
        (item) => item.senderId === a.id || item.receiverId === a.id,
      ),
    );

    stage = "consolidated group history and denial review";
    const groupHistory = groupPanel
      .getByRole("region", {
        name: "Historial de pagos consolidados",
        exact: true,
      })
      .locator("li")
      .filter({ hasText: a.name });
    await groupHistory
      .getByRole("button", { name: "Ver pago consolidado", exact: true })
      .click();
    const groupDetail = adminBrowser.page.getByRole("dialog", {
      name: "Detalle del pago consolidado",
      exact: true,
    });
    await groupDetail
      .getByRole("button", { name: "No recibí este pago", exact: true })
      .click();
    const groupDeny = adminBrowser.page.getByRole("dialog", {
      name: "Revisar pago no recibido",
      exact: true,
    });
    await groupDeny.waitFor();
    assert.equal(
      (
        await browserJson(adminBrowser.page, "/api/payments")
      ).context.groupEvents.find((event) => event.id === groupEvent.id).state,
      "confirmed",
    );
    stage = "consolidated group denial confirmation";
    await command(adminBrowser.page, "/api/payments", () =>
      groupDeny
        .getByRole("button", {
          name: "Confirmar pago no recibido",
          exact: true,
        })
        .click(),
    );
    const groupRejected = await browserJson(adminBrowser.page, "/api/payments");
    assert.equal(
      groupRejected.context.groupEvents.find(
        (event) => event.id === groupEvent.id,
      ).state,
      "rejected",
    );
    assert.equal(
      groupRejected.context.payments.find(
        (payment) => payment.id === groupCash.id,
      ).state,
      "rejected",
    );
    assert.equal(
      groupRejected.context.payments.length,
      groupAfter.context.payments.length,
    );
    const balancesAfterGroup = await browserJson(
      adminBrowser.page,
      "/api/summary",
    );
    for (const currency of ["PEN", "USD"]) {
      const normalized = (value) =>
        [...value[currency].balances].sort((left, right) =>
          left.participantId.localeCompare(right.participantId),
        );
      assert.deepEqual(
        normalized(balancesAfterGroup.summary),
        normalized(balancesBeforeGroup.summary),
      );
    }

    for (const opened of [adminBrowser, aBrowser, bBrowser, cBrowser])
      await opened.context.close();
  }
  console.log(
    "Real browser/Next/PostgreSQL flow passed on desktop and mobile.",
  );
} catch {
  console.error(`Real browser flow failed at ${stage} (details withheld).`);
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } catch {
    process.exitCode = 1;
  }
  try {
    await database?.end();
  } catch {
    process.exitCode = 1;
  }
}

clearInterval(progress);
clearTimeout(deadline);
