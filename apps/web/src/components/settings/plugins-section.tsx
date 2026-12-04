import * as React from "react";
import {
  DEFAULT_AGENT_ID,
  type DesktopBridge,
  type PluginSourcePreview,
  type PluginSummary,
  type SourcePlugin,
} from "@workspace/shared";
import { Alert, AlertDescription } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@workspace/ui/components/item";
import { Spinner } from "@workspace/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { InfoIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ConfirmModal } from "@/components/modals/confirm-modal";
import { PluginScopeModal } from "@/components/modals/plugin-scope-modal";
import { MoreList } from "@/components/settings/more-list";
import { ComputerOnlyNotice } from "@/components/settings/computer-only-notice";
import { isWebApp } from "@/lib/bridge";
import {
  pluginsQuery,
  useInstallPlugin,
  usePreviewPluginSource,
  useRemovePlugin,
  useSetPluginScope,
} from "@/lib/extension-queries";
import { agentsQuery, workspacesQuery } from "@/lib/queries";
import { useChatStore } from "@/stores/chat-store";

/** What a plugin holds, in one line. */
function Contents({ skills, servers }: { skills: number; servers: number }) {
  const { t } = useTranslation("extensions");
  return (
    <span className="text-xs text-muted-foreground">
      {[
        t("plugins.skillCount", { count: skills }),
        t("plugins.serverCount", { count: servers }),
      ].join(" · ")}
    </span>
  );
}

/** One plugin of a repository, with everything it would add shown before it is installed. */
function FoundPlugin({
  plugin,
  busy,
  installing,
  onInstall,
}: {
  plugin: SourcePlugin;
  busy: boolean;
  installing: boolean;
  onInstall: () => void;
}) {
  const { t } = useTranslation("extensions");
  return (
    <Item variant="outline" className="items-start">
      <ItemContent className="min-w-0">
        <ItemTitle>{plugin.name}</ItemTitle>
        {plugin.description && <ItemDescription>{plugin.description}</ItemDescription>}
        {plugin.installedAs !== plugin.name && (
          <p className="text-xs text-muted-foreground">
            {t("plugins.installedAs", { name: plugin.installedAs })}
          </p>
        )}
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            <Contents skills={plugin.skills.length} servers={plugin.servers.length} />
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5 break-words">
            {plugin.skills.map((skill) => (
              <li key={`skill-${skill}`}>{skill}</li>
            ))}
            {plugin.servers.map((server) => (
              <li key={`server-${server.name}`}>
                {server.name} ({server.host})
              </li>
            ))}
          </ul>
        </details>
        {plugin.unsupported.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("plugins.leftOut", {
              parts: plugin.unsupported.map((part) => t(`plugins.parts.${part}`)).join(", "),
            })}
          </p>
        )}
        {plugin.unsupported.includes("localServers") && (
          <p className="text-xs text-destructive">{t("plugins.needsProgram")}</p>
        )}
      </ItemContent>
      <ItemActions>
        <Button size="sm" disabled={busy || plugin.installed} onClick={onInstall}>
          {installing && <Spinner />}
          {plugin.installed ? t("plugins.installed") : t("plugins.install")}
        </Button>
      </ItemActions>
    </Item>
  );
}

function AddPlugin({ bridge }: { bridge: DesktopBridge }) {
  const { t } = useTranslation("extensions");
  const preview = usePreviewPluginSource(bridge);
  const install = useInstallPlugin(bridge);
  const [source, setSource] = React.useState("");
  const [found, setFound] = React.useState<{ source: string; result: PluginSourcePreview } | null>(
    null,
  );
  const error = (install.error ?? preview.error)?.message;

  function look(event: React.FormEvent) {
    event.preventDefault();
    const wanted = source.trim();
    // Looking again mid-install would swap the list under the plugin being added.
    if (!wanted || preview.isPending || install.isPending) return;
    install.reset();
    setFound(null);
    preview.mutate(wanted, { onSuccess: (result) => setFound({ source: wanted, result }) });
  }

  async function add({ name, servers }: SourcePlugin) {
    if (!found) return;
    // Starts with the agent in use, so a new plugin does not spread to the others by itself.
    const agentId = useChatStore.getState().agent?.id ?? DEFAULT_AGENT_ID;
    const scope = await PluginScopeModal.show({
      bridge,
      name,
      scope: { everywhere: false, agents: [agentId], workspaces: [] },
      confirmLabel: t("plugins.install"),
      connections: servers.map((server) => server.name),
    });
    if (!scope) return;
    install.mutate(
      { source: found.source, name, scope },
      {
        onSuccess: () => {
          toast.success(t("plugins.added", { name }));
          setFound({
            ...found,
            result: {
              ...found.result,
              plugins: found.result.plugins.map((plugin) =>
                plugin.name === name ? { ...plugin, installed: true } : plugin,
              ),
            },
          });
        },
      },
    );
  }

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{t("plugins.add")}</h3>
      <form className="flex gap-2" onSubmit={look}>
        <Input
          aria-label={t("plugins.sourceLabel")}
          value={source}
          onChange={(event) => setSource(event.target.value)}
          placeholder="https://github.com/owner/repo"
          autoComplete="off"
          spellCheck={false}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!source.trim() || preview.isPending || install.isPending}
        >
          {preview.isPending && <Spinner />}
          {t("plugins.find")}
        </Button>
      </form>
      {error && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {found && (
        <>
          <Alert>
            <InfoIcon />
            <AlertDescription>{t("plugins.trust")}</AlertDescription>
          </Alert>
          {found.result.plugins.map((plugin) => (
            <FoundPlugin
              key={plugin.name}
              plugin={plugin}
              busy={install.isPending}
              installing={install.isPending && install.variables.name === plugin.name}
              onInstall={() => void add(plugin)}
            />
          ))}
        </>
      )}
    </section>
  );
}

export function PluginsSection({ bridge }: { bridge: DesktopBridge }) {
  const { t } = useTranslation(["extensions", "common"]);
  const plugins = useQuery(pluginsQuery(bridge));
  const remove = useRemovePlugin(bridge);
  const setScope = useSetPluginScope(bridge);
  const agents = useQuery(agentsQuery(bridge));
  const workspaces = useQuery(workspacesQuery(bridge));

  function usedIn({ scope }: PluginSummary) {
    if (scope.everywhere) return t("plugins.scope.everywhere");
    // Until both lists arrive, "nowhere" could be wrong.
    if (agents.isPending || workspaces.isPending) return null;
    const names = [
      ...(agents.data ?? []).filter((agent) => scope.agents.includes(agent.id)),
      ...(workspaces.data ?? []).filter((workspace) => scope.workspaces.includes(workspace.id)),
    ].map((item) => `${item.icon} ${item.name}`);
    return names.length > 0
      ? t("plugins.scope.usedIn", { names: names.join(", ") })
      : t("plugins.scope.nowhere");
  }

  async function onChangeScope(plugin: PluginSummary) {
    const scope = await PluginScopeModal.show({
      bridge,
      name: plugin.name,
      scope: plugin.scope,
      confirmLabel: t("common:actions.save"),
    });
    if (scope) setScope.mutate({ name: plugin.name, scope });
  }

  async function onRemove(plugin: PluginSummary) {
    const confirmed = await ConfirmModal.show({
      title: t("plugins.removeConfirm.title", { name: plugin.name }),
      description: t("plugins.removeConfirm.description"),
      confirmLabel: t("common:actions.remove"),
    });
    if (confirmed) remove.mutate(plugin.name);
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">{t("plugins.description")}</p>
      {isWebApp && <ComputerOnlyNotice />}
      {plugins.isError && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertDescription>{plugins.error.message}</AlertDescription>
        </Alert>
      )}
      {(plugins.data?.length ?? 0) > 0 && (
        <MoreList
          className="flex flex-col gap-2"
          items={plugins.data ?? []}
          searchText={(plugin) => `${plugin.name} ${plugin.description}`}
          render={(plugin) => (
            <Item key={plugin.name} variant="outline">
              <ItemContent className="min-w-0">
                <ItemTitle>{plugin.name}</ItemTitle>
                {plugin.description && <ItemDescription>{plugin.description}</ItemDescription>}
                <span className="truncate text-xs text-muted-foreground">{plugin.source}</span>
                <Contents skills={plugin.skills.length} servers={plugin.servers.length} />
                {usedIn(plugin) && (
                  <span className="text-xs text-muted-foreground">{usedIn(plugin)}</span>
                )}
              </ItemContent>
              {!isWebApp && (
                <ItemActions>
                  <Button size="sm" variant="outline" onClick={() => void onChangeScope(plugin)}>
                    {t("plugins.scope.change")}
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("plugins.remove", { name: plugin.name })}
                    disabled={remove.isPending}
                    onClick={() => void onRemove(plugin)}
                  >
                    <Trash2Icon />
                  </Button>
                </ItemActions>
              )}
            </Item>
          )}
        />
      )}
      {!isWebApp && <AddPlugin bridge={bridge} />}
    </div>
  );
}
