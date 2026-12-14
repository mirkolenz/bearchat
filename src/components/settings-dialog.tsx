import { KeyRoundIcon, PencilIcon, PlugZapIcon, PlusIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { z } from "zod";

import { DataSection } from "@/components/data-section";
import { DialogBody, DialogPanel } from "@/components/dialog-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import {
  checkServer,
  headerSchema,
  type McpServer,
  serverHeader,
  setServerHeader,
  useServerChecks,
} from "@/lib/mcp";
import {
  jsonCodec,
  mcpServerNameSchema,
  mcpServerURLSchema,
  type SettingKey,
  settingsSchema,
} from "@/lib/schemas";
import {
  lockedSettings,
  resetUserSettings,
  type Settings,
  updateUserSettings,
  useUserSettings,
} from "@/lib/settings";
import { trustTools, useToolChanges } from "@/lib/tool-pins";
import { cn } from "@/lib/utils";

const tools = [
  "pythonTool",
  "fileTools",
  "chatTools",
  "agentTools",
  "skillTools",
] as const satisfies SettingKey[];

const requestBodySchema = jsonCodec(settingsSchema.shape.requestBody);

/** A text field that only saves values that pass its schema. */
function useValidatedText<T>(initial: string, schema: z.ZodType<T>, save: (value: T) => void) {
  const [text, setText] = useState(initial);
  const result = schema.safeParse(text);

  const change = (next: string) => {
    setText(next);
    const parsed = schema.safeParse(next);

    if (parsed.success) {
      save(parsed.data);
    }
  };

  return { text, change, error: result.success ? undefined : result.error.issues[0]?.message };
}

type McpServers = Settings["mcpServers"];

/** The message if something was entered that the schema rejects. */
function issue(schema: z.ZodType, text: string, message: string): string | undefined {
  return text === "" || schema.safeParse(text).success ? undefined : message;
}

/** The header with the key of a server that takes one. */
function HeaderDialog({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  const [header] = useState(() => serverHeader(url));
  const [headerName, setHeaderName] = useState(header?.name ?? "Authorization");
  const [headerValue, setHeaderValue] = useState(header?.value ?? "");
  const draft = { name: headerName.trim(), value: headerValue.trim() };
  const error =
    draft.name !== "" && draft.value !== "" && !headerSchema.safeParse(draft).success
      ? t(($) => $.mcp.headerInvalid)
      : undefined;

  const save = (event: FormEvent) => {
    event.preventDefault();

    if (error === undefined) {
      setServerHeader(url, draft);
      onClose();
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPanel>
        <form onSubmit={save} className="contents">
          <DialogHeader>
            <DialogTitle>{t(($) => $.mcp.header, { name })}</DialogTitle>
            <DialogDescription>{t(($) => $.mcp.headerHint)}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="header-name">{t(($) => $.mcp.headerName)}</FieldLabel>
                <Input
                  id="header-name"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={headerName}
                  onChange={(event) => setHeaderName(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="header-value">{t(($) => $.mcp.headerValue)}</FieldLabel>
                <Input
                  id="header-value"
                  type="password"
                  required
                  placeholder="Bearer …"
                  value={headerValue}
                  onChange={(event) => setHeaderValue(event.target.value)}
                />
              </Field>
              <FieldError>{error}</FieldError>
            </FieldGroup>
          </DialogBody>
          <DialogFooter>
            {header && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setServerHeader(url, undefined);
                  onClose();
                }}
              >
                {t(($) => $.mcp.removeHeader)}
              </Button>
            )}
            <Button type="submit" disabled={error !== undefined}>
              {t(($) => $.common.save)}
            </Button>
          </DialogFooter>
        </form>
      </DialogPanel>
    </Dialog>
  );
}

/** A server with its header, connection check and changed tools, plus the controls given as children. */
function McpServerRow({
  name,
  url,
  children,
}: {
  name: string;
  url: string;
  children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const changes = useToolChanges().get(url);
  const changed = changes?.names ?? [];
  const check = useServerChecks().get(url);

  return (
    <Item variant="outline" size="xs">
      <ItemContent className="min-w-0">
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription className="truncate font-mono text-xs">{url}</ItemDescription>
        {check?.status === "connected" && (
          <ItemDescription>{t(($) => $.mcp.connected, { count: check.tools })}</ItemDescription>
        )}
        {check?.status === "failed" && (
          <ItemDescription className="text-destructive">{check.error}</ItemDescription>
        )}
        {changed.length > 0 && (
          <ItemDescription>
            {t(($) => $.mcp.changedTools, { tools: changed.join(", ") })}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions className="gap-3">
        {changes && changed.length > 0 && (
          <Button variant="outline" size="xs" onClick={() => trustTools(url, changes)}>
            {t(($) => $.mcp.trust)}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t(($) => $.mcp.checkServer, { name })}
          disabled={check?.status === "checking"}
          onClick={() => void checkServer(url)}
        >
          {check?.status === "checking" ? (
            <Spinner aria-label={t(($) => $.common.loading)} />
          ) : (
            <PlugZapIcon />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t(($) => $.mcp.header, { name })}
          onClick={() => setEditing(true)}
        >
          <KeyRoundIcon />
        </Button>
        {children}
      </ItemActions>
      {editing && <HeaderDialog name={name} url={url} onClose={() => setEditing(false)} />}
    </Item>
  );
}

/** Fields for the name and URL of a server, which check its connection once submitted with a new URL. */
function McpServerForm({
  id,
  initial = { name: "", url: "" },
  taken,
  submit,
  onSubmit,
  onCancel,
}: {
  id?: string;
  initial?: McpServer;
  // names of the other servers
  taken: string[];
  submit: ReactNode;
  onSubmit: (server: McpServer) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [url, setURL] = useState(initial.url);
  const entry = { name: name.trim(), url: url.trim() };
  const error =
    issue(
      mcpServerNameSchema,
      entry.name,
      t(($) => $.settings.serverNameInvalid),
    ) ??
    (taken.includes(entry.name) ? t(($) => $.settings.serverNameUsed) : undefined) ??
    issue(
      mcpServerURLSchema,
      entry.url,
      t(($) => $.settings.serverURLInvalid),
    );
  const valid = error === undefined && entry.name !== "" && entry.url !== "";

  const save = (event: FormEvent) => {
    event.preventDefault();

    if (valid) {
      onSubmit(entry);

      // a renamed server keeps its connection
      if (entry.url !== initial.url) {
        void checkServer(entry.url);
      }

      setName("");
      setURL("");
    }
  };

  return (
    <form noValidate onSubmit={save} className="flex flex-col gap-2">
      {/* stacked on phones, where a row leaves the URL too little room */}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id={id}
          aria-label={t(($) => $.settings.serverName)}
          className="sm:max-w-28"
          placeholder="docs"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Input
          type="url"
          aria-label={t(($) => $.common.serverURL)}
          className="font-mono text-xs"
          placeholder="https://example.org/mcp"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={url}
          onChange={(event) => setURL(event.target.value)}
        />
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t(($) => $.common.cancel)}
          </Button>
        )}
        <Button type="submit" variant="outline" disabled={!valid}>
          {submit}
        </Button>
      </div>
      <FieldError>{error}</FieldError>
    </form>
  );
}

/** One row per server, with a switch, editing and removal unless the servers are locked. */
function McpServerList({
  servers,
  locked,
  onChange,
}: {
  servers: McpServers;
  locked: boolean;
  onChange: (servers: McpServers) => void;
}) {
  const [editing, setEditing] = useState<string>();

  // keeps the server's position and switch
  const replace = (key: string, { name, url }: McpServer) => {
    onChange(
      Object.fromEntries(
        Object.entries(servers).map(([other, server]) =>
          other === key ? [name, { ...server, url }] : [other, server],
        ),
      ),
    );
    setEditing(undefined);
  };

  return (
    <ItemGroup className="gap-2">
      {Object.entries(servers).map(([key, server]) =>
        key === editing ? (
          <McpServerForm
            key={key}
            initial={{ name: key, url: server.url }}
            taken={Object.keys(servers).filter((other) => other !== key)}
            submit={t(($) => $.common.save)}
            onSubmit={(entry) => replace(key, entry)}
            onCancel={() => setEditing(undefined)}
          />
        ) : (
          // remounted when the URL changes, so an open header dialog cannot save its draft for another server
          <McpServerRow key={`${key} ${server.url}`} name={key} url={server.url}>
            {!locked && (
              <>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(($) => $.settings.editServer, { name: key })}
                  onClick={() => setEditing(key)}
                >
                  <PencilIcon />
                </Button>
                <Switch
                  aria-label={t(($) => $.settings.enableServer, { name: key })}
                  checked={server.enabled}
                  onCheckedChange={(enabled) =>
                    onChange({ ...servers, [key]: { ...server, enabled } })
                  }
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(($) => $.settings.removeServer, { name: key })}
                  onClick={() =>
                    onChange(
                      Object.fromEntries(
                        Object.entries(servers).filter(([other]) => other !== key),
                      ),
                    )
                  }
                >
                  <XIcon />
                </Button>
              </>
            )}
          </McpServerRow>
        ),
      )}
    </ItemGroup>
  );
}

/** Remounted on reset, so text fields drop their drafts. */
function SettingsFields() {
  const settings = useUserSettings();
  const body = useValidatedText(
    JSON.stringify(settings.requestBody, null, 2),
    requestBodySchema,
    (requestBody) => updateUserSettings({ requestBody }),
  );

  return (
    <FieldGroup>
      {tools
        .filter((tool) => !lockedSettings.has(tool))
        .map((tool) => (
          <Field key={tool} orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor={tool}>{t(($) => $.settings.tools[tool].label)}</FieldLabel>
              <FieldDescription>{t(($) => $.settings.tools[tool].description)}</FieldDescription>
            </FieldContent>
            <Switch
              id={tool}
              checked={settings[tool]}
              onCheckedChange={(checked) => updateUserSettings({ [tool]: checked })}
            />
          </Field>
        ))}
      {/* locked servers are listed for their headers and changed tools */}
      {(!lockedSettings.has("mcpServers") || Object.keys(settings.mcpServers).length > 0) && (
        <Field>
          <FieldLabel htmlFor="mcp-servers">{t(($) => $.settings.mcpServers)}</FieldLabel>
          <FieldDescription>{t(($) => $.settings.mcpServersHint)}</FieldDescription>
          {Object.keys(settings.mcpServers).length > 0 && (
            <McpServerList
              servers={settings.mcpServers}
              locked={lockedSettings.has("mcpServers")}
              onChange={(mcpServers) => updateUserSettings({ mcpServers })}
            />
          )}
          {!lockedSettings.has("mcpServers") && (
            <McpServerForm
              id="mcp-servers"
              taken={Object.keys(settings.mcpServers)}
              submit={
                <>
                  <PlusIcon data-icon="inline-start" />
                  {t(($) => $.common.add)}
                </>
              }
              onSubmit={({ name, url }) =>
                updateUserSettings({
                  mcpServers: { ...settings.mcpServers, [name]: { url, enabled: true } },
                })
              }
            />
          )}
        </Field>
      )}
      {!lockedSettings.has("instructions") && (
        <Field>
          <FieldLabel htmlFor="instructions">{t(($) => $.settings.instructions)}</FieldLabel>
          <Textarea
            id="instructions"
            className="max-h-48"
            value={settings.instructions}
            onChange={(event) => updateUserSettings({ instructions: event.target.value })}
          />
        </Field>
      )}
      {!lockedSettings.has("requestBody") && (
        <Field data-invalid={body.error !== undefined}>
          <FieldLabel htmlFor="request-body">{t(($) => $.settings.requestBody)}</FieldLabel>
          <Textarea
            id="request-body"
            className="max-h-48 font-mono text-xs"
            aria-invalid={body.error !== undefined}
            value={body.text}
            onChange={(event) => body.change(event.target.value)}
          />
          <FieldDescription>
            {t(($) => $.settings.requestBodyHint, { example: '{"top_k": 20}' })}
          </FieldDescription>
          <FieldError>{body.error}</FieldError>
        </Field>
      )}
      <DataSection />
    </FieldGroup>
  );
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [generation, setGeneration] = useState(0);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPanel className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t(($) => $.common.settings)}</DialogTitle>
          <DialogDescription>{t(($) => $.settings.description)}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <SettingsFields key={generation} />
        </DialogBody>
        {/* one row also on phones, where stacked buttons would leave the settings little room */}
        <DialogFooter className="flex-row flex-wrap items-center">
          <a
            href="licenses.txt"
            target="_blank"
            className={cn(buttonVariants({ variant: "link" }), "mr-auto px-0")}
          >
            {t(($) => $.settings.licenses)}
          </a>
          <Button
            variant="outline"
            onClick={() => {
              resetUserSettings();
              setGeneration((current) => current + 1);
            }}
          >
            {t(($) => $.settings.reset)}
          </Button>
          <Button onClick={onClose}>{t(($) => $.common.done)}</Button>
        </DialogFooter>
      </DialogPanel>
    </Dialog>
  );
}
