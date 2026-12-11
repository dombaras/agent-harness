"use client";

/* Shared panel states: loading skeleton, idle empty, load failure (F-138). */

import { Button, Card, CardContent, Icon, Skeleton } from "@/components/console/primitives";
import { S } from "@/components/console/strings";

export function PanelSkeleton() {
  return (
    <div className="c-stack" aria-busy="true">
      <Skeleton className="c-skeleton" />
      <div className="c-grid c-grid--3">
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} className="c-skeleton" />
        ))}
      </div>
    </div>
  );
}

export function IdleEmptyCard() {
  const t = S.agentLoop;
  return (
    <Card>
      <CardContent className="c-stack" style={{ alignItems: "center", textAlign: "center", padding: "40px 16px" }}>
        <Icon name="activity" />
        <p style={{ margin: 0, fontWeight: 500 }}>{t.empty}</p>
        <p className="c-small c-muted" style={{ margin: 0 }}>
          {t.emptyHint}
        </p>
      </CardContent>
    </Card>
  );
}

export function LoadFailedCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="c-alert c-alert--danger" role="alert">
      <Icon name="alert" />
      <div className="c-stack c-stack--sm" style={{ gap: 6 }}>
        <p>{message}</p>
        <div>
          <Button size="sm" variant="outline" onClick={onRetry}>
            {S.agentLoop.refresh}
          </Button>
        </div>
      </div>
    </div>
  );
}
