import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  Clapperboard,
  FolderOpen,
  Plus,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { useProjects } from "@/stores/projects";
import { cn } from "@/lib/utils";

/**
 * Header project switcher — the single source of truth for "which project am I
 * in". Shows the current project (or a prompt to pick one), and a dropdown that
 * lists every project for quick switching plus entry points to create/manage.
 *
 * The project identity lives in the store (`current`), not the URL (Lumio is a
 * Tauri desktop app using HashRouter, so URLs are view-stability only). The
 * switcher therefore swaps `current` via `open()`; the store persists the last
 * selection so it survives restarts and best-effort saves the outgoing project.
 */
export function ProjectSwitcher() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useProjects((s) => s.list);
  const current = useProjects((s) => s.current);
  const booting = useProjects((s) => s.booting);
  const open = useProjects((s) => s.open);
  const loadList = useProjects((s) => s.loadList);
  const [dialogOpen, setDialogOpen] = useState(false);

  // The switcher is always visible, so it is the natural place to guarantee the
  // list is populated (e.g. on a fresh load the user may land on a deep view).
  useEffect(() => {
    void loadList();
  }, [loadList]);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "h-9 max-w-[280px] gap-2 px-2 font-normal",
              (!current || booting) && "text-muted-foreground",
            )}
          >
            <Clapperboard className="h-4 w-4 shrink-0 text-primary" />
            <span className="truncate">
              {booting
                ? t("common.loading")
                : current
                  ? current.name || t("project.untitled")
                  : t("project.switcher.empty")}
            </span>
            {current && (
              <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px] font-medium">
                {current.aspectRatio}
              </Badge>
            )}
            <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel className="flex items-center justify-between">
            <span>{t("project.switcher.label")}</span>
            <ChevronsUpDown className="h-3.5 w-3.5 opacity-50" />
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {list.length === 0 ? (
            <div className="px-2 py-3 text-sm text-muted-foreground">
              {t("project.switcher.emptyHint")}
            </div>
          ) : (
            <div className="max-h-72 overflow-y-auto">
              {list.map((p) => {
                const active = current?.id === p.id;
                return (
                  <DropdownMenuItem
                    key={p.id}
                    // Don't close-and-reopen the same project (avoids a needless
                    // save/round-trip); selecting it is a no-op.
                    disabled={active}
                    onClick={() => void open(p.id)}
                  >
                    <span className="flex-1 truncate">
                      {p.name || t("project.untitled")}
                    </span>
                    {p.shotCount > 0 && (
                      <span className="text-xs text-muted-foreground">
                        {t("project.shotCount", { count: p.shotCount })}
                      </span>
                    )}
                    {active && <Check className="h-4 w-4 text-primary" />}
                  </DropdownMenuItem>
                );
              })}
            </div>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setDialogOpen(true)}>
            <Plus />
            {t("project.switcher.new")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => navigate("/projects")}>
            <FolderOpen />
            {t("project.switcher.manage")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <NewProjectDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </>
  );
}
