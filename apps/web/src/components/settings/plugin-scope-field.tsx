import type { DesktopBridge, PluginScope } from "@workspace/shared";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Field, FieldLabel } from "@workspace/ui/components/field";
import { Switch } from "@workspace/ui/components/switch";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { agentsQuery, workspacesQuery } from "@/lib/queries";

/** "Use where?": everywhere, or the agents and workspaces ticked. */
export function PluginScopeField({
  bridge,
  value,
  onChange,
}: {
  bridge: DesktopBridge;
  value: PluginScope;
  onChange: (scope: PluginScope) => void;
}) {
  const { t } = useTranslation("extensions");
  const agents = useQuery(agentsQuery(bridge));
  const workspaces = useQuery(workspacesQuery(bridge));
  const groups = [
    { key: "agents", items: agents.data ?? [] },
    { key: "workspaces", items: workspaces.data ?? [] },
  ] as const;

  return (
    <div className="flex flex-col gap-3">
      <Field orientation="horizontal">
        <Switch
          id="plugin-everywhere"
          checked={value.everywhere}
          onCheckedChange={(everywhere) => onChange({ ...value, everywhere })}
        />
        <FieldLabel htmlFor="plugin-everywhere">{t("plugins.scope.everywhere")}</FieldLabel>
      </Field>
      {!value.everywhere &&
        groups.map(({ key, items }) => (
          <fieldset key={key} className="flex flex-col gap-2">
            <legend className="mb-2 text-xs text-muted-foreground">
              {t(`plugins.scope.${key}`)}
            </legend>
            {items.map((item) => (
              <Field key={item.id} orientation="horizontal" className="gap-2.5">
                <Checkbox
                  id={`plugin-${key}-${item.id}`}
                  checked={value[key].includes(item.id)}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      [key]: checked
                        ? [...value[key], item.id]
                        : value[key].filter((id) => id !== item.id),
                    })
                  }
                />
                <FieldLabel htmlFor={`plugin-${key}-${item.id}`} className="text-sm font-normal">
                  {item.icon} {item.name}
                </FieldLabel>
              </Field>
            ))}
          </fieldset>
        ))}
    </div>
  );
}
