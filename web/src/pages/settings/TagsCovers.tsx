/** Settings → Tags & covers: where genres come from (D27) and how a release's cover is written (D49). */
import { useEffect, useState } from "preact/hooks";
import type { SettingsDto } from "../../../../shared/types.ts";
import { api } from "../../api.ts";
import { Note, type NoteValue } from "./Note.tsx";
import { useSettings } from "./useSettings.ts";

type CoverMode = SettingsDto["covers"]["mode"];

const COVER_MODES: { mode: CoverMode; label: string; note: string }[] = [
  {
    mode: "embed_full",
    label: "Embed full size",
    note: "The largest image available, in every file. Best quality; each file carries the whole image.",
  },
  {
    mode: "embed_1200",
    label: "Embed about 1200 px",
    note: "Sharp on any screen without making each file much bigger.",
  },
  {
    mode: "folder",
    label: "Folder image only",
    note: "Save cover.jpg next to the tracks and leave the files' pictures alone. Jellyfin and Navidrome read it.",
  },
  {
    mode: "both",
    label: "Both",
    note: "Embed about 1200 px and also save the full-size image as cover.jpg in the folder.",
  },
];

/** Settings → Cover art (D49): how a release's cover is written. Applies to proposals built after the change. */
function CoverSettings() {
  const [mode, setMode] = useState<CoverMode | null>(null);
  const [note, setNote] = useState<NoteValue>(null);
  useEffect(() => {
    api.settings().then((s) => setMode(s.covers.mode)).catch((e) => setNote({ text: e.message, error: true }));
  }, []);
  const choose = async (m: CoverMode) => {
    const previous = mode;
    setMode(m);
    try {
      await api.updateSettings({ covers: { mode: m } });
      setNote({ text: "Saved. Proposals built from now on use it; build a release again to apply it there." });
    } catch (e) {
      setMode(previous);
      setNote({ text: (e as Error).message, error: true });
    }
  };
  return (
    <section class="tm-card">
      <h2>Cover art</h2>
      <p class="tm-muted tm-section-note">
        The front cover comes from the Cover Art Archive, or else the largest image Deezer, iTunes or Discogs has for
        the same release. It is shown in the review before anything is written.
      </p>
      {mode && (
        <div class="tm-radio-list" role="radiogroup" aria-label="How covers are written">
          {COVER_MODES.map((m) => (
            <label key={m.mode} class="tm-check">
              <input type="radio" name="cover-mode" checked={mode === m.mode} onChange={() => choose(m.mode)} />
              <span>
                <strong>{m.label}</strong>
                {m.mode === "embed_full" && <span class="tm-muted">(default)</span>}
                <br />
                <span class="tm-muted">{m.note}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      <Note note={note} />
    </section>
  );
}

export function TagsCoversSection() {
  return (
    <>
      <GenreSettings />
      <CoverSettings />
    </>
  );
}

const REBUILD = "Saved. Proposals built from now on use it; build a release again to apply it there.";

/** Genres (D27): MusicBrainz's, the most voted first, or leave the files' genre alone. */
function GenreSettings() {
  const { settings, error, save } = useSettings();
  const [note, setNote] = useState<NoteValue>(null);
  const [max, setMax] = useState<number | null>(null);
  if (!settings) return error ? <p class="tm-error" role="alert">{error}</p> : null;
  const p = settings.proposal;
  const count = max ?? p.maxGenres;
  const badCount = !Number.isInteger(count) || count < 1 || count > 20;
  return (
    <section class="tm-card">
      <h2>Genres</h2>
      <div class="tm-radio-list" role="radiogroup" aria-label="Where genres come from">
        <label class="tm-check">
          <input
            type="radio"
            name="genres"
            checked={p.genres === "musicbrainz"}
            onChange={async () => setNote(await save({ proposal: { genres: "musicbrainz" } }, REBUILD))}
          />
          <span>
            <strong>From MusicBrainz</strong> <span class="tm-muted">(default)</span>
            <br />
            <span class="tm-muted">The release's genres as MusicBrainz users voted them, the most voted first.</span>
          </span>
        </label>
        <label class="tm-check">
          <input
            type="radio"
            name="genres"
            checked={p.genres === "none"}
            onChange={async () => setNote(await save({ proposal: { genres: "none" } }, REBUILD))}
          />
          <span>
            <strong>Leave them alone</strong>
            <br />
            <span class="tm-muted">The genre your files have now stays as it is.</span>
          </span>
        </label>
      </div>
      {p.genres === "musicbrainz" && (
        <form
          class="tm-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (badCount) return;
            setNote(await save({ proposal: { maxGenres: count } }, REBUILD));
            setMax(null);
          }}
        >
          <label class="tm-inline-field">
            At most
            <input
              type="number"
              class="tm-number-small"
              min={1}
              max={20}
              value={Number.isNaN(count) ? "" : count}
              onInput={(e) => setMax(e.currentTarget.value === "" ? NaN : Number(e.currentTarget.value))}
            />
            genres
            <button type="submit" class="tm-button tm-secondary tm-small" disabled={badCount || count === p.maxGenres}>
              Save
            </button>
          </label>
          {badCount && <p class="tm-error" role="alert">A whole number, 1 to 20</p>}
        </form>
      )}
      <Note note={note} />
    </section>
  );
}
