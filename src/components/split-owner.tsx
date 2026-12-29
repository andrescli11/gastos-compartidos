"use client";
import { CaretRightIcon, CopyIcon, ExportIcon } from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  chosenAmount,
  chosenItems,
  confirmedPuts,
  extrasOf,
  invitedShares,
  inviteModes,
  joinWords,
  type InvitePerson,
  type OwnInvite,
  type Rest,
} from "@/domain/invite";
import { debtsOf } from "@/domain/payers";
import InviteOptions, { PeopleStepper } from "./invite-options";
import { WhoOwes } from "./paid-by";
import {
  had,
  money,
  MyShare,
  named,
  Option,
  PersonLine,
  plain,
  QrCode,
  startingShare,
} from "./split-parts";
import { message, usersApi, UsersError } from "./users-client";
import styles from "./reparto.module.css";

type Open = OwnInvite & { token?: string; url?: string };
type None = { state: "none"; expense: OwnInvite["expense"] };
type Place = "here" | "add" | "new" | "personal";
type Step =
  | "link"
  | "track"
  | "mine"
  | "rest"
  | "same"
  | "review"
  | "where"
  | Exclude<Place, "here">
  | "count"
  | "cancel";
/** Who somebody without a user is: a contact, or a new one with its name. */
type Who = { as: string } | { name: string };

export default function SplitOwner({ expense }: { expense: string }) {
  const [invite, setInvite] = useState<Open | None | null | undefined>();
  const router = useRouter();
  const [csrf, setCsrf] = useState("");
  const [step, setStep] = useState<Step>("link");
  const [rest, setRest] = useState<Rest>(null);
  const [who, setWho] = useState<Record<string, Who>>({});
  const [mine, setMine] = useState<number[] | string>([]);
  const [count, setCount] = useState(2);
  const [spaceName, setSpaceName] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  /** The same one when the answer was lost and it is tried again. */
  const operation = useRef("");
  const path = "/api/repartos?gasto=" + encodeURIComponent(expense);

  const load = useCallback(
    async () =>
      usersApi<{ invite: Open | None | null; csrfToken: string }>(path),
    [path],
  );
  useEffect(() => {
    let active = true;
    void load()
      .then((answer) => {
        if (!active) return;
        setInvite(answer.invite);
        setCsrf(answer.csrfToken);
        // Back here to see who has joined, not to share it again.
        if (
          answer.invite?.state === "open" &&
          answer.invite.list.some((person) => !person.owner && person.joined)
        )
          setStep("track");
      })
      .catch((cause) => {
        if (!active) return;
        if (cause instanceof UsersError && cause.status === 401)
          window.location.replace("/entrar");
        else {
          setInvite(null);
          if (!(cause instanceof UsersError && cause.status === 400))
            setError(message(cause));
        }
      });
    return () => {
      active = false;
    };
  }, [load]);
  const open = invite?.state === "open" && !invite.expired;
  const watching = open && ["link", "track", "count"].includes(step);
  useEffect(() => {
    if (!watching || busy) return;
    let active = true;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible")
        void load()
          .then((answer) => active && setInvite(answer.invite))
          .catch(() => {});
    }, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [watching, busy, load]);
  const shown = useRef("");
  useEffect(() => {
    // Not when it opens: the page is read from the top.
    if (shown.current && shown.current !== step) title.current?.focus();
    shown.current = step;
  }, [step]);

  async function send<T>(work: () => Promise<T>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      return await work();
    } catch (cause) {
      setError(message(cause));
      if (cause instanceof UsersError && [403, 409].includes(cause.status)) {
        // What was being reviewed is no longer what they said.
        await load()
          .then((answer) => setInvite(answer.invite))
          .catch(() => {});
        setStep((now) => (now === "mine" ? now : "track"));
      }
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  const command = (body: object) =>
    send(async () => {
      const answer = await usersApi<{ invite: Open }>(
        "/api/repartos",
        body,
        csrf,
      );
      setInvite(answer.invite);
      return answer.invite;
    });

  const sheet = (
    heading: string,
    detail: ReactNode,
    children: ReactNode,
    wide = false,
  ) => (
    <section
      className={`${styles.sheet} ${wide ? "" : styles.narrow}`}
      aria-labelledby="split-title"
    >
      <div className={styles.head}>
        <h1 id="split-title" ref={title} tabIndex={-1}>
          {heading}
        </h1>
        {detail ? <p>{detail}</p> : null}
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className={styles.soft} role="status">
          {notice}
        </p>
      ) : null}
      {children}
    </section>
  );
  if (invite === undefined)
    return sheet("Reparto", null, <p role="status">Cargando…</p>);
  if (invite === null)
    return sheet(
      "No encontramos ese reparto",
      null,
      <div className={styles.stack}>
        <p>
          Solo quien pagó un gasto que todavía no está repartido puede invitar a
          unirse.
        </p>
        <Link className={styles.secondary} href="/">
          Ir al inicio
        </Link>
      </div>,
    );
  const { currency, amountMinor, description } = invite.expense;
  const cash = (minor: string | bigint) => money(minor, currency);
  const line = `${description} · ${cash(amountMinor)}`;
  const back = () => {
    if (window.history.length > 1) window.history.back();
    else router.push("/");
  };
  if (invite.state === "none")
    return sheet(
      "Invitar a unirse",
      line,
      <InviteOptions
        hasItems={invite.expense.items.some((item) => !item.extra)}
        busy={busy}
        onBack={back}
        onCreate={(mode, people) =>
          void command({ operation: "open", expense, mode, people }).then(
            (made) => made && setStep("link"),
          )
        }
      />,
      true,
    );

  const { list, space } = invite;
  const others = list.filter((person) => !person.owner);
  const name = (id: string) =>
    list.find((person) => person.id === id)?.name ?? "";
  const mode = `${description} · ${inviteModes[invite.mode][0]}`;

  if (invite.state === "saved") {
    const shares = list.filter((person) => person.shareMinor !== null);
    return sheet(
      "Reparto guardado",
      line,
      <div className={styles.stack}>
        <ul className={styles.people}>
          {shares.map((person) => (
            <PersonLine
              key={person.id}
              name={named(person)}
              amount={cash(person.shareMinor ?? "0")}
            />
          ))}
        </ul>
        <p className={styles.soft}>
          Cada uno ve su parte en el mismo enlace. Si algo cambió, corrige el
          gasto desde «Editar».
        </p>
        <Link
          className={styles.primary}
          href={`/espacios/${saved ?? space.id}`}
        >
          Ver el gasto
        </Link>
      </div>,
    );
  }
  if (step === "cancel")
    return sheet(
      "Cancelar la invitación",
      line,
      <div className={styles.stack}>
        <p>
          El enlace dejará de funcionar y se perderá lo que indicó cada uno. El
          gasto sigue guardado como tuyo.
        </p>
        <button
          type="button"
          className={styles.primary}
          disabled={busy}
          onClick={() =>
            void send(() =>
              usersApi(
                "/api/repartos",
                { operation: "cancel", invite: invite.id },
                csrf,
              ),
            ).then((done) => done && back())
          }
        >
          Cancelar la invitación
        </button>
        <button
          type="button"
          className={`${styles.link} ${styles.center}`}
          disabled={busy}
          onClick={() => setStep("track")}
        >
          Volver
        </button>
      </div>,
    );
  const quit = (
    <button
      type="button"
      className={`${styles.link} ${styles.center}`}
      disabled={busy}
      onClick={() => setStep("cancel")}
    >
      Cancelar la invitación
    </button>
  );
  if (invite.changed)
    return sheet(
      "El gasto cambió",
      line,
      <div className={styles.stack}>
        <p>
          El gasto se corrigió después de invitar. Cancela esta invitación y
          crea otra para repartirlo como está ahora.
        </p>
        {quit}
      </div>,
    );
  if (invite.expired)
    return sheet(
      "El enlace venció",
      line,
      <div className={styles.stack}>
        <p>
          Pasaron 7 días. Lo que indicó cada uno sigue aquí: puedes abrirlo 7
          días más.
        </p>
        <button
          type="button"
          className={styles.primary}
          disabled={busy}
          onClick={() =>
            void command({ operation: "renew", invite: invite.id })
          }
        >
          Volver a abrir el enlace
        </button>
        {quit}
      </div>,
    );

  const me = list.find((person) => person.owner)!;
  if (step === "mine")
    return sheet(
      invite.mode === "items" ? "Marcar lo mío" : "Mi parte",
      line,
      <MyShare
        invite={invite}
        value={mine}
        onChange={setMine}
        busy={busy}
        back="Volver al reparto"
        onBack={() => setStep("track")}
        onDone={(choice) =>
          void send(async () => {
            await usersApi(
              "/api/unirse",
              { operation: "choose", token: invite.token, choice, ready: true },
              csrf,
            );
            setInvite((await load()).invite);
            return true;
          }).then((done) => done && setStep("track"))
        }
      />,
      invite.mode === "items",
    );

  const now = invitedShares(invite);
  const result = invitedShares(invite, rest);
  const claims = others.filter((person) => person.putState === "said");
  const puts = confirmedPuts(invite);
  const waiting = others.filter((person) => !person.ready);
  const taking = list.filter(
    (person) =>
      person.owner ||
      (result.shares.get(person.id) ?? 0n) > 0n ||
      person.putState === "confirmed",
  );
  const doubts = taking.filter((person) => person.known?.length);
  /** What was answered about who they are, or what they already are. */
  const contact = (person: InvitePerson) => {
    const answer = who[person.id];
    return answer && "as" in answer
      ? person.known?.find((one) => one.id === answer.as)
      : undefined;
  };
  const called = (person: InvitePerson) => {
    const answer = who[person.id];
    return answer && "name" in answer ? answer.name.trim() : person.name;
  };
  const inside = (person: InvitePerson) =>
    person.owner || person.member || !!contact(person)?.member;
  const uses = (person: InvitePerson) => person.user || contact(person)?.user;
  const outside = taking.filter((person) => !inside(person));
  const away = joinWords(outside.map(called));
  const split = {
    payerId: me.id,
    amountMinor,
    ...(puts ? { payers: puts } : {}),
    splits: taking
      .filter((person) => (result.shares.get(person.id) ?? 0n) > 0n)
      .map((person) => ({
        participantId: person.id,
        amountMinor: result.shares.get(person.id)!.toString(),
      })),
  };
  const debts = debtsOf(split);
  const owed = debts
    .filter((debt) => debt.to === me.id)
    .reduce((sum, debt) => sum + debt.amountMinor, 0n);

  /** The next thing to settle, or the review when there is none. */
  function next(after?: "rest" | "same") {
    setError("");
    if (!after && now.missing > 0n) {
      setRest(null);
      return setStep("rest");
    }
    if (after !== "same" && doubts.some((person) => !who[person.id]))
      return setStep("same");
    setStep("review");
  }
  async function finish(place: Place) {
    operation.current ||= crypto.randomUUID();
    const done = await send(() =>
      usersApi<{ expenseId: string; spaceId: string }>(
        "/api/repartos",
        {
          operation: "finish",
          invite: (invite as Open).id,
          key: operation.current,
          revision: (invite as Open).revision,
          place,
          ...(place === "new" ? { name: spaceName.trim() } : {}),
          parts: list.map((person) => {
            const share = result.shares.get(person.id) ?? 0n;
            return {
              person: person.id,
              shareMinor: share > 0n ? share.toString() : null,
              ...(person.known?.length ? who[person.id] : {}),
            };
          }),
          ...(result.items ? { items: result.items } : {}),
        },
        csrf,
      ),
    );
    if (!done) return;
    setSaved(done.spaceId);
    setInvite((await load().catch(() => null))?.invite ?? null);
  }
  const wait = (
    <button
      type="button"
      className={`${styles.link} ${styles.center}`}
      disabled={busy}
      onClick={() => setStep("track")}
    >
      Seguir esperando
    </button>
  );

  if (step === "rest") {
    const what = joinWords(now.left.map((one) => one.toLocaleLowerCase("es")));
    const chosen = (person: InvitePerson) =>
      typeof rest === "object" && rest?.to === person.id;
    const gets = (person: InvitePerson) =>
      cash(
        invitedShares(invite, { to: person.id }).shares.get(person.id) ?? 0n,
      );
    const silent = waiting.filter(
      (person) => !chosenItems(person).length && !chosenAmount(person),
    );
    return sheet(
      `Faltan ${cash(now.missing)}`,
      what ? what.charAt(0).toUpperCase() + what.slice(1) : line,
      <div className={styles.stack}>
        {invite.mode !== "equal" && silent.length ? (
          <p>
            {joinWords(silent.map((person) => person.name))}{" "}
            {silent.length === 1
              ? "se unió, pero no indicó su parte."
              : "se unieron, pero no indicaron su parte."}
          </p>
        ) : invite.mode === "equal" ? (
          <p>
            Se unieron {list.length} de {invite.people} personas.
          </p>
        ) : null}
        <fieldset disabled={busy}>
          <legend>¿Qué hacemos con esa parte?</legend>
          {invite.mode === "equal"
            ? null
            : others.map((person) => (
                <Option
                  key={person.id}
                  group="resto"
                  checked={chosen(person)}
                  title={`Es de ${person.name}`}
                  detail={`Le tocarían ${gets(person)}.`}
                  onChange={() => setRest({ to: person.id })}
                />
              ))}
          <Option
            group="resto"
            checked={chosen(me)}
            title="La pago yo"
            detail={`Tu parte sube a ${gets(me)}.`}
            onChange={() => setRest({ to: me.id })}
          />
          <Option
            group="resto"
            checked={rest === "all"}
            title="Entre todos, en partes iguales"
            detail={`Entre ${list.length === 2 ? "los 2" : `los ${list.length}`} que están en el reparto.`}
            onChange={() => setRest("all")}
          />
        </fieldset>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={!rest}
            onClick={() => next("rest")}
          >
            Continuar
          </button>
          {wait}
        </div>
      </div>,
    );
  }
  if (step === "same") {
    const complete = doubts.every((person) => {
      const answer = who[person.id];
      return (
        answer &&
        ("as" in answer ||
          (answer.name.trim() &&
            answer.name.trim().toLocaleLowerCase("es") !==
              person.name.trim().toLocaleLowerCase("es")))
      );
    });
    return sheet(
      "¿Es la misma persona?",
      line,
      <div className={styles.stack}>
        <p>
          Tienes contactos con{" "}
          {doubts.length === 1 ? "ese nombre" : "esos nombres"}. Si es la misma
          persona, su deuda se suma a lo que ya tienen pendiente.
        </p>
        {doubts.map((person) => {
          const answer = who[person.id];
          return (
            <fieldset key={person.id}>
              <legend>Se unió como «{person.name}»</legend>
              {person.known!.map((one) => (
                <Option
                  key={one.id}
                  group={"quien" + person.id}
                  checked={!!answer && "as" in answer && answer.as === one.id}
                  title={`Sí, es mi contacto ${one.name}`}
                  detail={
                    person.known!.length > 1
                      ? one.user
                        ? "Ya usa la app"
                        : "Sin usuario"
                      : undefined
                  }
                  onChange={() =>
                    setWho({ ...who, [person.id]: { as: one.id } })
                  }
                />
              ))}
              <Option
                group={"quien" + person.id}
                checked={!!answer && "name" in answer}
                title="No, es otra persona"
                detail="Se agrega a tus contactos con otro nombre."
                onChange={() => setWho({ ...who, [person.id]: { name: "" } })}
              />
              {answer && "name" in answer ? (
                <label className={styles.field}>
                  Nombre para distinguirla
                  <input
                    value={answer.name}
                    maxLength={100}
                    placeholder={`${person.name} P.`}
                    onChange={(event) =>
                      setWho({
                        ...who,
                        [person.id]: { name: event.target.value },
                      })
                    }
                  />
                </label>
              ) : null}
            </fieldset>
          );
        })}
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={!complete}
            onClick={() => next("same")}
          >
            Continuar
          </button>
          {wait}
        </div>
      </div>,
    );
  }
  const people = (
    <ul className={styles.people}>
      {taking.map((person) => (
        <PersonLine
          key={person.id}
          name={person.owner ? named(person) : called(person)}
          detail={
            !space.personal && outside.length
              ? inside(person)
                ? `Está en ${space.name}`
                : `No está en ${space.name}`
              : had(invite, person) || undefined
          }
          amount={cash(result.shares.get(person.id) ?? 0n)}
        />
      ))}
    </ul>
  );
  const who_ = (id: string) =>
    id === me.id ? me.name : called(list.find((one) => one.id === id)!);
  const owing = (
    <>
      {debts.map((debt) => (
        <p key={debt.from + debt.to} className={styles.row}>
          <span>
            {who_(debt.from)} le debe a {who_(debt.to)}
          </span>
          <span>{cash(debt.amountMinor)}</span>
        </p>
      ))}
    </>
  );
  if (step === "review") {
    const extras = extrasOf(invite);
    const decide = !space.personal && outside.length > 0;
    return sheet(
      "Revisar reparto",
      puts
        ? `${description} · pagaron ${joinWords(puts.map((one) => name(one.participantId)))}`
        : mode,
      <div className={styles.stack}>
        {puts ? (
          <WhoOwes
            expense={split}
            currency={currency}
            me={me.id}
            name={who_}
            order={taking.map((person) => person.id)}
          />
        ) : (
          <>
            {people}
            <div className={styles.box}>
              <p className={styles.row}>
                <strong>Total</strong>
                <strong>{cash(amountMinor)}</strong>
              </p>
              {invite.mode === "items" && extras.length ? (
                <p className={styles.row}>
                  <span>
                    Incluye{" "}
                    {joinWords(
                      extras.map((item) => item.name.toLocaleLowerCase("es")),
                    )}
                    , según lo que consumió cada uno
                  </span>
                  <span>
                    {plain(
                      extras
                        .reduce(
                          (sum, item) => sum + BigInt(item.amountMinor),
                          0n,
                        )
                        .toString()
                        .replace("-", ""),
                    )}
                  </span>
                </p>
              ) : null}
              <p className={styles.row}>
                <span>Te deben</span>
                <span>{cash(owed)}</span>
              </p>
            </div>
          </>
        )}
        <p className={styles.soft}>
          Al guardar, el enlace deja de aceptar cambios y cada uno ve su parte
          final.
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => (decide ? setStep("where") : void finish("here"))}
          >
            {busy ? "Guardando…" : decide ? "Continuar" : "Guardar reparto"}
          </button>
          {wait}
        </div>
      </div>,
    );
  }
  const rethink = (
    <button
      type="button"
      className={`${styles.link} ${styles.center}`}
      disabled={busy}
      onClick={() => setStep("where")}
    >
      Elegir otra opción
    </button>
  );
  const save = (place: Place, text: string, ready = true) => (
    <div className={styles.actions}>
      <button
        type="button"
        className={styles.primary}
        disabled={busy || !ready}
        onClick={() => void finish(place)}
      >
        {busy ? "Guardando…" : text}
      </button>
      {rethink}
    </div>
  );
  if (step === "where") {
    const within = taking.filter((person) => !person.owner && inside(person));
    const everybody = joinWords(
      taking.map((person) => (person.owner ? "tú" : called(person))),
    );
    const one = outside.length === 1;
    const choice = (to: Exclude<Place, "here">, text: string, note: string) => (
      <button
        type="button"
        className={styles.place}
        disabled={busy}
        onClick={() => {
          if (to === "new" && !spaceName)
            setSpaceName(description.slice(0, 80));
          setStep(to);
        }}
      >
        <span>
          {text}
          <small>{note}</small>
        </span>
        <CaretRightIcon size={18} aria-hidden="true" />
      </button>
    );
    return sheet(
      "¿Dónde guardamos este gasto?",
      line,
      <div className={styles.columns}>
        <div className={styles.stack}>
          <p>
            {away} {one ? "se unió" : "se unieron"} al gasto, pero no{" "}
            {one ? "está" : "están"} en {space.name}.
            {within.length ? ` ${joinWords(within.map(called))} sí.` : ""}
          </p>
          {space.canAdd
            ? choice(
                "add",
                `Agregar a ${away} a ${space.name}`,
                `${one ? "Verá" : "Verán"} todos los gastos de ${space.name}, también los anteriores.`,
              )
            : null}
          {choice(
            "new",
            "Crear un espacio nuevo",
            `Solo ${everybody}. Este gasto será el primero.`,
          )}
          {choice(
            "personal",
            "Guardarlo en tu Personal",
            `Cada uno verá solo este gasto. No se agrega nadie a ${space.name}.`,
          )}
        </div>
        <div className={styles.stack}>
          <h3>Reparto</h3>
          {people}
          <button
            type="button"
            className={styles.link}
            onClick={() => setStep("review")}
          >
            Volver al reparto
          </button>
        </div>
      </div>,
      true,
    );
  }
  if (step === "add") {
    const seers = outside.filter(uses);
    return sheet(
      `Agregar a ${away} a ${space.name}`,
      line,
      <div className={styles.stack}>
        <div className={styles.box}>
          <strong>
            {away} {outside.length === 1 ? "podrá" : "podrán"} ver
          </strong>
          <p>
            {space.expenses === 1
              ? "El único gasto"
              : `Los ${space.expenses} gastos`}{" "}
            de {space.name}, sus saldos y lo que se registre desde ahora.
            {seers.length < outside.length
              ? " Quien no tiene cuenta entrará cuando cree su usuario."
              : ""}
          </p>
        </div>
        <div className={styles.card}>
          <strong>El gasto queda en {space.name}</strong>
          {owing}
        </div>
        <p className={styles.soft}>
          Se suma a los saldos que ya tienen en {space.name}.
        </p>
        {save("add", `Agregar a ${away} y guardar`)}
      </div>,
    );
  }
  if (step === "new")
    return sheet(
      "Crear un espacio nuevo",
      line,
      <div className={styles.stack}>
        <label className={styles.field}>
          Nombre del espacio
          <input
            value={spaceName}
            maxLength={80}
            disabled={busy}
            onChange={(event) => setSpaceName(event.target.value)}
          />
        </label>
        <h3>{taking.length} personas</h3>
        <ul className={styles.people}>
          {taking.map((person) => (
            <PersonLine
              key={person.id}
              name={person.owner ? named(person) : called(person)}
              detail={
                person.owner
                  ? "Crea el espacio"
                  : uses(person)
                    ? "Ya usa la app"
                    : "Sin cuenta: podrá entrar cuando cree su usuario"
              }
            />
          ))}
        </ul>
        <p className={styles.soft}>
          El gasto queda aquí y no en {space.name}. Podrán registrar más gastos
          juntos.
        </p>
        {save("new", "Crear espacio y guardar", !!spaceName.trim())}
      </div>,
    );
  if (step === "personal")
    return sheet(
      "Guardar en tu Personal",
      line,
      <div className={styles.stack}>
        <div className={styles.card}>
          <strong>Qué ve cada uno</strong>
          <p>
            {joinWords(taking.filter((one) => !one.owner).map(called))}{" "}
            {taking.length === 2 ? "verá" : "verán"} solo este gasto y su parte.
            Nada más de tu Personal.
          </p>
        </div>
        <div className={styles.box}>{owing}</div>
        <p className={styles.soft}>
          No se suma a los saldos de {space.name}. Lo verás en Saldos, con cada
          persona.
        </p>
        {save("personal", "Guardar en Personal")}
      </div>,
    );

  // The link and who has joined: side by side when there is room.
  const url = invite.url ?? "";
  const absent = Math.max(0, (invite.people ?? 0) - list.length);
  const settled = BigInt(amountMinor) - now.missing;
  const share = async () => {
    const data = {
      title: description,
      text: `Indica tu parte de «${description}»`,
      url,
    };
    if (navigator.share)
      try {
        await navigator.share(data);
      } catch {
        // Closed without choosing where.
      }
    else await copy();
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Enlace copiado.");
    } catch {
      setError("No se pudo copiar. Selecciona el enlace y cópialo.");
    }
  };
  const track = step !== "link";
  return sheet(
    track ? "Reparto abierto" : "Invitar a unirse",
    track ? mode : line,
    <div className={styles.columns}>
      <div className={styles.stack} data-away={track}>
        <div className={styles.qr}>
          <QrCode text={url} />
          <p>Que lo escaneen con la cámara</p>
        </div>
        <div className={styles.copy}>
          <label className={styles.field}>
            Enlace del gasto
            <input
              readOnly
              value={url}
              onFocus={(event) => event.target.select()}
            />
          </label>
          <button type="button" onClick={() => void copy()}>
            <CopyIcon size={18} aria-hidden="true" /> Copiar
          </button>
        </div>
        <button
          type="button"
          className={styles.primary}
          onClick={() => void share()}
        >
          <ExportIcon size={18} aria-hidden="true" /> Compartir enlace
        </button>
        <p className={styles.soft}>
          Vence en 7 días o cuando guardes el reparto. Quien lo abra solo verá
          este gasto.
        </p>
        <button
          type="button"
          className={styles.phone}
          onClick={() => setStep("track")}
        >
          Ver quién se unió
        </button>
      </div>
      <div className={styles.stack} data-away={!track}>
        {claims.map((person) => {
          const already = others
            .filter((one) => one.putState === "confirmed")
            .reduce((sum, one) => sum + BigInt(one.putMinor!), 0n);
          const left = BigInt(amountMinor) - already - BigInt(person.putMinor!);
          const answer = (operation: "confirmPut" | "rejectPut") =>
            void command({
              operation,
              invite: invite.id,
              person: person.id,
              putMinor: person.putMinor,
            });
          return (
            <div key={person.id} className={styles.card}>
              <h2>
                {person.name} dice que puso {cash(person.putMinor!)}
              </h2>
              <p>
                {left > 0n
                  ? `Si es correcto, tú pusiste ${cash(left)} de los ${cash(amountMinor)}.`
                  : "No puede ser correcto: con lo que ya confirmaste pasaría del total."}
              </p>
              <button
                type="button"
                className={styles.primary}
                disabled={busy || left <= 0n}
                onClick={() => answer("confirmPut")}
              >
                Sí, es correcto
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => answer("rejectPut")}
              >
                No es correcto
              </button>
            </div>
          );
        })}
        <div>
          <p className={styles.row}>
            <span>Repartido</span>
            <span>
              {cash(settled)} de {cash(amountMinor)}
            </span>
          </p>
          <div className={styles.meter} aria-hidden="true">
            <span
              style={{
                width: `${(settled * 100n) / BigInt(amountMinor)}%`,
              }}
            />
          </div>
          {now.missing > 0n ? (
            <p>
              <strong>
                Faltan {cash(now.missing)}
                {now.left.length ? ":" : "."}
              </strong>{" "}
              {joinWords(now.left.map((one) => one.toLocaleLowerCase("es")))}
            </p>
          ) : null}
        </div>
        <div className={styles.row}>
          <strong>
            {invite.people
              ? `${list.length} de ${invite.people} personas`
              : list.length === 1
                ? "Solo tú, por ahora"
                : `${list.length} personas`}
          </strong>
          {step !== "count" ? (
            <button
              type="button"
              className={styles.link}
              disabled={busy}
              onClick={() => {
                setCount(invite.people ?? Math.max(2, list.length));
                setStep("count");
              }}
            >
              {invite.people ? "Cambiar cantidad" : "Definir cantidad"}
            </button>
          ) : null}
        </div>
        {step === "count" ? (
          <div className={styles.card}>
            <div className={styles.row}>
              <span>¿Cuántas personas son, contigo?</span>
              <PeopleStepper
                value={count}
                min={Math.max(2, list.length)}
                disabled={busy}
                onChange={setCount}
              />
            </div>
            <button
              type="button"
              className={styles.primary}
              disabled={busy}
              onClick={() =>
                void command({
                  operation: "people",
                  invite: invite.id,
                  people: count,
                }).then((done) => done && setStep("track"))
              }
            >
              Guardar cantidad
            </button>
          </div>
        ) : null}
        <ul className={styles.people} aria-live="polite">
          {list.map((person) => {
            const amount = now.shares.get(person.id) ?? 0n;
            const said = had(invite, person);
            return (
              <PersonLine
                key={person.id}
                name={named(person)}
                detail={
                  <>
                    {!person.joined
                      ? "Aún no abre el enlace"
                      : invite.mode === "equal"
                        ? "En el reparto"
                        : said ||
                          (person.ready
                            ? "Indicó su monto"
                            : person.owner
                              ? "Falta tu parte"
                              : "Está eligiendo")}
                    {person.putState === "confirmed"
                      ? ` · puso ${plain(person.putMinor!)}`
                      : ""}
                    {!person.owner ? (
                      <button
                        type="button"
                        className={styles.link}
                        disabled={busy}
                        aria-label={`Quitar a ${person.name}`}
                        onClick={() => {
                          if (
                            window.confirm(
                              `¿Quitar a ${person.name} de este reparto? Se pierde lo que indicó.`,
                            )
                          )
                            void command({
                              operation: "remove",
                              invite: invite.id,
                              person: person.id,
                            });
                        }}
                      >
                        Quitar
                      </button>
                    ) : null}
                  </>
                }
                amount={amount > 0n ? cash(amount) : "—"}
              />
            );
          })}
          {absent ? (
            <PersonLine
              missing
              name={
                absent === 1 ? "Falta 1 persona" : `Faltan ${absent} personas`
              }
              detail="Aún no abre el enlace"
              amount="—"
            />
          ) : null}
        </ul>
        {invite.mode !== "equal" ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMine(startingShare(invite));
              setStep("mine");
            }}
          >
            {invite.mode === "items"
              ? me.ready
                ? "Cambiar lo mío"
                : "Marcar lo mío"
              : me.ready
                ? "Cambiar mi parte"
                : "Escribir mi parte"}
          </button>
        ) : null}
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.phone}
            onClick={() => setStep("link")}
          >
            Mostrar QR y enlace
          </button>
          <button
            type="button"
            className={styles.primary}
            disabled={busy || !others.length || claims.length > 0}
            onClick={() => next()}
          >
            Terminar el reparto
          </button>
          {claims.length ? (
            <p className={styles.soft}>
              Primero indica si es correcto lo que pusieron.
            </p>
          ) : !others.length ? (
            <p className={styles.soft}>
              Podrás terminarlo cuando alguien se una.
            </p>
          ) : null}
          {quit}
        </div>
        <p className={styles.soft}>
          Mientras el reparto está abierto, el gasto cuenta como tuyo y no
          cambia ningún saldo.
        </p>
      </div>
    </div>,
    true,
  );
}
