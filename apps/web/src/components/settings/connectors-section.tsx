import * as React from "react";
import type {
  DesktopBridge,
  EmailAccountView,
  McpServerSettings,
  McpServerView,
} from "@workspace/shared";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui/components/alert";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Item, ItemDescription, ItemTitle } from "@workspace/ui/components/item";
import { Spinner } from "@workspace/ui/components/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { useQuery } from "@tanstack/react-query";
import {
  ClipboardIcon,
  FolderOpenIcon,
  LogInIcon,
  MailIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { BrandLogo } from "@/components/brand-logo";
import { ConfirmModal } from "@/components/modals/confirm-modal";
import { PromptModal } from "@/components/modals/prompt-modal";
import { ComputerOnlyNotice } from "@/components/settings/computer-only-notice";
import { EmailAccountForm } from "@/components/settings/email-account-form";
import {
  McpServerMenu,
  StatusLabel,
  summarizeServerError,
  useMcpServerActions,
} from "@/components/settings/mcp-server-actions";
import { McpServerForm } from "@/components/settings/mcp-server-form";
import { isWebApp } from "@/lib/bridge";
import {
  emailQuery,
  mcpQuery,
  useDeleteEmailAccount,
  useMcpSignIn,
  useSaveMcpServer,
  useTestEmailAccount,
} from "@/lib/extension-queries";
import { connectorDiagnostics, connectorErrorKind } from "@/lib/connector-error";
import { GOOGLE_CLIENT } from "@/lib/google-oauth";
import {
  addressPresetUrl,
  availablePresets,
  connectorHost,
  matchesPreset,
  MCP_CATEGORIES,
  presetServer,
  serverName,
  type McpPreset,
  type McpPresetCategory,
} from "@/lib/mcp-catalog";

type Tab = "all" | McpPresetCategory;

type View = { kind: "list" } | { kind: "form"; name?: string } | { kind: "email"; name?: string };

/**
 * One card: the service on the left (logo, name, what connecting does), the one thing to do with
 * it on the right as a square button, and one line about what is already added underneath.
 */
function CardShell({
  logo,
  title,
  description,
  action,
  children,
  dimmed,
}: {
  logo: React.ReactNode;
  title: string;
  description?: string;
  /** Connect, add another account, another hub, another folder: one button, its label read out only. */
  action?: React.ReactNode;
  /** Under the header: the summary of what is added. */
  children?: React.ReactNode;
  dimmed?: boolean;
}) {
  return (
    <Item
      variant="outline"
      className={`min-w-0 flex-col items-stretch gap-3 p-4 ${dimmed ? "opacity-70" : ""}`}
    >
      <div className="flex items-center gap-3">
        {logo}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <ItemTitle className="truncate">{title}</ItemTitle>
          {description && <ItemDescription className="line-clamp-2">{description}</ItemDescription>}
        </div>
        {action}
      </div>
      {children}
    </Item>
  );
}

/** A failure in plain words, with the details one tap away for whoever has to fix it. */
function ConnectorProblem({
  bridge,
  server,
  connector,
}: {
  bridge: DesktopBridge;
  server: McpServerView;
  connector: string | null;
}) {
  const { t } = useTranslation("extensions");
  const kind = connectorErrorKind(server.error ?? "");
  // A token preset signs in with what the person pasted, so that is what to check.
  const token = connector === "github" && (kind === "signIn" || kind === "refused");

  async function copy() {
    const state = await bridge.updates.state().catch(() => null);
    const report = connectorDiagnostics({
      server,
      connector,
      appVersion: state?.currentVersion ?? "unknown",
    });
    await navigator.clipboard.writeText(report).then(
      () => toast.success(t("connectors.diagnostics.copied")),
      (error: unknown) => toast.error(String(error)),
    );
  }

  return (
    <div className="flex flex-col items-start gap-1 px-3">
      <p className="text-xs break-words text-destructive">
        {token ? t("connectors.tokenRefused") : t(`connectors.problems.${kind}`)}
      </p>
      <Button size="xs" variant="ghost" onClick={() => void copy()}>
        <ClipboardIcon />
        {t("connectors.diagnostics.copy")}
      </Button>
    </div>
  );
}

/** One signed-in account (or folder, or open server) of a service, inside its card. */
function ServerRow({
  bridge,
  server,
  label,
  connector,
  onEdit,
}: {
  bridge: DesktopBridge;
  server: McpServerView;
  label?: string;
  /** The preset the server belongs to; null for a custom one. */
  connector: string | null;
  onEdit: () => void;
}) {
  const { t } = useTranslation("extensions");
  const actions = useMcpServerActions(bridge, server);

  return (
    <div className={`flex flex-col gap-1 ${actions.enabled ? "" : "opacity-70"}`}>
      <div className="flex items-center gap-2 rounded-xl bg-muted/50 py-1.5 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 flex-col">
          {label && <span className="truncate text-sm font-medium">{label}</span>}
          <StatusLabel server={server} />
        </div>
        {actions.busy && <Spinner />}
        {server.state === "needs-auth" && (
          <Button size="sm" variant="outline" disabled={actions.busy} onClick={actions.signIn}>
            <LogInIcon />
            {t("mcp.row.signIn")}
          </Button>
        )}
        <McpServerMenu server={server} actions={actions} onEdit={onEdit} withToggle />
      </div>
      {server.state === "failed" && server.error && (
        <ConnectorProblem bridge={bridge} server={server} connector={connector} />
      )}
    </div>
  );
}

/** A mailbox the person added: its sign-in state, and what they can do with it. */
function EmailRow({
  bridge,
  account,
  onEdit,
}: {
  bridge: DesktopBridge;
  account: EmailAccountView;
  onEdit: () => void;
}) {
  const { t } = useTranslation(["extensions", "common"]);
  const remove = useDeleteEmailAccount(bridge);
  const test = useTestEmailAccount(bridge);
  const name = account.settings.label ?? account.settings.address;
  const busy = remove.isPending || test.isPending;
  const state = !account.hasPassword ? "noPassword" : account.error ? "failed" : "ready";

  async function onDelete() {
    const confirmed = await ConfirmModal.show({
      title: t("email.removeConfirm.title"),
      description: t("email.removeConfirm.description", { name }),
      confirmLabel: t("common:actions.remove"),
    });
    if (!confirmed) return;
    remove.mutate(account.settings.name);
  }

  return (
    <div className={`flex flex-col gap-1 ${account.hasPassword ? "" : "opacity-70"}`}>
      <div className="flex min-w-0 items-center gap-2 rounded-xl bg-muted/50 py-1.5 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{name}</span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              aria-hidden
              className={`size-2 shrink-0 rounded-full ${
                state === "ready"
                  ? "bg-emerald-500"
                  : state === "failed"
                    ? "bg-destructive"
                    : "bg-amber-500"
              }`}
            />
            {t(`email.state.${state}`)}
            {account.settings.label ? ` · ${account.settings.address}` : ""}
          </span>
        </div>
        {busy && <Spinner />}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="icon-sm" aria-label={t("email.actions", { name })} />
            }
          >
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem disabled={busy} onClick={() => test.mutate(account.settings.name)}>
              <RefreshCwIcon />
              {t("email.test")}
            </DropdownMenuItem>
            {!isWebApp && (
              <DropdownMenuItem onClick={onEdit}>
                <PencilIcon />
                {t("common:actions.edit")}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => void onDelete()}>
              <Trash2Icon />
              {t("common:actions.remove")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {account.error && (
        <p
          title={account.error}
          className="line-clamp-6 px-3 text-xs break-words text-destructive [overflow-wrap:anywhere]"
        >
          {summarizeServerError(account.error)}
        </p>
      )}
    </div>
  );
}

type Tone = "ready" | "pending" | "failed" | "off";

const TONE_DOT: Record<Tone, string> = {
  ready: "bg-emerald-500",
  pending: "bg-amber-500",
  failed: "bg-destructive",
  off: "bg-muted-foreground/40",
};

/** The state a card reports for all of its servers: the one that most needs attention. */
function serversTone(servers: readonly McpServerView[]): Tone {
  const states = servers.map((server) => server.state);
  if (states.includes("failed")) return "failed";
  if (states.some((state) => ["needs-auth", "starting", "connecting"].includes(state)))
    return "pending";
  return states.includes("connected") ? "ready" : "off";
}

function mailboxesTone(mailboxes: readonly EmailAccountView[]): Tone {
  if (mailboxes.some((account) => account.hasPassword && account.error)) return "failed";
  return mailboxes.some((account) => !account.hasPassword) ? "pending" : "ready";
}

/** The one line a connected card shows instead of its rows, with the button that opens them. */
function CardSummary({
  tone,
  text,
  name,
  onView,
}: {
  tone: Tone;
  text: React.ReactNode;
  name: string;
  onView: () => void;
}) {
  const { t } = useTranslation("extensions");
  return (
    <div className="flex items-center gap-2 rounded-xl bg-muted/50 py-1.5 pr-1.5 pl-3">
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${TONE_DOT[tone]}`} />
      <span role="status" className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {text}
      </span>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("connectors.details.viewNamed", { name })}
        onClick={onView}
      >
        {t("connectors.details.view")}
      </Button>
    </div>
  );
}

/** A single server's state in words; the summary line draws the dot. */
function StatusText({ server }: { server: McpServerView }) {
  return (
    <span className="[&_[aria-hidden]]:hidden">
      <StatusLabel server={server} />
    </span>
  );
}

/** What tells a service's servers apart: the account's label, the hub's address, or the folder. */
function rowLabel(
  preset: McpPreset,
  settings: McpServerSettings,
  several: boolean,
  mainAccount: string,
) {
  if (preset.setup === "address") return connectorHost(settings.url);
  if (preset.setup === "folder") return settings.args?.at(-1);
  if (preset.setup === "oauth" || preset.setup === "token")
    return settings.account ?? (several ? mainAccount : undefined);
  return undefined;
}

export function ConnectorsSection({ bridge }: { bridge: DesktopBridge }) {
  const { t } = useTranslation(["extensions", "common"]);
  const overview = useQuery(mcpQuery(bridge));
  const email = useQuery(emailQuery(bridge));
  const save = useSaveMcpServer(bridge);
  const signIn = useMcpSignIn(bridge);
  const [view, setView] = React.useState<View>({ kind: "list" });
  const [connecting, setConnecting] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<Tab>("all");
  // The card whose details dialog is open: "email", a preset id, or `custom:<server name>`.
  const [details, setDetails] = React.useState<string | null>(null);

  const servers = overview.data?.servers ?? [];
  const back = () => setView({ kind: "list" });

  if (view.kind === "email") {
    const editing = email.data?.find((account) => account.settings.name === view.name)?.settings;
    return (
      <EmailAccountForm
        key={view.name ?? ""}
        bridge={bridge}
        account={editing}
        existingNames={(email.data ?? []).map((account) => account.settings.name)}
        onDone={back}
      />
    );
  }

  if (view.kind === "form") {
    const editing = servers.find((server) => server.settings.name === view.name)?.settings;
    return (
      <McpServerForm
        key={view.name ?? ""}
        bridge={bridge}
        server={editing}
        existingNames={servers.map((server) => server.settings.name)}
        onDone={back}
      />
    );
  }

  const groups = availablePresets(GOOGLE_CLIENT).map((preset) => ({
    preset,
    servers: servers.filter((server) => matchesPreset(preset, server.settings)),
  }));
  const grouped = new Set(groups.flatMap((group) => group.servers));
  const custom = servers.filter((server) => !grouped.has(server));
  const connected = groups.filter((group) => group.servers.length > 0);
  const available = groups.filter((group) => group.servers.length === 0);
  const ready = overview.isSuccess && !isWebApp && connecting === null;

  const mailboxes = email.data ?? [];
  const emailCard = (
    <CardShell
      key="email"
      logo={<BrandLogo src={null} fallback={<MailIcon />} />}
      title={t("email.cardTitle")}
      description={t("email.cardDescription")}
      action={
        !isWebApp && (
          <Button
            size="icon"
            variant="outline"
            aria-label={t("email.add")}
            title={t("email.add")}
            onClick={() => {
              setDetails(null);
              setView({ kind: "email" });
            }}
          >
            <PlusIcon />
          </Button>
        )
      }
    >
      {mailboxes.length > 0 && (
        <CardSummary
          tone={mailboxesTone(mailboxes)}
          text={[
            t("connectors.details.accounts", { count: mailboxes.length }),
            mailboxesTone(mailboxes) === "failed" && t("email.state.failed"),
            mailboxesTone(mailboxes) === "pending" && t("email.state.noPassword"),
          ]
            .filter(Boolean)
            .join(" · ")}
          name={t("email.cardTitle")}
          onView={() => setDetails("email")}
        />
      )}
    </CardShell>
  );
  const edit = (server: McpServerView) => () => {
    setDetails(null);
    setView({ kind: "form", name: server.settings.name });
  };

  async function connect(preset: McpPreset, existing: McpServerView[]) {
    let folder = "";
    let address = "";
    let account: string | undefined;
    let token: string | undefined;
    if (preset.setup === "folder") {
      const picked = await bridge.files.pickFolder().catch((error: Error) => {
        toast.error(error.message);
        return null;
      });
      if (!picked) return;
      folder = picked;
    } else if (preset.setup === "address") {
      const typed = await PromptModal.show({
        title: t("connectors.address.title", { name: preset.name }),
        description: t("connectors.address.description", { name: preset.name }),
        label: t("connectors.address.label"),
        placeholder: preset.addressExample,
        initialValue: "",
        confirmLabel: t("connectors.connect"),
      });
      if (!typed) return;
      if (!addressPresetUrl(preset, typed)) {
        toast.error(t("connectors.address.invalid", { example: preset.addressExample }));
        return;
      }
      address = typed;
    } else if ((preset.setup === "oauth" || preset.setup === "token") && existing.length > 0) {
      // A second account needs a name, to tell it from the first in the cards and for the agent.
      const label = await PromptModal.show({
        title: t("connectors.addAccount.title", { name: preset.name }),
        description: t("connectors.addAccount.description"),
        label: t("connectors.addAccount.label"),
        placeholder: t("connectors.addAccount.placeholder"),
        initialValue: "",
        confirmLabel: t("connectors.connect"),
      });
      if (!label) return;
      account = label;
    }
    if (preset.setup === "token") {
      const typed = await PromptModal.show({
        title: t("connectors.token.title", { name: preset.name }),
        description: t("connectors.token.description", { name: preset.name, url: preset.tokenUrl }),
        label: t("connectors.token.label"),
        placeholder: t("connectors.token.placeholder"),
        initialValue: "",
        confirmLabel: t("connectors.connect"),
        secret: true,
      });
      if (!typed) return;
      token = typed;
    }
    const about = t(`connectors.items.${preset.id}.description`);
    const name = serverName(
      preset,
      account,
      servers.map((server) => server.settings.name),
    );
    const server = presetServer(preset, {
      name,
      description: account ? `${preset.name} (${account}): ${about}` : about,
      account,
      folder,
      address,
      token,
      googleClient: GOOGLE_CLIENT,
    });
    // A card whose last server was removed from its dialog must not reopen it.
    setDetails(null);
    setConnecting(preset.id);
    const added = await save.mutateAsync({ server }).then(
      () => true,
      () => false, // the mutation already showed the error
    );
    if (added) {
      toast.success(t("mcpForm.toast.added", { name: preset.name }));
      if (preset.setup === "oauth" || preset.setup === "address") {
        // A failed or cancelled sign-in leaves the server with its own Sign in button.
        await signIn.mutateAsync(name).then(
          () => toast.success(t("mcp.toast.signedIn", { name: preset.name })),
          () => undefined,
        );
      }
    }
    setConnecting(null);
  }

  function presetCard({ preset, servers: own }: { preset: McpPreset; servers: McpServerView[] }) {
    const folder = preset.setup === "folder";
    const address = preset.setup === "address";
    const first = own.length === 0;
    // An open server is one; every other kind can be added again (another account, another hub).
    const canAdd = !isWebApp && (first || preset.setup !== "open");
    const label = first
      ? t(folder ? "connectors.chooseFolder" : "connectors.connect")
      : t(
          folder
            ? "connectors.addFolder"
            : address
              ? "connectors.addAddress"
              : "connectors.addAccount.action",
        );
    return (
      <CardShell
        key={preset.id}
        logo={<BrandLogo src={preset.logo} fallback={<FolderOpenIcon />} />}
        title={preset.name}
        description={t(`connectors.items.${preset.id}.description`)}
        action={
          canAdd && (
            <Button
              size="icon"
              variant="outline"
              aria-label={label}
              title={label}
              disabled={!ready}
              onClick={() => void connect(preset, own)}
            >
              {connecting === preset.id ? <Spinner /> : folder ? <FolderOpenIcon /> : <PlusIcon />}
            </Button>
          )
        }
      >
        {own.length > 0 && (
          <CardSummary
            tone={serversTone(own)}
            text={
              own.length > 1 ? (
                [
                  t("connectors.details.accounts", { count: own.length }),
                  serversTone(own) === "failed" && t("mcp.states.failed"),
                  own.some((server) => server.state === "needs-auth") && t("mcp.states.needsAuth"),
                ]
                  .filter(Boolean)
                  .join(" · ")
              ) : (
                <StatusText server={own[0]!} />
              )
            }
            name={preset.name}
            onView={() => setDetails(preset.id)}
          />
        )}
      </CardShell>
    );
  }

  function presetRows({ preset, servers: own }: { preset: McpPreset; servers: McpServerView[] }) {
    return own.map((server) => (
      <ServerRow
        key={server.settings.name}
        bridge={bridge}
        server={server}
        label={rowLabel(preset, server.settings, own.length > 1, t("connectors.mainAccount"))}
        connector={preset.id}
        onEdit={edit(server)}
      />
    ));
  }

  // A category with no card has no tab: without a Google client there are no Google presets.
  const shownCategories = MCP_CATEGORIES.filter((category) =>
    groups.some((group) => group.preset.category === category),
  );
  const inTab = (category: McpPresetCategory) => tab === "all" || tab === category;
  // The mailbox card is not a preset; it is listed with the work services.
  const showsEmail = inTab("work");
  const shownConnected = connected.filter((group) => inTab(group.preset.category));
  const shownAvailable = available.filter((group) => inTab(group.preset.category));
  // Servers that match no preset have no category, so only "All" lists them.
  const shownCustom = tab === "all" ? custom : [];
  const emailConnected = showsEmail && mailboxes.length > 0;
  const emailAvailable = showsEmail && mailboxes.length === 0;
  const anyConnected = shownConnected.length + shownCustom.length > 0 || emailConnected;
  const anyAvailable = shownAvailable.length > 0 || emailAvailable;

  const detailsGroup = connected.find((group) => group.preset.id === details);
  const detailsCustom = custom.find((server) => details === `custom:${server.settings.name}`);
  const detailsEmail = details === "email" && mailboxes.length > 0;
  const detailsTitle = detailsEmail
    ? t("email.cardTitle")
    : (detailsGroup?.preset.name ?? detailsCustom?.settings.name);

  // Sits on the line of the first section's title.
  const addCustom = !isWebApp && (
    <Button
      variant="outline"
      size="sm"
      onClick={() => {
        setDetails(null);
        setView({ kind: "form" });
      }}
    >
      <PlusIcon />
      {t("connectors.custom.action")}
    </Button>
  );
  const heading = (title: string, action?: React.ReactNode) => (
    <div className="flex min-h-8 items-center justify-between gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {action}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {isWebApp && <ComputerOnlyNotice />}

      {overview.isError && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{t("mcp.loadError")}</AlertTitle>
          <AlertDescription>{overview.error.message}</AlertDescription>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="gap-4">
        {/* A phone shows every category, on as many lines as it takes, instead of scrolling. */}
        <TabsList className="max-w-full justify-start max-sm:h-auto! max-sm:w-full max-sm:flex-wrap">
          {(["all", ...shownCategories] as const).map((value) => (
            <TabsTrigger key={value} value={value} className="px-3 max-sm:h-7 max-sm:flex-none">
              {t(`connectors.categories.${value}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab} className="flex flex-col gap-6">
          {anyConnected && (
            <section className="flex flex-col gap-3">
              {heading(t("connectors.sections.connected"), addCustom)}
              <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
                {emailConnected && emailCard}
                {shownConnected.map(presetCard)}
                {shownCustom.map((server) => (
                  <CardShell
                    key={server.settings.name}
                    logo={<BrandLogo src={null} fallback={<PlugIcon />} />}
                    title={server.settings.name}
                    description={server.settings.description}
                  >
                    <CardSummary
                      tone={serversTone([server])}
                      text={<StatusText server={server} />}
                      name={server.settings.name}
                      onView={() => setDetails(`custom:${server.settings.name}`)}
                    />
                  </CardShell>
                ))}
              </div>
            </section>
          )}

          {anyAvailable && (
            <section className="flex flex-col gap-3">
              {heading(t("connectors.sections.available"), !anyConnected && addCustom)}
              <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
                {emailAvailable && emailCard}
                {shownAvailable.map(presetCard)}
              </div>
            </section>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={detailsTitle !== undefined} onOpenChange={(open) => !open && setDetails(null)}>
        <DialogContent className="max-h-[80vh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{detailsTitle}</DialogTitle>
            <DialogDescription>
              {detailsEmail
                ? t("email.cardDescription")
                : detailsGroup
                  ? t(`connectors.items.${detailsGroup.preset.id}.description`)
                  : detailsCustom?.settings.description}
            </DialogDescription>
          </DialogHeader>
          <div className="flex min-w-0 flex-col gap-2 overflow-y-auto">
            {detailsEmail &&
              mailboxes.map((account) => (
                <EmailRow
                  key={account.settings.name}
                  bridge={bridge}
                  account={account}
                  onEdit={() => {
                    setDetails(null);
                    setView({ kind: "email", name: account.settings.name });
                  }}
                />
              ))}
            {detailsGroup && presetRows(detailsGroup)}
            {detailsCustom && (
              <ServerRow
                bridge={bridge}
                server={detailsCustom}
                connector={null}
                onEdit={edit(detailsCustom)}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
