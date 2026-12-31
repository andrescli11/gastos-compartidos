"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import AppShell from "./app-shell";
import { BalanceTypeControl } from "./balance-type";
import ExpenseWorkspace from "./expense-workspace";
import ImportWorkspace from "./import-workspace";
import PaymentWorkspace from "./payment-workspace";
import TripShell from "./trip-shell";
import { currentMonth } from "./space-client";
import { reduceImage } from "./space-image";
import { SpaceImageControl } from "./space-image-control";
import { SpacePeople } from "./space-people";
import { spaceApi, spaceCommand, SpaceError } from "./space-client";
import type { Space } from "./spaces-home";

type Mode = "expenses" | "add" | "payments";
export default function SpaceSurface({ id, mode }: { id: string; mode: Mode }) {
  const [space, setSpace] = useState<Space | null>(null);
  const [csrf, setCsrf] = useState("");
  /** Where a shared expense of Personal is listed. */
  const [home, setHome] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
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
        const personal = dashboard.spaces.find(
          (item) => item.kind === "personal",
        );
        if (selected.loose && mode !== "payments") {
          window.location.replace(personal ? `/espacios/${personal.id}` : "/");
          return;
        }
        setHome(selected.loose ? personal?.id : undefined);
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
  }, [id, mode]);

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
  if (!space && error)
    return (
      <AppShell>
        <main>
          <h1>Espacio</h1>
          <p role="alert">{error}</p>
          <Link href="/">Volver al inicio</Link>
        </main>
      </AppShell>
    );
  if (!space)
    return (
      <main>
        <h1>Espacio</h1>
        <p role="status">Cargando espacio…</p>
        <Link href="/">Volver al inicio</Link>
      </main>
    );
  return (
    <TripShell
      key={id}
      spaceId={id}
      spaceName={space.name}
      spaceImage={space.image}
      personal={space.kind === "personal"}
      home={home}
      imageControl={
        space.role !== "participant" && !space.loose ? (
          <SpaceImageControl
            hasImage={!!space.image}
            busy={busy}
            onChange={(file) => void changeImage(file)}
          />
        ) : null
      }
      peopleControl={
        space.kind === "shared" && !space.loose
          ? (page) => (
              <SpacePeople space={id} role={space.role} csrf={csrf} {...page} />
            )
          : undefined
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
        />
      ) : mode === "payments" ? (
        space.kind === "shared" ? (
          <PaymentWorkspace
            spaceId={id}
            loose={space.loose}
            balanceType={space.balanceType}
            typeControl={
              space.loose
                ? undefined
                : (disabled) => (
                    <BalanceTypeControl
                      space={id}
                      value={space.balanceType ?? "pair"}
                      csrf={csrf}
                      canChange={space.role === "creator"}
                      disabled={disabled}
                      onChanged={(balanceType) =>
                        setSpace((old) => old && { ...old, balanceType })
                      }
                    />
                  )
            }
          />
        ) : (
          <main>
            <h2>Personal</h2>
            <Link href={`/espacios/${id}`}>Ver tus gastos</Link>
          </main>
        )
      ) : (
        <>
          <ExpenseWorkspace
            key={id}
            spaceId={id}
            spaceName={space.name}
            personal={space.kind === "personal"}
            canAdd={space.role !== "participant"}
            balanceType={space.balanceType}
          />
        </>
      )}
    </TripShell>
  );
}
