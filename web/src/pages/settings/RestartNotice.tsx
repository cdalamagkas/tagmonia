import { waitsForRestart } from "../../settings/values.ts";

/** Shown while a setting here was saved but Tagmonia still runs with the old value. */
export function RestartNotice({ pending, paths }: { pending: string[]; paths: string[] }) {
  if (!waitsForRestart(pending, paths)) return null;
  return (
    <p class="tm-small-note">
      <span class="tm-badge tm-badge-warn tm-inline">restart needed</span> Saved. Tagmonia uses it after it restarts.
    </p>
  );
}
