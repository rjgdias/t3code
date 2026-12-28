import {
  catalogServer,
  installedCatalogServer,
  type McpCatalogSetup,
} from "@t3tools/client-runtime/mcp-catalog";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, EyeIcon, EyeOffIcon, PlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { normalizeSearchText } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { McpServerIcon } from "../McpServerIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button, InlineButton } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { EditControl } from "./EditControl";
import { MCP_CATALOG, type McpCatalogEntry } from "./mcpCatalog";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const SUGGESTED = 4;

export function McpCatalogSection({
  environmentId,
  environmentLabel,
  configs,
  canEdit,
  lockedReason,
  disabledReason,
  onAdded,
  onAddManually,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly configs: Readonly<Record<string, McpServerConfig>>;
  readonly canEdit: boolean;
  readonly lockedReason: string | undefined;
  readonly disabledReason: string | undefined;
  readonly onAdded: (name: string, access: McpCatalogSetup["access"]) => void;
  readonly onAddManually: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const labelId = useId();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [asking, setAsking] = useState<McpCatalogEntry | null>(null);
  const returnFocusId = useRef("");

  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  const matches = MCP_CATALOG.filter((entry) => {
    const text = normalizeSearchText(
      `${entry.name} ${m(entry.description)} ${m(entry.searchTerms)}`,
    );
    return words.every((word) => text.includes(word));
  });
  const shown = words.length > 0 || showAll ? matches : matches.slice(0, SUGGESTED);

  /** Resolves to what went wrong, or null once the service is saved. */
  const add = async (entry: McpCatalogEntry, key?: string): Promise<string | null> => {
    // Read now, since another client may have added a server while a dialog was open.
    const saved =
      appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.mcpServers ??
      configs;
    if (installedCatalogServer(entry.setup, saved) !== undefined) return null;
    const { name, config } = catalogServer(entry.id, entry.setup, saved, key);
    setAdding(entry.id);
    setFailures(({ [entry.id]: _, ...others }) => others);
    const result = await save({
      environmentId,
      input: { patch: { mcpServers: { [name]: config } } },
    });
    setAdding(null);
    if (result._tag === "Failure") return formatEnvironmentQueryError(result.cause, m);
    toastManager.add({ type: "success", title: gt`Added ${{ server: entry.name }}` });
    // "Installed" replaces the button that had focus, so the service's name takes it.
    returnFocusId.current = `${labelId}-${entry.id}`;
    if (asking === null) document.getElementById(returnFocusId.current)?.focus();
    onAdded(name, entry.setup.access);
    return null;
  };

  const start = async (entry: McpCatalogEntry) => {
    if (entry.setup.access === "key" || entry.setup.access === "command") {
      returnFocusId.current = `${labelId}-${entry.id}-action`;
      setAsking(entry);
      return;
    }
    const failure = await add(entry);
    if (failure !== null) setFailures((current) => ({ ...current, [entry.id]: failure }));
  };

  return (
    <SettingsSection
      id="mcp-catalog"
      title={gt`Add a connection`}
      description={<T>Choose a service to use with your agents.</T>}
      headerAction={
        <EditControl lockedReason={lockedReason} disabledReason={disabledReason}>
          <Button size="sm" variant="outline" disabled={!canEdit} onClick={onAddManually}>
            <PlusIcon aria-hidden />
            <T>Add manually</T>
          </Button>
        </EditControl>
      }
    >
      <div className="px-3 py-3 sm:px-4">
        <Input
          type="search"
          value={query}
          aria-label={gt`Search services`}
          placeholder={gt`Search services`}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {shown.map((entry) => {
        const installed = installedCatalogServer(entry.setup, configs);
        const failure = failures[entry.id];
        const busy = adding === entry.id;
        return (
          <SettingsRow
            key={entry.id}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <McpServerIcon icon={undefined} command={entry.setup.access === "command"} />
                <span
                  id={`${labelId}-${entry.id}`}
                  tabIndex={-1}
                  className="min-w-0 truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {entry.name}
                </span>
              </span>
            }
            description={
              <>
                {m(entry.description)}
                {failure === undefined ? null : (
                  <span role="alert" className="mt-1 block text-destructive-foreground">
                    {gt`Couldn't add ${{ server: entry.name }}: ${{ reason: failure }}`}
                  </span>
                )}
              </>
            }
            control={
              installed !== undefined ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                  {installed.enabled ? (
                    <T context="a connection that is set up">Installed</T>
                  ) : (
                    <T context="a connection that is set up but turned off">Installed · Off</T>
                  )}
                </span>
              ) : (
                <EditControl lockedReason={lockedReason} disabledReason={disabledReason}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEdit || adding !== null}
                    aria-busy={busy}
                    id={`${labelId}-${entry.id}-action`}
                    // The visible action, then the service: "Review command Playwright".
                    aria-labelledby={`${labelId}-${entry.id}-action ${labelId}-${entry.id}`}
                    onClick={() => void start(entry)}
                  >
                    {busy ? <Spinner size="sm" /> : null}
                    {busy ? (
                      <T>Adding…</T>
                    ) : failure !== undefined ? (
                      <T>Try again</T>
                    ) : entry.setup.access === "oauth" ? (
                      <T context="verb, adds a service and signs in to it">Connect</T>
                    ) : entry.setup.access === "command" ? (
                      <T>Review command</T>
                    ) : (
                      <T context="verb, adds a service agents can use">Add</T>
                    )}
                  </Button>
                </EditControl>
              )
            }
          />
        );
      })}
      {shown.length === 0 ? (
        <SettingsRow
          title={<T>No service found</T>}
          description={<T>You can add any MCP server manually.</T>}
        />
      ) : null}
      {words.length === 0 && matches.length > SUGGESTED ? (
        <div className="px-3 py-2 sm:px-4">
          <Button size="sm" variant="ghost" onClick={() => setShowAll(!showAll)}>
            {showAll ? <T>Show fewer</T> : <T>See all connections</T>}
          </Button>
        </div>
      ) : null}
      <Dialog
        open={asking?.setup.access === "key"}
        onOpenChange={(open) => {
          if (!open) setAsking(null);
        }}
      >
        <DialogPopup
          className="max-w-md"
          finalFocus={() => document.getElementById(returnFocusId.current)}
        >
          {asking?.setup.access === "key" ? (
            <KeyForm key={asking.id} entry={asking} onAdd={add} onClose={() => setAsking(null)} />
          ) : null}
        </DialogPopup>
      </Dialog>
      <AlertDialog
        open={asking?.setup.access === "command"}
        onOpenChange={(open) => {
          if (!open && adding === null) setAsking(null);
        }}
      >
        <AlertDialogPopup finalFocus={() => document.getElementById(returnFocusId.current)}>
          {asking?.setup.access === "command" ? (
            <CommandReview
              key={asking.id}
              entry={asking}
              command={[asking.setup.command, ...asking.setup.args].join(" ")}
              environmentLabel={environmentLabel}
              onAdd={add}
              onClose={() => setAsking(null)}
            />
          ) : null}
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

function KeyForm({
  entry,
  onAdd,
  onClose,
}: {
  readonly entry: McpCatalogEntry;
  readonly onAdd: (entry: McpCatalogEntry, key: string) => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const formId = useId();
  const inputId = useId();
  const errorId = useId();
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    if (key.trim() === "") {
      setProblem(gt`Paste the access key.`);
      return;
    }
    setSaving(true);
    const failure = await onAdd(entry, key);
    setSaving(false);
    if (failure === null) onClose();
    else setProblem(failure);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{gt`Add ${{ server: entry.name }}`}</DialogTitle>
        <DialogDescription>
          {gt`Paste your ${{ server: entry.name }} access key. It is kept in this environment's secure storage.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          noValidate
          className="grid gap-1.5 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label htmlFor={inputId} className="font-medium">
            <T>Access key</T>
          </label>
          <div className="flex items-center gap-2">
            <Input
              id={inputId}
              type={visible ? "text" : "password"}
              value={key}
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
              aria-invalid={problem !== null}
              aria-describedby={problem === null ? undefined : errorId}
              onChange={(event) => {
                setKey(event.target.value);
                setProblem(null);
              }}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-pressed={visible}
              aria-label={visible ? gt`Hide access key` : gt`Show access key`}
              onClick={() => setVisible(!visible)}
            >
              {visible ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
            </Button>
          </div>
          {problem === null ? null : (
            <span id={errorId} role="alert" className="text-xs text-destructive-foreground">
              {problem}
            </span>
          )}
          {entry.keyHelp === undefined ? null : (
            <InlineButton
              render={<a href={entry.keyHelp} target="_blank" rel="noreferrer" />}
              className="justify-self-start text-xs"
            >
              <T>How to get a key</T>
              <ExternalLinkIcon aria-hidden />
            </InlineButton>
          )}
        </form>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" form={formId} disabled={saving} aria-busy={saving}>
          {saving ? <Spinner size="sm" /> : null}
          <T context="verb, adds a service agents can use">Add</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function CommandReview({
  entry,
  command,
  environmentLabel,
  onAdd,
  onClose,
}: {
  readonly entry: McpCatalogEntry;
  readonly command: string;
  readonly environmentLabel: string;
  readonly onAdd: (entry: McpCatalogEntry) => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const confirm = async () => {
    setSaving(true);
    const failure = await onAdd(entry);
    setSaving(false);
    if (failure === null) onClose();
    else setProblem(failure);
  };
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{gt`Run ${{ server: entry.name }} on this environment?`}</AlertDialogTitle>
        <AlertDialogDescription>
          <T>
            This connection downloads and runs a program on{" "}
            <strong>
              <Var>{environmentLabel}</Var>
            </strong>
            . Continue only if you trust where it comes from.
          </T>
        </AlertDialogDescription>
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-start">
          <code dir="ltr" className="min-w-0 grow font-mono text-xs wrap-anywhere">
            {command}
          </code>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={isCopied ? gt`Copied` : gt`Copy command`}
            onClick={() => copyToClipboard(command)}
          >
            {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
          </Button>
        </div>
        <InlineButton
          render={<a href={entry.source} target="_blank" rel="noreferrer" />}
          className="justify-self-start text-xs"
        >
          <T>Official page</T>
          <ExternalLinkIcon aria-hidden />
        </InlineButton>
        {problem === null ? null : (
          <p role="alert" className="text-xs text-destructive-foreground">
            {problem}
          </p>
        )}
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose disabled={saving} render={<Button variant="outline" disabled={saving} />}>
          <T>Cancel</T>
        </AlertDialogClose>
        <Button disabled={saving} aria-busy={saving} onClick={() => void confirm()}>
          {saving ? <Spinner size="sm" /> : null}
          <T>Confirm and add</T>
        </Button>
      </AlertDialogFooter>
    </>
  );
}
