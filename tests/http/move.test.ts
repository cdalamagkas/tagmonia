/** Standalone moves through the authenticated API, using only temporary fixture copies. */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, join } from "node:path";
import { type HistoryResponse, type MovePreview } from "../../shared/types.ts";
import { makeTestApp, signIn } from "../helpers/app.ts";
import { AUDIO_DIR, sha256 } from "../tagio/helpers.ts";
import { createTagIO } from "../../server/tagio/mod.ts";
import { scanLibrary } from "../../server/scanner/scan.ts";
import { registerWriteJobs } from "../../server/jobs/write.ts";
import { nullLogger } from "../../server/log.ts";
import { namingOf } from "../../server/settings.ts";
import { getRelease } from "../../server/db/repo/library.ts";
import { latestProposal } from "../../server/db/repo/proposals.ts";

async function setup(readOnly = false) {
  const t = await makeTestApp({ config: { readOnly } });
  const auth = await signIn(t);
  const tagio = await createTagIO();
  const abs = (path: string) => join(t.musicDir, path);
  const source = "Album/Original.flac";
  await Deno.mkdir(abs("Album"));
  await Deno.copyFile(join(AUDIO_DIR, "tagged.flac"), abs(source));
  await Deno.writeTextFile(abs("Album/cover.jpg"), "original artwork");
  await scanLibrary({ db: t.db, rootReal: await Deno.realPath(t.musicDir), tagio, ignore: [], logger: nullLogger });
  await tagio.close?.();
  const id = Number(t.db.prepare("SELECT id FROM candidate").get()!.id);
  registerWriteJobs(t.queue, {
    db: t.db,
    tagio,
    musicDir: t.musicDir,
    readOnly,
    naming: () => namingOf(t.ctx.settings),
    logger: nullLogger,
  });
  const base = `/api/library/releases/${id}`;
  const post = (url: string, body: unknown) => t.request(url, { ...auth, method: "POST", body: JSON.stringify(body) });
  const preview = async (folder: string): Promise<MovePreview> => {
    const res = await post(base + "/move/preview", { folder });
    assertEquals(res.status, 200);
    return await res.json();
  };
  const confirm = ({ folder, revision }: MovePreview) => post(base + "/move/confirm", { folder, revision });
  const history = async (): Promise<HistoryResponse> => await (await t.request(base + "/history", auth)).json();
  return { ...t, auth, id, abs, source, post, base, preview, confirm, history, [Symbol.asyncDispose]: t.cleanup };
}

Deno.test("a written YouTube release moves with its cover and undoes without retagging or rebuilding", async () => {
  await using t = await setup();
  t.db.prepare(
    `INSERT INTO proposal (candidate_id, state, chosen_by, based_on_hash, snapshot_ids, unmapped_files, created_at, updated_at,source_url)
    SELECT id, 'written','user',content_hash,'[]','[]',1,1,'https://www.youtube.com/watch?v=abcdefghijk' FROM candidate WHERE id=?`,
  ).run(t.id);
  const before = latestProposal(t.db, t.id);
  const original = await sha256(await Deno.readFile(t.abs(t.source)));
  const preview = await t.preview("Films/New");
  assertEquals(preview.conflicts, []);
  const audio = preview.moves.find((m) => m.kind === "audio")!;
  const cover = preview.moves.find((m) => m.kind === "companion")!;
  assert(audio.to.startsWith("Films/New/"));
  assertEquals(await Deno.lstat(t.abs("Films")).catch(() => null), null);
  assertEquals((await t.confirm(preview)).status, 202);
  assertEquals((await t.confirm(preview)).status, 409);
  assertEquals((await t.history()).job?.kind, "move");
  await t.queue.drain();
  const [b] = (await t.history()).batches;
  assertEquals([b.kind, b.status, b.undoable, b.moves.length, b.files.length], ["move", "done", true, 2, 0]);
  assertEquals(await sha256(await Deno.readFile(t.abs(audio.to))), original);
  assertEquals(await Deno.readTextFile(t.abs(cover.to)), "original artwork");
  assertEquals(getRelease(t.db, t.id)!.files[0].path, audio.to);
  assertEquals(latestProposal(t.db, t.id), before);
  assertEquals((await t.post(`/api/batches/${b.id}/undo`, {})).status, 202);
  await t.queue.drain();
  assertEquals(await sha256(await Deno.readFile(t.abs(t.source))), original);
  assertEquals(await Deno.readTextFile(t.abs("Album/cover.jpg")), "original artwork");
  assertEquals(latestProposal(t.db, t.id), before);
  assertEquals((await t.history()).batches.map((x) => x.status), ["done", "undone"]);
});

Deno.test("a move without a proposal checks every original path before undoing", async () => {
  await using t = await setup();
  await Deno.mkdir(t.abs("Existing"));
  const preview = await t.preview("Existing");
  assertEquals((await t.confirm(preview)).status, 202);
  await t.queue.drain();
  const [b] = (await t.history()).batches;
  assertEquals(b.status, "done");
  assertEquals((await t.confirm(await t.preview("Existing"))).status, 409);
  await Deno.mkdir(t.abs("Album"));
  await Deno.writeTextFile(t.abs(t.source), "now occupied");
  assertEquals((await t.post(`/api/batches/${b.id}/undo`, {})).status, 202);
  await t.queue.drain();
  const [failed, original] = (await t.history()).batches;
  assertEquals([failed.status, original.undoable], ["failed", true]);
  for (const m of preview.moves) assert((await Deno.stat(t.abs(m.to))).isFile);
  assertEquals(await Deno.readTextFile(t.abs(t.source)), "now occupied");
});

Deno.test("no proposal required, stale previews and late conflicts leave the release alone", async () => {
  await using t = await setup();
  const first = await t.preview("Existing");
  await Deno.writeTextFile(t.abs("Album/notes.txt"), "added after preview");
  assertEquals((await t.confirm(first)).status, 409);
  const next = await t.preview("Existing");
  const target = t.abs(next.moves.find((m) => m.kind === "audio")!.to);
  await Deno.mkdir(dirname(target), { recursive: true });
  assertEquals((await t.confirm(next)).status, 202);
  await Deno.writeTextFile(target, "taken");
  await t.queue.drain();
  assertEquals(await Deno.readTextFile(target), "taken");
  assertEquals((await t.history()).batches[0].status, "failed");
  assertEquals(getRelease(t.db, t.id)!.files[0].path, t.source);
  const blocked = await t.preview("Existing");
  assertStringIncludes(blocked.conflicts[0], "already exists");
  assertEquals((await t.confirm(blocked)).status, 409);
  await Deno.writeTextFile(t.abs(t.source), "changed after scan");
  assertStringIncludes((await t.preview("Elsewhere")).conflicts[0], "Rescan");
});

Deno.test("moves enforce authentication, CSRF, read-only mode, path confinement and ignored status", async () => {
  await using t = await setup(true);
  const p = await t.preview("Music");
  assertEquals((await t.confirm(p)).status, 403);
  const path = t.base + "/move/preview";
  assertEquals((await t.request(path, { method: "POST" })).status, 401);
  assertEquals((await t.request(path, { method: "POST", cookie: t.auth.cookie })).status, 403);
  for (const folder of ["../out", "@inbox", "/absolute"]) assertEquals((await t.post(path, { folder })).status, 400);
  await Deno.symlink(t.configDir, t.abs("Linked"));
  assert((await t.preview("Linked/Child")).conflicts.length > 0);
  t.db.prepare("UPDATE candidate SET ignored=1 WHERE id=?").run(t.id);
  assertEquals((await t.post(path, { folder: "Music" })).status, 409);
});
