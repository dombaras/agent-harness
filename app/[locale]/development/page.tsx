"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useAuth, type SessionUser } from "@/components/SessionAuthProvider";
import { DevelopmentPanel, type BacklogAction, type BacklogBoard } from "@/components/superadmin/DevelopmentPanel";
import { DownloadScreen, LoadingScreen, LoginScreen } from "@/components/superadmin/AuthScreens";

function DevelopmentDashboard({ currentUser }: { currentUser: SessionUser }) {
  const t = useTranslations("Superadmin");
  const [board, setBoard] = useState<BacklogBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadBacklog = async () => { setLoading(true); try { const r = await fetch("/api/admin/backlog"); const data = await r.json() as BacklogBoard & { error?: string }; if (!r.ok) throw new Error(data.error || t("development.loadFailed")); setBoard(data); setError(null); } catch (e) { setError(e instanceof Error ? e.message : t("development.loadFailed")); } finally { setLoading(false); } };
  const saveBacklogAction = async (payload: BacklogAction) => { const r = await fetch("/api/admin/backlog", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }); const data = await r.json() as { error?: string }; if (!r.ok) throw new Error(data.error || t("development.saveFailed")); await loadBacklog(); };
  useEffect(() => { const timer = window.setTimeout(() => { void loadBacklog(); }, 0); return () => window.clearTimeout(timer); }, []);
  return <div className="space-y-8"><header><p className="text-sm text-muted-foreground">{t("signedInAs", { name: currentUser.name })}</p><h1 className="text-3xl font-bold tracking-tight">{t("development.title")}</h1><p className="text-muted-foreground">{t("development.subtitle")}</p></header><DevelopmentPanel board={board} loading={loading} error={error} retry={() => void loadBacklog()} onAction={saveBacklogAction} /></div>;
}

export default function DevelopmentPage() {
  const { currentUser, isLoading } = useAuth();
  if (isLoading) return <LoadingScreen />;
  if (!currentUser) return <LoginScreen />;
  if (currentUser.role !== "SUPER_ADMIN") return <DownloadScreen />;
  return <DevelopmentDashboard currentUser={currentUser} />;
}
