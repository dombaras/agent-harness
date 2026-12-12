/* Shared prop types for the agent-loop factory views (F-138, F-173). */

import type { FeatureActionKey } from "./actions";

/** Whether operator actions are currently writable, plus the provided reason. */
export interface ActionGate {
  available: boolean;
  reason: string | null;
}

/** Live summary counts reported up to ConsoleShell for topbar badges. */
export interface LoopCounts {
  devActive: number;
  healOpen: number;
  healBlocked: number;
}

/** Everything a feature-scoped action control needs, passed as one prop. */
export interface FeatureActions {
  gate: ActionGate;
  /** `actionKey(action, feature)` of the in-flight action, or null when idle. */
  busyKey: string | null;
  onAction: (action: FeatureActionKey, feature: string) => void;
  onSelectFeature?: (feature: string) => void;
  onInspectFeature?: (feature: string) => void;
  onInspectHeal?: (healId: string) => void;
}
