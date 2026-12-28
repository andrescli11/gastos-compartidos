"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import ExpenseWorkspace from "./expense-workspace";
import ImportWorkspace from "./import-workspace";
import { unnamed } from "./loose-people";
import PaymentWorkspace from "./payment-workspace";
import TripShell from "./trip-shell";
import { currentMonth } from "./space-client";
import { reduceImage } from "./space-image";
import { SpaceImageControl } from "./space-image-control";
import { spaceApi, spaceCommand, SpaceError, type Space } from "./spaces-home";

type Mode = "expenses" | "add" | "payments";
type Person = { id: string; name: string; member: boolean; guest: boolean };
export default function SpaceSurface({ id, mode }: { id: string; mode: Mode }) {
  const [space, setSpace] = useState<Space | null>(null);
  const [csrf, setCsrf] = useState("");
  const [error, setError] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const submitKey = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void spaceApi<{ dashboard: { spaces: Space[] }; csrfToken: string }>(
      "?month=" + currentMonth(),
      { signal: controller.signal },
    )
      .then(({ dashboard, csrfToken }) => {
        const selected = dashboard.spaces.find((item) => item.id === id);
        if (!selected) {
          setError("No tienes acceso a este espacio.");
          return;
        }
        setSpace(selected);
        setCsrf(csrfToken);
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof SpaceError && cause.status === 401)
          window.location.replace("/entrar");
        else setError(cause.message);
      });
    return () => controller.abort();
  }, [id]);

  async function showPeople() {
    setNotice("");
    try {
      setPeople((await spaceApi<{ people: Person[] }>("?space=" + id)).people);
    } catch (cause) {
      setNotice((cause as Error).message);
    }
  }
  async function changeImage(file: File | null) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const { image } = await spaceCommand<{ image: string | null }>(
        csrf,
        crypto.randomUUID(),
        {
          operation: "image",
          space: id,
          data: file && (await reduceImage(file)),
        },
      );
      setSpace((old) => old && { ...old, image });
      setNotice(file ? "Imagen guardada." : "Imagen quitada.");
    } catch (cause) {
      setNotice((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function addPerson(event: FormEvent<HTMLFormElement>, guest: boolean) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setNotice("");
    const form = event.currentTarget;
    const fields = new FormData(form);
    const key = (submitKey.current ??= crypto.randomUUID());
    try {
      await spaceCommand(csrf, key, {
        operation: "member",
        space: id,
        person: guest ? key : fields.get("person"),
        ...(guest ? { guest: fields.get("guest") } : {}),
      });
      form.reset();
      submitKey.current = null;
      await showPeople();
      setNotice("Participante agregado.");
    } catch (cause) {
      setNotice((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // «Persona 2» only stands for somebody of a one-off expense.
  const available = (people ?? []).filter(
    (person) => !person.member && !(person.guest && unnamed(person.name)),
  );
  if (!space)
    return (
      <main>
        <h1>Espacio</h1>
        <p role={error ? "alert" : "status"}>{error || "Cargando espacio…"}</p>
        <Link href="/">Volver a Mis gastos</Link>
      </main>
    );
  return (
    <TripShell
      key={id}
      spaceId={id}
      spaceName={space.name}
      spaceImage={space.image}
      personal={space.kind === "personal"}
      loose={space.loose}
      imageControl={
        space.owner && !space.loose ? (
          <SpaceImageControl
            hasImage={!!space.image}
            busy={busy}
            onChange={(file) => void changeImage(file)}
          />
        ) : null
      }
    >
      {notice && (
        <div className="space-navigation" role="status">
          {notice}
        </div>
      )}
      {mode === "add" ? (
        <ImportWorkspace
          spaceId={id}
          spaceName={space.name}
          personal={space.kind === "personal"}
          loose={space.loose}
        />
      ) : mode === "payments" ? (
        space.kind === "shared" ? (
          <PaymentWorkspace spaceId={id} loose={space.loose} />
        ) : (
          <main>
            <h2>Personal</h2>
            <Link href={`/espacios/${id}`}>Ver tus gastos</Link>
          </main>
        )
      ) : (
        <>
          {space.owner && space.kind === "shared" && !space.loose && (
            <div className="space-navigation">
              <button
                type="button"
                onClick={() => (people ? setPeople(null) : void showPeople())}
                aria-expanded={people !== null}
              >
                Participantes
              </button>
            </div>
          )}
          {people && (
            <div className="space-people">
              <h2>Participantes</h2>
              <ul>
                {people
                  .filter((person) => person.member)
                  .map((person) => (
                    <li key={person.id}>
                      {person.name}
                      {person.guest ? " · Sin acceso" : ""}
                    </li>
                  ))}
              </ul>
              {available.length > 0 && (
                <form
                  onChange={() => {
                    submitKey.current = null;
                  }}
                  onSubmit={(event) => void addPerson(event, false)}
                >
                  <label>
                    Persona existente{" "}
                    <select name="person" required defaultValue="">
                      <option value="">Seleccionar</option>
                      {available.map((person) => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button disabled={busy}>Agregar al espacio</button>
                </form>
              )}
              <form
                onChange={() => {
                  submitKey.current = null;
                }}
                onSubmit={(event) => void addPerson(event, true)}
              >
                <label>
                  Participante sin acceso{" "}
                  <input name="guest" required maxLength={100} />
                </label>
                <button disabled={busy}>Agregar participante</button>
              </form>
            </div>
          )}
          <ExpenseWorkspace
            key={id}
            spaceId={id}
            spaceName={space.name}
            loose={space.loose}
          />
        </>
      )}
    </TripShell>
  );
}
