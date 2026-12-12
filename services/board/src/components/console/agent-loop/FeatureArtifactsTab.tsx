"use client";

/* On-demand Feature Artifacts viewer tab inside FeatureInspectorDrawer (F-173).
 *
 * Fetches `GET /api/console/agent-loop/artifacts?feature=<ID>` only when opened,
 * renders the 7 fixed doc tabs (`intent`, `scope`, `diagnosis`, `plan`, `tests`,
 * `qaPlan`, `handoff`) with existence dots, source badge, truncation alert, and
 * readable inline content.
 */

import { useCallback, useEffect, useState } from "react";
import { consoleFetch, readJson } from "@/components/console/api";
import { Badge, Button, Icon, Skeleton } from "@/components/console/primitives";
import { S } from "@/components/console/strings";
import type { ArtifactKey, FeatureArtifactsResponse } from "@/lib/agent-loop-artifacts";
import { formatDateTime } from "@/lib/console-format";

export function FeatureArtifactsTab({
  feature,
  initialKey,
  localArtifactsAvailable,
}: {
  feature: string;
  initialKey: ArtifactKey;
  localArtifactsAvailable: boolean;
}) {
  const t = S.agentLoop;
  const ins = t.inspector;
  const [selectedKey, setSelectedKey] = useState<ArtifactKey>(initialKey);
  const [data, setData] = useState<FeatureArtifactsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedKey(initialKey);
  }, [initialKey]);

  const loadArtifacts = useCallback(
    async (targetFeature: string) => {
      setLoading(true);
      setError(null);
      try {
        const response = await consoleFetch(
          `/api/console/agent-loop/artifacts?feature=${encodeURIComponent(targetFeature)}`,
        );
        const payload = await readJson<FeatureArtifactsResponse>(response);
        setData(payload);
        setSelectedKey((current) => {
          if (payload.artifacts.some((entry) => entry.key === current && entry.exists)) return current;
          const first = payload.artifacts.find((entry) => entry.exists);
          return first ? first.key : current;
        });
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : ins.artifactsError);
      } finally {
        setLoading(false);
      }
    },
    [ins.artifactsError],
  );

  useEffect(() => {
    if (!localArtifactsAvailable) return;
    setData(null);
    setError(null);
    void loadArtifacts(feature);
  }, [feature, loadArtifacts, localArtifactsAvailable]);

  if (!localArtifactsAvailable) {
    return <p className="c-empty">{t.limitationBody}</p>;
  }

  if (loading && !data) {
    return (
      <div className="c-stack c-stack--sm" aria-busy="true">
        <Skeleton />
        <Skeleton />
        <Skeleton />
      </div>
    );
  }

  if (error) {
    return (
      <div className="c-alert c-alert--danger" role="alert">
        <Icon name="alert" />
        <p style={{ flex: 1 }}>{error}</p>
        <Button size="sm" variant="outline" onClick={() => void loadArtifacts(feature)}>
          {t.retry}
        </Button>
      </div>
    );
  }

  if (!data) return null;

  const activeDoc = data.artifacts.find((entry) => entry.key === selectedKey) ?? null;

  return (
    <div className="c-stack">
      <div className="c-spread">
        <div className="c-row" style={{ gap: 6 }}>
          <Badge variant="outline" className={data.source === "none" ? "c-tone-neutral" : "c-tone-info"}>
            {data.source === "worktree"
              ? ins.sourceWorktree
              : data.source === "root"
                ? ins.sourceRoot
                : ins.sourceNone}
          </Badge>
          {data.slug ? <span className="c-small c-muted c-mono">{data.slug}</span> : null}
        </div>
        <Button size="sm" variant="outline" disabled={loading} onClick={() => void loadArtifacts(feature)}>
          <Icon name="refresh" className={loading ? "c-spin" : undefined} />
          {t.refresh}
        </Button>
      </div>

      <div className="c-artifact-pills" role="tablist" aria-label="Feature document selector">
        {data.artifacts.map((doc) => (
          <button
            key={doc.key}
            type="button"
            role="tab"
            className="c-artifact-pill"
            aria-selected={selectedKey === doc.key}
            onClick={() => setSelectedKey(doc.key)}
          >
            <span className={doc.exists ? "c-dot c-dot--on" : "c-dot"} aria-hidden="true" />
            <span>{doc.label}</span>
          </button>
        ))}
      </div>

      {activeDoc ? (
        activeDoc.exists ? (
          <div className="c-stack c-stack--sm">
            <div className="c-spread c-small c-muted">
              <span className="c-mono c-truncate">{activeDoc.path}</span>
              <span className="c-tabular">
                {(activeDoc.bytes / 1024).toFixed(1)} KB
                {activeDoc.updatedAt ? ` · ${formatDateTime(activeDoc.updatedAt) ?? ""}` : ""}
              </span>
            </div>
            {activeDoc.truncated ? (
              <div className="c-alert c-alert--amber">
                <Icon name="alert" />
                <p>{ins.artifactTruncated}</p>
              </div>
            ) : null}
            <pre className="c-artifact-doc">{activeDoc.content ?? ""}</pre>
          </div>
        ) : (
          <div className="c-empty">{ins.artifactMissing}</div>
        )
      ) : null}
    </div>
  );
}
