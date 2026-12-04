import { DownloadIcon, RotateCcwIcon, UploadIcon } from "lucide-react";
import { startTransition, useActionState, useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { useConfirm } from "@/hooks/use-confirm";
import { t } from "@/i18n";
import { jsonSchema } from "@/lib/schemas";
import { errorMessage } from "@/lib/utils";

interface Status {
  message?: string;
  error?: string;
}

// The data modules are loaded on demand, so the section also works where the app failed to start.
const actions = {
  export: async () => {
    await (await import("@/lib/threads")).downloadBackup();
    return undefined;
  },
  import: async (file: File) => {
    const { importThreads } = await import("@/lib/threads");
    const count = await importThreads(jsonSchema.parse(await file.text()));
    return t(($) => $.data.imported, { count });
  },
  reset: async () => {
    await (await import("@/lib/reset")).resetApp();
    return undefined;
  },
};

/**
 * Exports, imports and resets the data in this browser, which needs no server,
 * so it is shown in the settings, on the sign-in screen, and when the app fails to start.
 */
export function DataSection() {
  const importInput = useRef<HTMLInputElement>(null);
  const [status, run, pending] = useActionState(
    async (_previous: Status, action: () => Promise<string | undefined>): Promise<Status> => {
      try {
        return { message: await action() };
      } catch (error) {
        return { error: errorMessage(error) };
      }
    },
    {},
  );
  const perform = (action: () => Promise<string | undefined>) => startTransition(() => run(action));
  const reset = useConfirm(() => perform(actions.reset));

  return (
    <>
      <Field orientation="responsive">
        <FieldContent>
          <FieldLabel>{t(($) => $.common.chats)}</FieldLabel>
          <FieldDescription>{t(($) => $.data.chatsHint)}</FieldDescription>
        </FieldContent>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => perform(actions.export)}
          >
            <DownloadIcon />
            {t(($) => $.common.export)}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => importInput.current?.click()}
          >
            <UploadIcon />
            {t(($) => $.common.import)}
          </Button>
        </div>
        <input
          ref={importInput}
          type="file"
          accept="application/json"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];

            if (file) {
              perform(() => actions.import(file));
            }

            event.target.value = "";
          }}
        />
      </Field>
      <Field orientation="responsive">
        <FieldContent>
          <FieldLabel>{t(($) => $.data.reset)}</FieldLabel>
          <FieldDescription>{t(($) => $.data.resetHint)}</FieldDescription>
        </FieldContent>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={pending}
          onClick={reset.click}
        >
          <RotateCcwIcon />
          {t(($) => $.data[reset.confirming ? "confirmReset" : "resetApp"])}
        </Button>
      </Field>
      {status.message && <FieldDescription>{status.message}</FieldDescription>}
      <FieldError>{status.error}</FieldError>
    </>
  );
}
