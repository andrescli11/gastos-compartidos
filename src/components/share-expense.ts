"use client";
import { useEffect, useRef, useState } from "react";
import { unnamed } from "./loose-people";
import { spaceCommand } from "./space-client";
import { usersApi } from "./users-client";

/** `managed` without a user: whoever adds them acts for them. */
export type SharePerson = {
  id: string;
  displayName: string;
  managed?: boolean;
};
type Contact = { id: string; name: string; state: string };

/**
 * The people an expense of one's own is going to be shared with, by account.
 * PostgreSQL finds or creates them and decides again when it is saved.
 */
export function useShareGroup({
  csrf,
  onError,
  onChange,
}: {
  csrf: string;
  onError: (cause: unknown) => void;
  /** `renamed` is the person who takes the place of another. */
  onChange: (ids: string[], renamed?: [string, string]) => void;
}) {
  const [known, setKnown] = useState<SharePerson[]>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [count, setCount] = useState(2);
  const [settling, setSettling] = useState(0);
  /** The latest ones, for changes that wait for the previous one. */
  const latest = useRef({ known, ids, turn: 0, loaded: false });
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), []);
  /** They answer later, when the form may have changed. */
  const listener = useRef({ csrf, onError, onChange });
  useEffect(() => {
    listener.current = { csrf, onError, onChange };
  });

  function learn(people: SharePerson[]) {
    const now = latest.current;
    now.known = [
      ...now.known.filter((one) => !people.some((p) => p.id === one.id)),
      ...people,
    ];
    setKnown(now.known);
  }
  function change(next: string[], renamed?: [string, string]) {
    latest.current.ids = next;
    setIds(next);
    setCount(next.length + 1);
    listener.current.onChange(next, renamed);
  }
  /** Contacts, to suggest their names and to show them. */
  async function load() {
    if (latest.current.loaded) return;
    const { contacts } = await usersApi<{ contacts: Contact[] }>(
      "/api/contacts",
    );
    latest.current.loaded = true;
    learn(
      contacts.map(({ id, name, state }) => ({
        id,
        displayName: name,
        ...(state === "linked" ? {} : { managed: true }),
      })),
    );
  }
  const find = async (command: { names: string[]; unnamed?: number }) =>
    (
      await spaceCommand<{ people: string[] }>(
        listener.current.csrf,
        crypto.randomUUID(),
        {
          operation: "people",
          ...command,
        },
      )
    ).people;
  const nameless = (id: string) =>
    unnamed(
      latest.current.known.find((one) => one.id === id)?.displayName ?? "",
    );
  /** Unnamed people that this expense is not using yet. */
  async function spare(extra: number) {
    const using = latest.current.ids.filter(nameless);
    const found = await find({ names: [], unnamed: using.length + extra });
    learn(
      found.map((id, index) => ({
        id,
        displayName: `Persona ${index + 2}`,
        managed: true,
      })),
    );
    return found
      .filter((id) => !latest.current.ids.includes(id))
      .slice(0, extra);
  }
  /** One change at a time, and none after the window closes. */
  function settle(work: (current: () => boolean) => Promise<boolean>) {
    const { turn } = latest.current;
    const current = () => latest.current.turn === turn;
    setSettling((value) => value + 1);
    const result = queue.current
      .then(() => (current() ? work(current) : false))
      .catch((cause) => {
        if (current()) listener.current.onError(cause);
        return false;
      });
    queue.current = result.then(() => setSettling((value) => value - 1));
    return result;
  }
  function resize(total: number) {
    return settle(async (current) => {
      await load();
      const missing = total - 1 - latest.current.ids.length;
      const extra = missing > 0 ? await spare(missing) : [];
      if (!current()) return false;
      const next = [...latest.current.ids, ...extra];
      for (let left = -missing; left > 0; left--) {
        // People with a name leave last.
        const at = next.map(nameless).lastIndexOf(true);
        next.splice(at < 0 ? next.length - 1 : at, 1);
      }
      change(next);
      return true;
    });
  }
  return {
    known,
    ids,
    count,
    /** Still finding out who they are. */
    adjusting: settling > 0 || count !== ids.length + 1,
    load,
    /** Two people until told otherwise. */
    start(onFail: () => void) {
      const { turn } = latest.current;
      void resize(2).then((done) => {
        if (!done && latest.current.turn === turn) onFail();
      });
    },
    reset() {
      clearTimeout(waiting.current);
      waiting.current = undefined;
      latest.current.turn++;
      latest.current.ids = [];
      setIds([]);
      setCount(2);
    },
    changeCount(total: number) {
      setCount(total);
      clearTimeout(waiting.current);
      waiting.current = window.setTimeout(() => {
        waiting.current = undefined;
        void resize(total).then((done) => {
          if (!done && !waiting.current)
            setCount(Math.max(2, latest.current.ids.length + 1));
        });
      }, 400);
    },
    /** An empty name leaves that person unnamed again. */
    rename(id: string, name: string, me: string) {
      return settle(async (current) => {
        if (!latest.current.ids.includes(id)) return false;
        const [found] = name ? await find({ names: [name] }) : await spare(1);
        if (!current()) return false;
        if (found === id) return true;
        if (found === me || latest.current.ids.includes(found))
          throw new Error(
            `${name} ya está en este gasto. Escribe otro nombre.`,
          );
        if (!latest.current.known.some((one) => one.id === found))
          learn([{ id: found, displayName: name, managed: true }]);
        change(
          latest.current.ids.map((one) => (one === id ? found : one)),
          [id, found],
        );
        return true;
      });
    },
  };
}
