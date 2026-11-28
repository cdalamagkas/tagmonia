/**
 * Settings → Identification (§8, D36, D75): when a match is used without asking, when it asks, and when there is no
 * match; AcoustID's minimum score; the signals' weights under "Advanced".
 */
import { useState } from "preact/hooks";
import type { SettingsDto } from "../../../../shared/types.ts";
import { onLinkClick } from "../../router.ts";
import { fromPercent, type IdentifyDraft, identifyProblem, toPercent } from "../../settings/values.ts";
import { Note, type NoteValue } from "./Note.tsx";
import { useSettings } from "./useSettings.ts";

type Weights = SettingsDto["identify"]["weights"];

const WEIGHTS: { key: keyof Weights; label: string }[] = [
  { key: "trackCount", label: "Track count" },
  { key: "durations", label: "Track lengths" },
  { key: "titles", label: "Track titles" },
  { key: "album", label: "Album title" },
  { key: "artist", label: "Artist" },
  { key: "fingerprint", label: "Fingerprints (AcoustID)" },
];

const APPLIES = "Saved. It applies to identifications from now on; to apply it to releases already identified, " +
  "select them in the library and choose Identify again.";

function draftOf(s: SettingsDto): IdentifyDraft {
  const i = s.identify;
  return {
    auto: toPercent(i.autoThreshold),
    review: toPercent(i.reviewThreshold),
    margin: toPercent(i.editionMargin),
    coverage: toPercent(i.minCoverage),
    acoustid: toPercent(s.providers.acoustid.minScore),
    lookups: i.maxLookupsPerSearch,
  };
}

function NumberField(
  { label, help, value, unit, step, onInput }: {
    label: string;
    help: string;
    value: number;
    unit?: string;
    step?: number;
    onInput: (n: number) => void;
  },
) {
  return (
    <label class="tm-number-field">
      <span>{label}</span>
      <span class="tm-number-input">
        <input
          type="number"
          class="tm-number-small"
          step={step ?? 1}
          value={Number.isNaN(value) ? "" : value}
          onInput={(e) => onInput(e.currentTarget.value === "" ? NaN : Number(e.currentTarget.value))}
        />
        {unit}
      </span>
      <span class="tm-muted tm-small-note">{help}</span>
    </label>
  );
}

export function IdentificationSection() {
  const { settings, error, save } = useSettings();
  if (!settings) return error ? <p class="tm-error" role="alert">{error}</p> : null;
  return (
    <>
      <Thresholds settings={settings} save={save} />
      <WeightSettings settings={settings} save={save} />
    </>
  );
}

function Thresholds(
  { settings, save }: { settings: SettingsDto; save: (patch: unknown, done: string) => Promise<NoteValue> },
) {
  const [draft, setDraft] = useState<IdentifyDraft>(() => draftOf(settings));
  const [note, setNote] = useState<NoteValue>(null);
  const problem = identifyProblem(draft);
  const unchanged = JSON.stringify(draft) === JSON.stringify(draftOf(settings));
  const set = (k: keyof IdentifyDraft) => (n: number) => setDraft({ ...draft, [k]: n });
  return (
    <section class="tm-card">
      <h2>Matching</h2>
      <p class="tm-muted tm-section-note">
        Each release found on MusicBrainz gets a score from how well it fits your files.
      </p>
      <form
        class="tm-form tm-number-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (problem) return;
          setNote(
            await save({
              identify: {
                autoThreshold: fromPercent(draft.auto),
                reviewThreshold: fromPercent(draft.review),
                editionMargin: fromPercent(draft.margin),
                minCoverage: fromPercent(draft.coverage),
                maxLookupsPerSearch: draft.lookups,
              },
              providers: { acoustid: { minScore: fromPercent(draft.acoustid) } },
            }, APPLIES),
          );
        }}
      >
        <NumberField
          label="Sure match from"
          unit="%"
          step={0.5}
          value={draft.auto}
          onInput={set("auto")}
          help="A match scoring this much, clearly ahead of the next one, is used without asking: its changes are prepared for you to review."
        />
        <NumberField
          label="Possible match from"
          unit="%"
          step={0.5}
          value={draft.review}
          onInput={set("review")}
          help="From here up to a sure match, the release asks you to choose. Below it: no match."
        />
        <NumberField
          label="Close editions within"
          unit="%"
          step={0.5}
          value={draft.margin}
          onInput={set("margin")}
          help="Editions of the same album scoring this close to the best are shown side by side to choose from."
        />
        <NumberField
          label="Evidence needed for a sure match"
          unit="%"
          step={5}
          value={draft.coverage}
          onInput={set("coverage")}
          help="How much of the evidence (track lengths, titles, fingerprints…) must be there to compare. With less, it asks you."
        />
        <NumberField
          label="Releases looked at per search"
          value={draft.lookups}
          onInput={set("lookups")}
          help="Each is one MusicBrainz request, at one a second."
        />
        <NumberField
          label="AcoustID minimum score"
          unit="%"
          step={5}
          value={draft.acoustid}
          onInput={set("acoustid")}
          help="Fingerprint matches below this are ignored."
        />
        {problem && <p class="tm-error" role="alert">{problem}</p>}
        <div class="tm-actions">
          <button type="submit" class="tm-button" disabled={!!problem || unchanged}>Save</button>
          {!unchanged && (
            <button
              type="button"
              class="tm-button tm-secondary"
              onClick={() => setDraft(draftOf(settings))}
            >
              Undo changes
            </button>
          )}
        </div>
      </form>
      <Note note={note} />
      <p class="tm-muted tm-small-note">
        The fingerprint key is set under{" "}
        <a href="/settings/providers#acoustid" onClick={onLinkClick}>Providers → AcoustID</a>.
      </p>
    </section>
  );
}

function WeightSettings(
  { settings, save }: { settings: SettingsDto; save: (patch: unknown, done: string) => Promise<NoteValue> },
) {
  const [weights, setWeights] = useState<Weights>(settings.identify.weights);
  const [note, setNote] = useState<NoteValue>(null);
  const bad = Object.values(weights).some((w) => !Number.isFinite(w) || w < 0) ||
    Object.values(weights).every((w) => w === 0);
  const unchanged = JSON.stringify(weights) === JSON.stringify(settings.identify.weights);
  return (
    <section class="tm-card">
      <details class="tm-fold">
        <summary>Advanced: how much each signal counts</summary>
        <p class="tm-muted tm-section-note">
          Only their proportions matter; a signal a release has no data for is left out rather than counted as a miss.
        </p>
        <form
          class="tm-form tm-number-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!bad) setNote(await save({ identify: { weights } }, APPLIES));
          }}
        >
          {WEIGHTS.map((w) => (
            <label key={w.key} class="tm-number-field">
              <span>{w.label}</span>
              <input
                type="number"
                class="tm-number-small"
                min={0}
                step={0.05}
                value={Number.isNaN(weights[w.key]) ? "" : weights[w.key]}
                onInput={(e) =>
                  setWeights({
                    ...weights,
                    [w.key]: e.currentTarget.value === "" ? NaN : Number(e.currentTarget.value),
                  })}
              />
            </label>
          ))}
          {bad && <p class="tm-error" role="alert">Each weight is a number, 0 or more, and at least one is above 0.</p>}
          <div class="tm-actions">
            <button type="submit" class="tm-button" disabled={bad || unchanged}>Save</button>
          </div>
        </form>
        <Note note={note} />
      </details>
    </section>
  );
}
