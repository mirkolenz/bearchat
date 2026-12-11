import { db } from "@/lib/db";
import { clearFiles } from "@/lib/files";
import { removeKeys } from "@/lib/storage-keys";
import { throwRejected } from "@/lib/utils";

/**
 * Deletes everything the app keeps in this browser and starts over.
 * It works on the storage itself, without the modules that read the config,
 * so it also works when the app failed to start.
 */
export async function resetApp(): Promise<void> {
  removeKeys(localStorage);
  removeKeys(sessionStorage);

  // each store is cleared even if another one fails, such as a database that cannot be opened
  throwRejected(
    await Promise.allSettled([
      db.delete(),
      clearFiles(),
      // ends the proxy's session in cookie mode, which is skipped when the config is unusable
      import("@/lib/connection").then(
        ({ signOut }) => signOut(),
        () => undefined,
      ),
    ]),
  );

  // a fresh start, which also drops everything held in memory
  location.reload();
}
