export interface BacklogBoard {
  epics: { key: string; label: string; goal: string }[];
  active: string[];
  inprogress: { id: string; epic: string; task: string; handoff: string }[];
  queued: { id: string; priority: string; epic: string; task: string; evidence: string }[];
  open: { id: string; priority: string; epic: string; task: string; evidence: string }[];
  frozen: { id: string; epic: string; task: string; condition: string }[];
  archive: { id: string; epic: string; task: string; closed: string }[];
}

export type BacklogAction = {
  action: "add" | "take" | "queue" | "archive" | "freeze" | "priority" | "epic";
  id?: string; priority?: string; task?: string; evidence?: string; handoff?: string; why?: string; reopen?: string; closed?: string; epic?: string; to?: string;
};

export type ActionFn = (payload: BacklogAction) => Promise<boolean>;
