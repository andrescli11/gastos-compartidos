"use client";

import { useEffect, useRef, useState } from "react";
import { PencilSimpleIcon } from "@phosphor-icons/react";

/** Pencil over the space image. Without an image it goes straight to the picker. */
export function SpaceImageControl({
  hasImage,
  busy,
  onChange,
}: {
  hasImage: boolean;
  busy: boolean;
  /** Null removes the image. */
  onChange: (file: File | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  function choose() {
    setOpen(false);
    trigger.current?.focus();
    input.current?.click();
  }
  return (
    <div ref={box}>
      <button
        ref={trigger}
        type="button"
        className="space-image-edit"
        disabled={busy}
        aria-label={hasImage ? "Editar imagen" : "Agregar imagen"}
        title={hasImage ? "Editar imagen" : "Agregar imagen"}
        aria-expanded={hasImage ? open : undefined}
        onClick={() => (hasImage ? setOpen(!open) : choose())}
      >
        <span>
          <PencilSimpleIcon size={15} weight="bold" aria-hidden="true" />
        </span>
      </button>
      {open && hasImage ? (
        <div className="space-image-options">
          <button type="button" onClick={choose}>
            Cambiar imagen
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              trigger.current?.focus();
              onChange(null);
            }}
          >
            Quitar imagen
          </button>
        </div>
      ) : null}
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label="Imagen del espacio"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onChange(file);
        }}
      />
    </div>
  );
}
