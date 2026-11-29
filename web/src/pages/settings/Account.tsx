/**
 * Settings → Account (D71, D84): who you are signed in as and how; with a local password, a form to change it
 * (accounts from an identity provider or a proxy change their password there); and the appearance, light or dark.
 */
import { useEffect, useState } from "preact/hooks";
import type { AuthState } from "../../../../shared/types.ts";
import { api } from "../../api.ts";
import { type Appearance, getAppearance, setAppearance } from "../../theme.ts";
import { Note, type NoteValue } from "./Note.tsx";

export function AccountSection() {
  return (
    <>
      <AccountCard />
      <AppearanceCard />
    </>
  );
}

const APPEARANCES: { value: Appearance; label: string; note: string }[] = [
  { value: "system", label: "Like the system", note: "Light or dark as your device is set, changing with it." },
  { value: "light", label: "Light", note: "" },
  { value: "dark", label: "Dark", note: "" },
];

/** Light, dark, or as the system is set (D84): kept in this browser, so each device can differ. */
function AppearanceCard() {
  const [appearance, choose] = useState<Appearance>(getAppearance);
  return (
    <section class="tm-card">
      <h2>Appearance</h2>
      <div class="tm-radio-list" role="radiogroup" aria-label="Appearance">
        {APPEARANCES.map((a) => (
          <label key={a.value} class="tm-check">
            <input
              type="radio"
              name="appearance"
              checked={appearance === a.value}
              onChange={() => {
                setAppearance(a.value);
                choose(a.value);
              }}
            />
            <span>
              <strong>{a.label}</strong>
              {a.note && (
                <>
                  <br />
                  <span class="tm-muted">{a.note}</span>
                </>
              )}
            </span>
          </label>
        ))}
      </div>
      <p class="tm-muted tm-small-note">Remembered in this browser.</p>
    </section>
  );
}

function AccountCard() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [note, setNote] = useState<NoteValue>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.session().then(setAuth, () => setAuth(null));
  }, []);
  const user = auth?.user;
  if (!user) return null;
  const submit = async (e: Event) => {
    e.preventDefault();
    if (next !== again) return setNote({ text: "The new passwords differ.", error: true });
    setBusy(true);
    setNote(null);
    try {
      await api.changePassword({ current, next });
      setCurrent("");
      setNext("");
      setAgain("");
      setNote({ text: "Password changed. Your other sessions are signed out." });
    } catch (err) {
      setNote({ text: (err as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="tm-card">
      <p class="tm-section-note">
        Signed in as <strong>{user.username}</strong>
        {user.signedInBy === "password"
          ? " with a Tagmonia password."
          : user.signedInBy === "sso"
          ? " through your identity provider, which manages its password."
          : " by your reverse proxy, which manages its password."}
      </p>
      {user.signedInBy === "password" && (
        <form class="tm-form tm-password-form" onSubmit={submit}>
          <input type="text" name="username" autocomplete="username" value={user.username} hidden readOnly />
          <label>
            Current password
            <input
              type="password"
              autocomplete="current-password"
              required
              value={current}
              onInput={(e) => setCurrent(e.currentTarget.value)}
            />
          </label>
          <label>
            New password
            <input
              type="password"
              autocomplete="new-password"
              required
              minLength={10}
              value={next}
              onInput={(e) => setNext(e.currentTarget.value)}
            />
          </label>
          <label>
            New password again
            <input
              type="password"
              autocomplete="new-password"
              required
              value={again}
              onInput={(e) => setAgain(e.currentTarget.value)}
            />
          </label>
          <button type="submit" class="tm-button" disabled={busy}>Change password</button>
        </form>
      )}
      <Note note={note} />
    </section>
  );
}
