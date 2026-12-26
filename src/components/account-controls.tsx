"use client";

import Link from "next/link";
import { GearSixIcon, PowerIcon } from "@phosphor-icons/react";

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
  return (
    <div className="trip-account">
      <span className="trip-account-name" title={name}>
        {name}
      </span>
      {admin ? (
        <Link
          href="/administrar"
          className="trip-icon"
          aria-label="Administración"
          title="Administración"
          onNavigate={(event) => {
            if (canLeave && !canLeave()) event.preventDefault();
          }}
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
