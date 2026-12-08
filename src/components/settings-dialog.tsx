import { PlusIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { z } from "zod";

import { DataSection } from "@/components/data-section";
import { DialogBody, DialogPanel } from "@/components/dialog-panel";
import { SkillList } from "@/components/skill-list";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import {
  jsonSchema,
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
import { cn } from "@/lib/utils";

const tools = [
  "pythonTool",
  "fileTools",
  "chatTools",
  "agentTools",
  "skillTools",
] as const satisfies SettingKey[];

const requestBodySchema = jsonSchema.pipe(settingsSchema.shape.requestBody);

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

/** One row per server with a toggle, plus fields that add a server under a new name. */
function McpServerList({
  servers,
  onChange,
}: {
  servers: McpServers;
  onChange: (servers: McpServers) => void;
}) {
  const [name, setName] = useState("");
  const [url, setURL] = useState("");
  const entry = { name: name.trim(), url: url.trim() };
  const error =
    issue(
      mcpServerNameSchema,
      entry.name,
      t(($) => $.settings.serverNameInvalid),
    ) ??
    (Object.hasOwn(servers, entry.name) ? t(($) => $.settings.serverNameUsed) : undefined) ??
    issue(
      mcpServerURLSchema,
      entry.url,
      t(($) => $.settings.serverURLInvalid),
    );
  const addable = error === undefined && entry.name !== "" && entry.url !== "";

  const add = () => {
    if (addable) {
      onChange({ ...servers, [entry.name]: { url: entry.url, enabled: true } });
      setName("");
      setURL("");
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      add();
    }
  };

  return (
    <>
      {Object.keys(servers).length > 0 && (
        <ItemGroup className="gap-2">
          {Object.entries(servers).map(([key, server]) => (
            <Item key={key} variant="outline" size="xs">
              <ItemContent className="min-w-0">
                <ItemTitle>{key}</ItemTitle>
                <ItemDescription className="truncate font-mono text-xs">
                  {server.url}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="gap-3">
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
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
      {/* stacked on phones, where a row leaves the URL too little room */}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="mcp-servers"
          aria-label={t(($) => $.settings.serverName)}
          className="sm:max-w-28"
          placeholder="docs"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={handleKeyDown}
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
          onKeyDown={handleKeyDown}
        />
        <Button variant="outline" disabled={!addable} onClick={add}>
          <PlusIcon data-icon="inline-start" />
          {t(($) => $.common.add)}
        </Button>
      </div>
      <FieldError>{error}</FieldError>
    </>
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
      {/* next to the toggle of the skills, which comes last */}
      {settings.skillTools && <SkillList />}
      {!lockedSettings.has("mcpServers") && (
        <Field>
          <FieldLabel htmlFor="mcp-servers">{t(($) => $.settings.mcpServers)}</FieldLabel>
          <FieldDescription>{t(($) => $.settings.mcpServersHint)}</FieldDescription>
          <McpServerList
            servers={settings.mcpServers}
            onChange={(mcpServers) => updateUserSettings({ mcpServers })}
          />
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
