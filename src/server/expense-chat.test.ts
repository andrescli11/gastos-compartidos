import { describe, expect, it, vi } from "vitest";
import { answerChat, parseChatRequest } from "./expense-chat";
import {
  chatShares,
  type ChatExpense,
  type ChatRequest,
} from "../domain/expense-chat";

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
const everyone = [ana, bruno, guest];
const custom = (value: ChatExpense, among = everyone) =>
  chatShares(value, among).customAmounts;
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
      items: [],
      byItem: false,
      parts: [
        { what: "todo", amount: null, who: "ONLY", people: [ana, bruno] },
      ],
      told: { payer: false, split: false },
      warnings: [],
    });
    expect(result.group).toBeUndefined();
    expect(chatShares(result.expenses[0], everyone)).toEqual({
      beneficiaries: [ana, bruno],
      customAmounts: null,
    });
    const body = String(calls[0].init.body);
    for (const id of [ana, bruno, guest]) expect(body).not.toContain(id);
    // 03:00 UTC is still the previous day in Lima.
    expect(body).toContain("Hoy es 2026-12-26");
  });

  it("separa lo comprado, el lugar y lo que escribió el banco", async () => {
    const { calls, options } = provider(() =>
      answer({
        reply: "Listo",
        expenses: [
          {
            ...item,
            bank: {
              concept: " IZI*LACALETA 0012 ",
              recipient: null,
              note: "cuenta 4111 1111 1111 1234",
              time: "9:05 p. m.",
              method: "Yape",
              operation: "0012345",
            },
            place: "La Caleta",
            named: true,
          },
        ],
      }),
    );
    const { expenses } = await answerChat(
      turn({
        drafts: [
          {
            ...(
              await answerChat(
                turn(),
                context,
                provider(() => answer({ reply: "Listo", expenses: [item] }))
                  .options,
              )
            ).expenses[0],
            place: "Mercado Sur",
            bank: { concept: "ANTERIOR" },
          },
        ],
      }),
      context,
      options,
    );
    expect(expenses[0]).toMatchObject({
      description: "Cena",
      named: true,
      place: "La Caleta",
      bank: {
        concept: "IZI*LACALETA 0012",
        time: "21:05",
        method: "Yape",
        operation: "0012345",
      },
    });
    expect(JSON.stringify(expenses)).not.toContain("4111");
    const body = String(calls[0].init.body);
    for (const text of ["Mercado Sur", "ANTERIOR"])
      expect(body).toContain(text);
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
    expect(custom(expenses[0])).toEqual({
      [ana]: "35.00",
      [bruno]: "20.00",
      [guest]: "35.00",
    });
  });

  it("entiende a varios pagadores y no adivina a quien no conoce", async () => {
    const paid = async (
      payers: object[],
      drafts: ChatRequest["drafts"] = [],
    ) => {
      const { calls, options } = provider(() =>
        answer({
          reply: "Listo",
          expenses: [{ ...item, amount: "120", payers, payer_told: true }],
        }),
      );
      const { expenses } = await answerChat(turn({ drafts }), context, options);
      return { expense: expenses[0], sent: String(calls[0].init.body) };
    };
    const { expense } = await paid([
      { person: "p2 Bruno", amount: "80" },
      { person: "p1 Ana", amount: null },
    ]);
    expect(expense.payerId).toBe(ana);
    expect(expense.payers).toEqual([
      { participantId: bruno, amountMinor: "8000" },
      { participantId: ana, amountMinor: "4000" },
    ]);
    // El borrador vuelve a decir lo que puso cada uno.
    const again = await paid([], [expense]);
    expect(again.sent).toContain("80.00");
    expect(again.expense.payers).toBeUndefined();
    const lost = await paid([
      { person: "p1 Ana", amount: "80" },
      { person: "Nadie Conocido", amount: "40" },
    ]);
    expect(lost.expense).toMatchObject({ payerId: "" });
    expect(lost.expense.payers).toBeUndefined();
  });

  it("entiende cuántos fueron y a quién nombran, aunque no estén anotados", async () => {
    const { calls, options } = provider(() =>
      answer({
        group: {
          new_names: ["Hugo", "Inés", "ines", "Ana", "SIN NOMBRE 4"],
          removed: ["YO", "Bruno"],
          total: 8,
        },
        reply: "Listo, sin Hugo, SIN NOMBRE 1 ni SIN NOMBRE 3",
        expenses: [
          {
            ...item,
            payer: "Inés",
            payer_told: true,
            split_told: true,
            lines: [
              { ...line("30.00"), n: 1, item: "Pulpo" },
              { ...line("60.00"), n: 2, item: "Lomo" },
              { ...line("6.50"), n: 3, item: "Servicio", extra: true },
            ],
            parts: [
              {
                what: "pulpo",
                lines: [1],
                amount: null,
                who: "EVERYONE_EXCEPT",
                people: ["HUGO", "INES", "Bruno"],
              },
              {
                what: "lomo",
                lines: [2],
                amount: null,
                who: "ONLY",
                people: ["YO", "SIN NOMBRE 1", "SIN NOMBRE 3"],
              },
            ],
          },
        ],
      }),
    );
    const participants = [
      { id: bruno, displayName: "Bruno", managed: true },
      context.participants[0],
      { id: guest, displayName: "Persona 2", managed: true },
    ];
    const { expenses, group, reply } = await answerChat(
      turn({ people: [guest, bruno] }),
      { ...context, participants },
      options,
    );
    expect(group).toEqual({
      total: 8,
      names: ["Hugo", "Inés"],
      removed: [bruno],
    });
    expect(reply).toBe("Listo, sin Hugo, Persona 2 ni una persona sin nombre");
    expect(expenses[0]).toMatchObject({
      payerId: "nuevo:1",
      byItem: true,
      told: { payer: true, split: true },
      items: [
        {
          name: "Pulpo",
          who: "EVERYONE_EXCEPT",
          people: ["nuevo:0", "nuevo:1"],
        },
        { name: "Lomo", who: "ONLY", people: [ana, guest, "libre:3"] },
        { name: "Servicio", extra: true, who: "EVERYONE", people: [] },
      ],
    });
    const body = String(calls[0].init.body);
    expect(body).toContain("SIN NOMBRE 1");
    expect(body).not.toContain("Persona 2");
  });

  it("traduce «Persona 4» a quien se ve así y avisa si no existe", async () => {
    const { calls, options } = provider(() =>
      answer({ reply: "Listo", expenses: [item] }),
    );
    const participants = [
      context.participants[0],
      { id: guest, displayName: "Persona 4", managed: true },
    ];
    await answerChat(
      turn({
        people: [guest],
        messages: [
          {
            role: "user",
            text: "El lomo es de persona 4 y el flan de Persona 3. Son 20 por persona 2 veces",
          },
        ],
      }),
      { ...context, participants },
      options,
    );
    const body = String(calls[0].init.body);
    expect(body).toContain("El lomo es de SIN NOMBRE 1 y el flan de Persona 3");
    expect(body).toContain("nadie de este gasto se llama Persona 3.");
  });

  it.each([
    ["El lomo es de Bruno", [ana], [bruno]],
    ["El ají fue de los tres", [], [bruno]],
    ["El lomo es de Bruno y lo demás de todos", [], [bruno]],
  ])(
    "«%s» solo devuelve a todos lo que se nombra",
    async (text, first, second) => {
      const { options } = provider(() =>
        answer({
          reply: "Listo",
          expenses: [
            {
              ...item,
              lines: [
                { ...line("36.50"), n: 1, item: "Ají" },
                { ...line("60.00"), n: 2, item: "Lomo" },
              ],
              parts: [
                {
                  what: "lomo",
                  lines: [2],
                  amount: null,
                  who: "ONLY",
                  people: ["p2 Bruno"],
                },
                {
                  what: "resto",
                  lines: [],
                  amount: null,
                  who: "EVERYONE",
                  people: [],
                },
              ],
            },
          ],
        }),
      );
      const dish = { marked: false, extra: false };
      const { expenses } = await answerChat(
        turn({
          messages: [{ role: "user", text }],
          drafts: [
            {
              description: "Cena",
              spentOn: "2026-12-26",
              amount: "96.50",
              currency: "PEN",
              payerId: ana,
              byItem: true,
              parts: [],
              items: [
                {
                  ...dish,
                  name: "Ají",
                  amount: "36.50",
                  who: "ONLY",
                  people: [ana],
                },
                {
                  ...dish,
                  name: "Lomo",
                  amount: "60.00",
                  who: "EVERYONE",
                  people: [],
                },
              ],
              told: { payer: true, split: true },
              warnings: [],
            },
          ],
        }),
        context,
        options,
      );
      expect(expenses[0].items.map(({ people }) => people)).toEqual([
        first,
        second,
      ]);
    },
  );

  it.each([
    ["CONSUMED", [], true, "EVERYONE"],
    ["EVERYONE", [], false, "EVERYONE"],
    ["EVERYONE_EXCEPT", ["p2 Bruno"], false, "EVERYONE_EXCEPT"],
  ])(
    "la propina se puede repartir como %s y un descuento no cambia",
    async (who, people, extra, saved) => {
      const line = (
        n: number,
        name: string,
        amount: string,
        extra: boolean,
      ) => ({
        n,
        item: name,
        amount,
        marked: false,
        extra,
      });
      const lines = [
        line(1, "Lomo", "60.00", false),
        line(2, "Propina", "10.00", false),
        line(3, "Descuento", "-5.00", true),
      ];
      const { options } = provider(() =>
        answer({
          reply: "Listo",
          changes: [
            { expense: 1, n: 1, item: "Lomo", who: "CONSUMED", people: [] },
            { expense: 1, n: 2, item: "Propina", who, people },
            {
              expense: 1,
              n: 3,
              item: "Dscto",
              who: "ONLY",
              people: ["p1 Ana"],
            },
          ],
          expenses: [{ ...item, amount: "65.00", lines }],
        }),
      );
      const { expenses } = await answerChat(
        turn({
          messages: [{ role: "user", text: "La propina así" }],
          drafts: [
            {
              description: "Cena",
              spentOn: "2026-12-26",
              amount: "65.00",
              currency: "PEN",
              payerId: ana,
              byItem: true,
              parts: [],
              items: lines.map(({ item: name, amount, extra }, at) => ({
                name,
                amount,
                marked: false,
                extra,
                who: at === 2 ? ("EVERYONE" as const) : ("ONLY" as const),
                people: at === 2 ? [] : [ana],
              })),
              told: { payer: true, split: true },
              warnings: [],
            },
          ],
        }),
        context,
        options,
      );
      expect(expenses[0].items).toMatchObject([
        { name: "Lomo", extra: false, who: "ONLY", people: [ana] },
        { name: "Propina", extra, who: saved },
        { name: "Descuento", extra: true, who: "EVERYONE" },
      ]);
    },
  );

  it("saca a alguien de los demás ítems sin perder quién los pagaba", async () => {
    const dish = (name: string, amount: string) => ({
      name,
      amount,
      marked: false,
      extra: false,
      who: "EVERYONE" as const,
      people: [],
    });
    const { options } = provider(() =>
      answer({
        reply: "Listo",
        changes: [
          { expense: 1, n: 1, item: "Ají", who: "ONLY", people: ["p2 Bruno"] },
          {
            expense: 1,
            n: 0,
            item: "las demás",
            who: "EVERYONE_EXCEPT",
            people: ["p2 Bruno"],
          },
        ],
        expenses: [
          {
            ...item,
            // The same lines in another order.
            lines: [
              { ...line("50.00"), n: 1, item: "Lomo" },
              { ...line("36.50"), n: 2, item: "Ají" },
              { ...line("5.00"), n: 3, item: "Pan" },
              { ...line("5.00"), n: 4, item: "Té" },
            ],
          },
        ],
      }),
    );
    const { expenses } = await answerChat(
      turn({
        messages: [{ role: "user", text: "Bruno solo comió el ají" }],
        drafts: [
          {
            description: "Cena",
            spentOn: "2026-12-26",
            amount: "96.50",
            currency: "PEN",
            payerId: ana,
            byItem: true,
            parts: [],
            items: [
              dish("Ají", "36.50"),
              dish("Lomo", "50.00"),
              { ...dish("Pan", "5.00"), who: "ONLY", people: [ana, bruno] },
              { ...dish("Té", "5.00"), who: "EVERYONE_EXCEPT", people: [ana] },
            ],
            told: { payer: true, split: true },
            warnings: [],
          },
        ],
      }),
      context,
      options,
    );
    expect(expenses[0].items).toMatchObject([
      { name: "Ají", who: "ONLY", people: [bruno] },
      { name: "Lomo", who: "EVERYONE_EXCEPT", people: [bruno] },
      { name: "Pan", who: "ONLY", people: [ana] },
      { name: "Té", who: "EVERYONE_EXCEPT", people: [ana, bruno] },
    ]);
  });

  it("aplica solo los ítems que cambian, sin depender de lo que el modelo reescriba", async () => {
    const { calls, options } = provider(() =>
      answer({
        reply: "Listo",
        changes: [
          { expense: 1, n: 2, item: "Lomo", who: "ONLY", people: ["p2 Bruno"] },
          { expense: 1, n: 3, item: "Pan", who: "ONLY", people: ["p9 Otro"] },
          {
            expense: 1,
            n: 4,
            item: "Propina",
            who: "ONLY",
            people: ["p1 Ana"],
          },
          { expense: 1, n: 9, item: "Flan", who: "ONLY", people: ["p1 Ana"] },
          { expense: 2, n: 1, item: "Ají", who: "ONLY", people: ["p2 Bruno"] },
        ],
        expenses: [
          {
            ...item,
            lines: ["36.50", "50.00", "5.00", "5.00"].map((amount, at) => ({
              ...line(amount),
              n: at + 1,
              item: ["AJI", "Lomo", "Pan", "Propina"][at],
              extra: at === 3,
            })),
            // Rewritten badly: it must not matter.
            parts: [
              {
                what: "el resto",
                lines: [],
                amount: null,
                who: "EVERYONE_EXCEPT",
                people: ["p2 Bruno"],
              },
            ],
          },
        ],
      }),
    );
    const dish = (name: string, amount: string, extra = false) => ({
      name,
      amount,
      extra,
      marked: false,
      who: "EVERYONE" as const,
      people: [],
    });
    const { expenses } = await answerChat(
      turn({
        messages: [{ role: "user", text: "El lomo es de Bruno" }],
        drafts: [
          {
            description: "Cena",
            spentOn: "2026-12-26",
            amount: "96.50",
            currency: "PEN",
            payerId: ana,
            byItem: true,
            parts: [],
            items: [
              { ...dish("Ají", "36.50"), who: "ONLY", people: [ana] },
              dish("Lomo", "50.00"),
              dish("Pan", "5.00"),
              dish("Propina", "5.00", true),
            ],
            told: { payer: true, split: false },
            warnings: [],
          },
        ],
      }),
      context,
      options,
    );
    expect(String(calls[0].init.body)).toContain('"changes"');
    expect(expenses[0]).toMatchObject({
      byItem: true,
      told: { split: true },
      items: [
        { name: "Ají", who: "ONLY", people: [ana] },
        { name: "Lomo", who: "ONLY", people: [bruno] },
        // Somebody unknown: the app asks instead of guessing.
        { name: "Pan", who: "ONLY", people: [] },
        { name: "Propina", extra: false, who: "ONLY", people: [ana] },
      ],
    });
  });

  it.each([
    ["El tiramisú fue mío y Persona 10 no tomó limonada", 10, null],
    ["El lomo es de Hugo", 10, null],
    ["Fuimos 10", 10, 10],
    ["en realidad éramos diez", 10, 10],
    ["Hugo y otros 9", 10, 10],
    ["solo Hugo y yo", 2, 2],
    ["faltó contar a uno más", 3, 3],
  ])(
    "«%s» no cambia cuántos son si no lo dice",
    async (text, total, expected) => {
      const { options } = provider(() =>
        answer({
          reply: "Listo",
          group: { new_names: ["Hugo"], removed: [], total },
          expenses: [item],
        }),
      );
      const { group } = await answerChat(
        turn({
          people: [guest],
          messages: [{ role: "user", text }],
          drafts: [
            {
              description: "Cena",
              spentOn: "2026-12-26",
              amount: "96.50",
              currency: "PEN",
              payerId: ana,
              byItem: false,
              parts: [],
              items: [],
              told: { payer: true, split: false },
              warnings: [],
            },
          ],
        }),
        {
          ...context,
          participants: [
            context.participants[0],
            { id: guest, displayName: "Persona 2", managed: true },
          ],
        },
        options,
      );
      expect(group?.total).toBe(expected);
    },
  );

  it("no cambia cómo están escritos ni señalados los ítems ya leídos", async () => {
    const { options } = provider(() =>
      answer({
        reply: "Listo",
        expenses: [
          {
            ...item,
            lines: [
              { ...line("36.50"), n: 1, item: "AJI" },
              { ...line("60.00"), n: 2, item: "Lomo", marked: true },
            ],
            parts: [
              {
                what: "lomo",
                lines: [2],
                amount: null,
                who: "ONLY",
                people: ["p2 Bruno"],
              },
            ],
          },
        ],
      }),
    );
    const kept = (name: string, amount: string, marked: boolean) => ({
      name,
      amount,
      marked,
      extra: false,
      who: "EVERYONE" as const,
      people: [],
    });
    const { expenses } = await answerChat(
      turn({
        drafts: [
          {
            description: "Taxi",
            spentOn: "2026-12-26",
            amount: "96.50",
            currency: "PEN",
            payerId: ana,
            byItem: false,
            parts: [],
            items: [kept("Ají", "36.50", true), kept("Lomo", "60.00", false)],
            told: { payer: true, split: false },
            warnings: [],
          },
        ],
      }),
      context,
      options,
    );
    expect(expenses[0].items).toMatchObject([
      { name: "Ají", marked: true, who: "EVERYONE" },
      { name: "Lomo", marked: false, who: "ONLY", people: [bruno] },
    ]);
  });

  it("reconoce nombres con tilde y no confunde a quien salió del gasto", async () => {
    const { calls, options } = provider(() =>
      answer({
        reply: "Listo, sin Tía Teresa",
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
                people: ["Tia  teresa"],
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
        messages: [{ role: "user", text: "quita a hugo" }],
      }),
      {
        ...context,
        participants: [
          { id: ana, displayName: "Andrés" },
          { id: bruno, displayName: "Tía Teresa", managed: true },
          { id: guest, displayName: "Flaca Hugo", managed: true },
          { id: "hugo", displayName: "Hugo", managed: true },
          { id: "otra", displayName: "Persona ajena", managed: true },
        ],
      },
      options,
    );
    expect(custom(expenses[0])).toEqual({
      [ana]: "35.00",
      [bruno]: "20.00",
      [guest]: "35.00",
    });
    expect(reply).toBe("Listo, sin Tía Teresa");
    const body = String(calls[0].init.body);
    expect(body).toContain("Hugo ya no participa");
    expect(body).not.toContain("Persona ajena");
    // Taking somebody out works the same split out again, without the model.
    expect(custom(expenses[0], [ana, bruno])).toEqual({
      [ana]: "60.00",
      [bruno]: "30.00",
    });
  });

  it("solo envía letras simples en los valores restringidos", async () => {
    const { calls, options } = provider(() =>
      answer({ reply: "Listo", expenses: [] }),
    );
    await answerChat(
      turn(),
      {
        ...context,
        participants: [{ id: ana, displayName: "Tía Íñiga" }],
      },
      options,
    );
    expect(
      JSON.stringify(JSON.parse(String(calls[0].init.body)).tools),
    ).toMatch(/^[\x20-\x7e]*$/);
  });

  it("asigna cada línea a quien la paga y no inventa cuando no se sabe", async () => {
    const lines = [
      { ...line("30.00"), n: 1, item: "Pulpo" },
      { ...line("40.00"), n: 2, item: "Lomo" },
      { ...line("26.50"), n: 3, item: "Chicha" },
      { ...line("0.00"), n: 4, item: "Cortesía" },
    ];
    const part = (over: object) => ({
      what: "",
      lines: [],
      amount: null,
      who: "ONLY",
      people: [],
      ...over,
    });
    const rest = part({ who: "EVERYONE" });
    const { options } = provider(() =>
      answer({
        reply: "Listo",
        expenses: [
          [part({ lines: [2], people: ["p2 Bruno"] }), rest],
          // The price alone points to the line, when only one costs that.
          [part({ amount: "40", people: ["p2 Bruno"] }), rest],
          // Two units of the same line, one each.
          [
            part({ lines: [2], people: ["p2 Bruno"] }),
            part({ lines: [2], people: ["p1 Ana"] }),
            rest,
          ],
          // Somebody it cannot tell: nobody is charged.
          [part({ lines: [2], people: ["p9 Rita"] }), rest],
          [part({ lines: [1, 2, 3], who: "EVERYONE" })],
          // An amount that is no line: it is shared by amounts.
          [part({ amount: "20", people: ["p2 Bruno"] }), rest],
        ].map((parts) => ({ ...item, lines, parts })),
      }),
    );
    const { expenses } = await answerChat(turn(), context, options);
    expect(expenses.map((value) => value.items.length)).toEqual(
      expenses.map(() => 3),
    );
    expect(
      expenses.map(({ byItem, items }) => byItem && items[1].people),
    ).toEqual([[bruno], [bruno], [bruno, ana], [], false, false]);
    expect(custom(expenses[0])).toEqual({
      [ana]: "18.80",
      [bruno]: "58.90",
      [guest]: "18.80",
    });
    expect(custom(expenses[4])).toBeNull();
    expect(custom(expenses[5])).toEqual({
      [ana]: "25.50",
      [bruno]: "45.50",
      [guest]: "25.50",
    });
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
    expect(custom(expenses[0])).toEqual({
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
    expect(custom(next.expenses[0])).toEqual(custom(expenses[0]));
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
    expect(chatShares(expenses[0], [ana, guest]).beneficiaries).toEqual([
      ana,
      guest,
    ]);
    const body = String(calls[0].init.body);
    expect(body).toContain("Invitada");
    expect(body).not.toContain("Bruno");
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
      warnings: ["NON_EXPENSE_MOVEMENT"],
    });
    expect(custom(expenses[0])).toEqual({ [ana]: "" });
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
    expect(expenses.map((value) => custom(value))).toEqual([
      { [ana]: "46.16", [bruno]: "46.17", [guest]: "4.17" },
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
    const { expenses } = await answerChat(turn(), context, options);
    // The exact cents are left for the end, not rounded part by part.
    expect(custom(expenses[0])).toEqual({
      [ana]: "42.20",
      [guest]: "42.20",
      [bruno]: "12.10",
    });
    expect(expenses[0].warnings).toEqual([]);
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
    expect(custom(kept.expenses[0])).toEqual({
      [ana]: "",
      [bruno]: "",
      [guest]: "",
    });
    expect(kept.expenses[0].warnings).toEqual(["INCONSISTENT_TOTALS"]);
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
              items: [],
              byItem: false,
              parts: [
                { what: "su parte", amount: "5", who: "ONLY", people: [ana] },
                {
                  what: "su parte",
                  amount: "15",
                  who: "ONLY",
                  people: [bruno],
                },
              ],
              told: { payer: false, split: true },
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
      '{\\"what\\":\\"su parte\\",\\"amount\\":\\"15\\",\\"who\\":\\"ONLY\\",\\"people\\":[\\"p2 Bruno\\"],\\"lines\\":[]}',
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

  it("lee una parte de los archivos y dice de cuáles sale cada gasto", async () => {
    const data = Buffer.from("Taxi;10").toString("base64");
    const file = (n: number) => ({
      n,
      name: `n${n}.csv`,
      kind: "text" as const,
      data,
    });
    const { calls, options } = provider(() =>
      answer({
        reply: "Listo.",
        left_out: "No registré un abono.",
        expenses: [{ ...item, files: [7, 5, 7, 99] }, item],
      }),
    );
    const result = await answerChat(
      turn({ files: [file(5), file(7)], reading: "part" }),
      context,
      options,
    );
    expect(result.reply).toBe("No registré un abono.");
    // A number that was not attached does not count.
    expect(result.expenses.map((expense) => expense.files)).toEqual([
      [5, 7],
      undefined,
    ]);
    const body = String(calls[0].init.body);
    expect(body).toContain('Archivo 7: \\"n7.csv\\"');
    expect(body).toContain("left_out");
    expect(body).not.toContain("read_again");
  });

  it("de los ya leídos solo envía el nombre y puede pedir uno otra vez", async () => {
    const { calls, options } = provider(() =>
      answer({ reply: "Lo reviso", read_again: [2, 9], expenses: [] }),
    );
    const drafts = [
      {
        description: "Cena",
        spentOn: "2026-12-26",
        amount: "96.50",
        currency: "PEN" as const,
        payerId: ana,
        items: [],
        byItem: false,
        parts: [],
        told: { payer: true, split: true },
        warnings: [],
        files: [2],
      },
    ];
    const result = await answerChat(
      turn({ drafts, earlier: [{ n: 2, name: "boleta.jpg" }] }),
      context,
      options,
    );
    expect(result.readAgain).toEqual([2]);
    const body = String(calls[0].init.body);
    expect(body).toContain("boleta.jpg");
    expect(body).toContain("read_again");
  });

  it("limita los archivos ya leídos y la forma de leer", () => {
    const earlier = Array.from({ length: 201 }, (_, n) => ({
      n: n + 1,
      name: "a",
    }));
    expect(() => parseChatRequest({ ...turn(), earlier })).toThrow();
    expect(() => parseChatRequest({ ...turn(), reading: "otra" })).toThrow();
    expect(
      parseChatRequest({ ...turn(), earlier: earlier.slice(1) }).earlier,
    ).toHaveLength(200);
  });
});
