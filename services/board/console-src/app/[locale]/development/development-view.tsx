"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { type SessionUser } from "@/components/SessionAuthProvider";
import {
  DevelopmentPanel,
  type BacklogAction,
  type BacklogBoard,
} from "@/components/superadmin/DevelopmentPanel";
import { requireSuperAdmin } from "@/components/superadmin/AuthScreens";
import { mutateJson } from "@/lib/mutation-client";

function DevelopmentDashboard({ currentUser }: { currentUser: SessionUser }) {
  const t = useTranslations("Superadmin");
  const [board, setBoard] = useState<BacklogBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchBoard = async () => {
    const r = await fetch("/api/admin/backlog", { cache: "no-store" });
    const data = (await r.json()) as BacklogBoard & { error?: string };
    if (!r.ok) throw new Error(data.error || t("development.loadFailed"));
    return data;
  };

  const loadBacklog = async () => {
    setLoading(true);
    try {
      setBoard(await fetchBoard());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("development.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  const refreshBacklog = async () => {
    try {
      setBoard(await fetchBoard());
      setError(null);
    } catch {
      /* keep last board on transient refresh failure */
    }
  };

  const saveBacklogAction = async (payload: BacklogAction) => {
    await mutateJson("/api/admin/backlog", "POST", payload, {
      fallbackMessage: t("development.saveFailed"),
    });
    await refreshBacklog();
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadBacklog();
    }, 0);
    const interval = window.setInterval(() => {
      void refreshBacklog();
    }, 60000);
    const source = new EventSource("/api/admin/backlog/stream");
    source.addEventListener("backlog_changed", () => {
      void refreshBacklog();
    });
    const onVisible = () => {
      void refreshBacklog();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshBacklog();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      source.close();
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return (
    <div className="space-y-8">
      <header>
        <p className="text-sm text-muted-foreground">
          {t("signedInAs", { name: currentUser.name })}
        </p>
        <h1 className="text-3xl font-bold tracking-tight">
          {t("development.title")}
        </h1>
        <p className="text-muted-foreground">{t("development.subtitle")}</p>
      </header>
      <DevelopmentPanel
        board={board}
        loading={loading}
        error={error}
        retry={() => void loadBacklog()}
        onAction={saveBacklogAction}
      />
    </div>
  );
}

export const DevelopmentView = requireSuperAdmin(DevelopmentDashboard);
