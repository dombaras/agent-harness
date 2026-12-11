/* Shared board types for the console panels (F-136). */

export type { BacklogBoard } from "@/lib/types";

export type BoardAction = {
  action: "add" | "take" | "queue" | "archive" | "freeze" | "reopen" | "priority" | "epic";
  id?: string;
  priority?: string;
  task?: string;
  evidence?: string;
  handoff?: string;
  why?: string;
  reopen?: string;
  closed?: string;
  epic?: string;
  to?: string;
};

export type ActionFn = (payload: BoardAction) => Promise<boolean>;
