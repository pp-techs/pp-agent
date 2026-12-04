import type { DesktopBridge } from "@workspace/shared";
import { useTranslation } from "react-i18next";

import { ConnectorsSection } from "@/components/settings/connectors-section";
import { PluginsSection } from "@/components/settings/plugins-section";
import { SkillsSection } from "@/components/settings/skills-section";
import { TabbedSection } from "@/components/settings/tabbed-section";

export type ExtensionsTab = "connectors" | "skills" | "packs";

/** Settings › Plugins: everything that adds to what the agent can do, in one place. */
export function ExtensionsSection({
  bridge,
  initialTab,
}: {
  bridge: DesktopBridge;
  initialTab?: string;
}) {
  const { t } = useTranslation("settings");
  return (
    <TabbedSection<ExtensionsTab>
      initialTab={initialTab}
      id="plugins"
      tabs={[
        {
          value: "connectors",
          label: t("modal.extensionTabs.connectors"),
          content: <ConnectorsSection bridge={bridge} />,
        },
        {
          value: "skills",
          label: t("modal.extensionTabs.skills"),
          content: <SkillsSection bridge={bridge} />,
        },
        {
          value: "packs",
          label: t("modal.extensionTabs.packs"),
          content: <PluginsSection bridge={bridge} />,
        },
      ]}
    />
  );
}
