import * as React from "react";
import { createModal } from "@buiducnhat/better-modal";
import type { DesktopBridge, SkillSourcePreview, SkillSummary } from "@workspace/shared";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { Spinner } from "@workspace/ui/components/spinner";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useImportSkillSource, usePreviewSkillSource } from "@/lib/extension-queries";

type Props = { bridge: DesktopBridge };

function SourceForm({ bridge, onDone }: Props & { onDone: (added: SkillSummary[]) => void }) {
  const { t } = useTranslation(["extensions", "common"]);
  const preview = usePreviewSkillSource(bridge);
  const install = useImportSkillSource(bridge);
  const [source, setSource] = React.useState("");
  const [found, setFound] = React.useState<SkillSourcePreview | null>(null);
  const [chosen, setChosen] = React.useState<ReadonlySet<string>>(new Set());
  const error = (found ? install.error : preview.error)?.message;
  const pending = preview.isPending || install.isPending;
  const free = found?.skills.filter((skill) => !skill.installed) ?? [];

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (found) {
      if (chosen.size > 0)
        install.mutate({ source: source.trim(), names: [...chosen] }, { onSuccess: onDone });
      return;
    }
    if (!source.trim()) return;
    preview.mutate(source.trim(), {
      onSuccess: (result) => {
        const available = result.skills.filter((skill) => !skill.installed);
        // Preselect what the address named, or the only skill there is.
        const wanted =
          result.requested.length > 0
            ? available.filter((skill) => result.requested.includes(skill.name))
            : available.length === 1
              ? available
              : [];
        setChosen(new Set(wanted.map((skill) => skill.name)));
        setFound(result);
      },
    });
  }

  function toggle(name: string, checked: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      if (checked) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  return (
    <form className="flex min-w-0 flex-col gap-6" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{t("skills.source.title")}</DialogTitle>
        <DialogDescription>
          {found
            ? t("skills.source.found", { count: found.skills.length, repo: found.repo })
            : t("skills.source.description")}
        </DialogDescription>
      </DialogHeader>

      {found ? (
        <div className="flex flex-col gap-3">
          {free.length > 1 && (
            <Field orientation="horizontal" className="gap-2.5">
              <Checkbox
                id="skill-source-all"
                checked={chosen.size === free.length}
                indeterminate={chosen.size > 0 && chosen.size < free.length}
                onCheckedChange={(checked) =>
                  setChosen(new Set(checked ? free.map((skill) => skill.name) : []))
                }
              />
              <FieldLabel htmlFor="skill-source-all" className="text-sm font-medium">
                {t("skills.source.selectAll")}
              </FieldLabel>
            </Field>
          )}
          <div className="flex max-h-72 flex-col gap-3 overflow-y-auto pr-1">
            {found.skills.map((skill) => {
              const id = `skill-source-${skill.name}`;
              return (
                <Field key={skill.name} orientation="horizontal" className="gap-2.5">
                  <Checkbox
                    id={id}
                    checked={chosen.has(skill.name)}
                    disabled={skill.installed}
                    onCheckedChange={(checked) => toggle(skill.name, checked)}
                  />
                  <FieldContent className="min-w-0">
                    <FieldLabel htmlFor={id} className="font-mono text-sm">
                      {skill.name}
                    </FieldLabel>
                    <FieldDescription className="line-clamp-2 text-xs">
                      {skill.installed ? t("skills.source.installed") : skill.description}
                    </FieldDescription>
                  </FieldContent>
                </Field>
              );
            })}
          </div>
          <Alert>
            <InfoIcon />
            <AlertDescription>{t("skills.source.trust")}</AlertDescription>
          </Alert>
        </div>
      ) : (
        <Input
          aria-label={t("skills.source.label")}
          value={source}
          onChange={(event) => {
            setSource(event.target.value);
            preview.reset();
          }}
          disabled={preview.isPending}
          placeholder="https://github.com/owner/repo"
          autoComplete="off"
          spellCheck={false}
          autoFocus
        />
      )}

      {error && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={install.isPending}
          onClick={() => {
            if (!found) return onDone([]);
            install.reset();
            setFound(null);
          }}
        >
          {found ? t("common:actions.back") : t("common:actions.cancel")}
        </Button>
        <Button type="submit" disabled={pending || (found ? chosen.size === 0 : !source.trim())}>
          {pending && <Spinner />}
          {found ? t("common:actions.import") : t("skills.source.find")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Installs skills from a GitHub repository; resolves to the ones added. */
export const ImportSkillSourceModal = createModal<Props, SkillSummary[]>(
  "import-skill-source",
  ({ modal, ...props }) => (
    <Dialog open={modal.visible} onOpenChange={(open) => !open && modal.resolve([])}>
      <DialogContent className="sm:max-w-md">
        <SourceForm {...props} onDone={(added) => modal.resolve(added)} />
      </DialogContent>
    </Dialog>
  ),
);
