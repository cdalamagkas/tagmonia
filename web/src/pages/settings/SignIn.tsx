/**
 * Settings → Sign-in (D69, D70, D75): how long sessions last, and how single sign-on and sign-in by a reverse proxy
 * are set up. Those two come from environment variables, so they are shown here, not changed.
 */
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { SignInStatusDto } from "../../../../shared/types.ts";
import { Note, type NoteValue } from "./Note.tsx";
import { RestartNotice } from "./RestartNotice.tsx";
import { useSettings } from "./useSettings.ts";

export function SignInSection() {
  const { settings, pending, signIn, error, save } = useSettings();
  const [draft, setDraft] = useState<{ idle: number; max: number } | null>(null);
  const [note, setNote] = useState<NoteValue>(null);
  if (!settings) return error ? <p class="tm-error" role="alert">{error}</p> : null;
  const a = settings.auth;
  const d = draft ?? { idle: a.sessionIdleHours, max: a.sessionMaxDays };
  const problem = !(d.idle > 0 && d.idle <= 24 * 90)
    ? "Signed out after no use: more than 0, at most 2160 hours"
    : !(d.max > 0 && d.max <= 365)
    ? "Signed out at the latest: more than 0, at most 365 days"
    : null;
  const unchanged = d.idle === a.sessionIdleHours && d.max === a.sessionMaxDays;
  const num = (v: string) => v === "" ? NaN : Number(v);
  return (
    <>
      <section class="tm-card">
        <h2>Sessions</h2>
        <form
          class="tm-form tm-number-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (problem) return;
            const r = await save({ auth: { sessionIdleHours: d.idle, sessionMaxDays: d.max } }, "");
            setNote(r?.error ? r : null);
            if (!r?.error) setDraft(null);
          }}
        >
          <label class="tm-number-field">
            <span>Signed out after no use for</span>
            <span class="tm-number-input">
              <input
                type="number"
                class="tm-number-small"
                min={1}
                step={1}
                value={Number.isNaN(d.idle) ? "" : d.idle}
                onInput={(e) => setDraft({ ...d, idle: num(e.currentTarget.value) })}
              />
              hours
            </span>
          </label>
          <label class="tm-number-field">
            <span>Signed out at the latest after</span>
            <span class="tm-number-input">
              <input
                type="number"
                class="tm-number-small"
                min={1}
                step={1}
                value={Number.isNaN(d.max) ? "" : d.max}
                onInput={(e) => setDraft({ ...d, max: num(e.currentTarget.value) })}
              />
              days
            </span>
          </label>
          {problem && <p class="tm-error" role="alert">{problem}</p>}
          <div class="tm-actions">
            <button type="submit" class="tm-button" disabled={!!problem || unchanged}>Save</button>
          </div>
        </form>
        <RestartNotice pending={pending} paths={["auth"]} />
        <Note note={note} />
      </section>
      {signIn && <SignInStatus s={signIn} />}
    </>
  );
}

function Row({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function SignInStatus({ s }: { s: SignInStatusDto }) {
  return (
    <>
      <section class="tm-card">
        <h2>Single sign-on</h2>
        {s.sso
          ? (
            <dl class="tm-facts">
              <Row label="Button">Sign in with {s.sso.name}</Row>
              <Row label="Issuer">
                <code>{s.sso.issuer}</code>
              </Row>
              <Row label="Client ID">
                <code>{s.sso.clientId}</code>
              </Row>
              <Row label="Group">
                <code>{s.sso.group}</code>, read from the <code>{s.sso.groupsClaim}</code> claim
              </Row>
              <Row label="Scopes">
                <code>{s.sso.scopes}</code>
              </Row>
            </dl>
          )
          : (
            <p class="tm-muted tm-section-note">
              Off. Set <code>TAGMONIA_OIDC_ISSUER</code> and the other <code>TAGMONIA_OIDC_*</code>{" "}
              variables to sign in through your identity provider (see the README).
            </p>
          )}
      </section>
      <section class="tm-card">
        <h2>Sign-in by a reverse proxy</h2>
        {s.proxy
          ? (
            <dl class="tm-facts">
              <Row label="User header">
                <code>{s.proxy.userHeader}</code>
              </Row>
              <Row label="Groups header">
                <code>{s.proxy.groupsHeader}</code>
              </Row>
              <Row label="Group">
                <code>{s.proxy.group}</code>
              </Row>
              <Row label="Trusted proxies">
                {s.proxy.proxies.map((p, i) => (
                  <span key={p}>
                    {i > 0 && ", "}
                    <code>{p}</code>
                  </span>
                ))}
              </Row>
            </dl>
          )
          : (
            <p class="tm-muted tm-section-note">
              Off. Set <code>TAGMONIA_TRUSTED_HEADER</code>, <code>TAGMONIA_TRUSTED_PROXIES</code> and{" "}
              <code>TAGMONIA_TRUSTED_GROUP</code>{" "}
              to let a proxy such as Authelia or Authentik sign you in (see the README).
            </p>
          )}
        <p class="tm-muted tm-small-note">
          These come from environment variables, so they are shown here but changed only there. Signing in with a
          Tagmonia password stays available.
        </p>
      </section>
    </>
  );
}
