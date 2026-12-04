import * as React from "react";
import type { DesktopBridge } from "@workspace/shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { useTranslation } from "react-i18next";

import { ConnectorsSection } from "@/components/settings/connectors-section";
import { PluginsSection } from "@/components/settings/plugins-section";
import {
  SettingsSubPageProvider,
  useSettingsSubPageSetter,
} from "@/components/settings/settings-subpage";
import { SkillsSection } from "@/components/settings/skills-section";

export type ExtensionsTab = "connectors" | "skills" | "packs";

const TABS = [
  { id: "connectors", Component: ConnectorsSection },
  { id: "skills", Component: SkillsSection },
  { id: "packs", Component: PluginsSection },
] as const;

/** Kept while the app runs: the breadcrumb remounts the section to leave an editor. */
let lastTab: ExtensionsTab = "connectors";

/** Settings › Plugins: everything that adds to what the agent can do, in one place. */
export function ExtensionsSection({
  bridge,
  initialTab,
}: {
  bridge: DesktopBridge;
  initialTab?: ExtensionsTab;
}) {
  const { t } = useTranslation("settings");
  const [tab, setTab] = React.useState<ExtensionsTab>(initialTab ?? lastTab);
  const [onSubPage, setOnSubPage] = React.useState(false);
  const setSubPage = useSettingsSubPageSetter();
  // An editor or a form takes the whole page: the tabs would leave it without asking.
  const report = React.useCallback(
    (label: string | null) => {
      setOnSubPage(label !== null);
      setSubPage?.(label);
    },
    [setSubPage],
  );

  return (
    <SettingsSubPageProvider value={report}>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          lastTab = value as ExtensionsTab;
          setTab(lastTab);
        }}
        className="gap-4"
      >
        {!onSubPage && (
          <TabsList>
            {TABS.map(({ id }) => (
              <TabsTrigger key={id} value={id} className="px-3">
                {t(`modal.extensionTabs.${id}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        {TABS.map(({ id, Component }) => (
          <TabsContent key={id} value={id}>
            <Component bridge={bridge} />
          </TabsContent>
        ))}
      </Tabs>
    </SettingsSubPageProvider>
  );
}
