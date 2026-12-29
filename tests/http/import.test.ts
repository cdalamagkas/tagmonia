import { assertEquals } from "@std/assert";
import { join } from "node:path";
import { makeTestApp, signIn } from "../helpers/app.ts";
import { AUDIO_DIR, sha256 } from "../tagio/helpers.ts";
import { createTagIO } from "../../server/tagio/mod.ts";
import { scanLibrary } from "../../server/scanner/scan.ts";
import { getRelease } from "../../server/db/repo/library.ts";
import { nullLogger } from "../../server/log.ts";
import { registerWriteJobs } from "../../server/jobs/write.ts";
import type { MovePreview } from "../../shared/types.ts";

async function setup(duplicate = true) {
  const inboxDir = await Deno.makeTempDir();
  const t = await makeTestApp({ config: { inboxDir } });
  const { db, musicDir } = t;
  const auth = await signIn(t);
  const tagio = await createTagIO();
  const folder = "Fixture Artist/Fixture Album";
  await Deno.mkdir(join(musicDir, folder), { recursive: true });
  async function track(dir: string, n: number, album: string) {
    const path = join(dir, n + ".flac");
    await Deno.copyFile(join(AUDIO_DIR, "tagged.flac"), path);
    await tagio.write(path, {
      set: { album, albumartist: "Fixture Artist", tracknumber: n, discnumber: 1 },
      remove: ["musicbrainz_trackid", "musicbrainz_albumid"],
    });
  }
  await track(join(musicDir, folder), 1, "Fixture Album");
  for (const n of duplicate ? [1, 2, 3] : [2, 3]) await track(inboxDir, n, "Fixture Album (download)");
  const scan = async () => {
    for (const inbox of [false, true]) {
      await scanLibrary({
        db,
        rootReal: await Deno.realPath(inbox ? inboxDir : musicDir),
        inbox,
        tagio,
        ignore: [],
        logger: nullLogger,
      });
    }
  };
  await scan();
  registerWriteJobs(t.queue, { db, tagio, musicDir, inboxDir, logger: nullLogger, readOnly: false });
  const id = (path: string) => Number(db.prepare("SELECT id FROM candidate WHERE folder=?").get(path)!.id);
  const target = id(folder), sourceId = id("@inbox");
  const fileIds = getRelease(db, sourceId)!.files.sort((a, b) => a.path.localeCompare(b.path)).map((f) => f.id);
  const post = (path: string, body: unknown) =>
    t.request(path, { ...auth, method: "POST", body: JSON.stringify(body) });
  const base = "/api/library/releases/" + target + "/move/";
  const request = { folder, selection: { sourceId, fileIds } };
  const preview = async (ids = fileIds): Promise<MovePreview> => {
    const res = await post(base + "preview", { folder, selection: { sourceId, fileIds: ids } });
    assertEquals(res.status, 200);
    return await res.json();
  };
  const confirm = ({ folder, selection, revision }: MovePreview) =>
    post(base + "confirm", { folder, selection, revision });
  return {
    db,
    target,
    sourceId,
    scan,
    post,
    base,
    request,
    preview,
    confirm,
    fileIds,
    inboxDir,
    queue: t.queue,
    album: join(musicDir, folder),
    async [Symbol.asyncDispose]() {
      await tagio.close?.();
      await t.cleanup();
      await Deno.remove(inboxDir, { recursive: true });
    },
  };
}

Deno.test("Inbox import adds missing tracks into the same release across regrouping, then undoes", async () => {
  await using t = await setup();
  const p = await t.preview(t.fileIds.slice(0, 2));
  assertEquals(p.skipped, ["@inbox/1.flac"]);
  assertEquals(p.moves.map((m) => m.to), ["Fixture Artist/Fixture Album/2.flac"]);
  const hash = await sha256(await Deno.readFile(join(t.inboxDir, "2.flac")));
  assertEquals((await t.confirm(p)).status, 202);
  await t.queue.drain();
  const count = (id: number) => getRelease(t.db, id)?.release.trackCount;
  assertEquals([count(t.target), count(t.sourceId)], [2, 2]);
  assertEquals(await sha256(await Deno.readFile(join(t.album, "2.flac"))), hash);
  await Deno.utime(join(t.album, "2.flac"), 1, 1);
  await t.scan();
  assertEquals(getRelease(t.db, t.target)?.files.length, 2);
  const batch = t.db.prepare("SELECT id FROM write_batch WHERE candidate_id=? AND status='done'").get(t.target)!;
  assertEquals((await t.post("/api/batches/" + batch.id + "/undo", {})).status, 202);
  await t.queue.drain();
  assertEquals([count(t.target), count(t.sourceId)], [1, 3]);
  assertEquals(await sha256(await Deno.readFile(join(t.inboxDir, "2.flac"))), hash);
});

Deno.test("import checks membership, destination, duplicate-only selections and late collisions", async () => {
  await using t = await setup();
  for (
    const bad of [{ folder: "elsewhere" }, { selection: { sourceId: t.target, fileIds: t.fileIds } }, {
      selection: { sourceId: t.sourceId, fileIds: [9999] },
    }]
  ) {
    assertEquals((await t.post(t.base + "preview", { ...t.request, ...bad })).status, 409);
  }
  assertEquals((await t.confirm(await t.preview([t.fileIds[0]]))).status, 409);
  const p = await t.preview();
  assertEquals((await t.confirm(p)).status, 202);
  await Deno.writeTextFile(join(t.album, "3.flac"), "occupied");
  await t.queue.drain();
  assertEquals(await Deno.readTextFile(join(t.album, "3.flac")), "occupied");
  assertEquals(getRelease(t.db, t.sourceId)?.files.length, 3);
  assertEquals(t.db.prepare("SELECT status FROM write_batch").get()?.status, "failed");
});

Deno.test("importing the whole Inbox release reserves its files and undo restores the Inbox entry", async () => {
  await using t = await setup(false);
  const preview = await t.preview();
  assertEquals(
    (await t.confirm({ ...preview, selection: { sourceId: t.sourceId, fileIds: t.fileIds.slice(1) } })).status,
    409,
  );
  assertEquals((await t.confirm(preview)).status, 202);
  assertEquals((await t.post("/api/library/organize", { action: "ignore", ids: [t.sourceId] })).status, 409);
  await t.queue.drain();
  assertEquals(getRelease(t.db, t.sourceId), undefined);
  assertEquals(getRelease(t.db, t.target)?.files.length, 3);
  const batch = t.db.prepare("SELECT id FROM write_batch WHERE candidate_id=? AND status='done'").get(t.target)!;
  assertEquals((await t.post("/api/batches/" + batch.id + "/undo", {})).status, 202);
  await t.queue.drain();
  await t.scan();
  assertEquals(getRelease(t.db, t.target)?.files.length, 1);
  assertEquals(t.db.prepare("SELECT file_count FROM candidate WHERE folder='@inbox'").get()?.file_count, 2);
});
