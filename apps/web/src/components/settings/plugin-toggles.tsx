import * as React from "react";
import type { DesktopBridge, PluginSummary } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@workspace/ui/components/item";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { PluginScopeModal } from "@/components/modals/plugin-scope-modal";
import { MoreList } from "@/components/settings/more-list";
import { OptionGroup, SwitchRow } from "@/components/settings/option-group";
import { isWebApp } from "@/lib/bridge";
import { pluginsQuery, useSetPluginScope } from "@/lib/extension-queries";

/**
 * The plugin switches of an agent's or a workspace's editor. Ticks are kept until `apply(id)`
 * runs after saving, because a new agent or workspace has no id before that.
 */
export function usePluginToggles(
  bridge: DesktopBridge,
  kind: "agents" | "workspaces",
  id: string | undefined,
) {
  const { t } = useTranslation(["extensions", "common"]);
  const plugins = useQuery(pluginsQuery(bridge));
  const setScope = useSetPluginScope(bridge);
  const [ticks, setTicks] = React.useState<Record<string, boolean>>({});

  const tick = (name: string) => (Object.hasOwn(ticks, name) ? ticks[name] : undefined);

  /** Saves the ticks for `savedId`, one plugin after another (each rewrites plugins.json). */
  async function apply(savedId: string) {
    for (const plugin of plugins.data ?? []) {
      const ticked = tick(plugin.name);
      if (ticked === undefined || ticked === plugin.scope[kind].includes(savedId)) continue;
      const others = plugin.scope[kind].filter((entry) => entry !== savedId);
      await setScope.mutateAsync({
        name: plugin.name,
        scope: { ...plugin.scope, [kind]: ticked ? [...others, savedId] : others },
      });
    }
  }

  async function changePlaces(plugin: PluginSummary) {
    const scope = await PluginScopeModal.show({
      bridge,
      name: plugin.name,
      // Turning "everywhere" off starts with this agent or workspace still ticked.
      scope: { ...plugin.scope, everywhere: false, [kind]: id === undefined ? [] : [id] },
      confirmLabel: t("common:actions.save"),
    });
    if (scope) setScope.mutate({ name: plugin.name, scope });
  }

  // Plugins are chosen only on the computer.
  const group = !isWebApp && (plugins.data?.length ?? 0) > 0 && (
    <OptionGroup legend={t("plugins.toggles.legend")} description={t(`plugins.toggles.${kind}`)}>
      <MoreList
        items={plugins.data ?? []}
        searchText={(plugin) => `${plugin.name} ${plugin.description}`}
        render={(plugin) =>
          plugin.scope.everywhere ? (
            // A switch could not turn it off for one place only, so the choice of places opens here.
            <Item key={plugin.name} size="xs" className="px-0">
              <ItemContent className="min-w-0">
                <ItemTitle>{plugin.name}</ItemTitle>
                <ItemDescription>{t("plugins.toggles.everywhere")}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void changePlaces(plugin)}
                >
                  {t("plugins.scope.change")}
                </Button>
              </ItemActions>
            </Item>
          ) : (
            <SwitchRow
              key={plugin.name}
              id={`${kind}-plugin-${plugin.name}`}
              label={plugin.name}
              description={plugin.description}
              checked={tick(plugin.name) ?? (id !== undefined && plugin.scope[kind].includes(id))}
              onCheckedChange={(checked) =>
                setTicks((current) => ({ ...current, [plugin.name]: checked }))
              }
            />
          )
        }
      />
    </OptionGroup>
  );

  const changed = (plugins.data ?? []).some(
    (plugin) =>
      tick(plugin.name) !== undefined &&
      tick(plugin.name) !== (id !== undefined && plugin.scope[kind].includes(id)),
  );
  return { plugins: plugins.data ?? [], group, apply, changed };
}
