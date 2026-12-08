import { useSyncExternalStore } from "react";

/** A value outside of React, which components re-render with whenever it is replaced. */
export interface Store<T> {
  get: () => T;
  set: (value: T) => void;
  // calls the listener after every change, until the returned function is called
  subscribe: (listener: () => void) => () => void;
  // resolves once the value satisfies the predicate, checked now and after every change, or once the signal aborts
  when: (predicate: (value: T) => boolean, signal?: AbortSignal) => Promise<void>;
  useValue: () => T;
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  const get = () => value;

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const when = (predicate: (value: T) => boolean, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (signal?.aborted === true || predicate(value)) {
          unsubscribe();
          signal?.removeEventListener("abort", check);
          resolve();
        }
      };

      const unsubscribe = subscribe(check);
      signal?.addEventListener("abort", check);
      check();
    });

  return {
    get,
    set: (next) => {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe,
    when,
    useValue: () => useSyncExternalStore(subscribe, get),
  };
}
