import * as React from "react";
import {
  DEFAULT_AGENT_ID,
  type AgentProfile,
  type DesktopBridge,
  type ModelRef,
} from "@workspace/shared";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { Textarea } from "@workspace/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible";
import { ToggleGroup, ToggleGroupItem } from "@workspace/ui/components/toggle-group";
import { ChevronRightIcon, PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { EditorShell } from "@/components/settings/editor-shell";
import { MoreList } from "@/components/settings/more-list";
import { OptionGroup, SubOptions, SwitchRow } from "@/components/settings/option-group";
import { usePluginToggles } from "@/components/settings/plugin-toggles";
import { useSettingsSubPage } from "@/components/settings/settings-subpage";
import {
  agentToolOptionsQuery,
  mcpQuery,
  skillsQuery,
  workspaceSkillOptionsQuery,
  useSaveAgent,
} from "@/lib/extension-queries";
import { groupByProvider, modelKey, modelLabeler } from "@/lib/models";
import { agentsQuery, modelsQuery } from "@/lib/queries";

const NAME_MAX = 60;
const ICON_MAX = 8;
const DEFAULT_ICON = "🤖";
const INSTRUCTIONS_MAX = 20000;
const STARTERS_MAX = 20;
const STARTER_MAX = 300;
const ICON_PICKS = ["🤖", "📊", "📝", "💼", "📈", "🧾", "🧑‍💼", "🛠️", "📚", "💬"];

/** Select value for "no model of its own". */
const KEEP_MODEL = "keep";

const AGENT_TABS = ["general", "instructions", "abilities"] as const;
type AgentTab = (typeof AGENT_TABS)[number];

/** Agent tools whose label and description are translated in the `agents` namespace. */
const TOOL_OPTION_NAMES = [
  "read",
  "ls",
  "find",
  "grep",
  "read_document",
  "current_datetime",
  "web_search",
  "web_fetch",
  "browser",
  "computer",
  "memory_save",
  "memory_list",
  "memory_search",
  "memory_forget",
  "todo_write",
  "delegate_task",
  "ask_user",
  "sessions",
  "schedule_manage",
  "skill_manage",
  "office_read",
  "office_edit",
  "write",
  "edit",
  "bash",
  "powershell",
] as const;
type ToolOptionName = (typeof TOOL_OPTION_NAMES)[number];

/** Unknown tools (not in the list) keep the backend's English text. */
const isToolOptionName = (name: string): name is ToolOptionName =>
  (TOOL_OPTION_NAMES as readonly string[]).includes(name);

interface ChecklistOption {
  name: string;
  label: string;
  description?: string;
  /** Why the option may not work right now, for example "Off in Settings › Advanced › Tools". */
  hint?: string;
}

/**
 * "All" switch plus a checklist. `selected` null means everything, including what is added later.
 * Names that are not among the options (removed, or not installed yet) stay listed so they can be
 * unticked.
 */
function ChecklistField({
  id,
  legend,
  description,
  allLabel,
  allDescription,
  options,
  loading,
  error,
  emptyText,
  selected,
  onChange,
  hidden,
}: {
  id: string;
  legend: string;
  description: string;
  allLabel: string;
  allDescription: string;
  options: ChecklistOption[];
  loading: boolean;
  error: string | null;
  emptyText: string;
  selected: string[] | null;
  onChange: (selected: string[] | null) => void;
  /** Names shown elsewhere (a plugin's): not listed here, not even as "not installed". */
  hidden?: ReadonlySet<string>;
}) {
  const { t } = useTranslation("agents");
  const known = new Set([...options.map((option) => option.name), ...(hidden ?? [])]);
  // What was chosen when the page opened comes first; rows do not move while they are ticked.
  const [first] = React.useState(() => new Set(selected ?? []));
  const rows: ChecklistOption[] = [
    ...options,
    ...(selected ?? [])
      .filter((name) => !known.has(name))
      .map((name) => ({ name, label: name, hint: t("agentEditor.checklist.notInstalled") })),
  ].sort((a, b) => Number(first.has(b.name)) - Number(first.has(a.name)));
  const chosen = new Set(selected ?? []);

  return (
    <OptionGroup
      legend={
        <>
          {legend}
          {selected !== null && (
            <span className="text-xs font-normal text-muted-foreground">
              {t("agentEditor.checklist.count", { count: chosen.size, total: rows.length })}
            </span>
          )}
        </>
      }
      description={description}
      action={
        <ToggleGroup
          aria-label={allLabel}
          variant="outline"
          size="sm"
          spacing={0}
          value={[selected === null ? "all" : "some"]}
          onValueChange={(value: string[]) => {
            if (value[0] === "all") onChange(null);
            else if (value[0] === "some" && selected === null)
              onChange(options.map((option) => option.name));
          }}
        >
          <ToggleGroupItem value="all">{t("agentEditor.checklist.all")}</ToggleGroupItem>
          {/* Choosing starts from every item, so it waits for the list. */}
          <ToggleGroupItem value="some" disabled={loading || error !== null}>
            {t("agentEditor.checklist.some")}
          </ToggleGroupItem>
        </ToggleGroup>
      }
    >
      {selected === null ? (
        <FieldDescription className="text-xs">{allDescription}</FieldDescription>
      ) : (
        <SubOptions>
          {loading ? (
            <Spinner />
          ) : error ? (
            <FieldError>{error}</FieldError>
          ) : rows.length === 0 ? (
            <FieldDescription className="text-xs">{emptyText}</FieldDescription>
          ) : (
            <MoreList
              items={rows}
              searchText={(option) => `${option.label} ${option.description ?? ""}`}
              render={(option) => {
                const checkboxId = `${id}-${option.name}`;
                return (
                  <Field key={option.name} orientation="horizontal" className="gap-2.5">
                    <Checkbox
                      id={checkboxId}
                      checked={chosen.has(option.name)}
                      onCheckedChange={(checked) =>
                        onChange(
                          checked
                            ? [...(selected ?? []), option.name]
                            : (selected ?? []).filter((item) => item !== option.name),
                        )
                      }
                    />
                    <FieldContent className="min-w-0 gap-0.5">
                      <FieldLabel htmlFor={checkboxId} className="flex-wrap text-sm font-normal">
                        {option.label}
                        {option.hint && (
                          <span className="text-xs text-muted-foreground">· {option.hint}</span>
                        )}
                      </FieldLabel>
                      {option.description && (
                        <FieldDescription className="line-clamp-2 text-xs">
                          {option.description}
                        </FieldDescription>
                      )}
                    </FieldContent>
                  </Field>
                );
              }}
            />
          )}
        </SubOptions>
      )}
    </OptionGroup>
  );
}

function ModelField({
  bridge,
  value,
  onChange,
}: {
  bridge: DesktopBridge;
  value: ModelRef | null;
  onChange: (model: ModelRef | null) => void;
}) {
  const { t } = useTranslation("agents");
  const models = useQuery(modelsQuery(bridge));
  const available = models.data ?? [];
  const label = modelLabeler(available);
  const currentKey = value ? modelKey(value) : KEEP_MODEL;
  const missing = value !== null && !available.some((model) => modelKey(model) === currentKey);
  const items = [
    { value: KEEP_MODEL, label: t("agentEditor.model.keep") },
    ...(missing && value
      ? [{ value: currentKey, label: t("shared.modelUnavailable", { modelId: value.modelId }) }]
      : []),
    ...available.map((model) => ({
      value: modelKey(model),
      label: `${label(model)} · ${model.providerName}`,
    })),
  ];

  function onSelect(next: string | null) {
    if (next === null || next === currentKey) return;
    const model = available.find((item) => modelKey(item) === next);
    onChange(model ? { provider: model.provider, modelId: model.modelId } : null);
  }

  return (
    <OptionGroup legend={t("shared.model")} description={t("agentEditor.model.description")}>
      <Select items={items} value={currentKey} onValueChange={onSelect}>
        <SelectTrigger
          className="w-full"
          aria-label={t("shared.model")}
          disabled={models.isPending}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={KEEP_MODEL}>{t("agentEditor.model.keep")}</SelectItem>
          {missing && value && (
            <SelectItem value={currentKey} disabled>
              {t("shared.modelUnavailable", { modelId: value.modelId })}
            </SelectItem>
          )}
          {groupByProvider(available).map(([provider, group]) => (
            <SelectGroup key={provider}>
              <SelectLabel>{group.name}</SelectLabel>
              {group.models.map((model) => (
                <SelectItem key={modelKey(model)} value={modelKey(model)} disabled={model.needsKey}>
                  {model.needsKey
                    ? t("shared.modelNeedsKey", { name: label(model) })
                    : label(model)}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </OptionGroup>
  );
}

function StarterPromptsField({
  value,
  onChange,
}: {
  value: string[];
  onChange: (prompts: string[]) => void;
}) {
  const { t } = useTranslation("agents");
  return (
    <OptionGroup
      legend={t("agentEditor.starterPrompts.legend")}
      description={t("agentEditor.starterPrompts.description")}
    >
      {value.map((prompt, index) => (
        <div key={index} className="flex items-center gap-2">
          <Input
            aria-label={t("agentEditor.starterPrompts.inputLabel", { number: index + 1 })}
            value={prompt}
            maxLength={STARTER_MAX}
            placeholder={t("agentEditor.starterPrompts.placeholder")}
            onChange={(event) =>
              onChange(value.map((item, at) => (at === index ? event.target.value : item)))
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("agentEditor.starterPrompts.remove", { number: index + 1 })}
            onClick={() => onChange(value.filter((_, at) => at !== index))}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={value.length >= STARTERS_MAX}
          onClick={() => onChange([...value, ""])}
        >
          <PlusIcon data-icon="inline-start" />
          {t("agentEditor.starterPrompts.add")}
        </Button>
      </div>
    </OptionGroup>
  );
}

function AgentForm({
  bridge,
  agent,
  agents,
  onDone,
}: {
  bridge: DesktopBridge;
  /** Agent being edited; undefined when creating one. */
  agent?: AgentProfile;
  agents: AgentProfile[];
  onDone: () => void;
}) {
  const [name, setName] = React.useState(agent?.name ?? "");
  const [icon, setIcon] = React.useState(agent?.icon ?? DEFAULT_ICON);
  const [description, setDescription] = React.useState(agent?.description ?? "");
  const [instructions, setInstructions] = React.useState(agent?.instructions ?? "");
  const [model, setModel] = React.useState<ModelRef | null>(agent?.model ?? null);
  const [tools, setTools] = React.useState(agent?.tools ?? null);
  const [mcpServers, setMcpServers] = React.useState(agent?.mcpServers ?? null);
  const [skills, setSkills] = React.useState(agent?.skills ?? null);
  const [starterPrompts, setStarterPrompts] = React.useState(agent?.starterPrompts ?? []);
  const [memory, setMemory] = React.useState(agent?.memory ?? true);
  const [touched, setTouched] = React.useState(false);
  const [tab, setTab] = React.useState<AgentTab>("general");
  const { t, i18n } = useTranslation(["agents", "common"]);
  const save = useSaveAgent(bridge);
  const pluginToggles = usePluginToggles(bridge, "agents", agent?.id);
  const fromPlugins = {
    skills: new Set(pluginToggles.plugins.flatMap((plugin) => plugin.skills)),
    servers: new Set(pluginToggles.plugins.flatMap((plugin) => plugin.servers)),
  };
  const toolOptions = useQuery(agentToolOptionsQuery(bridge));
  const mcp = useQuery(mcpQuery(bridge));
  const globalSkills = useQuery(skillsQuery(bridge));
  const workspaceSkills = useQuery(workspaceSkillOptionsQuery(bridge));
  const skillList = {
    isPending: globalSkills.isPending || workspaceSkills.isPending,
    error: globalSkills.error ?? workspaceSkills.error,
    // The agent reports only workspace skills that load: never one named like an installed skill.
    data: [...(workspaceSkills.data ?? []), ...(globalSkills.data ?? [])].sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  };

  const trimmedName = name.trim();
  const nameTaken = agents.some(
    (other) => other.id !== agent?.id && other.name.toLowerCase() === trimmedName.toLowerCase(),
  );
  const errors = {
    name: !trimmedName
      ? t("agentEditor.errors.nameRequired")
      : trimmedName.length > NAME_MAX
        ? t("shared.maxChars", { max: NAME_MAX })
        : nameTaken
          ? t("agentEditor.errors.nameTaken")
          : null,
    instructions:
      instructions.length > INSTRUCTIONS_MAX
        ? t("shared.maxChars", { max: INSTRUCTIONS_MAX.toLocaleString(i18n.language) })
        : null,
  };
  const valid = !errors.name && !errors.instructions;
  const values = {
    name,
    icon,
    description,
    instructions,
    model,
    tools,
    mcpServers,
    skills,
    starterPrompts,
    memory,
  };
  const [initial] = React.useState(() => values);
  const changed = (...keys: (keyof typeof values)[]) =>
    keys.some((key) => JSON.stringify(values[key]) !== JSON.stringify(initial[key]));
  const tabChanges: Record<AgentTab, boolean> = {
    general: changed("name", "icon", "description", "model", "starterPrompts", "memory"),
    instructions: changed("instructions"),
    abilities: changed("tools", "mcpServers", "skills") || pluginToggles.changed,
  };
  const dirty = Object.values(tabChanges).some(Boolean);

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    if (!valid) {
      setTab(errors.name ? "general" : "instructions");
      return;
    }
    save.mutate(
      {
        id: agent?.id,
        name: trimmedName,
        icon: icon.trim() || DEFAULT_ICON,
        description: description.trim(),
        instructions: instructions.trim(),
        tools,
        mcpServers,
        skills,
        model,
        starterPrompts: starterPrompts.map((prompt) => prompt.trim()).filter(Boolean),
        memory,
      },
      {
        onSuccess: async (saved) => {
          try {
            await pluginToggles.apply(saved.id);
          } catch (error) {
            toast.error(error instanceof Error ? error.message : String(error));
            return;
          }
          toast.success(t("agentEditor.saved", { name: saved.name }));
          onDone();
        },
      },
    );
  }

  const title = agent
    ? t("agentEditor.editNamed", { name: agent.name })
    : t("agentEditor.newTitle");
  return (
    <EditorShell
      title={title}
      subtitle={
        agent?.id === DEFAULT_AGENT_ID
          ? t("agentEditor.subtitleDefault")
          : t("agentEditor.subtitle")
      }
      backLabel={t("agentEditor.backToAgents")}
      onBack={onDone}
      tabs={AGENT_TABS.map((value) => ({
        value,
        label: t(`agentEditor.tabs.${value}`),
        marked:
          tabChanges[value] ||
          (touched &&
            ((value === "general" && Boolean(errors.name)) ||
              (value === "instructions" && Boolean(errors.instructions)))),
      }))}
      tab={tab}
      onTabChange={setTab}
      formId="agent-form"
      dirty={dirty}
      saving={save.isPending}
      saveLabel={agent ? t("shared.saveChanges") : t("agentEditor.create")}
      canSave={agent === undefined || dirty}
    >
      <form id="agent-form" onSubmit={onSubmit} className="flex flex-col gap-6">
        {tab === "general" && (
          <FieldGroup>
            <div className="flex items-start gap-3">
              <Field className="w-20 shrink-0">
                <FieldLabel htmlFor="agent-icon">{t("shared.icon")}</FieldLabel>
                <Input
                  id="agent-icon"
                  value={icon}
                  onChange={(event) => setIcon(event.target.value)}
                  maxLength={ICON_MAX}
                  autoComplete="off"
                  className="text-center text-lg"
                />
              </Field>
              <Field data-invalid={touched && Boolean(errors.name)}>
                <FieldLabel htmlFor="agent-name">{t("shared.name")}</FieldLabel>
                <Input
                  id="agent-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("agentEditor.fields.namePlaceholder")}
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
            <Field>
              <FieldLabel htmlFor="agent-description">
                {t("agentEditor.fields.description.label")}
              </FieldLabel>
              <Textarea
                id="agent-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t("agentEditor.fields.description.placeholder")}
                className="min-h-16"
              />
              <FieldDescription>{t("agentEditor.fields.description.help")}</FieldDescription>
            </Field>
            <ModelField bridge={bridge} value={model} onChange={setModel} />
            <OptionGroup legend={t("agentEditor.memory.legend")}>
              <SwitchRow
                id="agent-memory"
                label={t("agentEditor.memory.label")}
                description={t("agentEditor.memory.description")}
                checked={memory}
                onCheckedChange={setMemory}
              />
            </OptionGroup>
            <StarterPromptsField value={starterPrompts} onChange={setStarterPrompts} />
          </FieldGroup>
        )}
        {tab === "instructions" && (
          <FieldGroup>
            <Field data-invalid={touched && Boolean(errors.instructions)}>
              <FieldLabel htmlFor="agent-instructions">{t("shared.instructions")}</FieldLabel>
              <Textarea
                id="agent-instructions"
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder={t("agentEditor.fields.instructions.placeholder")}
                aria-invalid={touched && Boolean(errors.instructions)}
                className="min-h-[50vh] resize-y"
              />
              {touched && errors.instructions ? (
                <FieldError>{errors.instructions}</FieldError>
              ) : (
                <FieldDescription>{t("agentEditor.fields.instructions.help")}</FieldDescription>
              )}
            </Field>
          </FieldGroup>
        )}
        {tab === "abilities" && (
          <FieldGroup>
            {pluginToggles.group}
            <ChecklistField
              id="agent-skills"
              legend={t("agentEditor.skills.legend")}
              description={t("agentEditor.skills.description")}
              allLabel={t("agentEditor.skills.allLabel")}
              allDescription={t("agentEditor.skills.allDescription")}
              options={(skillList.data ?? [])
                .filter((skill) => !fromPlugins.skills.has(skill.name))
                .map((skill) => ({
                  name: skill.name,
                  label: skill.name,
                  description: skill.description,
                  hint: skill.enabled ? undefined : t("agentEditor.skills.off"),
                }))}
              loading={skillList.isPending}
              error={skillList.error?.message ?? null}
              emptyText={t("agentEditor.skills.empty")}
              selected={skills}
              onChange={setSkills}
              hidden={fromPlugins.skills}
            />
            <ChecklistField
              id="agent-mcp"
              legend={t("agentEditor.mcp.legend")}
              description={t("agentEditor.mcp.description")}
              allLabel={t("agentEditor.mcp.allLabel")}
              allDescription={t("agentEditor.mcp.allDescription")}
              options={(mcp.data?.servers ?? [])
                .filter((server) => !fromPlugins.servers.has(server.settings.name))
                .map((server) => ({
                  name: server.settings.name,
                  label: server.settings.name,
                  description: server.settings.description,
                  hint: server.settings.enabled ? undefined : t("agentEditor.mcp.off"),
                }))}
              loading={mcp.isPending}
              error={mcp.error?.message ?? null}
              emptyText={t("agentEditor.mcp.empty")}
              selected={mcpServers}
              onChange={setMcpServers}
              hidden={fromPlugins.servers}
            />
            <Collapsible defaultOpen={tools !== null} className="flex flex-col gap-3">
              <CollapsibleTrigger className="group flex items-center gap-2 text-left text-sm font-medium">
                <ChevronRightIcon className="size-4 transition-transform group-data-[panel-open]:rotate-90" />
                {t("agentEditor.advanced.label")}
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-3 pl-6">
                <FieldDescription className="text-xs">
                  {t("agentEditor.advanced.description")}
                </FieldDescription>
                <ChecklistField
                  id="agent-tools"
                  legend={t("agentEditor.tools.legend")}
                  description={t("agentEditor.tools.description")}
                  allLabel={t("agentEditor.tools.allLabel")}
                  allDescription={t("agentEditor.tools.allDescription")}
                  options={(toolOptions.data ?? []).map((tool) => ({
                    name: tool.name,
                    label: isToolOptionName(tool.name)
                      ? t(`toolOptions.${tool.name}.label`)
                      : tool.label,
                    description: isToolOptionName(tool.name)
                      ? t(`toolOptions.${tool.name}.description`)
                      : tool.description,
                    hint: tool.globallyOff ? t("agentEditor.tools.off") : undefined,
                  }))}
                  loading={toolOptions.isPending}
                  error={toolOptions.error?.message ?? null}
                  emptyText={t("agentEditor.tools.empty")}
                  selected={tools}
                  onChange={setTools}
                />
              </CollapsibleContent>
            </Collapsible>
          </FieldGroup>
        )}
        {save.isError && <FieldError>{save.error.message}</FieldError>}
      </form>
    </EditorShell>
  );
}

/** In-pane editor for a new agent (`id` omitted) or an existing one. */
export function AgentEditor({
  bridge,
  id,
  onDone,
}: {
  bridge: DesktopBridge;
  id?: string;
  onDone: () => void;
}) {
  const { t } = useTranslation("agents");
  const agents = useQuery(agentsQuery(bridge));
  const agent = agents.data?.find((item) => item.id === id);
  useSettingsSubPage(
    id === undefined ? t("agentEditor.newTitle") : (agent?.name ?? t("agentEditor.editTitle")),
  );

  if (!agents.isPending && !agents.isError && (id === undefined || agent))
    return (
      <AgentForm
        key={agent?.id ?? "new"}
        bridge={bridge}
        agent={agent}
        agents={agents.data}
        onDone={onDone}
      />
    );
  return (
    <EditorShell
      title={t("agentEditor.editTitle")}
      backLabel={t("agentEditor.backToAgents")}
      onBack={onDone}
    >
      {agents.isPending ? (
        <Spinner />
      ) : agents.isError ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("agentEditor.openError")}</AlertTitle>
          <AlertDescription>{agents.error.message}</AlertDescription>
        </Alert>
      ) : (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("agentEditor.notFound.title")}</AlertTitle>
          <AlertDescription>{t("agentEditor.notFound.description")}</AlertDescription>
        </Alert>
      )}
    </EditorShell>
  );
}
