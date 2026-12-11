"use client";

import { Check, MoreHorizontal, Snowflake } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ActionFn, BacklogBoard } from "./types";

export function CardMenu({ id, priority, epic, epics, withPriority, withEpic, withFreeze, withArchive, onAction, onFreeze, onArchive }: {
  id: string; priority: string; epic: string; epics: BacklogBoard["epics"];
  withPriority: boolean; withEpic: boolean; withFreeze: boolean; withArchive: boolean;
  onAction: ActionFn; onFreeze: () => void; onArchive: () => void;
}) {
  const t = useTranslations("Superadmin.development");
  const hasSubmenu = withPriority || withEpic;
  const hasActions = withFreeze || withArchive;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0">
          <MoreHorizontal className="h-4 w-4" />
          <span className="sr-only">{t("more")}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {withPriority && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("setPriority")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={priority} onValueChange={v => void onAction({ action: "priority", id, priority: v })}>
                {["P1", "P2", "P3", "P4"].map(p => <DropdownMenuRadioItem key={p} value={p}>{p}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {withEpic && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{t("assignEpic")}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={epic} onValueChange={v => void onAction({ action: "epic", id, to: v })}>
                <DropdownMenuRadioItem value="?">{t("unassigned")}</DropdownMenuRadioItem>
                {epics.map(e => <DropdownMenuRadioItem key={e.key} value={e.key}>{e.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        {hasSubmenu && hasActions && <DropdownMenuSeparator />}
        {withFreeze && <DropdownMenuItem onSelect={onFreeze}><Snowflake className="me-2 h-4 w-4" />{t("freeze")}</DropdownMenuItem>}
        {withArchive && <DropdownMenuItem onSelect={onArchive}><Check className="me-2 h-4 w-4" />{t("archive")}</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
