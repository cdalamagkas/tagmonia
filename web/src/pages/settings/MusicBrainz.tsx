/**
 * Settings → MusicBrainz: the server lookups go to, musicbrainz.org or your own mirror (§9.3, D32), and where
 * releases missing from MusicBrainz are added (D52).
 */
import { useEffect, useState } from "preact/hooks";
import type { SettingsDto } from "../../../../shared/types.ts";
import { api } from "../../api.ts";
import { mirrorProblem } from "../../settings/values.ts";
import { Note, type NoteValue } from "./Note.tsx";
import { RestartNotice } from "./RestartNotice.tsx";
import { useSettings } from "./useSettings.ts";

type SubmitServer = SettingsDto["submission"]["server"];

/** Settings → MusicBrainz submissions (D52): where releases missing from MusicBrainz are added. */
function SubmissionSettings() {
  const [server, setServer] = useState<SubmitServer | null>(null);
  const [note, setNote] = useState<NoteValue>(null);
  useEffect(() => {
    api.settings().then((s) => setServer(s.submission.server)).catch((e) => setNote({ text: e.message, error: true }));
  }, []);
  const choose = async (v: SubmitServer) => {
    const previous = server;
    setServer(v);
    try {
      await api.updateSettings({ submission: { server: v } });
      setNote({ text: "Saved. It applies to submissions prepared from now on." });
    } catch (e) {
      setServer(previous);
      setNote({ text: (e as Error).message, error: true });
    }
  };
  const options: { value: SubmitServer; label: string; note: string }[] = [
    {
      value: "https://musicbrainz.org",
      label: "musicbrainz.org",
      note: "The real database. What you submit there is public and is how Jellyfin and others will know the release.",
    },
    {
      value: "https://test.musicbrainz.org",
      label: "test.musicbrainz.org",
      note:
        "For trying submissions out, with a separate test account. Releases added there exist only there, and its identifiers mean nothing on musicbrainz.org.",
    },
  ];
  return (
    <section class="tm-card">
      <h2>Submissions</h2>
      <p class="tm-muted tm-section-note">
        For releases MusicBrainz does not have yet: Tagmonia opens the release editor filled in, and you submit it from
        your own account.
      </p>
      {server && (
        <div class="tm-radio-list" role="radiogroup" aria-label="Where releases are added">
          {options.map((o) => (
            <label key={o.value} class="tm-check">
              <input type="radio" name="submit-server" checked={server === o.value} onChange={() => choose(o.value)} />
              <span>
                <strong>{o.label}</strong>
                {o.value === "https://musicbrainz.org" && <span class="tm-muted">(default)</span>}
                <br />
                <span class="tm-muted">{o.note}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      <Note note={note} />
    </section>
  );
}

export function MusicBrainzSection() {
  return (
    <>
      <LookupSettings />
      <SubmissionSettings />
    </>
  );
}

const PUBLIC = "https://musicbrainz.org/ws/2/";

function LookupSettings() {
  const { settings, pending, error, save } = useSettings();
  const [draft, setDraft] = useState<{ url: string; rate: number } | null>(null);
  const [note, setNote] = useState<NoteValue>(null);
  if (!settings) return error ? <p class="tm-error" role="alert">{error}</p> : null;
  const saved = settings.providers.musicbrainz;
  const d = draft ?? { url: saved.baseUrl, rate: saved.requestsPerSecond };
  const problem = mirrorProblem(d.url, d.rate);
  const unchanged = d.url === saved.baseUrl && d.rate === saved.requestsPerSecond;
  return (
    <section class="tm-card">
      <h2>Lookups</h2>
      <p class="tm-muted tm-section-note">
        Identification asks musicbrainz.org, at one request a second. With a large library, your own MusicBrainz mirror
        is much faster: give its web service address and how many requests a second it takes.
      </p>
      <form
        class="tm-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (problem) return;
          const r = await save(
            { providers: { musicbrainz: { baseUrl: d.url.trim(), requestsPerSecond: d.rate } } },
            "",
          );
          setNote(r?.error ? r : null);
          if (!r?.error) setDraft(null);
        }}
      >
        <label>
          Server
          <input
            type="url"
            class="tm-mono"
            spellcheck={false}
            value={d.url}
            onInput={(e) => setDraft({ ...d, url: e.currentTarget.value })}
          />
        </label>
        <label class="tm-inline-field">
          <input
            type="number"
            class="tm-number-small"
            min={0.1}
            max={50}
            step={0.1}
            value={Number.isNaN(d.rate) ? "" : d.rate}
            onInput={(e) =>
              setDraft({ ...d, rate: e.currentTarget.value === "" ? NaN : Number(e.currentTarget.value) })}
          />
          requests a second
        </label>
        {problem && <p class="tm-error" role="alert">{problem}</p>}
        <div class="tm-actions">
          <button type="submit" class="tm-button" disabled={!!problem || unchanged}>Save</button>
          {saved.baseUrl !== PUBLIC && (
            <button
              type="button"
              class="tm-button tm-secondary"
              onClick={() => setDraft({ url: PUBLIC, rate: 1 })}
            >
              Back to musicbrainz.org
            </button>
          )}
        </div>
      </form>
      <RestartNotice pending={pending} paths={["providers.musicbrainz"]} />
      <Note note={note} />
    </section>
  );
}
