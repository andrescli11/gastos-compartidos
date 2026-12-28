export type Result = Record<string, unknown>;
export type Entered = { name: string; username: string };
export type Contact = {
  id: string;
  name: string;
  phone: string | null;
  /** False for somebody of a shared space who was not saved. */
  own: boolean;
  state: "linked" | "invited" | "none";
  expiresAt: string | null;
};
export type User = {
  /** Of their login. */
  id: string;
  name: string;
  username: string | null;
  phone: string | null;
  admin: boolean;
  own: boolean;
  active: boolean;
  /** Has not chosen their PIN yet. */
  pending: boolean;
};
export type Invitation = {
  kind: "contact" | "pin";
  name: string;
  phone: string | null;
  username: string | null;
  needsPhone: boolean;
  inviter: string | null;
  spaces: string[] | null;
};
