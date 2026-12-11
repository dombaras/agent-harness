"use client";

/* Configured unattended-run budget (F-138).
 *
 * The snapshot carries a spend guard or an explicit "not configured" answer —
 * this card renders exactly that and never invents a cost.
 */

import { Badge, Card, CardContent, CardHeader, CardTitle, Icon } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import { formatCostAmount } from "@/lib/console-format";
import type { AgentBudget } from "@/lib/agent-loop";

const CURRENCY = "USD";

export function BudgetCard({ budget }: { budget: AgentBudget }) {
  const t = S.agentLoop.budget;
  const perRun = budget.perRunUsd === null ? t.unset : formatCostAmount(budget.perRunUsd, CURRENCY);
  const monthly = budget.monthlyUsd === null ? t.unset : formatCostAmount(budget.monthlyUsd, CURRENCY);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Icon name="shield" />
          {t.title}
        </CardTitle>
        <Badge variant={budget.configured ? "default" : "secondary"}>
          {budget.configured ? t.configured : t.notConfigured}
        </Badge>
      </CardHeader>
      <CardContent className="c-stack c-stack--sm">
        {budget.configured ? (
          <div className="c-row" style={{ gap: 16 }}>
            <span className="c-small">{t.perRun.replace("{amount}", perRun)}</span>
            <span className="c-small">{t.monthly.replace("{amount}", monthly)}</span>
          </div>
        ) : null}
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {budget.note}
        </p>
      </CardContent>
    </Card>
  );
}
