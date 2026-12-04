import * as React from "react";
import { DEFAULT_WORKSPACE_ID, type DesktopBridge, type WorkspaceProfile } from "@workspace/shared";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { Textarea } from "@workspace/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { FolderOpenIcon, TriangleAlertIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { EditorShell } from "@/components/settings/editor-shell";
import { OptionGroup, SwitchRow } from "@/components/settings/option-group";
import { WorkspaceMemoryGroup } from "@/components/settings/memory-section";
import { usePluginToggles } from "@/components/settings/plugin-toggles";
import { useSettingsSubPage } from "@/components/settings/settings-subpage";
import {
  useSaveWorkspace,
  useSaveWorkspaceInstructions,
  useSetWorkspaceSkillsTrust,
  workspaceInstructionsQuery,
  workspaceSkillsTrustQuery,
} from "@/lib/extension-queries";
import { isWebApp } from "@/lib/bridge";
import { agentsQuery, workspacesQuery } from "@/lib/queries";

const NAME_MAX = 60;
const ICON_MAX = 8;
const DEFAULT_ICON = "📁";
const ICON_PICKS = ["📁", "💼", "📊", "📝", "🧾", "📈", "🧑‍💼", "🛠️", "📚", "🏠"];

/** Select value for "nothing set here: use the usual default". */
const INHERIT = "inherit";

const WORKSPACE_TABS = ["general", "instructions", "abilities", "memory"] as const;
type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

function FolderField({
  bridge,
  value,
  fixed,
  invalid,
  onChange,
}: {
  bridge: DesktopBridge;
  value: string | null;
  /** The folder of an existing workspace cannot change: its chats belong to the workspace by it. */
  fixed: boolean;
  invalid: boolean;
  onChange: (dir: string) => void;
}) {
  const { t } = useTranslation("agents");

  async function onChoose() {
    try {
      const dir = await bridge.files.pickFolder();
      if (dir) onChange(dir);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <OptionGroup
      legend={t("workspaceEditor.folder.legend")}
      description={
        fixed
          ? t("workspaceEditor.folder.descriptionFixed")
          : t("workspaceEditor.folder.descriptionNew")
      }
    >
      {isWebApp && !fixed ? (
        // No folder picker reaches the computer from a phone: the path is typed instead.
        <Input
          value={value ?? ""}
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="font-mono text-xs"
          aria-label={t("workspaceEditor.folder.pathLabel")}
          aria-invalid={invalid}
          placeholder={t("workspaceEditor.folder.pathPlaceholder")}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <div className="flex items-center gap-3 rounded-xl bg-muted/50 py-1.5 pr-1.5 pl-3">
          <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" />
          <span
            className={`min-w-0 flex-1 truncate ${value ? "font-mono text-xs" : "text-sm text-muted-foreground"}`}
            title={value ?? undefined}
          >
            {value ??
              (fixed ? t("workspacesSection.defaultFolder") : t("workspaceEditor.folder.none"))}
          </span>
          {!fixed && (
            <Button type="button" variant="outline" size="sm" onClick={() => void onChoose()}>
              {t("workspaceEditor.folder.choose")}
            </Button>
          )}
        </div>
      )}
      {invalid && <FieldError>{t("workspaceEditor.folder.required")}</FieldError>}
    </OptionGroup>
  );
}

function WorkspaceForm({
  bridge,
  workspace,
  workspaces,
  onDone,
}: {
  bridge: DesktopBridge;
  /** Workspace being edited; undefined when creating one. */
  workspace?: WorkspaceProfile;
  workspaces: WorkspaceProfile[];
  onDone: () => void;
}) {
  const [name, setName] = React.useState(workspace?.name ?? "");
  const [icon, setIcon] = React.useState(workspace?.icon ?? DEFAULT_ICON);
  const [dir, setDir] = React.useState(workspace?.dir ?? null);
  // Text typed in the editor; null while it is untouched, so the file's own content shows.
  const [rules, setRules] = React.useState<string | null>(null);
  const [agentId, setAgentId] = React.useState(workspace?.agentId ?? null);
  const [touched, setTouched] = React.useState(false);
  const [tab, setTab] = React.useState<WorkspaceTab>("general");
  // Whether the folder's own skills load; null while untouched, so the saved choice shows.
  const [trusted, setTrusted] = React.useState<boolean | null>(null);
  const { t } = useTranslation(["agents", "common"]);
  const save = useSaveWorkspace(bridge);
  const saveRules = useSaveWorkspaceInstructions(bridge);
  const agents = useQuery(agentsQuery(bridge));
  const pluginToggles = usePluginToggles(bridge, "workspaces", workspace?.id);
  // AGENTS.md can only be read once the workspace (and so its folder) exists.
  const fileQuery = useQuery({
    ...workspaceInstructionsQuery(bridge, workspace?.id ?? ""),
    enabled: workspace !== undefined,
  });
  const file = fileQuery.data;
  const isDefault = workspace?.id === DEFAULT_WORKSPACE_ID;
  const trust = useQuery({
    ...workspaceSkillsTrustQuery(bridge, workspace?.id ?? ""),
    enabled: workspace !== undefined && !isDefault,
  });
  const setTrust = useSetWorkspaceSkillsTrust(bridge);
  const savedTrust = trust.data ?? true;
  const fixedFolder = workspace !== undefined;

  const trimmedName = name.trim();
  const nameTaken = workspaces.some(
    (other) => other.id !== workspace?.id && other.name.toLowerCase() === trimmedName.toLowerCase(),
  );
  const errors = {
    name: !trimmedName
      ? t("workspaceEditor.errors.nameRequired")
      : trimmedName.length > NAME_MAX
        ? t("shared.maxChars", { max: NAME_MAX })
        : nameTaken
          ? t("workspaceEditor.errors.nameTaken")
          : null,
    dir: !fixedFolder && !dir,
  };
  const valid = !errors.name && !errors.dir;
  const tabChanges: Record<WorkspaceTab, boolean> = {
    general:
      name !== (workspace?.name ?? "") ||
      icon !== (workspace?.icon ?? DEFAULT_ICON) ||
      dir !== (workspace?.dir ?? null) ||
      agentId !== (workspace?.agentId ?? null),
    instructions: rules !== null && rules !== (file?.content ?? ""),
    abilities: pluginToggles.changed || (trusted !== null && trusted !== savedTrust),
    memory: false,
  };
  const dirty = Object.values(tabChanges).some(Boolean);

  const agentItems = [
    { value: INHERIT, label: t("workspaceEditor.defaults.agentInherit") },
    ...(agents.data ?? []).map((agent) => ({
      value: agent.id,
      label: `${agent.icon} ${agent.name}`,
    })),
  ];
  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (!valid) {
      setTab("general");
      return;
    }
    try {
      const saved = await save.mutateAsync({
        id: workspace?.id,
        name: trimmedName,
        icon: icon.trim() || DEFAULT_ICON,
        dir,
        agentId,
      });
      // The folder of a new workspace exists only after it is saved, so AGENTS.md follows.
      if (rules !== null && rules !== (file?.content ?? ""))
        await saveRules.mutateAsync({ id: saved.id, content: rules });
      await pluginToggles.apply(saved.id);
      if (trusted !== null && trusted !== savedTrust)
        await setTrust.mutateAsync({ id: saved.id, trusted });
      toast.success(t("workspaceEditor.saved", { name: saved.name }));
      onDone();
    } catch {
      // Shown below the form from the failed mutation.
    }
  }

  const title = workspace
    ? t("workspaceEditor.editNamed", { name: workspace.name })
    : t("workspaceEditor.newTitle");
  // Notes can be kept only for a workspace that exists.
  const tabs = WORKSPACE_TABS.filter((value) => value !== "memory" || workspace !== undefined);
  return (
    <EditorShell
      title={title}
      subtitle={isDefault ? t("workspaceEditor.subtitleBuiltIn") : t("workspaceEditor.subtitle")}
      backLabel={t("workspaceEditor.backToWorkspaces")}
      onBack={onDone}
      tabs={tabs.map((value) => ({
        value,
        label: t(`workspaceEditor.tabs.${value}`),
        marked: tabChanges[value] || (touched && value === "general" && !valid),
      }))}
      tab={tab}
      onTabChange={setTab}
      formId="workspace-form"
      dirty={dirty}
      saving={save.isPending || saveRules.isPending || setTrust.isPending}
      saveLabel={workspace ? t("shared.saveChanges") : t("workspaceEditor.create")}
      canSave={workspace === undefined || dirty}
    >
      <form id="workspace-form" onSubmit={onSubmit} className="flex flex-col gap-6">
        {tab === "general" && (
          <FieldGroup>
            <div className="flex items-start gap-3">
              <Field className="w-20 shrink-0">
                <FieldLabel htmlFor="workspace-icon">{t("shared.icon")}</FieldLabel>
                <Input
                  id="workspace-icon"
                  value={icon}
                  onChange={(event) => setIcon(event.target.value)}
                  maxLength={ICON_MAX}
                  autoComplete="off"
                  className="text-center text-lg"
                />
              </Field>
              <Field data-invalid={touched && Boolean(errors.name)}>
                <FieldLabel htmlFor="workspace-name">{t("shared.name")}</FieldLabel>
                <Input
                  id="workspace-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("workspaceEditor.namePlaceholder")}
                  maxLength={NAME_MAX}
                  autoComplete="off"
                  aria-invalid={touched && Boolean(errors.name)}
                />
                {touched && errors.name && <FieldError>{errors.name}</FieldError>}
              </Field>
            </div>
            <div
              className="-mt-4 flex flex-wrap gap-1"
              role="group"
              aria-label={t("shared.quickIconPicks")}
            >
              {ICON_PICKS.map((pick) => (
                <Button
                  key={pick}
                  type="button"
                  variant={icon === pick ? "secondary" : "ghost"}
                  size="icon-sm"
                  aria-label={t("shared.useAsIcon", { icon: pick })}
                  aria-pressed={icon === pick}
                  className="text-base"
                  onClick={() => setIcon(pick)}
                >
                  {pick}
                </Button>
              ))}
            </div>
            <FolderField
              bridge={bridge}
              value={dir}
              fixed={fixedFolder}
              invalid={touched && errors.dir}
              onChange={setDir}
            />
            <OptionGroup
              legend={t("workspaceEditor.defaults.legend")}
              description={t("workspaceEditor.defaults.description")}
            >
              <Field>
                <FieldLabel htmlFor="workspace-agent">
                  {t("workspaceEditor.defaults.agent")}
                </FieldLabel>
                <Select
                  items={agentItems}
                  value={agentId ?? INHERIT}
                  onValueChange={(next) =>
                    next !== null && setAgentId(next === INHERIT ? null : next)
                  }
                >
                  <SelectTrigger
                    id="workspace-agent"
                    className="w-full"
                    disabled={agents.isPending}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {agentItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </OptionGroup>
          </FieldGroup>
        )}
        {tab === "instructions" && (
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="workspace-instructions">{t("shared.instructions")}</FieldLabel>
              <Textarea
                id="workspace-instructions"
                value={rules ?? file?.content ?? ""}
                onChange={(event) => setRules(event.target.value)}
                placeholder={t("workspaceEditor.instructions.placeholder")}
                disabled={workspace !== undefined && fileQuery.isPending}
                className="min-h-[50vh] resize-y font-mono text-sm"
              />
              <FieldDescription>{t("workspaceEditor.instructions.help")}</FieldDescription>
              {file?.overridden && (
                <FieldDescription className="text-warning">
                  {t("workspaceEditor.instructions.overridden")}
                </FieldDescription>
              )}
              {file && file.inherited.length > 0 && (
                <FieldDescription>
                  {t("workspaceEditor.instructions.inherited")}
                  <ul className="mt-1 list-disc pl-5 font-mono text-xs break-all">
                    {file.inherited.map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                </FieldDescription>
              )}
            </Field>
          </FieldGroup>
        )}
        {tab === "abilities" && (
          <FieldGroup>
            {pluginToggles.group}
            <OptionGroup legend={t("workspaceEditor.skills.legend")}>
              <SwitchRow
                id="workspace-skills-trusted"
                label={t("workspaceEditor.skills.label")}
                description={
                  isDefault
                    ? t("workspaceEditor.skills.descriptionBuiltIn")
                    : t("workspaceEditor.skills.description")
                }
                checked={isDefault || (trusted ?? savedTrust)}
                disabled={isWebApp || isDefault || (workspace !== undefined && trust.isPending)}
                onCheckedChange={setTrusted}
              />
            </OptionGroup>
          </FieldGroup>
        )}
        {save.isError && <FieldError>{save.error.message}</FieldError>}
        {saveRules.isError && <FieldError>{saveRules.error.message}</FieldError>}
        {isDefault && <span className="sr-only">{t("workspaceEditor.builtInSrOnly")}</span>}
      </form>
      {/* A note form is a form of its own, so it sits outside the workspace's form. */}
      {tab === "memory" && workspace && (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">{t("editor.savedAtOnce")}</p>
          <WorkspaceMemoryGroup bridge={bridge} workspaceId={workspace.id} />
        </div>
      )}
    </EditorShell>
  );
}

/** In-pane editor for a new workspace (`id` omitted) or an existing one. */
export function WorkspaceEditor({
  bridge,
  id,
  onDone,
}: {
  bridge: DesktopBridge;
  id?: string;
  onDone: () => void;
}) {
  const { t } = useTranslation("agents");
  const workspaces = useQuery(workspacesQuery(bridge));
  const workspace = workspaces.data?.find((item) => item.id === id);
  useSettingsSubPage(
    id === undefined
      ? t("workspaceEditor.newTitle")
      : (workspace?.name ?? t("workspaceEditor.editTitle")),
  );

  if (!workspaces.isPending && !workspaces.isError && (id === undefined || workspace))
    return (
      <WorkspaceForm
        key={workspace?.id ?? "new"}
        bridge={bridge}
        workspace={workspace}
        workspaces={workspaces.data}
        onDone={onDone}
      />
    );
  return (
    <EditorShell
      title={t("workspaceEditor.editTitle")}
      backLabel={t("workspaceEditor.backToWorkspaces")}
      onBack={onDone}
    >
      {workspaces.isPending ? (
        <Spinner />
      ) : workspaces.isError ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("workspaceEditor.openError")}</AlertTitle>
          <AlertDescription>{workspaces.error.message}</AlertDescription>
        </Alert>
      ) : (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("workspaceEditor.notFound.title")}</AlertTitle>
          <AlertDescription>{t("workspaceEditor.notFound.description")}</AlertDescription>
        </Alert>
      )}
    </EditorShell>
  );
}
