import { type DesktopBridge } from "@workspace/shared";
import { useTranslation } from "react-i18next";

import { BrowserSettings } from "@/components/settings/browser-settings";
import { ComputerSettings } from "@/components/settings/computer-settings";
import { SectionHeading } from "@/components/settings/section-heading";
import { TabbedSection } from "@/components/settings/tabbed-section";

type ComputerTab = "browser" | "apps";
/** Settings › This computer: the browser the agent drives, and the apps it may use. */
export function ThisComputerSection({
  bridge,
  initialTab,
}: {
  bridge: DesktopBridge;
  initialTab?: string;
}) {
  const { t } = useTranslation("settings");
  const page = (content: React.ReactNode) => (
    <div className="flex flex-col gap-6">
      <SectionHeading
        title={t("computerSection.title")}
        description={t("computerSection.description")}
      />
      {content}
    </div>
  );
  return (
    <TabbedSection<ComputerTab>
      initialTab={initialTab}
      id="computer"
      tabs={[
        {
          value: "browser",
          label: t("computerSection.tabs.browser"),
          content: page(<BrowserSettings bridge={bridge} />),
        },
        {
          value: "apps",
          label: t("computerSection.tabs.apps"),
          content: page(<ComputerSettings bridge={bridge} />),
        },
      ]}
    />
  );
}
