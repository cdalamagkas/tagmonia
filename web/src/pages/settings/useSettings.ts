/** Loading and saving settings for a section (D75), with what waits for a restart and how sign-in is set up. */
import { useEffect, useState } from "preact/hooks";
import type { SettingsDto, SignInStatusDto } from "../../../../shared/types.ts";
import { api } from "../../api.ts";
import type { NoteValue } from "./Note.tsx";

export function useSettings() {
  const [settings, setSettings] = useState<SettingsDto | null>(null);
  const [pending, setPending] = useState<string[]>([]);
  const [signIn, setSignIn] = useState<SignInStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.settings().then(setSettings, (e: Error) => setError(e.message));
    api.settingsStatus().then((s) => {
      setPending(s.restartRequired);
      setSignIn(s.signIn);
    }, (e: Error) => setError(e.message));
  }, []);
  /** Saves a partial change; the answer is the note to show under the form. */
  const save = async (patch: unknown, done: string): Promise<NoteValue> => {
    try {
      const r = await api.updateSettings(patch);
      setSettings(r.settings);
      setPending(r.restartRequired);
      return { text: done };
    } catch (e) {
      return { text: (e as Error).message, error: true };
    }
  };
  return { settings, pending, signIn, error, save };
}
