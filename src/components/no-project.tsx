import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Clapperboard, FolderOpen, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { NewProjectDialog } from "@/components/new-project-dialog";

/**
 * Unified "no project open" empty state for every pipeline phase.
 *
 * Each phase route has its own i18n title/description keys (e.g.
 * `screenplay.noProjectTitle`); pass them in. The call-to-action is the same
 * everywhere: create a new project (inline dialog) or browse existing ones.
 * This replaces the seven near-identical local NoProject components.
 */
export function NoProject({
  titleKey,
  descriptionKey,
}: {
  titleKey: string;
  descriptionKey: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <>
      <div className="mx-auto max-w-2xl">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clapperboard className="h-5 w-5" />
              {t(titleKey)}
            </CardTitle>
            <CardDescription>{t(descriptionKey)}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button onClick={() => setDialogOpen(true)}>
              <Plus />
              {t("project.switcher.new")}
            </Button>
            <Button variant="outline" onClick={() => navigate("/projects")}>
              <FolderOpen />
              {t("project.switcher.manage")}
            </Button>
          </CardContent>
        </Card>
      </div>
      <NewProjectDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </>
  );
}
