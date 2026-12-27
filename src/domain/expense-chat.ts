import type { Currency } from "./money.ts";

/** Shared by the browser and the server. Nothing here is a saved expense. */
export type ChatExpense = {
  description: string;
  /** Empty when unknown: the person completes it, it is never guessed. */
  spentOn: string;
  amount: string;
  currency: Currency | "";
  payerId: string;
  beneficiaries: string[];
  /** Null means an equal split, calculated by the app and not by the model. */
  customAmounts: Record<string, string> | null;
  warnings: ("NON_EXPENSE_MOVEMENT" | "INCONSISTENT_TOTALS")[];
};
export type ChatFile = {
  name: string;
  kind: "image" | "pdf" | "excel" | "text";
  /** Base64 content. */
  data: string;
};
export type ChatMessage = { role: "user" | "assistant"; text: string };
export type ChatRequest = {
  messages: ChatMessage[];
  drafts: ChatExpense[];
  files: ChatFile[];
  /** Who takes part, when the ledger has more people than this expense. */
  people?: string[];
};
export type ChatReply = { reply: string; expenses: ChatExpense[] };

export const CHAT_LIMITS = {
  files: 6,
  /** Total for the conversation; base64 must fit in Vercel's 4.5 MB request. */
  bytes: 3 * 1024 * 1024,
  message: 2000,
  messages: 30,
  expenses: 60,
  fileText: 60_000,
} as const;
