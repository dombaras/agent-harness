"use client";

/* Feature-id cross-link (F-138).
 *
 * Feature ids shown in the queue, factory and attention lists select the same
 * row on the Board tab. Without an `onSelect` handler the id stays plain text,
 * so the panel keeps working when it is rendered on its own.
 */

import { S } from "@/components/console/strings";

export function FeatureLink({
  feature,
  onSelect,
  bold = true,
}: {
  feature: string;
  onSelect?: (feature: string) => void;
  bold?: boolean;
}) {
  const style = bold ? { fontWeight: 500 } : undefined;
  if (!onSelect) return <span style={style}>{feature}</span>;
  return (
    <button
      type="button"
      className="c-linkbtn"
      onClick={() => onSelect(feature)}
      title={S.agentLoop.openOnBoard.replace("{feature}", feature)}
      style={style}
    >
      {feature}
    </button>
  );
}
