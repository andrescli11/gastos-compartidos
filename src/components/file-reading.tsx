"use client";
import { suggestName } from "@/domain/expense-source";
import { CheckIcon, WarningIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import {
  CHAT_LIMITS,
  gatherGroup,
  type ChatExpense,
  type ChatGroup,
  type ChatMessage,
  type ChatReply,
  type ChatRequest,
} from "@/domain/expense-chat";
import {
  cutReceipts,
  groupFiles,
  readingSummary,
  type Attached,
} from "@/domain/file-reading";
import { formatMoney, parseMoney } from "@/domain/money";
import {
  fileBytes,
  fileLabel,
  Thumbnails,
  type ReadFile,
} from "./attached-files";
import { shortDate } from "./expense-guide";
import styles from "./expense-chat.module.css";

type Found = {
  id: string;
  files: number[];
  incomplete: boolean;
  expense: ChatExpense;
};
type Sized = ReadFile & { bytes: number };
export type Reading = {
  read: ReadFile[];
  expenses: ChatExpense[];
  group?: ChatGroup;
  text: string;
};
type Run = {
  files: Sized[];
  done: Sized[][];
  failed: Sized[][];
  found: Found[];
  doubts: string[];
  group: ChatGroup;
  reason: string;
  joining: boolean;
  /** «Dejar de leer?» is on screen: nothing new starts meanwhile. */
  asking: boolean;
  phase: "reading" | "failed";
  /** Nothing else has to be read. */
  over: "" | "keep" | "discard";
  stop: AbortController;
  wake: (() => void)[];
};
/** How many groups are read at the same time. */
const lanes = 3;

/** Reads many files in several requests and gathers what they say. */
export function useFileReading(
  onRead: (turn: ChatRequest, signal: AbortSignal) => Promise<ChatReply>,
) {
  const run = useRef<Run | null>(null);
  const [view, setView] = useState<Run | null>(null);
  const show = () => setView(run.current && { ...run.current });
  useEffect(
    () => () => {
      run.current?.stop.abort();
      run.current = null;
    },
    [],
  );
  function wake(state: Run) {
    for (const go of state.wake.splice(0)) go();
    show();
  }
  /** Waits until what is on screen is answered. */
  async function answered(state: Run) {
    while (!state.over && (state.asking || state.phase === "failed"))
      await new Promise<void>((resolve) => state.wake.push(resolve));
  }
  async function pool<T>(state: Run, list: T[], work: (item: T) => unknown) {
    const queue = [...list];
    await Promise.all(
      Array.from({ length: lanes }, async () => {
        for (;;) {
          await answered(state);
          const item = queue.shift();
          if (!item || state.over) return;
          await work(item);
          show();
        }
      }),
    );
  }
  const take = (state: Run, reply: ChatReply, files: Sized[]): Found[] =>
    gatherGroup(reply.expenses, reply.group, state.group).map((expense) => {
      const from = expense.files?.length
        ? expense.files
        : files.length === 1
          ? [files[0].n]
          : [];
      return {
        id: crypto.randomUUID(),
        files: from,
        incomplete:
          !expense.amount || expense.warnings.includes("INCONSISTENT_TOTALS"),
        expense: from.length ? { ...expense, files: from } : expense,
      };
    });
  /** Null when the person discards it. */
  async function start(
    attached: ReadFile[],
    messages: ChatMessage[],
  ): Promise<Reading | null> {
    const files = attached.map((file) => ({ ...file, bytes: fileBytes(file) }));
    const state: Run = {
      files,
      done: [],
      failed: [],
      found: [],
      doubts: [],
      group: { total: null, names: [], removed: [] },
      reason: "",
      joining: false,
      asking: false,
      phase: "reading",
      over: "",
      stop: new AbortController(),
      wake: [],
    };
    run.current = state;
    show();
    const ask = (group: Sized[], reading: "part" | "join") =>
      onRead(
        {
          messages,
          drafts: [],
          files: group.map(({ n, name, kind, data }) => ({
            n,
            name,
            kind,
            data,
          })),
          reading,
        },
        state.stop.signal,
      );
    let groups = groupFiles(files, {
      files: CHAT_LIMITS.group,
      bytes: CHAT_LIMITS.bytes,
    });
    for (;;) {
      await pool(state, groups, async (group) => {
        try {
          const reply = await ask(group, "part");
          if (state.over) return;
          const found = take(state, reply, group);
          if (state.found.length + found.length > 200)
            throw new Error("Puedes registrar hasta 200 gastos a la vez.");
          state.found.push(...found);
          state.done.push(group);
          state.doubts.push(reply.reply);
        } catch (cause) {
          if (state.over) return;
          state.reason = (cause as Error).message;
          state.failed.push(group);
        }
      });
      await answered(state);
      if (state.over || !state.failed.length) break;
      state.phase = "failed";
      show();
      await answered(state);
      if (state.over) break;
      // Smaller groups, in case it was too much at once.
      groups = groupFiles(
        state.failed.flat().sort((one, other) => one.n - other.n),
        { files: 2, bytes: CHAT_LIMITS.bytes },
      );
      state.failed = [];
    }
    state.done.sort((one, other) => one[0].n - other[0].n);
    if (!state.over) {
      const cuts = cutReceipts(state.done, state.found).filter(({ files }) => {
        const group = state.files.filter((file) => files.includes(file.n));
        return (
          group.length <= CHAT_LIMITS.files &&
          group.reduce((sum, file) => sum + file.bytes, 0) <= CHAT_LIMITS.bytes
        );
      });
      state.joining = cuts.length > 0;
      show();
      await pool(state, cuts, async (cut) => {
        const group = state.files.filter((file) => cut.files.includes(file.n));
        try {
          const reply = await ask(group, "join");
          if (state.over || !reply.expenses.length) return;
          state.found = [
            ...state.found.filter(({ id }) => !cut.ids.includes(id)),
            ...take(state, reply, group),
          ];
        } catch {
          // Both halves stay, each marked as incomplete.
        }
      });
      await answered(state);
    }
    // What was read stays on screen until it is in the form: see `close`.
    run.current = null;
    state.stop.abort();
    if (state.over === "discard") return null;
    const read = state.done.flat();
    const first = (found: Found) => found.files[0] ?? Infinity;
    const found = [...state.found].sort((one, other) =>
      first(one) === first(other) ? 0 : first(one) < first(other) ? -1 : 1,
    );
    const { total, names, removed } = state.group;
    return {
      read,
      expenses: found.map(({ expense }) => expense),
      ...(total !== null || names.length || removed.length
        ? { group: state.group }
        : {}),
      text: readingSummary({
        read: read as Attached[],
        total: files.length,
        found,
        doubts: state.doubts,
      }).slice(0, CHAT_LIMITS.message),
    };
  }
  const act = (change: (state: Run) => void) => () => {
    if (!run.current) return;
    change(run.current);
    wake(run.current);
  };
  return {
    view,
    start,
    close: () => setView(null),
    ask: act((state) => (state.asking = true)),
    resume: act((state) => (state.asking = false)),
    retry: act((state) => (state.phase = "reading")),
    keep: act((state) => {
      state.over = "keep";
      state.stop.abort();
    }),
    discard: act((state) => {
      state.over = "discard";
      state.stop.abort();
    }),
  };
}

const words = "Un Dos Tres Cuatro Cinco Seis Siete Ocho Nueve Diez".split(" ");
const expenses = (count: number) =>
  count === 1 ? "1 gasto" : `${count} gastos`;

export function ReadingPanel({
  reading,
  onDiscard,
}: {
  reading: ReturnType<typeof useFileReading>;
  onDiscard: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const run = reading.view;
  const step = !run ? "" : run.asking ? "asking" : run.phase;
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, [step]);
  if (!run) return null;
  const total = run.files.length;
  const read = run.done.flat().length;
  const failed = run.failed.flat().sort((one, other) => one.n - other.n);
  const heading = (text: string) => (
    <h3 ref={title} tabIndex={-1}>
      {text}
    </h3>
  );
  const bar = (
    <div
      className={styles.bar}
      role="progressbar"
      aria-label="Archivos leídos"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={read}
    >
      {/* Integer per cent, only for the width. */}
      <div style={{ width: `${Math.floor((read * 100) / total)}%` }} />
    </div>
  );
  const latest = [...run.found].reverse();
  const visible = 5;
  return (
    <div className={styles.special}>
      <div className={styles.special}>
        <p className={`${styles.user} ${styles.wide}`}>{total} archivos</p>
        <section className={styles.panel}>
          {step === "asking" ? (
            <>
              {heading("¿Dejar de leer?")}
              <p>
                Ya se {read === 1 ? "leyó" : "leyeron"} {read} de {total}{" "}
                archivos y hay {expenses(run.found.length)}{" "}
                {run.found.length === 1 ? "encontrado" : "encontrados"}. Nada se
                ha guardado todavía.
              </p>
              <button
                type="button"
                className={styles.primary}
                onClick={reading.resume}
              >
                Seguir leyendo
              </button>
              {run.found.length ? (
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={reading.keep}
                >
                  {run.found.length === 1
                    ? "Quedarme con ese gasto"
                    : `Quedarme con esos ${run.found.length} gastos`}
                </button>
              ) : null}
              <button type="button" className={styles.link} onClick={onDiscard}>
                Descartar todo
              </button>
            </>
          ) : step === "failed" ? (
            <>
              {heading(`Leí ${read} de ${total} archivos`)}
              {bar}
              <p role="status" className={styles.warning}>
                <WarningIcon size={20} aria-hidden="true" />
                <span>
                  {failed.length === 1
                    ? "Un archivo no se pudo leer."
                    : `${words[failed.length - 1] ?? failed.length} archivos no se pudieron leer.`}
                  {read ? " Lo demás está a salvo." : ""}
                  {run.reason ? ` ${run.reason}` : ""}
                </span>
              </p>
              <Thumbnails files={failed} label="Archivos sin leer" />
              <button
                type="button"
                className={styles.primary}
                onClick={reading.retry}
              >
                {failed.length === 1
                  ? "Intentar con ese archivo"
                  : `Intentar con esos ${failed.length}`}
              </button>
              <button
                type="button"
                className={styles.secondary}
                onClick={read ? reading.keep : reading.discard}
              >
                {!read
                  ? "Volver"
                  : failed.length === 1
                    ? "Seguir sin él"
                    : "Seguir sin ellos"}
              </button>
            </>
          ) : (
            <>
              {heading(`Leyendo ${read} de ${total} archivos`)}
              {bar}
              <p>
                {run.joining
                  ? "Reviso si alguna boleta quedó en dos fotos. Falta poco."
                  : "Mantén esta ventana abierta. Los gastos aparecen a medida que los lee."}
              </p>
              <button
                type="button"
                className={styles.secondary}
                onClick={reading.ask}
              >
                Detener
              </button>
            </>
          )}
        </section>
      </div>
      {step !== "asking" && latest.length ? (
        <section className={`${styles.panel} ${styles.found}`}>
          <h4 role="status">
            {expenses(latest.length)}{" "}
            {latest.length === 1 ? "encontrado" : "encontrados"}
          </h4>
          <ul>
            {latest.slice(0, visible).map(({ id, files, expense }) => {
              const file = run.files.find((one) => one.n === files[0]);
              let amount = expense.amount || "—";
              try {
                if (expense.currency)
                  amount = formatMoney(
                    parseMoney(expense.amount),
                    expense.currency,
                  );
              } catch {}
              return (
                <li key={id}>
                  <span className={styles.check}>
                    <CheckIcon size={16} weight="bold" aria-hidden="true" />
                  </span>
                  <span>
                    <strong>
                      {suggestName(
                        { ...expense, what: expense.description },
                        [],
                      )}
                    </strong>
                    <span>
                      {[
                        expense.spentOn
                          ? shortDate(expense.spentOn)
                          : "sin fecha",
                        ...(file ? [fileLabel(file)] : []),
                      ].join(" · ")}
                    </span>
                  </span>
                  <span>{amount}</span>
                </li>
              );
            })}
          </ul>
          {latest.length > visible ? (
            <p>y {latest.length - visible} más</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
