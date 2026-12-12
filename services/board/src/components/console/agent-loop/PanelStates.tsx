"use client";

/* Contextual panel states: Dev/Heal skeletons, empty workspace, load failure (F-138, F-173). */

import { Button, Card, CardContent, Icon, Skeleton } from "@/components/console/primitives";
import { S } from "@/components/console/strings";

export function DevPanelSkeleton() {
  return (
    <div className="c-stack" aria-busy="true" aria-label={S.shell.loading}>
      <Skeleton className="c-skeleton" />
      <div className="c-workspace-split">
        <div className="c-stack c-stack--sm">
          <Skeleton />
          <Skeleton />
          <Skeleton />
        </div>
        <div className="c-pipeline-board">
          {[0, 1, 2, 3, 4].map((index) => (
            <div key={index} className="c-stack c-stack--sm">
              <Skeleton />
              <Skeleton />
              <Skeleton />
            </div>
          ))}
        </div>
      </div>
      <Skeleton />
    </div>
  );
}

export function HealPanelSkeleton() {
  return (
    <div className="c-stack" aria-busy="true" aria-label={S.shell.loading}>
      <Skeleton />
      <div className="c-source-strip">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <Skeleton key={index} />
        ))}
      </div>
      <Skeleton />
      <div className="c-heal-stages">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="c-stack c-stack--sm">
            <Skeleton />
            <Skeleton />
          </div>
        ))}
      </div>
    </div>
  );
}

export function IdleEmptyCard({
  onPreview,
  previewLoading,
  onOpenBoard,
}: {
  onPreview?: () => void;
  previewLoading?: boolean;
  onOpenBoard?: () => void;
}) {
  const t = S.agentLoop.pipeline;
  return (
    <Card>
      <CardContent className="c-stack" style={{ alignItems: "center", textAlign: "center", padding: "36px 20px" }}>
        <Icon name="factory" />
        <p style={{ margin: 0, fontWeight: 600, fontSize: 15 }}>{t.emptyTitle}</p>
        <p className="c-small c-muted" style={{ margin: 0, maxWidth: 460 }}>
          {t.emptyHint}
        </p>
        <div className="c-row" style={{ justifyContent: "center" }}>
          {onPreview ? (
            <Button size="sm" variant="default" disabled={previewLoading} onClick={onPreview}>
              <Icon name={previewLoading ? "spinner" : "route"} className={previewLoading ? "c-spin" : undefined} />
              {previewLoading ? S.agentLoop.actions.previewRunning : S.agentLoop.actions.preview}
            </Button>
          ) : null}
          {onOpenBoard ? (
            <Button size="sm" variant="outline" onClick={onOpenBoard}>
              <Icon name="list" />
              {t.openBoard}
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

export function LoadFailedCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="c-alert c-alert--danger" role="alert">
      <Icon name="alert" />
      <div className="c-stack c-stack--sm" style={{ gap: 8 }}>
        <p>{message}</p>
        <div>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <Icon name="refresh" />
            {S.agentLoop.retry}
          </Button>
        </div>
      </div>
    </div>
  );
}
