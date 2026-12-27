import { describe, expect, it, vi } from "vitest";
import { answerChat, parseChatRequest } from "./expense-chat";
import { readingShares, type ChatRequest } from "../domain/expense-chat";

const ana = "10000000-0000-4000-8000-00000000000a";
const bruno = "10000000-0000-4000-8000-00000000000b";
const guest = "10000000-0000-4000-8000-00000000000c";
const context = {
  role: "participant" as const,
  participantId: ana,
  participants: [
    { id: ana, displayName: "Ana" },
    { id: bruno, displayName: "Bruno" },
    { id: guest, displayName: "Invitada", managed: true },
  ],
};
const line = (amount: string, marked = false) => ({
  item: "Plato",
  amount,
  marked,
});
const item = {
  description: "Cena",
  date: "2026-12-26",
  amount: "96.50",
  currency: "PEN",
  payer: "p1 Ana",
  parts: [{ what: "todo", amount: null, people: ["p1 Ana", "p2 Bruno"] }],
  lines: [] as ReturnType<typeof line>[],
  is_expense: true,
};
const answer = (value: unknown, finish_reason = "tool_calls") =>
  Response.json({
    choices: [
      {
        finish_reason,
        message: {
          tool_calls: [
            {
              function: { name: "responder", arguments: JSON.stringify(value) },
            },
          ],
        },
      },
    ],
  });
const turn = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  messages: [{ role: "user", text: "Cena 96.50" }],
  drafts: [],
  files: [],
  ...over,
});
function provider(...responses: (() => Response)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    if (init.method === "DELETE") return new Response("{}");
    return responses.shift()!();
  }) as unknown as typeof fetch;
  return {
    calls,
    options: { key: "k", fetch: fake, now: new Date("2026-12-27T03:00:00Z") },
  };
}

describe("chat de gastos", () => {
  it("propone un gasto y no envía identificadores internos", async () => {
    const { calls, options } = provider(() =>
      answer({ reply: "Listo", expenses: [item] }),
    );
    const result = await answerChat(turn(), context, options);
    expect(result.expenses[0]).toEqual({
      description: "Cena",
      spentOn: "2026-12-26",
      amount: "96.50",
      currency: "PEN",
      payerId: ana,
      beneficiaries: [ana, bruno],
      customAmounts: null,
      warnings: [],
    });
    const body = String(calls[0].init.body);
    for (const id of [ana, bruno, guest]) expect(body).not.toContain(id);
    // 03:00 UTC is still the previous day in Lima.
    expect(body).toContain("Hoy es 2026-12-26");
  });

  it("calcula quiénes quedan cuando el asistente solo nombra a los excluidos", async () => {
    const { options } = provider(() =>
      answer({
        reply: "Listo",
        expenses: [
          {
            ...item,
            amount: "90",
            parts: [
              {
                what: "entradas, sin Bruno",
                amount: "30",
                who: "EVERYONE_EXCEPT",
                people: ["p2 Bruno"],
              },
              { what: "el resto", amount: null, who: "EVERYONE", people: [] },
            ],
          },
        ],
      }),
    );
    const { expenses } = await answerChat(turn(), context, options);
    expect(expenses[0].customAmounts).toEqual({
      [ana]: "35.00",
      [bruno]: "20.00",
      [guest]: "35.00",
    });
  });

  it("explica quiénes son las personas sin nombre, en el orden del formulario", async () => {
    const { calls, options } = provider(() =>
      answer({ reply: "Listo", expenses: [] }),
    );
    const participants = [
      { id: bruno, displayName: "Persona 3", managed: true },
      context.participants[0],
      { id: guest, displayName: "Persona 2", managed: true },
    ];
    await answerChat(
      turn({ people: [guest, bruno] }),
      { ...context, participants },
      options,
    );
    const body = String(calls[0].init.body);
    expect(body).toContain("p2 Persona 2");
    expect(body).toContain("p3 Persona 3");
    expect(body).toContain("hay 3 personas contando a quien escribe");
  });

  it("reconoce nombres con tilde y no confunde a quien salió del gasto", async () => {
    const { calls, options } = provider(() =>
      answer({
        reply: "Listo, sin p2 Tia Teresa",
        expenses: [
          {
            ...item,
            amount: "90",
            lines: [line("30", true), line("60")],
            parts: [
              {
                what: "lo marcado",
                amount: "MARKED",
                who: "EVERYONE_EXCEPT",
                people: ["p2 Tia Teresa"],
              },
              { what: "el resto", amount: null, who: "EVERYONE", people: [] },
            ],
          },
        ],
      }),
    );
    const { expenses, reply } = await answerChat(
      turn({
        people: [bruno, guest],
        messages: [{ role: "user", text: "quita a omar" }],
      }),
      {
        ...context,
        participants: [
          { id: ana, displayName: "Andrés" },
          { id: bruno, displayName: "Tía Teresa", managed: true },
          { id: guest, displayName: "Flaca Omar", managed: true },
          { id: "omar", displayName: "Omar", managed: true },
          { id: "otra", displayName: "Persona ajena", managed: true },
        ],
      },
      options,
    );
    expect(expenses[0].customAmounts).toEqual({
      [ana]: "35.00",
      [bruno]: "20.00",
      [guest]: "35.00",
    });
    expect(reply).toContain("Listo, sin Tía Teresa");
    expect(reply).toContain("No los pagan: Tía Teresa.");
    const body = String(calls[0].init.body);
    // The provider damages other letters in the values it is restricted to.
    expect(JSON.stringify(JSON.parse(body).tools)).toMatch(/^[\x20-\x7e]*$/);
    expect(body).toContain("Omar ya no participa");
    expect(body).not.toContain("Persona ajena");
    // Taking somebody out works the same split out again, without the model.
    expect(
      readingShares("90", expenses[0].reading!, [ana, bruno]).customAmounts,
    ).toEqual({ [ana]: "60.00", [bruno]: "30.00" });
  });

  it("relee si faltan marcas y conserva las que ya leyó", async () => {
    const parts = [
      {
        what: "lo marcado",
        amount: "MARKED",
        who: "EVERYONE_EXCEPT",
        people: ["p2 Bruno"],
      },
      { what: "el resto", amount: null, who: "EVERYONE", people: [] },
    ];
    const read = (lines: object[]) => () =>
      answer({
        reply: "Listo",
        expenses: [{ ...item, amount: "90", lines, parts }],
      });
    const messages = [
      { role: "user" as const, text: "Bruno no comió los dos platos marcados" },
    ];
    const first = provider(
      read([line("30", true), line("60")]),
      read([line("20", true), line("10", true), line("60")]),
    );
    const { expenses } = await answerChat(
      turn({ messages }),
      context,
      first.options,
    );
    expect(String(first.calls[1].init.body)).toContain(
      "hay 2 líneas marcadas y pusiste 1",
    );
    expect(expenses[0].customAmounts).toEqual({
      [ana]: "35.00",
      [bruno]: "20.00",
      [guest]: "35.00",
    });
    const later = provider(read([]));
    const next = await answerChat(
      parseChatRequest(turn({ drafts: expenses })),
      context,
      later.options,
    );
    expect(later.calls).toHaveLength(1);
    expect(next.expenses[0].customAmounts).toEqual(expenses[0].customAmounts);
  });

  it("limita el gasto a quienes participan sin ampliar el acceso", async () => {
    const { calls, options } = provider(() =>
      answer({ reply: "Listo", expenses: [{ ...item, parts: [] }] }),
    );
    const { expenses } = await answerChat(
      turn({ people: [guest, "10000000-0000-4000-8000-00000000000f"] }),
      context,
      options,
    );
    expect(expenses[0].beneficiaries).toEqual([ana, guest]);
    const body = String(calls[0].init.body);
    expect(body).toContain("p2 Invitada");
    expect(body).not.toContain("p2 Bruno");
  });

  it("deja vacío lo desconocido, inválido o no permitido", async () => {
    const { options } = provider(() =>
      answer({
        reply: "¿Fecha?",
        expenses: [
          {
            ...item,
            date: "2026-02-30",
            amount: "1,234.50",
            currency: "UNKNOWN",
            payer: "p2 Bruno",
            parts: [
              { what: "", amount: "-3", people: ["p1 Ana"] },
              { what: "", amount: "4", people: ["p2 Ana"] },
            ],
            is_expense: false,
          },
          { ...item, payer: "p3 Invitada" },
        ],
      }),
    );
    const { expenses } = await answerChat(turn(), context, options);
    expect(expenses[0]).toMatchObject({
      spentOn: "",
      amount: "",
      currency: "",
      payerId: "",
      beneficiaries: [ana],
      customAmounts: { [ana]: "" },
      warnings: ["NON_EXPENSE_MOVEMENT"],
    });
    expect(expenses[1].payerId).toBe(guest);
  });

  it("calcula en la app los repartos y si el documento cuadra", async () => {
    const part = (amount: string | null, ...people: string[]) => ({
      what: "",
      amount,
      people,
    });
    const split = (parts: object[], over = {}) => ({ ...item, parts, ...over });
    const read = () =>
      answer({
        reply: "Listo",
        expenses: [
          split(
            [
              part("42.00", "p1 Ana"),
              part("42", "p2 Bruno"),
              part("12.50", "p1 Ana", "p2 Bruno", "p3 Invitada"),
            ],
            { lines: [line("84.00"), line("17.50"), line("-5.00")] },
          ),
          split([part("30", "p2 Bruno"), part(null, "p1 Ana", "p3 Invitada")]),
          split([part("90", "p2 Bruno"), part("5", "p1 Ana")], {
            lines: [line("30")],
          }),
          split([part("100", "p2 Bruno"), part(null, "p1 Ana")]),
          split([part(null, "p2 Bruno"), part(null, "p1 Ana")]),
          split([part("30", "p2 Bruno")]),
          split([part(item.amount, "p2 Bruno")]),
        ],
      });
    // It is asked to read again, and still does not add up.
    const { options } = provider(read, read);
    const { expenses } = await answerChat(turn(), context, options);
    expect(expenses.map((value) => value.customAmounts)).toEqual([
      { [ana]: "46.17", [bruno]: "46.17", [guest]: "4.16" },
      { [bruno]: "30.00", [ana]: "33.25", [guest]: "33.25" },
      // Does not add up: the form asks for the missing 1.50.
      { [bruno]: "90.00", [ana]: "5.00" },
      { [bruno]: "", [ana]: "" },
      { [bruno]: "", [ana]: "" },
      // Only part of the expense is assigned: the form asks for the rest.
      { [bruno]: "30.00" },
      null,
    ]);
    expect(expenses.map((value) => value.warnings.length)).toEqual([
      0, 0, 1, 0, 0, 0, 0,
    ]);
  });

  it("relee una boleta que no cuadra y suma lo marcado en la app", async () => {
    const receipt = (...lines: ReturnType<typeof line>[]) =>
      answer({
        reply: "Listo",
        expenses: [
          {
            ...item,
            lines,
            parts: [
              {
                what: "lo marcado, sin Bruno",
                amount: "MARKED",
                people: ["p1 Ana", "p3 Invitada"],
              },
              {
                what: "el resto",
                amount: null,
                people: ["p1 Ana", "p2 Bruno", "p3 Invitada"],
              },
            ],
          },
        ],
      });
    const { calls, options } = provider(
      () => receipt(line("40.00", true), line("36.50")),
      () => receipt(line("40.00", true), line("20", true), line("36.50")),
    );
    const { expenses, reply } = await answerChat(turn(), context, options);
    expect(reply).toBe(
      "Listo\nMarcados que leí: Plato 40.00, Plato 20. Suman 60.00: compáralo. Los pagan: Ana, Invitada.",
    );
    expect(expenses[0]).toMatchObject({
      customAmounts: { [ana]: "42.17", [guest]: "42.16", [bruno]: "12.17" },
      warnings: [],
    });
    expect(calls).toHaveLength(2);
    expect(String(calls[1].init.body)).toContain("suman 20.00 de menos");
    // A failed second reading keeps the first one, with its warning.
    const failed = provider(
      () => receipt(line("36.50")),
      () => new Response("{}", { status: 400 }),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const kept = await answerChat(turn(), context, failed.options);
    log.mockRestore();
    // Nothing is marked: the amounts stay empty instead of guessed.
    expect(kept.expenses[0]).toMatchObject({
      customAmounts: { [ana]: "", [bruno]: "", [guest]: "" },
      warnings: ["INCONSISTENT_TOTALS"],
    });
  });

  it("limpia la clave y distingue una clave rechazada sin registrar contenido", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { calls, options } = provider(
      () => new Response('{"error":"secreto"}', { status: 401 }),
    );
    await expect(
      answerChat(turn(), context, { ...options, key: ' "Bearer sk-prueba"\n' }),
    ).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining("rechazó la clave"),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].init.headers).toMatchObject({
      Authorization: "Bearer sk-prueba",
    });
    expect(log.mock.calls).toEqual([
      ["chat: DeepSeek /beta/chat/completions 401"],
    ]);
    log.mockRestore();
  });

  it("envía el borrador, la imagen y el texto, y borra el PDF aunque falle", async () => {
    const { calls, options } = provider(
      () => Response.json({ id: "file-api-1" }),
      () => new Response("{}", { status: 402 }),
    );
    const data = (value: string) =>
      Buffer.from(value, "latin1").toString("base64");
    await expect(
      answerChat(
        turn({
          drafts: [
            {
              description: "Taxi",
              spentOn: "",
              amount: "20",
              currency: "PEN",
              payerId: ana,
              beneficiaries: [ana, bruno],
              customAmounts: { [ana]: "5", [bruno]: "15" },
              warnings: [],
            },
          ],
          files: [
            { name: "a.jpg", kind: "image", data: data("\xff\xd8\xff\xe0") },
            { name: "b.csv", kind: "text", data: data("Caf\xe9;10") },
            { name: "c.pdf", kind: "pdf", data: data("%PDF-1.7") },
          ],
        }),
        context,
        options,
      ),
    ).rejects.toMatchObject({ status: 503 });
    const upload = calls[0].init.body as FormData;
    expect([...upload.keys()]).toEqual([
      "purpose",
      "expires_after[anchor]",
      "expires_after[seconds]",
      "file",
    ]);
    const body = String(calls[1].init.body);
    expect(body).toContain("Café;10");
    expect(body).toContain("data:image/jpeg;base64,");
    expect(body).toContain('"file_id":"file-api-1"');
    expect(body).toContain(
      '{\\"what\\":\\"su parte\\",\\"amount\\":\\"15\\",\\"who\\":\\"ONLY\\",\\"people\\":[\\"p2 Bruno\\"]}',
    );
    expect(calls[2]).toMatchObject({
      url: "https://api.deepseek.com/v1/files/file-api-1",
      init: { method: "DELETE" },
    });
  });

  it("rechaza archivos que no son lo que dicen sin llamar al proveedor", async () => {
    for (const kind of ["image", "pdf", "excel"] as const) {
      const { calls, options } = provider();
      await expect(
        answerChat(
          turn({ files: [{ name: "x", kind, data: "PHN2Zy8+" }] }),
          context,
          options,
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(calls).toHaveLength(0);
    }
  });

  it("no presenta como completa una respuesta cortada y reintenta una vez", async () => {
    const cut = () => answer({ reply: "x", expenses: [item] }, "length");
    const first = provider(cut, cut);
    await expect(
      answerChat(turn(), context, first.options),
    ).rejects.toMatchObject({ status: 502 });
    const second = provider(
      () => new Response("{}", { status: 503 }),
      () => Response.json({ choices: [] }),
      () => answer({ reply: "Listo", expenses: [] }),
    );
    expect(
      (await answerChat(turn(), context, second.options)).expenses,
    ).toEqual([]);
    expect(second.calls).toHaveLength(3);
  });

  it("no filtra el error del proveedor", async () => {
    const { options } = provider(
      () => new Response("tarjeta 4321", { status: 400 }),
    );
    await expect(
      answerChat(turn(), context, options),
    ).rejects.not.toMatchObject({
      message: expect.stringContaining("4321"),
    });
  });

  it("limita la solicitud", () => {
    expect(() =>
      parseChatRequest(turn({ messages: [{ role: "assistant", text: "x" }] })),
    ).toThrow();
    expect(() =>
      parseChatRequest(
        turn({
          files: [
            { name: "x", kind: "pdf", data: "A".repeat(4 * 1024 * 1024 + 4) },
          ],
        }),
      ),
    ).toThrow(/3 MB/);
    expect(() => parseChatRequest({ ...turn(), extra: 1 })).toThrow();
  });
});
