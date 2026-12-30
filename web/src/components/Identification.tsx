/**
 * The Match tab (§8; docs/proposals/release-page-restructure.md, PR 3): where the tags come from and how
 * sure Tagmonia is, the track mapping reduced to what is off, the other releases, and one box for any
 * release link. The grouping is release/match.ts.
 */
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type {
  EditionDto,
  EditionSummary,
  EvidenceLinkDto,
  IdentificationDto,
  LibraryFileDto,
  MatchDto,
  PossibleDuplicateDto,
  ProposalDto,
  SearchTerms,
  SignalName,
} from "../../../shared/types.ts";
import { api } from "../api.ts";
import { duration, METHOD_LABELS, percent, SIGNAL_LABELS, statusOf, when } from "../format.ts";
import {
  type Assignment,
  assignmentOf,
  classifyLink,
  GOOD_FIT,
  type MappedFile,
  mappedFile,
  type MappingRow,
  mappingRows,
  type MappingView,
  matchView,
  reassign,
  sameAssignment,
} from "../release/match.ts";
import { sourceName } from "../release/status.ts";

const MB_RELEASE = "https://musicbrainz.org/release/";
const SIGNALS: SignalName[] = ["trackCount", "durations", "titles", "album", "artist", "fingerprint"];

/** MusicBrainz writes "[none]" for releases without a catalog number. */
function catnos(list: string[]): string {
  return list.filter((c) => c.toLowerCase() !== "[none]").join(", ") || "–";
}

export function StatusBadge({ status }: { status: string }) {
  const s = statusOf(status);
  return <span class={`tm-badge tm-inline${s.tone ? ` tm-badge-${s.tone}` : ""}`}>{s.label}</span>;
}

function MbLink({ mbid, server, children }: { mbid: string; server?: string; children: ComponentChildren }) {
  const base = server ? `${server}/release/` : MB_RELEASE;
  return <a href={base + mbid} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function facts(s: EditionSummary): string {
  return [
    s.format,
    s.country,
    s.date,
    s.labels.join(", "),
    catnos(s.catalogNumbers) === "–" ? null : catnos(s.catalogNumbers),
    s.barcode ? `barcode ${s.barcode}` : null,
    `${s.trackCount} tracks`,
  ].filter(Boolean).join(" · ");
}

/** The score line: how well the release fits and how it was found; whether the files name it. */
function ScoreLine({ m, thresholds }: { m: MatchDto; thresholds: IdentificationDto["thresholds"] }) {
  return (
    <p>
      Fits <strong>{percent(m.score)}</strong>{" "}
      <span class="tm-muted">
        (found by {METHOD_LABELS[m.method]}; automatic from {percent(thresholds.auto)})
      </span>{" "}
      {m.pinned && (
        <span class="tm-badge tm-badge-ok tm-inline">
          {m.method === "manual" ? "chosen by you" : "the files name this release"}
        </span>
      )}
      {m.capped && (
        <span class="tm-badge tm-badge-warn tm-inline" title="Too little evidence for an automatic match">
          held for review: too little evidence
        </span>
      )}
    </p>
  );
}

/** "Why this release": the signals behind the score, folded unless the match is uncertain. */
function Evidence({ m, open }: { m: MatchDto; open: boolean }) {
  return (
    <details class="tm-fold" open={open}>
      <summary>Why this release</summary>
      <table class="tm-table tm-kv">
        <tbody>
          {SIGNALS.map((k) => (
            <tr key={k}>
              <th>{SIGNAL_LABELS[k]}</th>
              <td>
                {m.signals[k] === null
                  ? <span class="tm-muted">no evidence (not counted)</span>
                  : percent(m.signals[k])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** Lengths further apart than this are flagged; durations score strongly within 3 s (§8.1). */
const LENGTH_SLACK_MS = 3000;

/** One file as a dropdown option: its name and the tags it has now, since either can be the wrong one. */
function fileLabel(f: MappedFile): string {
  const tags = [
    f.tagTitle ? `“${f.tagTitle}”` : "no title tag",
    ...(f.tagPosition ? [`track ${f.tagPosition}`] : []),
    duration(f.durationMs),
  ];
  return `${f.name} — ${tags.join(" · ")}`;
}

/**
 * The track mapping (§8.3): every release track next to the file on it, the file shown by its name and
 * by the tags it has now, since either can be the wrong one (a good name with tags another program
 * wrote, or the reverse). Weak fits are marked in place, not listed apart. Each track's file can be
 * changed (D89): the choices are a draft until saved, so several swaps rebuild the proposal once.
 */
function Mapping(
  { view, m, files, busy, onSave, onReset }: {
    view: MappingView;
    m: MatchDto;
    files: LibraryFileDto[];
    /** Identification or a proposal is running: the mapping cannot change meanwhile. */
    busy: boolean;
    onSave: (a: Assignment) => Promise<unknown>;
    onReset: () => Promise<unknown>;
  },
) {
  const saved = assignmentOf(m);
  const [draft, setDraft] = useState<Assignment | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = !!draft && !!saved && !sameAssignment(draft, saved);
  const toSave = dirty ? draft : !m.userMapping && m.mapping.pairs.length > 0 ? saved : null;
  const rows = mappingRows(m, files, dirty ? draft : null);
  const byId = new Map(files.map((f) => [f.id, f]));
  const choices = files.filter((f) => !f.readError).map((f) => mappedFile(f.id, byId))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const multiDisc = new Set(rows.flatMap((r) => (r.track ? [r.track.medium] : []))).size > 1;
  const pos = (medium: number, position: number) => (multiDisc ? `${medium}-${position}` : String(position));
  const lengthsDiffer = (r: MappingRow) =>
    r.track?.lengthMs != null && r.file?.durationMs != null &&
    Math.abs(r.track.lengthMs - r.file.durationMs) > LENGTH_SLACK_MS;
  const act = async (fn: () => Promise<unknown>) => {
    setSaving(true);
    setError(null);
    try {
      await fn();
      setDraft(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const locked = busy || saving;
  return (
    <section class="tm-card">
      <h2>Track mapping</h2>
      {error && <p class="tm-error" role="alert">{error}</p>}
      {m.userMapping && (
        <p>
          <span class="tm-badge tm-inline">set by you</span> The tags follow your mapping, not Tagmonia's.{" "}
          {!dirty && (
            <button
              type="button"
              class="tm-button tm-secondary tm-small"
              disabled={locked}
              onClick={() => act(onReset)}
            >
              Reset to automatic
            </button>
          )}
        </p>
      )}
      {view.allGood ? <p>All {view.files} files map one to one onto the release's tracks.</p> : (
        <p>
          {view.weak.length > 0 && (
            <>
              <span class="tm-badge tm-badge-warn tm-inline">weak fit</span> {view.weak.length}{" "}
              file{view.weak.length === 1 ? "" : "s"} fit{view.weak.length === 1 ? "s" : ""}{" "}
              {view.weak.length === 1 ? "its" : "their"} track less than {percent(GOOD_FIT)}.{" "}
            </>
          )}
          {view.unmappedFiles.length > 0 && (
            <>
              {view.unmappedFiles.length} file{view.unmappedFiles.length === 1 ? " is" : "s are"}{" "}
              not on this release (left untouched).{" "}
            </>
          )}
          {view.unmatchedTracks.length > 0 && (
            <>
              {view.unmatchedTracks.length} track{view.unmatchedTracks.length === 1 ? " has" : "s have"}{" "}
              no file in the folder.
            </>
          )}
        </p>
      )}
      <p class="tm-muted tm-section-note">
        {saved
          ? "A file on the wrong track? Choose the right file for the track; the two swap places."
          : "Identify the release again to change which file goes on which track."}
      </p>
      {rows.length > 0 && (
        <div class="tm-table-wrap">
          <table class="tm-table tm-mapping">
            <thead>
              <tr>
                <th class="tm-num tm-col-narrow">#</th>
                <th>Release track</th>
                <th>File, and its tags now</th>
                <th class="tm-num">Fit</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const trackId = r.track?.trackId;
                const editable = !!saved && trackId !== undefined;
                return (
                  <tr
                    key={r.track ? `t${r.track.medium}-${r.track.position}` : `f${r.file!.id}`}
                    class={r.changed
                      ? "tm-mapping-changed"
                      : r.weak || !r.track || !r.file
                      ? "tm-mapping-off"
                      : undefined}
                  >
                    <td class="tm-num tm-col-narrow">{r.track ? pos(r.track.medium, r.track.position) : "–"}</td>
                    <td>
                      {r.track
                        ? (
                          <>
                            {r.track.title ?? <span class="tm-muted">(identify again to see the title)</span>}
                            <div class="tm-muted">{duration(r.track.lengthMs)}</div>
                          </>
                        )
                        : <span class="tm-badge tm-badge-warn tm-inline">not on this release</span>}
                    </td>
                    <td>
                      {editable
                        ? (
                          <select
                            class="tm-mapping-select"
                            aria-label={`File for track ${pos(r.track!.medium, r.track!.position)}`}
                            value={r.file ? String(r.file.id) : ""}
                            disabled={locked}
                            onChange={(e) => {
                              const v = e.currentTarget.value;
                              setDraft(reassign(draft ?? saved!, trackId!, v === "" ? null : Number(v)));
                            }}
                          >
                            <option value="">— no file —</option>
                            {choices.map((f) => <option key={f.id} value={String(f.id)}>{fileLabel(f)}</option>)}
                          </select>
                        )
                        : r.file && <span class="tm-mapping-file">{r.file.name}</span>}
                      {r.file && (
                        <div class="tm-muted">
                          {r.file.tagTitle ? `title “${r.file.tagTitle}”` : "no title tag"}
                          {r.file.tagPosition && ` · track ${r.file.tagPosition}`} ·{" "}
                          <span class={lengthsDiffer(r) ? "tm-mapping-warn" : undefined}>
                            {duration(r.file.durationMs)}
                          </span>
                        </div>
                      )}
                      {!r.file && !editable && <span class="tm-badge tm-inline">missing from the folder</span>}
                    </td>
                    <td class="tm-num">
                      {r.changed ? <span class="tm-muted">on save</span> : r.fit === null ? "–" : percent(r.fit)}
                      {r.weak && (
                        <div>
                          <span class="tm-badge tm-badge-warn tm-inline">weak fit</span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {toSave && (
        <div class="tm-actions">
          <button type="button" class="tm-button" disabled={locked} onClick={() => act(() => onSave(toSave))}>
            {dirty ? "Save mapping" : "Confirm mapping"}
          </button>
          {dirty
            ? (
              <button type="button" class="tm-button tm-secondary" disabled={saving} onClick={() => setDraft(null)}>
                Cancel
              </button>
            )
            : <span class="tm-muted">Keep these assignments for this release and rebuild its proposed changes.</span>}
        </div>
      )}
    </section>
  );
}

/** One box for any release: a MusicBrainz release, a Deezer, iTunes, Tidal, Spotify, Discogs or Bandcamp album, YouTube. */
function LinkBox(
  { busy, onMusicBrainz, onProvider, onYouTube }: {
    busy: boolean;
    onMusicBrainz: (mbid: string) => Promise<void>;
    onProvider: (url: string) => Promise<void>;
    onYouTube: (url: string) => Promise<void>;
  },
) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const submit = async () => {
    const link = classifyLink(text);
    if (link.kind === "invalid") return setError(link.message);
    setError(null);
    setWorking(true);
    try {
      if (link.kind === "musicbrainz") await onMusicBrainz(link.mbid);
      else if (link.kind === "youtube") await onYouTube(link.url);
      else await onProvider(link.url);
      setText("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  return (
    <form
      class="tm-manual"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) submit();
      }}
    >
      <label>
        Use another release
        <input
          id="tm-link-box"
          type="text"
          inputMode="url"
          placeholder="A MusicBrainz release, an album on Deezer, iTunes, Tidal, Spotify, Discogs or Bandcamp, or a YouTube playlist"
          value={text}
          onInput={(e) => setText(e.currentTarget.value)}
          disabled={busy || working}
        />
      </label>
      <button type="submit" class="tm-button tm-secondary" disabled={busy || working || !text.trim()}>
        Use this link
      </button>
      {error && <p class="tm-error" role="alert">{error}</p>}
    </form>
  );
}

/**
 * Search terms (D63): for files whose tags are too thin to find them. They replace the files' album, artist
 * and (for one file) title when MusicBrainz is searched; when nothing fits, they can become the tags.
 */
function SearchTermsForm(
  { terms, files, busy, nothingFits, usedAsTags, onSearch, onClear, onUseAsTags }: {
    terms: SearchTerms | null;
    files: LibraryFileDto[];
    busy: boolean;
    /** Identification with the terms found nothing good enough. */
    nothingFits: boolean;
    /** The current proposal already comes from the terms. */
    usedAsTags: boolean;
    onSearch: (t: SearchTerms) => Promise<void>;
    onClear: () => Promise<void>;
    onUseAsTags: () => Promise<void>;
  },
) {
  const single = files.length === 1;
  const first = files[0]?.tags;
  const [artist, setArtist] = useState(terms?.artist ?? first?.albumartist ?? first?.artist ?? "");
  const [album, setAlbum] = useState(terms?.album ?? first?.album ?? "");
  const [title, setTitle] = useState(terms?.title ?? (single ? first?.title ?? "" : ""));
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const act = async (fn: () => Promise<void>) => {
    setError(null);
    setWorking(true);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const off = busy || working;
  const typed = !!(artist.trim() || album.trim() || (single && title.trim()));
  return (
    <details class="tm-fold tm-terms" open={!!terms || nothingFits}>
      <summary>Search with your own terms</summary>
      <p class="tm-muted tm-section-note">
        For files with few or no tags: type what you know (found elsewhere, for example) and MusicBrainz is searched
        again with it. Nothing is written.
      </p>
      <form
        class="tm-manual"
        onSubmit={(e) => {
          e.preventDefault();
          if (!typed) return;
          act(() =>
            onSearch({
              ...(artist.trim() ? { artist: artist.trim() } : {}),
              ...(album.trim() ? { album: album.trim() } : {}),
              ...(single && title.trim() ? { title: title.trim() } : {}),
            })
          );
        }}
      >
        <label>
          Artist
          <input
            type="text"
            maxLength={200}
            value={artist}
            disabled={off}
            onInput={(e) => setArtist(e.currentTarget.value)}
          />
        </label>
        <label>
          Album
          <input
            type="text"
            maxLength={200}
            value={album}
            disabled={off}
            onInput={(e) => setAlbum(e.currentTarget.value)}
          />
        </label>
        {single && (
          <label>
            Track title
            <input
              type="text"
              maxLength={200}
              value={title}
              disabled={off}
              onInput={(e) => setTitle(e.currentTarget.value)}
            />
          </label>
        )}
        <button type="submit" class="tm-button tm-secondary" disabled={off || !typed}>Search MusicBrainz</button>
        {error && <p class="tm-error" role="alert">{error}</p>}
      </form>
      {terms && (
        <p class="tm-terms-after">
          {!usedAsTags && (
            nothingFits
              ? (
                <>
                  <span>MusicBrainz has nothing that fits these terms.</span>{" "}
                  <button type="button" class="tm-button tm-small" disabled={off} onClick={() => act(onUseAsTags)}>
                    Use them as tags
                  </button>
                </>
              )
              : (
                <button type="button" class="tm-linklike tm-small-link" disabled={off} onClick={() => act(onUseAsTags)}>
                  None of these fit? Use your terms as tags
                </button>
              )
          )}
          {usedAsTags && <span class="tm-muted">The Changes tab holds your terms as tags.</span>}
          {" · "}
          <button type="button" class="tm-linklike tm-small-link" disabled={off} onClick={() => act(onClear)}>
            Forget these terms
          </button>
        </p>
      )}
    </details>
  );
}

/**
 * Releases MusicBrainz may have for a pasted link (D68), not certain enough to switch to by themselves: the
 * same title, artist and track count, or several sharing the barcode.
 */
function MaybeOnMusicBrainz(
  { candidates, onChoose }: { candidates: PossibleDuplicateDto[]; onChoose: (mbid: string) => void },
) {
  // Linked to the page or sharing the barcode first; releases that only share the title folded below them.
  const strong = candidates.filter((c) =>
    c.reasons.some((r) => r.startsWith("linked to the ") || r === "same barcode")
  );
  const weak = candidates.filter((c) => !strong.includes(c));
  const shown = strong.length ? strong : weak.slice(0, 3);
  const folded = strong.length ? weak : weak.slice(3);
  const row = (c: PossibleDuplicateDto) => (
    <li key={c.mbid}>
      <MbLink mbid={c.mbid}>{c.title}</MbLink>
      {c.artist && <span class="tm-muted">{` — ${c.artist}`}</span>}{" "}
      <span class="tm-muted tm-small-note">
        {[c.date, c.country, c.trackCount !== null ? `${c.trackCount} tracks` : null, c.reasons.join(", ")]
          .filter(Boolean).join(" · ")}
      </span>{" "}
      <button type="button" class="tm-button tm-secondary tm-small" onClick={() => onChoose(c.mbid)}>
        Use this release
      </button>
    </li>
  );
  return (
    <div class="tm-maybe-mb">
      <p>
        <strong>MusicBrainz may already have this release.</strong>{" "}
        <span class="tm-muted">If one of these is yours, use it instead of adding the release again.</span>
      </p>
      <ul class="tm-plain-list">{shown.map(row)}</ul>
      {folded.length > 0 && (
        <details class="tm-fold">
          <summary>
            {folded.length === 1 ? "1 more" : `${folded.length} more`} with the same title, artist and track count
          </summary>
          <ul class="tm-plain-list">{folded.map(row)}</ul>
        </details>
      )}
    </div>
  );
}

/**
 * The release's YouTube link next to a MusicBrainz release (§9.5, D55): evidence for the date and label. Without
 * one, the link is the source of the tags instead (D64), and this line is not shown.
 */
function EvidenceLine(
  { evidence, hasProposal, busy, onRemove }: {
    evidence: EvidenceLinkDto;
    hasProposal: boolean;
    busy: boolean;
    onRemove: () => void;
  },
) {
  const what = evidence.url.includes("/playlist?") ? "YouTube playlist" : "YouTube video";
  return (
    <p class="tm-section-note">
      <span class="tm-muted">Evidence:</span>{" "}
      <a href={evidence.url} target="_blank" rel="noopener noreferrer">{what}</a>{" "}
      <span class="tm-muted">
        {hasProposal
          ? "fills the release date and label where nothing else has them; see Tags."
          : "used once the tags are proposed."}
      </span>{" "}
      <button type="button" class="tm-linklike tm-small-link" disabled={busy} onClick={onRemove}>remove</button>
    </p>
  );
}

/** "Use this": builds the proposal from that release (§10); the page shows it in the review panel. */
function UseButton({ mbid, onChoose }: { mbid: string; onChoose?: (mbid: string) => void }) {
  if (!onChoose) return null;
  return (
    <button type="button" class="tm-button tm-secondary tm-small" onClick={() => onChoose(mbid)}>
      Use this
    </button>
  );
}

function Candidates({ matches, onChoose }: { matches: MatchDto[]; onChoose?: (mbid: string) => void }) {
  return (
    <div class="tm-table-wrap">
      <table class="tm-table">
        <thead>
          <tr>
            <th class="tm-num">Score</th>
            <th>Release</th>
            <th>Format</th>
            <th>Country</th>
            <th>Date</th>
            <th class="tm-num">Tracks</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {matches.map((m) => (
            <tr key={m.releaseMbid}>
              <td class="tm-num">{percent(m.score)}</td>
              <td>
                <MbLink mbid={m.releaseMbid}>{m.summary.title}</MbLink>
                <span class="tm-muted">{` — ${m.summary.artist}`}</span>
              </td>
              <td>{m.summary.format}</td>
              <td>{m.summary.country ?? "–"}</td>
              <td>{m.summary.date ?? "–"}</td>
              <td class="tm-num">{m.summary.trackCount}</td>
              <td>
                <UseButton mbid={m.releaseMbid} onChoose={onChoose} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** §8.2: editions side by side, so a collector can tell their pressing from the others. */
function EditionPicker(
  { editions, onChoose }: { editions: EditionDto[]; onChoose?: (mbid: string) => void },
) {
  return (
    <div class="tm-table-wrap">
      <table class="tm-table">
        <thead>
          <tr>
            <th class="tm-num">Score</th>
            <th>Country</th>
            <th>Date</th>
            <th>Label</th>
            <th>Catalog no.</th>
            <th>Barcode</th>
            <th>Format</th>
            <th class="tm-num">Tracks</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {editions.map((e) => (
            <tr key={e.releaseMbid}>
              <td class="tm-num">
                {e.examined
                  ? percent(e.score)
                  : <span class="tm-muted" title="Found in the release group, not scored">–</span>}
              </td>
              <td>{e.summary.country ?? "–"}</td>
              <td>{e.summary.date ?? "–"}</td>
              <td>{e.summary.labels.join(", ") || "–"}</td>
              <td>{catnos(e.summary.catalogNumbers)}</td>
              <td class="tm-path">{e.summary.barcode ?? "–"}</td>
              <td>{e.summary.format || "–"}</td>
              <td class="tm-num">{e.summary.trackCount}</td>
              <td>
                <MbLink mbid={e.releaseMbid}>MusicBrainz ↗</MbLink>{" "}
                <UseButton mbid={e.releaseMbid} onChoose={onChoose} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function nothingYet(d: IdentificationDto): string {
  if (d.status === "identifying") return "Identification stopped. Choose Identify again to retry.";
  if (d.status === "new" || d.status === "changed") return "Not identified yet; identification runs after each scan.";
  if (d.status === "error") return `Identification failed: ${d.error ?? "unknown error"}`;
  return "No release on MusicBrainz fits these files well enough.";
}

export function Identification(
  {
    releaseId,
    data,
    proposal,
    evidence,
    proposeError,
    files,
    fingerprintAvailable,
    onReload,
    onChoose,
    onChooseProvider,
  }: {
    releaseId: number;
    /** An AcoustID key is set, so "Find by AcoustID fingerprint" can run (D83). */
    fingerprintAvailable: boolean;
    /** Loaded and kept live by the release page (D53). */
    data: IdentificationDto;
    proposal: ProposalDto | null;
    /** The release's YouTube link, if any (§9.5, D55). */
    evidence: EvidenceLinkDto | null;
    /** Why the latest attempt to prepare changes failed, if it did. */
    proposeError: string | null;
    files: LibraryFileDto[];
    onReload: () => Promise<void>;
    /** Builds a proposal from a MusicBrainz release; rejects with the server's message (e.g. busy). */
    onChoose: (mbid: string) => Promise<void>;
    /** Builds a proposal from a provider album link, for a release not on MusicBrainz (§10.4). */
    onChooseProvider: (url: string) => Promise<void>;
  },
) {
  const [error, setError] = useState<string | null>(null);
  // MusicBrainz's 1 request per second makes identification take a few seconds; the page polls meanwhile.
  const busy = !!data.job;
  const v = matchView(data, proposal);

  const run = (fn: () => Promise<unknown>) => {
    setError(null);
    return fn().then(() => onReload(), (e) => setError((e as Error).message));
  };
  const choose = (mbid: string) => run(() => onChoose(mbid));
  /**
   * A pasted MusicBrainz release is the user's choice: propose from it at once, and identify against it,
   * so its evidence and track mapping show here too.
   */
  const chooseLink = async (mbid: string) => {
    await onChoose(mbid);
    await api.identify(releaseId, { releaseUrl: mbid }).catch(() => {});
    await onReload();
  };

  const youtubeSource = v.source.kind === "provider" && sourceName(v.source.url) === "YouTube";
  const best = data.matches[0] ?? null;
  const subject = v.subject;
  const summary = v.source.kind === "musicbrainz"
    ? (v.source.match?.summary ?? v.source.edition?.summary)
    : subject?.summary;
  const alternatives = (v.editions.length > 0 || v.others.length > 0) && (
    <>
      {v.editions.length > 0 && (
        <>
          <h3>Same album, other editions</h3>
          <p class="tm-muted tm-section-note">
            {subject?.pinned
              ? "The files name the release above; its other editions are listed for comparison."
              : "Nothing in the files tells these editions apart: compare your copy's country, label, catalog number or barcode."}
          </p>
          <EditionPicker editions={v.editions} onChoose={choose} />
        </>
      )}
      {v.others.length > 0 && (
        <>
          <h3>Other releases</h3>
          <Candidates matches={v.others} onChoose={choose} />
        </>
      )}
    </>
  );

  return (
    <>
      {error && <p class="tm-error" role="alert">{error}</p>}
      {proposeError && !busy && <p class="tm-error" role="alert">Could not prepare the changes: {proposeError}</p>}
      <section class="tm-card">
        <div class="tm-toolbar">
          <div>
            <h2>Where the tags come from</h2>
            {v.showIdentificationNotes && (
              <p class="tm-muted tm-section-note">
                {data.identifiedAt ? `Identified ${when(data.identifiedAt)}` : "Never identified"}
                {data.stale && (
                  <>
                    {" · "}
                    <span class="tm-badge tm-badge-warn tm-inline">files changed since</span>
                  </>
                )}
              </p>
            )}
          </div>
          <div class="tm-actions">
            <button
              type="button"
              class="tm-button tm-secondary tm-small"
              disabled={busy || !fingerprintAvailable}
              title={fingerprintAvailable
                ? "Identify again with each track's fingerprint looked up on AcoustID: the releases its recordings are on join the candidates"
                : "Add an AcoustID key under Settings → Providers to find releases by fingerprint"}
              onClick={() => run(() => api.identify(releaseId, { byFingerprint: true }))}
            >
              Find by AcoustID fingerprint
            </button>
          </div>
        </div>

        {v.source.kind === "provider" && (
          <>
            <h3>
              <a href={v.source.url} target="_blank" rel="noopener noreferrer">{sourceName(v.source.url)} album</a>{" "}
              <span class="tm-badge tm-badge-warn tm-inline">not on MusicBrainz</span>
            </h3>
            {(proposal?.musicbrainzCandidates ?? []).length > 0 && (
              <MaybeOnMusicBrainz candidates={proposal!.musicbrainzCandidates} onChoose={choose} />
            )}
            <p class="tm-muted">
              {youtubeSource
                ? "The tags come from this playlist's auto-generated descriptions (titles, artists, album, date, label); see Tags."
                : "The tags come from this album, filled in from the same release on the other providers; see Tags."}
            </p>
          </>
        )}

        {v.source.kind === "terms" && (
          <>
            <h3>
              Your search terms <span class="tm-badge tm-badge-warn tm-inline">not on MusicBrainz</span>
            </h3>
            <p class="tm-muted">The tags come from what you typed; see Tags.</p>
          </>
        )}

        {v.source.kind === "musicbrainz" && (
          <>
            <h3>
              <MbLink mbid={v.source.mbid} server={v.source.server}>
                {summary?.title ?? "This MusicBrainz release"}
              </MbLink>
              {summary && <span class="tm-muted">{` — ${summary.artist}`}</span>}{" "}
              {v.source.server !== "https://musicbrainz.org" && (
                <span class="tm-badge tm-badge-warn tm-inline">{new URL(v.source.server).host}</span>
              )}
            </h3>
            {summary && <p class="tm-muted tm-section-note">{facts(summary)}</p>}
            <p class="tm-muted">
              {proposal?.sourceUrl
                ? (
                  <>
                    Found from your{" "}
                    <a href={proposal.sourceUrl} target="_blank" rel="noopener noreferrer">
                      {sourceName(proposal.sourceUrl)} link
                    </a>
                    : MusicBrainz links that page or has the same barcode. Its other providers fill the gaps.
                  </>
                )
                : v.source.chosenBy === "user"
                ? "Chosen by you."
                : "Matched automatically."}
            </p>
            {subject && <ScoreLine m={subject} thresholds={data.thresholds} />}
            {subject && <Evidence m={subject} open={v.uncertain} />}
          </>
        )}

        {v.source.kind === "none" && (
          subject
            ? (
              <>
                <h3>
                  <span class="tm-muted">Best match:</span>{" "}
                  <MbLink mbid={subject.releaseMbid}>{subject.summary.title}</MbLink>
                  <span class="tm-muted">{` — ${subject.summary.artist}`}</span>
                </h3>
                <p class="tm-muted tm-section-note">{facts(subject.summary)}</p>
                <ScoreLine m={subject} thresholds={data.thresholds} />
                <p>
                  <button type="button" class="tm-button" onClick={() => choose(subject.releaseMbid)}>
                    Use this release
                  </button>
                </p>
                <Evidence m={subject} open={v.uncertain} />
              </>
            )
            : v.showIdentificationNotes && <p class="tm-muted">{nothingYet(data)}</p>
        )}

        {evidence && !youtubeSource && (
          <EvidenceLine
            evidence={evidence}
            hasProposal={!!proposal}
            busy={busy}
            onRemove={() => run(() => api.removeEvidence(releaseId))}
          />
        )}
        <SearchTermsForm
          key={JSON.stringify(data.searchTerms)}
          terms={data.searchTerms}
          files={files}
          busy={busy}
          nothingFits={!busy && data.status === "no_match"}
          usedAsTags={v.source.kind === "terms"}
          onSearch={async (t) => {
            await api.setSearchTerms(releaseId, t);
            await onReload();
          }}
          onClear={async () => {
            await api.clearSearchTerms(releaseId);
            await onReload();
          }}
          onUseAsTags={async () => {
            await api.propose(releaseId, { fromSearchTerms: true });
            await onReload();
          }}
        />
        <LinkBox
          busy={busy}
          onMusicBrainz={chooseLink}
          onProvider={(url) => onChooseProvider(url)}
          onYouTube={async (url) => {
            // With a MusicBrainz release chosen, YouTube adds its date and label (D55); otherwise it is the
            // source of the tags (D64).
            if (v.source.kind === "musicbrainz") await api.setEvidence(releaseId, url);
            else await api.propose(releaseId, { youtubeUrl: url });
            await onReload();
          }}
        />
      </section>

      {subject && v.mapping && (
        <Mapping
          // A new identification or a saved mapping starts a fresh draft.
          key={`${subject.releaseMbid}:${data.identifiedAt}:${subject.userMapping}`}
          view={v.mapping}
          m={subject}
          files={files}
          busy={busy}
          // Failures reject, so the draft survives a "try again" from the server.
          onSave={(a) =>
            api.setMapping(releaseId, {
              releaseMbid: subject.releaseMbid,
              pairs: [...a].map(([trackId, fileId]) => ({ trackId, fileId })),
            }).then(onReload)}
          onReset={() => api.resetMapping(releaseId, subject.releaseMbid).then(onReload)}
        />
      )}

      {alternatives && (
        v.source.kind === "provider" || (v.source.kind === "none" && !subject)
          ? (
            <section class="tm-card">
              <details class="tm-fold">
                <summary>
                  MusicBrainz searched: nothing close{best ? ` (best ${percent(best.score)})` : ""}
                </summary>
                {alternatives}
              </details>
            </section>
          )
          : <section class="tm-card">{alternatives}</section>
      )}
    </>
  );
}
