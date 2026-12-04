import * as React from "react";
import { DEFAULT_AGENT_ID, type AgentProfile, type DesktopBridge } from "@workspace/shared";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@workspace/ui/components/item";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { Spinner } from "@workspace/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import {
  CopyIcon,
  DownloadIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  ShareIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ConfirmModal } from "@/components/modals/confirm-modal";
import { AgentEditor } from "@/components/settings/agent-editor";
import { SectionHeading } from "@/components/settings/section-heading";
import {
  pluginsQuery,
  useDeleteAgent,
  useImportAgent,
  useSaveAgent,
} from "@/lib/extension-queries";
import { modelKey, modelLabeler } from "@/lib/models";
import { agentsQuery, modelsQuery } from "@/lib/queries";

type View = { kind: "list" } | { kind: "edit"; id?: string };

/**
 * "Sales copy", then "Sales copy 2", "Sales copy 3"… until the name is free. Names are at most 60
 * characters: the original name is shortened (never the "copy" wording) to leave room for the
 * wording and a number.
 */
function copyName(name: string, wording: (name: string) => string, agents: AgentProfile[]) {
  const taken = new Set(agents.map((agent) => agent.name.toLowerCase()));
  const limit = 54;
  const overflow = Math.max(0, wording(name).length - limit);
  const base = wording(name.slice(0, Math.max(1, name.length - overflow)));
  let candidate = base;
  for (let index = 2; taken.has(candidate.toLowerCase()); index++) {
    candidate = `${base} ${index}`;
  }
  return candidate;
}

/** File name for an exported agent: letters, digits, spaces, and hyphens only. */
const exportFileName = (name: string) => name.replace(/[^\p{L}\p{N} -]+/gu, "").trim() || "agent";

function AgentRow({
  bridge,
  agent,
  agents,
  onEdit,
}: {
  bridge: DesktopBridge;
  agent: AgentProfile;
  agents: AgentProfile[];
  onEdit: () => void;
}) {
  const models = useQuery(modelsQuery(bridge));
  const { t } = useTranslation(["agents", "common"]);
  const plugins = useQuery(pluginsQuery(bridge));
  const label = modelLabeler(models.data ?? []);
  // What the agent uses, so it can be told apart without opening it.
  const ownPlugins = (plugins.data ?? []).filter(
    (plugin) => !plugin.scope.everywhere && plugin.scope.agents.includes(agent.id),
  ).length;
  const summary = [
    agent.skills === null
      ? t("agentsSection.summary.skillsAll")
      : t("agentsSection.summary.skills", { count: agent.skills.length }),
    agent.mcpServers === null
      ? t("agentsSection.summary.connectionsAll")
      : t("agentsSection.summary.connections", { count: agent.mcpServers.length }),
    ...(agent.tools === null
      ? []
      : [t("agentsSection.summary.toolsLimited", { count: agent.tools.length })]),
    ...(ownPlugins > 0 ? [t("agentsSection.summary.plugins", { count: ownPlugins })] : []),
    ...(agent.memory ? [] : [t("agentsSection.summary.memoryOff")]),
  ].join(" · ");
  const save = useSaveAgent(bridge);
  const remove = useDeleteAgent(bridge);
  const [exporting, setExporting] = React.useState(false);
  const isDefault = agent.id === DEFAULT_AGENT_ID;
  const agentModel = agent.model;
  const model = agentModel
    ? models.data?.find((item) => modelKey(item) === modelKey(agentModel))
    : undefined;
  const busy = save.isPending || remove.isPending || exporting;

  function onDuplicate() {
    const { id: _id, ...rest } = agent;
    save.mutate(
      {
        ...rest,
        name: copyName(agent.name, (name) => t("agentsSection.copyName", { name }), agents),
      },
      {
        onSuccess: (copy) => toast.success(t("agentsSection.added", { name: copy.name })),
        onError: (error) => toast.error(error.message),
      },
    );
  }

  async function onExport() {
    setExporting(true);
    try {
      const json = await bridge.agent.command({ type: "export_agent", id: agent.id });
      const saved = await bridge.files.saveAgentFile(exportFileName(agent.name), json);
      if (saved) toast.success(t("agentsSection.exported", { name: agent.name }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  }

  async function onDelete() {
    const confirmed = await ConfirmModal.show({
      title: t("agentsSection.deleteConfirm.title"),
      description: t("agentsSection.deleteConfirm.description", {
        name: agent.name,
        fallback: agents[0]?.name ?? t("agentsSection.deleteConfirm.fallback"),
      }),
      confirmLabel: t("common:actions.delete"),
    });
    if (!confirmed) return;
    remove.mutate(agent.id, {
      onSuccess: () => toast.success(t("agentsSection.deleted", { name: agent.name })),
    });
  }

  return (
    <Item variant="outline" size="sm">
      <ItemMedia aria-hidden className="text-2xl">
        {agent.icon}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="flex-wrap">
          {agent.name}
          {isDefault && <Badge variant="secondary">{t("agentsSection.defaultBadge")}</Badge>}
          {agentModel && (
            <Badge variant="outline" title={t("agentsSection.modelBadgeTitle")}>
              {model ? label(model) : t("shared.modelUnavailable", { modelId: agentModel.modelId })}
            </Badge>
          )}
        </ItemTitle>
        {agent.description && (
          <ItemDescription className="line-clamp-2">{agent.description}</ItemDescription>
        )}
        <span className="text-xs text-muted-foreground">{summary}</span>
      </ItemContent>
      <ItemActions>
        {busy && <Spinner />}
        <Button variant="outline" size="sm" onClick={onEdit}>
          <PencilIcon data-icon="inline-start" />
          {t("common:actions.edit")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("agentsSection.actionsFor", { name: agent.name })}
              />
            }
          >
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem disabled={busy} onClick={onDuplicate}>
              <CopyIcon />
              {t("agentsSection.duplicate")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={busy} onClick={() => void onExport()}>
              <ShareIcon />
              {t("common:actions.export")}
            </DropdownMenuItem>
            {!isDefault && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={busy}
                  onClick={() => void onDelete()}
                >
                  <Trash2Icon />
                  {t("common:actions.delete")}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}

export function AgentsSection({ bridge }: { bridge: DesktopBridge }) {
  const agents = useQuery(agentsQuery(bridge));
  const importAgent = useImportAgent(bridge);
  const [view, setView] = React.useState<View>({ kind: "list" });
  const { t } = useTranslation(["agents", "common"]);

  if (view.kind === "edit") {
    return <AgentEditor bridge={bridge} id={view.id} onDone={() => setView({ kind: "list" })} />;
  }

  async function onImport() {
    let json: string | null;
    try {
      json = await bridge.files.openAgentFile();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return;
    }
    if (json === null) return;
    importAgent.mutate(json, {
      onSuccess: (agent) => toast.success(t("agentsSection.added", { name: agent.name })),
    });
  }

  const list = agents.data ?? [];

  return (
    <div className="flex flex-col gap-6">
      <SectionHeading title={t("agentsSection.title")} description={t("agentsSection.description")}>
        <Button variant="outline" disabled={importAgent.isPending} onClick={() => void onImport()}>
          {importAgent.isPending ? <Spinner /> : <DownloadIcon />}
          {t("common:actions.import")}
        </Button>
        <Button onClick={() => setView({ kind: "edit" })}>
          <PlusIcon />
          {t("agentsSection.newAgent")}
        </Button>
      </SectionHeading>

      {agents.isPending ? (
        <div className="flex flex-col gap-2.5">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-16 w-full rounded-2xl" />
          ))}
        </div>
      ) : agents.isError ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("agentsSection.loadError")}</AlertTitle>
          <AlertDescription>{agents.error.message}</AlertDescription>
        </Alert>
      ) : (
        <ItemGroup>
          {list.map((agent) => (
            <AgentRow
              key={agent.id}
              bridge={bridge}
              agent={agent}
              agents={list}
              onEdit={() => setView({ kind: "edit", id: agent.id })}
            />
          ))}
        </ItemGroup>
      )}
    </div>
  );
}
