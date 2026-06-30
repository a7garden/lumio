import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Clapperboard, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { useProjects } from "@/stores/projects";

/**
 * Project management view: lists saved projects (open on click, delete on the
 * row action) and offers a single "new project" entry point via the shared
 * dialog. Creation lives in the header switcher too, so this page is the
 * browsing/management home rather than the only way in.
 */
export function ProjectsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useProjects((s) => s.list);
  const loading = useProjects((s) => s.loading);
  const loadList = useProjects((s) => s.loadList);
  const open = useProjects((s) => s.open);
  const remove = useProjects((s) => s.remove);
  const [showForm, setShowForm] = useState(false);

  useEffect(() => {
    loadList();
  }, [loadList]);

  async function handleOpen(id: string) {
    await open(id);
    navigate("/screenplay");
  }

  return (
    <div className="mx-auto max-w-4xl">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Clapperboard className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold">{t("project.title")}</h1>
            <p className="text-sm text-muted-foreground">{t("project.subtitle")}</p>
          </div>
        </div>
        <Button onClick={() => setShowForm(true)}>
          <Plus className="h-4 w-4" />
          {t("project.new")}
        </Button>
      </div>

      <div className="mt-6">
        {loading && list.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
        ) : list.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
            {t("project.empty")}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {list.map((p) => (
              <Card
                key={p.id}
                className="cursor-pointer transition-colors hover:border-primary/50"
                onClick={() => handleOpen(p.id)}
              >
                <CardHeader>
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="truncate">{p.name || t("project.untitled")}</CardTitle>
                    <Badge variant="outline">{p.aspectRatio}</Badge>
                  </div>
                  <CardDescription className="line-clamp-2">
                    {p.scenario || t("project.noSynopsis")}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      {t("project.shotCount", { count: p.shotCount })}
                    </span>
                    <span>{new Date(p.updatedAt).toLocaleDateString()}</span>
                  </div>
                  <div className="mt-3 flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        remove(p.id);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("project.delete")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      <NewProjectDialog open={showForm} onOpenChange={setShowForm} />
    </div>
  );
}
