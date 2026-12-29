"use client";
import { CheckCircleIcon } from "@phosphor-icons/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  chosenAmount,
  chosenItems,
  invitedShares,
  joinWords,
  type Invite,
} from "@/domain/invite";
import { itemDetail } from "@/domain/expense-items";
import { LoginForm } from "./pin-login";
import {
  cents,
  money,
  MyShare,
  Option,
  paidLine,
  plain,
  startingShare,
  symbol,
} from "./split-parts";
import { message, usersApi, UsersError } from "./users-client";
import styles from "./reparto.module.css";

type Seen = Invite & {
  mine: boolean;
  session: string | null;
  known: boolean;
  expenseId?: string;
  closed?: undefined;
};
type Closed = { closed: "saved" | "expired" | "cancelled"; owner: string };
type Answer = { invite: Seen | Closed | null; csrfToken?: string };

/** What tells this device from others; there is no account behind it. */
const newKey = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace("=", "");
const spot = (token: string) =>
  "gastos-compartidos:reparto:" + token.slice(0, 16);

export default function SplitGuest() {
  const [token, setToken] = useState("");
  const [invite, setInvite] = useState<Answer["invite"] | undefined>(undefined);
  const [csrf, setCsrf] = useState("");
  const [step, setStep] = useState<
    "" | "login" | "other" | "put" | "choose" | "out"
  >("");
  const [name, setName] = useState("");
  const [mine, setMine] = useState<number[] | string>([]);
  const [put, setPut] = useState<{ yes: boolean; text: string }>({
    yes: false,
    text: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const key = useRef<string | undefined>(undefined);
  const title = useRef<HTMLHeadingElement>(null);

  const accept = useCallback((answer: Answer) => {
    setInvite(answer.invite);
    setCsrf(answer.csrfToken ?? "");
    return answer;
  }, []);
  const view = useCallback(
    async (value: string) =>
      usersApi<Answer>("/api/unirse", {
        operation: "view",
        token: value,
        ...(key.current ? { key: key.current } : {}),
      }),
    [],
  );
  useEffect(() => {
    let active = true;
    // After «#», so it never reaches the logs of the server.
    const value = window.location.hash.slice(1);
    try {
      key.current = localStorage.getItem(spot(value)) ?? undefined;
    } catch {
      // Without storage it is asked again.
    }
    void view(value)
      .then((answer) => {
        if (!active) return;
        setToken(value);
        accept(answer);
      })
      .catch((cause) => {
        if (!active) return;
        setInvite(null);
        if (!(cause instanceof UsersError && [400, 401].includes(cause.status)))
          setError(message(cause));
      });
    return () => {
      active = false;
    };
  }, [accept, view]);
  const seen = invite && !invite.closed ? invite : null;
  const known = !!seen?.known;
  const own = !!seen?.mine;
  useEffect(() => {
    if (own && seen?.expenseId)
      window.location.replace("/reparto?gasto=" + seen.expenseId);
  }, [own, seen?.expenseId]);
  // What the others say, while this page is being looked at.
  useEffect(() => {
    if (!known || !token) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && !busy)
        void view(token)
          .then(accept)
          .catch(() => {});
    }, 6000);
    return () => clearInterval(timer);
  }, [known, token, busy, view, accept]);
  useEffect(() => {
    title.current?.focus();
  }, [step, known]);

  async function send(body: object, asGuest = false) {
    setBusy(true);
    setError("");
    try {
      return accept(
        await usersApi<Answer>(
          "/api/unirse",
          { token, ...(key.current ? { key: key.current } : {}), ...body },
          asGuest ? undefined : csrf || undefined,
        ),
      );
    } catch (cause) {
      setError(message(cause));
      // Somebody may have taken part of it, or it was closed meanwhile.
      if (cause instanceof UsersError && cause.status === 409)
        await view(token)
          .then(accept)
          .catch(() => {});
      return null;
    } finally {
      setBusy(false);
    }
  }
  function joined(answer: Answer | null) {
    const now = answer?.invite;
    if (!now || now.closed) return;
    const me = now.list.find((person) => person.me);
    setMine(startingShare(now));
    setStep(me?.putState === "confirmed" ? "choose" : "put");
  }
  async function join(event: FormEvent) {
    event.preventDefault();
    key.current ??= newKey();
    const answer = await send(
      { operation: "join", key: key.current, name: name.trim() },
      true,
    );
    if (!answer) {
      if (!known) key.current = undefined;
      return;
    }
    try {
      localStorage.setItem(spot(token), key.current);
    } catch {
      // It still works until the page is closed.
    }
    joined(answer);
  }
  async function entered() {
    setBusy(true);
    try {
      const answer = accept(await view(token));
      const now = answer.invite;
      if (!now || now.closed || now.mine) return;
      if (now.known) setStep("");
      else {
        const result = await usersApi<Answer>(
          "/api/unirse",
          { operation: "join", token },
          answer.csrfToken,
        );
        joined(accept(result));
      }
    } catch (cause) {
      setStep("");
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  const page = (children: ReactNode, wide = false) => (
    <main className={styles.guest}>
      <div className={`${styles.sheet} ${wide ? "" : styles.narrow}`}>
        <p className={styles.brand}>Gastos compartidos</p>
        {children}
      </div>
    </main>
  );
  const head = (text: string, detail?: ReactNode) => (
    <div className={styles.head}>
      <h1 ref={title} tabIndex={-1}>
        {text}
      </h1>
      {detail ? <p>{detail}</p> : null}
    </div>
  );
  const wrong = error ? (
    <p className={styles.error} role="alert">
      {error}
    </p>
  ) : null;
  if (invite === undefined || own) return page(<p role="status">Cargando…</p>);
  if (invite === null)
    return page(
      <>
        {head(error ? "No se pudo abrir el gasto" : "Este enlace no funciona")}
        <div className={styles.stack}>
          <p>
            {error ||
              "Puede estar incompleto o haber vencido. Pídele a quien te invitó que lo comparta de nuevo."}
          </p>
          {error ? (
            <button type="button" onClick={() => window.location.reload()}>
              Intentar de nuevo
            </button>
          ) : null}
        </div>
      </>,
    );
  if (invite.closed)
    return page(
      <>
        {head(
          invite.closed === "saved"
            ? "Este reparto ya terminó"
            : invite.closed === "expired"
              ? "Este enlace venció"
              : "Este reparto se canceló",
        )}
        <div className={styles.stack}>
          <p>
            {invite.closed === "saved"
              ? `${invite.owner} guardó el reparto y el enlace ya no acepta cambios.`
              : `El enlace de ${invite.owner} ya no acepta cambios.`}
          </p>
          <p className={styles.soft}>
            Si faltó tu parte, avísale a {invite.owner}: puede corregir el
            gasto.
          </p>
          <a className={styles.secondary} href="/entrar">
            Entrar con mi usuario
          </a>
        </div>
      </>,
    );
  const { expense, list, owner } = invite;
  const me = list.find((person) => person.me);
  const money_ = (minor: string | bigint) => money(minor, expense.currency);
  const top = () => head(expense.description, paidLine(invite));

  if (!known || !me) {
    if (step === "login")
      return page(
        <>
          {head(expense.description, "Entra con tu usuario para unirte.")}
          {wrong}
          <LoginForm onDone={() => void entered()} />
          <button
            type="button"
            className={styles.link}
            onClick={() => setStep("other")}
          >
            Seguir sin cuenta
          </button>
        </>,
      );
    if (invite.people && list.length >= invite.people && !me)
      return page(
        <>
          {top()}
          <div className={styles.stack}>
            <p className={styles.warning}>
              <strong>Ya se unieron las {invite.people} personas.</strong>{" "}
              Pídele a {owner} que aumente la cantidad y vuelve a intentarlo.
            </p>
            {wrong}
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void view(token)
                  .then(accept)
                  .catch((cause) => setError(message(cause)))
                  .finally(() => setBusy(false));
              }}
            >
              Intentar de nuevo
            </button>
            <p className={styles.soft}>
              ¿Ya te habías unido? Abre el enlace en el mismo teléfono que
              usaste.
            </p>
          </div>
        </>,
      );
    if (step === "out")
      return page(
        <>
          {top()}
          <div className={styles.stack}>
            <p role="status">Listo, ya no participas en este gasto.</p>
            <button type="button" onClick={() => setStep("")}>
              Volver a unirme
            </button>
          </div>
        </>,
      );
    if (invite.session && step !== "other")
      return page(
        <>
          {top()}
          <div className={styles.stack}>
            <p>{owner} te invita a indicar tu parte. Solo verás este gasto.</p>
            {wrong}
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() => void send({ operation: "join" }).then(joined)}
            >
              {busy ? "Uniéndote…" : `Unirme como ${invite.session}`}
            </button>
            <p className={styles.soft}>
              El gasto aparecerá en tu cuenta cuando {owner} guarde el reparto.
            </p>
            <button
              type="button"
              className={styles.link}
              disabled={busy}
              onClick={() => setStep("other")}
            >
              No soy {invite.session}
            </button>
          </div>
        </>,
      );
    return page(
      <>
        {top()}
        <form className={styles.stack} onSubmit={join}>
          <p>{owner} te invita a indicar tu parte. Solo verás este gasto.</p>
          <label className={styles.field}>
            ¿Cómo te llamas?
            <input
              value={name}
              maxLength={60}
              autoComplete="given-name"
              required
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {wrong}
          <button
            type="submit"
            className={styles.primary}
            disabled={busy || !name.trim()}
          >
            {busy ? "Uniéndote…" : "Unirme"}
          </button>
          <p className={styles.soft}>Sin crear una cuenta.</p>
          <div className={styles.actions}>
            <p>¿Ya usas Gastos compartidos?</p>
            <button
              type="button"
              disabled={busy}
              onClick={() => setStep("login")}
            >
              Entrar con mi usuario
            </button>
          </div>
        </form>
      </>,
    );
  }

  if (invite.state === "saved") {
    const debts = me.debts ?? [];
    return page(
      <>
        <CheckCircleIcon size={40} weight="fill" aria-hidden="true" />
        {head("Reparto terminado", expense.description)}
        <div className={styles.stack}>
          <div className={styles.box}>
            {debts.length ? (
              debts.map((debt, index) => (
                <p key={index} className={styles.row}>
                  <strong>
                    {debt.fromMe
                      ? `Le debes a ${debt.other}`
                      : `${debt.other} te debe`}
                  </strong>
                  <strong>{money_(debt.amountMinor)}</strong>
                </p>
              ))
            ) : (
              <p>
                <strong>No le debes nada a nadie por este gasto.</strong>
              </p>
            )}
            <p className={styles.row}>
              <span>Tu parte</span>
              <span>{money_(me.shareMinor ?? "0")}</span>
            </p>
          </div>
          <p className={styles.soft}>
            Si algo no está bien, avísale a {owner}: puede corregir el gasto.
          </p>
        </div>
      </>,
    );
  }

  if (step === "put") {
    const amount = cents(put.text);
    const over = amount !== null && amount >= BigInt(expense.amountMinor);
    return page(
      <>
        {top()}
        <div className={styles.stack}>
          <fieldset disabled={busy}>
            <legend>¿Pusiste dinero en esta cuenta?</legend>
            <Option
              group="puso"
              checked={!put.yes}
              title="No"
              onChange={() => setPut({ ...put, yes: false })}
            />
            <Option
              group="puso"
              checked={put.yes}
              title="Sí, puse una parte"
              onChange={() => setPut({ ...put, yes: true })}
            />
          </fieldset>
          {put.yes ? (
            <>
              <label className={`${styles.field} ${styles.big}`}>
                ¿Cuánto pusiste? ({symbol(expense.currency)})
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  value={put.text}
                  disabled={busy}
                  onChange={(event) =>
                    setPut({ yes: true, text: event.target.value })
                  }
                />
              </label>
              <p className={styles.soft}>
                {over
                  ? `Debe ser menos que el total, ${money_(expense.amountMinor)}.`
                  : `${owner} lo confirmará antes de que cuente.`}
              </p>
            </>
          ) : null}
          {wrong}
          <button
            type="button"
            className={styles.primary}
            disabled={busy || (put.yes && (!amount || over))}
            onClick={() => {
              const value = put.yes ? amount!.toString() : null;
              const next = invite.mode === "equal" || me.ready ? "" : "choose";
              if (value === (me.putMinor ?? null)) setStep(next);
              else
                void send({ operation: "choose", putMinor: value }).then(
                  (answer) => answer && setStep(next),
                );
            }}
          >
            Continuar
          </button>
        </div>
      </>,
    );
  }
  const putLine =
    me.putState === "confirmed" ? (
      <p className={styles.soft}>
        {owner} confirmó que pusiste {money_(me.putMinor!)}.
      </p>
    ) : (
      <>
        {me.putState ? (
          <p className={styles.soft}>
            {me.putState === "said"
              ? `Dijiste que pusiste ${money_(me.putMinor!)}. Falta que ${owner} lo confirme.`
              : `${owner} indicó que no es correcto que hayas puesto ${money_(me.putMinor!)}. Conversen antes de cambiarlo.`}
          </p>
        ) : null}
        <button
          type="button"
          className={styles.link}
          onClick={() => {
            setPut({
              yes: !!me.putMinor,
              text: me.putMinor ? plain(me.putMinor) : "",
            });
            setStep("put");
          }}
        >
          {me.putState ? "Cambiar lo que puse" : "Puse dinero en esta cuenta"}
        </button>
      </>
    );
  const leave =
    me.putState !== "confirmed" ? (
      <button
        type="button"
        className={styles.link}
        disabled={busy}
        onClick={() =>
          void send({ operation: "choose", leave: true }).then((answer) => {
            if (!answer) return;
            try {
              localStorage.removeItem(spot(token));
            } catch {}
            key.current = undefined;
            setStep("out");
          })
        }
      >
        No participé en este gasto
      </button>
    ) : null;
  const back = (
    <p className={styles.soft}>
      Para volver, abre el mismo enlace en este teléfono.
    </p>
  );
  const { shares, items } = invitedShares(invite);
  const part = shares.get(me.id) ?? 0n;

  if (invite.mode === "equal") {
    const absent = (invite.people ?? 0) - list.length;
    const total = BigInt(expense.amountMinor);
    return page(
      <>
        {head(`Listo, ${me.name}`, `${expense.description} · Partes iguales`)}
        <div className={styles.stack}>
          <div className={styles.box} aria-live="polite">
            <p className={styles.row}>
              <strong>Tu parte{invite.people ? "" : " por ahora"}</strong>
              <strong>{money_(part)}</strong>
            </p>
            <p className={styles.soft}>
              {invite.people
                ? `${money_(total)} entre ${invite.people} personas. Se unieron ${list.length} de ${invite.people}.`
                : `${money_(total)} entre ${list.length} ${list.length === 1 ? "persona" : "personas"}.`}
            </p>
          </div>
          <p>
            {invite.people
              ? absent > 0
                ? `No tienes que hacer nada más. ${owner} guardará el reparto cuando estén todos.`
                : `Ya están todos. Falta que ${owner} guarde el reparto.`
              : `Baja si se une alguien más: entre ${list.length + 1} serían ${money_(total / BigInt(list.length + 1))}.`}
          </p>
          {wrong}
          {putLine}
          {leave}
          {back}
        </div>
      </>,
    );
  }
  if (step === "choose" || !me.ready)
    return page(
      <>
        {top()}
        {wrong}
        <MyShare
          invite={invite}
          value={
            mine.length || step === "choose" ? mine : startingShare(invite)
          }
          onChange={(value) => {
            setMine(value);
            setStep("choose");
          }}
          busy={busy}
          onDone={(choice) =>
            void send({ operation: "choose", choice, ready: true }).then(
              (answer) => answer && setStep(""),
            )
          }
        />
        {putLine}
        {leave}
      </>,
      invite.mode === "items",
    );
  return page(
    <>
      {head(`Listo, ${me.name}`, expense.description)}
      <div className={styles.stack}>
        <div className={styles.box}>
          <p className={styles.row}>
            <strong>Tu parte{items ? " por ahora" : ""}</strong>
            <strong>{money_(part)}</strong>
          </p>
          {items
            ? itemDetail(items, me.id, part).map((line, index) => (
                <p key={index} className={styles.row}>
                  <span>{line.name}</span>
                  <span>
                    {line.amountMinor < 0n ? "−" : ""}
                    {money_(
                      line.amountMinor < 0n
                        ? -line.amountMinor
                        : line.amountMinor,
                    )}
                  </span>
                </p>
              ))
            : null}
        </div>
        <p>
          {items && chosenItems(me).length
            ? `Puede cambiar si alguien más marca lo mismo que tú. ${owner} guardará el reparto cuando estén todos.`
            : `Falta que ${owner} guarde el reparto.`}
        </p>
        {wrong}
        <button
          type="button"
          onClick={() => {
            setMine(startingShare(invite));
            setStep("choose");
          }}
        >
          {invite.mode === "items"
            ? "Cambiar lo que marqué"
            : `Cambiar mi monto (${money_(chosenAmount(me))})`}
        </button>
        {putLine}
        {list.length > 1 ? (
          <p className={styles.soft}>
            Se unieron{" "}
            {joinWords(list.map((one) => (one.me ? "tú" : one.name)))}.
          </p>
        ) : null}
        {back}
      </div>
    </>,
  );
}
