import { useEffect, useRef, useState } from "react";

import { t } from "@/i18n";

/** The language of a tag, undefined if it is invalid, where Android writes en_US instead of en-US. */
function languageOf(tag: string): string | undefined {
  try {
    return new Intl.Locale(tag.replaceAll("_", "-")).language;
  } catch {
    return undefined;
  }
}

// Chromium loads its voices on first use, so they are requested ahead of the first click
if ("speechSynthesis" in window) {
  speechSynthesis.getVoices();
}

/**
 * Reads text aloud, or stops reading.
 * Only on-device voices are used, since the browser's default may send the text to a server.
 */
export async function toggleReadAloud(text: string) {
  if (speechSynthesis.speaking || speechSynthesis.pending) {
    speechSynthesis.cancel();
    return;
  }

  const language = languageOf(navigator.language);
  const voice = speechSynthesis
    .getVoices()
    .find(({ localService, lang }) => localService && languageOf(lang) === language);

  if (voice === undefined) {
    throw new Error(t(($) => $.errors.readAloudUnavailable, { language: navigator.language }));
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  speechSynthesis.speak(utterance);
}

// the quality level, which TypeScript's DOM types do not cover yet
declare global {
  interface SpeechRecognitionOptions {
    quality?: "command" | "dictation" | "conversation";
  }
}

const options: SpeechRecognitionOptions = {
  langs: [navigator.language],
  processLocally: true,
  quality: "dictation",
};
// only Chromium offers on-device recognition, other browsers would ignore the property and may use a server
const supported = "SpeechRecognition" in window && "processLocally" in SpeechRecognition.prototype;

/** Installs the language pack if needed, which browsers report as missing until the app asked for it once. */
async function prepareDictation() {
  const availability = await SpeechRecognition.available(options);

  if (availability === "unavailable") {
    throw new Error(t(($) => $.errors.dictationUnavailable, { language: navigator.language }));
  }

  if (availability !== "available" && !(await SpeechRecognition.install(options))) {
    throw new Error(t(($) => $.errors.dictationInstall, { language: navigator.language }));
  }
}

/** Runs the recognition until it ends, failing with errors other than silence and being stopped. */
function recognize(recognition: SpeechRecognition): Promise<void> {
  return new Promise((resolve, reject) => {
    recognition.addEventListener("end", () => resolve());
    recognition.addEventListener("error", ({ error }) => {
      if (error === "not-allowed") {
        reject(new Error(t(($) => $.errors.microphoneBlocked)));
      } else if (error !== "aborted" && error !== "no-speech") {
        reject(new Error(t(($) => $.errors.dictationFailed, { error })));
      }
    });
    recognition.start();
  });
}

/** Dictation that only runs on-device, so audio never leaves the browser. */
export function useDictation(onText: (text: string) => void) {
  // preparing until the microphone listens, such as while the language pack is downloaded
  const [status, setStatus] = useState<"idle" | "preparing" | "listening">("idle");
  // set while preparing too, so that a second toggle cancels instead of starting another one
  const recognition = useRef<SpeechRecognition>(null);

  // dictation ends with the chat, e.g. when another one is opened
  useEffect(
    () => () => {
      const current = recognition.current;
      recognition.current = null;
      current?.abort();
    },
    [],
  );

  // ends the instance's session unless another one took its place
  const release = (instance: SpeechRecognition) => {
    if (recognition.current === instance) {
      recognition.current = null;
      setStatus("idle");
    }
  };

  const toggle = async () => {
    const current = recognition.current;

    if (current) {
      release(current);
      current.stop();
      return;
    }

    const instance = new SpeechRecognition();
    instance.lang = navigator.language;
    instance.continuous = true;
    instance.processLocally = true;
    instance.addEventListener("start", () => {
      if (recognition.current === instance) {
        setStatus("listening");
      }
    });
    instance.addEventListener("result", (event) => {
      const results = Array.from(event.results).slice(event.resultIndex);
      onText(results.map((result) => result[0].transcript.trim()).join(" "));
    });
    recognition.current = instance;
    setStatus("preparing");

    await prepareDictation()
      // unless it was stopped or the chat closed in the meantime
      .then(() => (recognition.current === instance ? recognize(instance) : undefined))
      .catch((error: unknown) => {
        // failures after it was stopped no longer matter
        if (recognition.current === instance) {
          throw error;
        }
      })
      .finally(() => release(instance));
  };

  return { supported, status, toggle };
}
