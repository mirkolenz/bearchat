// Keys of localStorage and sessionStorage, such as the settings and the token, share this namespace.
const keyPrefix = "bearchat:";

/** Removes the app's keys from the storage. */
export function removeKeys(storage: Storage) {
  for (const key of Object.keys(storage).filter((key) => key.startsWith(keyPrefix))) {
    storage.removeItem(key);
  }
}
