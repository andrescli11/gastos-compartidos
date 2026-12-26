"use client";
import { useEffect } from "react";
import PinLogin from "@/components/pin-login";
export default function Enter() {
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, "", "/entrar");
  }, []);
  return <PinLogin />;
}
