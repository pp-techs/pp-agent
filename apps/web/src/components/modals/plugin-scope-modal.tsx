import * as React from "react";
import { createModal } from "@buiducnhat/better-modal";
import type { DesktopBridge, PluginScope } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { useTranslation } from "react-i18next";

import { PluginScopeField } from "@/components/settings/plugin-scope-field";

type PluginScopeModalProps = {
  bridge: DesktopBridge;
  name: string;
  scope: PluginScope;
  confirmLabel: string;
  /** Shown when installing: what turning the plugin on gives access to. */
  connections?: string[];
};

function PluginScopeDialog({
  visible,
  bridge,
  name,
  scope,
  confirmLabel,
  connections = [],
  onResolve,
}: PluginScopeModalProps & { visible: boolean; onResolve: (scope: PluginScope | null) => void }) {
  const { t } = useTranslation(["extensions", "common"]);
  const [value, setValue] = React.useState(scope);
  return (
    <Dialog open={visible} onOpenChange={(open) => !open && onResolve(null)}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("plugins.scope.title", { name })}</DialogTitle>
          <DialogDescription>{t("plugins.scope.description")}</DialogDescription>
        </DialogHeader>
        <PluginScopeField bridge={bridge} value={value} onChange={setValue} />
        {connections.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("plugins.scope.connections", { names: connections.join(", ") })}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onResolve(null)}>
            {t("common:actions.cancel")}
          </Button>
          <Button onClick={() => onResolve(value)}>{confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Resolves to the chosen places, or null when cancelled. */
export const PluginScopeModal = createModal<PluginScopeModalProps, PluginScope | null>(
  "plugin-scope",
  ({ modal, ...props }) => (
    <PluginScopeDialog
      {...props}
      visible={modal.visible}
      onResolve={(value) => modal.resolve(value)}
    />
  ),
);
