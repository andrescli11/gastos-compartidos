"use client";

import Link from "next/link";
import { AddressBookIcon, GearSixIcon, PowerIcon } from "@phosphor-icons/react";

/** Identity, administration and logout, shared by the home and every space. */
export default function AccountControls({
  name,
  admin,
  busy = false,
  canLeave,
  onLogout,
}: {
  name?: string;
  admin: boolean;
  busy?: boolean;
  canLeave?: () => boolean;
  onLogout: () => void;
}) {
  const guard = (event: { preventDefault(): void }) => {
    if (canLeave && !canLeave()) event.preventDefault();
  };
  return (
    <div className="trip-account">
      <span className="trip-account-name" title={name}>
        {name}
      </span>
      <Link
        href="/contactos"
        className="trip-icon"
        aria-label="Contactos"
        title="Contactos"
        onNavigate={guard}
      >
        <AddressBookIcon size={25} weight="regular" aria-hidden="true" />
      </Link>
      {admin ? (
        <Link
          href="/administrar"
          className="trip-icon"
          aria-label="Administración"
          title="Administración"
          onNavigate={guard}
        >
          <GearSixIcon size={25} weight="regular" aria-hidden="true" />
        </Link>
      ) : null}
      <button
        type="button"
        className="trip-icon"
        aria-label="Cerrar sesión"
        title="Cerrar sesión"
        disabled={busy}
        onClick={onLogout}
      >
        <PowerIcon size={25} weight="regular" aria-hidden="true" />
      </button>
    </div>
  );
}
