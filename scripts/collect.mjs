/**
 * Fetches the bot's stats snapshot from a pool of RawMemory segments on
 * screeps.com and stores it in Firestore. Runs in GitHub Actions (cron) and
 * locally.
 *
 * Payload shape: segment SEGMENT holds a manifest+head snapshot
 * (t, gcl, gpl, cpu, cr, rooms, bmax?, rt?, ar?, pb?, ph?, pba, dv?, sv?, pc?, rl?, rd?, dpo?, buckets), where `buckets`
 * is how many history bucket segments the bot keeps, at
 * SEGMENT+1 .. SEGMENT+buckets. Each bucket is a JSON array of the snapshots
 * published during one fixed window of game ticks (oldest first); the bot
 * appends to the current window's bucket and overwrites the oldest bucket
 * when the window rolls, so bucket order carries no meaning and the head
 * also appears inside its own bucket — readers dedup by `t`. The ring exists
 * because the bot only publishes once per 20 ticks (~82s) while this
 * collector polls every 5 minutes; without history, most published
 * snapshots were never read before being overwritten. `fetchPayload()`
 * fetches the manifest, then every bucket segment it names (capped at
 * MAX_BUCKETS), and merges them into the flat `{ ...head, h }` shape the
 * rest of this file (and the tests) expect — no other function needs to
 * know segments exist. A bucket that fails to fetch, or whose JSON doesn't
 * decode to an array, is skipped (logged as a warning) rather than losing
 * the whole poll; a bucket never written yet reads as empty. Only the
 * manifest segment is required.
 *
 * Env:
 *   SCREEPS_TOKEN                  — screeps.com auth token (required)
 *   GOOGLE_APPLICATION_CREDENTIALS — path to a Firebase service-account JSON (required)
 *   SCREEPS_SHARDS                 — comma-separated shards polled in sequence, default
 *                                    shard2,shard3 (SCREEPS_SHARD is read as a fallback)
 *   SCREEPS_SEGMENT                — manifest/head segment, default 90 (history
 *                                    buckets are always SEGMENT+1..SEGMENT+buckets,
 *                                    not separately configured)
 *   SCREEPS_PROBLEMS_SEGMENT       — the bot's problem log segment, default 6
 *
 * Firestore layout (per shard; see shardPaths in public/calc.js):
 *   shards/<shard>/snapshots/<autoId>  { ts, tick, gcl, gpl?, cpu, cr, rooms, bmax?, rt?, ar?, pb?, ph?, pba?, dv?, sv?, pc?, rl?, rd?, dpo?,
 *                         b5?, b30?, b120? }
 *   shards/<shard>/meta/problems       { entries, since, payloadTick, anchorTick, anchorMs, updatedMs } — see mergeProblems
 *   shards/<shard>/meta/latest         same shape, plus `lod` (bucket-tracking state) and `ops?` (op log); also
 *                       used to dedup by tick and to trigger the once-a-day
 *                       retention sweep
 *
 * The pre-multi-shard root `snapshots` and `meta/latest` are legacy: they are
 * swept through the same pruner (and the root meta deleted) on the day rollover
 * of the default shard's nested latest, at most PRUNE_BATCH × PRUNE_MAX_BATCHES
 * docs a day, until the root collection drains.
 *
 * `ts` for history entries is interpolated, not insertion time: see
 * interpolateTimestamps() for why (otherwise a whole outage's worth of
 * backfilled docs would collapse onto ~one timestamp).
 *
 * `b5`/`b30`/`b120` mark the first stored doc in each 5-/30-/120-minute
 * wall-clock bucket, so the dashboard can query a downsampled slice for the
 * 24h/7d/21d ranges instead of paging through everything — see public/calc.js
 * and firestore.indexes.json.
 */
import { pathToFileURL } from "node:url";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
// `bucketId`/LOD_BUCKET_MS are wall-clock downsampling buckets (b5/b30/b120,
// used below in assignLodFlags) — an unrelated concept from this file's own
// "bucket" segments (bucketSegmentIds et al.), which are the bot's fixed
// tick-window history-ring segments.
import { LOD_BUCKET_MS, RAW_INTERVAL_MS, bucketId, RETENTION_DAYS, DEFAULT_SHARD, SHARDS, shardPaths } from "../public/calc.js";

/** Parses SCREEPS_SEGMENT into a segment id, throwing loudly on anything
 * that isn't a non-negative integer — including an empty string, which
 * `Number()` alone would silently turn into segment 0. */
export function parseSegment(raw) {
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isInteger(n) || n < 0) {
        throw new Error(`SCREEPS_SEGMENT must be a non-negative integer, got ${JSON.stringify(raw)}`);
    }
    return n;
}

/** Parses SCREEPS_SHARDS (or the legacy single-shard SCREEPS_SHARD) into a
 * shard list, throwing on an empty value so a blank secret cannot silently
 * turn the collector into a no-op. */
export function parseShards(env) {
    const raw = env.SCREEPS_SHARDS ?? env.SCREEPS_SHARD;
    if (raw === undefined) return [...SHARDS];
    const shards = raw.split(",").map(s => s.trim()).filter(Boolean);
    if (shards.length === 0) {
        throw new Error(`SCREEPS_SHARDS must name at least one shard, got ${JSON.stringify(raw)}`);
    }
    return shards;
}

/** Runs `collect` for every shard in sequence; one shard throwing is logged
 * and does not skip the rest. Returns the exit code: 1 if any shard failed,
 * so the workflow's failure counter still sees a partial failure.
 * `collectExtra` runs after each shard's `collect` in its own try/catch, even
 * when `collect` threw or returned early, and never affects the exit code. */
export async function runShards(shards, collect, collectExtra) {
    let failed = false;
    for (const shard of shards) {
        try {
            await collect(shard);
        } catch (err) {
            failed = true;
            console.error(`[${shard}] collect failed:`, err);
        }
        if (!collectExtra) continue;
        try {
            await collectExtra(shard);
        } catch (err) {
            console.warn(`::warning::[${shard}] extra collect step failed: ${err.message}`);
        }
    }
    return failed ? 1 : 0;
}

const SEGMENT = parseSegment(process.env.SCREEPS_SEGMENT ?? "90");
const PROBLEMS_SEGMENT = parseSegment(process.env.SCREEPS_PROBLEMS_SEGMENT ?? "6");
const PROBLEMS_MAX_ENTRIES = 200;
const PROBLEMS_FALLBACK_TICKS = 20; // the bot publishes every 20 ticks; with RAW_INTERVAL_MS it gives a default ms/tick
const BUCKET_FETCH_DELAY_MS = 150; // spread sequential bucket fetches instead of bursting the Screeps API
const MAX_BUCKETS = 9; // segment ids stop at 99, so 91-99 is the most the default SEGMENT=90 can own
export const PRUNE_BATCH = 450;
export const PRUNE_MAX_BATCHES = 20; // caps a single run's delete cost if a backlog ever builds up

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Returns `undefined` for a segment with no data yet ("never written"),
 * rather than throwing — callers with different requiredness (the manifest
 * is required, a bucket may legitimately be unwritten) decide what that
 * means. Any API/auth failure still throws. */
async function fetchSegment(shard, segmentId) {
    const token = process.env.SCREEPS_TOKEN;
    if (!token) throw new Error("SCREEPS_TOKEN is not set");
    const url = `https://screeps.com/api/user/memory-segment?segment=${segmentId}&shard=${shard}`;
    const res = await fetch(url, { headers: { "X-Token": token } });
    if (!res.ok) throw new Error(`Screeps API ${res.status}: ${await res.text()}`);
    const body = await res.json();
    if (!body.ok) throw new Error(`Screeps API rejected segment ${segmentId}: ${JSON.stringify(body)}`);
    return body.data ? JSON.parse(body.data) : undefined;
}

/** SEGMENT+1 .. SEGMENT+buckets, capped at MAX_BUCKETS; a manifest without
 * `buckets` (or an older wire format) names no history at all. */
export function bucketSegmentIds(head, base) {
    const count = Math.min(head.buckets ?? 0, MAX_BUCKETS);
    return Array.from({ length: count }, (_, i) => base + 1 + i);
}

/** Merges a manifest's head with its successfully-fetched history buckets
 * into the flat `{ ...head, h }` shape unseenEntries/buildSnapshotDoc expect
 * (see the file header for the bucket-order/dedup contract). A failed bucket
 * is simply absent from `bucketEntries` — see fetchPayload(). */
export function mergeBuckets(head, bucketEntries) {
    return { ...head, h: bucketEntries.flat() };
}

/** Fetches the manifest segment, then every bucket segment it names, and
 * merges them. Only the manifest fetch can fail the whole poll — a bucket
 * that fails to fetch, or whose JSON doesn't decode to an array, just logs a
 * warning and is skipped. Returns the merged payload plus how many buckets
 * failed, so callers can tell an empty ring apart from a fetch glitch. */
async function fetchPayload(shard) {
    const head = await fetchSegment(shard, SEGMENT);
    if (head === undefined) throw new Error(`Segment ${SEGMENT} is empty (bot not publishing yet?)`);
    const bucketEntries = [];
    let failedBuckets = 0;
    for (const [i, segmentId] of bucketSegmentIds(head, SEGMENT).entries()) {
        if (i > 0) await sleep(BUCKET_FETCH_DELAY_MS);
        try {
            const entries = await fetchSegment(shard, segmentId) ?? [];
            if (!Array.isArray(entries)) {
                throw new Error(`expected an array, got ${typeof entries}`);
            }
            bucketEntries.push(entries);
        } catch (err) {
            console.warn(`::warning::[${shard}] bucket segment ${segmentId} failed, skipping it: ${err.message}`);
            failedBuckets++;
        }
    }
    return { payload: mergeBuckets(head, bucketEntries), failedBuckets };
}

/**
 * Flattens a payload into every entry it carries — the head snapshot plus
 * the `h` ring — filtered to strictly-newer-than-latestTick and returned
 * oldest-first (the order they should be inserted in, so `meta/latest` ends
 * up holding the true newest). Deduped by tick, head wins (see the file
 * header for why the head also appears in its own bucket).
 */
export function unseenEntries(payload, latestTick) {
    const { h, ...head } = payload; // buildSnapshotDoc whitelists what persists
    const all = Array.isArray(h) ? [head, ...h] : [head];

    const byTick = new Map();
    for (const entry of all) {
        if (latestTick != null && entry.t <= latestTick) continue;
        // first occurrence wins, so the head beats its bucket copy — Map.set()
        // alone would overwrite on a repeat key, so this guards explicitly.
        if (!byTick.has(entry.t)) byTick.set(entry.t, entry);
    }
    return [...byTick.values()].sort((a, b) => a.t - b.t);
}

/**
 * Assigns each entry a wall-clock ts by interpolating between two real
 * anchors: the previously stored (latestTick, latestMs) and the current
 * fetch (headTick=payload.t, headMs=now). Backfilled history entries did
 * not just arrive — they were published minutes ago — so stamping them with
 * insertion time would collapse a whole outage's worth of samples onto
 * ~one instant, corrupting both Firestore's ts-ordering and the dashboard's
 * observedMsPerTick (public/calc.js), which divides a ts delta by a tick
 * delta. Falls back to headMs for every entry only on the very first run,
 * when there is no prior anchor to interpolate from.
 */
export function interpolateTimestamps(entries, { headTick, headMs, latestTick, latestMs }) {
    const msPerTick =
        latestTick != null && latestMs != null && headTick > latestTick
            ? (headMs - latestMs) / (headTick - latestTick)
            : null;
    return entries.map(e => ({
        ...e,
        tsMs: msPerTick != null ? headMs - (headTick - e.t) * msPerTick : headMs,
    }));
}

/**
 * Merges the bot's problem log (segment PROBLEMS_SEGMENT payload) into the stored
 * entries, keyed by the bot's `id`. The bot counts `n` per heap epoch (`since`),
 * so a total is `prevN + epochN`: a new `since` (global reset), or an `n` below
 * the stored epoch count under the same `since` (the bot evicted the key and it
 * came back), folds the stored epoch count into `prevN` first. Entries absent
 * from the payload are kept until they age past RETENTION_DAYS. `anchor` is the
 * tick-to-ms mapping interpolateTimestamps takes.
 */
export function mergeProblems(stored, payload, anchor) {
    const byId = new Map((stored ?? []).map(entry => [entry.id, entry]));
    const msOf = tick => interpolateTimestamps([{ t: tick }], anchor)[0].tsMs;

    for (const incoming of payload.e) {
        const prior = byId.get(incoming.id);
        const restarted = prior !== undefined && (prior.since !== payload.since || incoming.n < prior.epochN);
        const prevN = prior === undefined ? 0 : prior.prevN + (restarted ? prior.epochN : 0);
        const unchanged = prior !== undefined && !restarted && prior.l === incoming.l && prior.epochN === incoming.n;
        byId.set(incoming.id, {
            ...incoming,
            since: payload.since,
            prevN,
            epochN: incoming.n,
            total: prevN + incoming.n,
            fMs: prior?.fMs ?? msOf(incoming.f),
            lMs: unchanged ? prior.lMs : msOf(incoming.l),
        });
    }

    const cutoff = anchor.headMs - RETENTION_DAYS * 864e5;
    return [...byId.values()]
        .filter(entry => entry.lMs >= cutoff)
        .sort((a, b) => b.lMs - a.lMs)
        .slice(0, PROBLEMS_MAX_ENTRIES);
}

/** The tick-to-ms anchor for the problem log: the shard's current tick at poll time, with
 * the previous poll's anchor for the rate (or the bot's publish cadence the first time).
 * Not meta/latest: stats stop publishing at low bucket, which is when problems happen. */
export function problemAnchor(currentTick, nowMs, storedDoc) {
    const hasPrev = storedDoc?.anchorTick != null && storedDoc.anchorTick < currentTick;
    return {
        headTick: currentTick,
        headMs: nowMs,
        latestTick: hasPrev ? storedDoc.anchorTick : currentTick - PROBLEMS_FALLBACK_TICKS,
        latestMs: hasPrev ? storedDoc.anchorMs : nowMs - RAW_INTERVAL_MS,
    };
}

/** The shard's current game tick. */
async function fetchGameTime(shard) {
    const token = process.env.SCREEPS_TOKEN;
    if (!token) throw new Error("SCREEPS_TOKEN is not set");
    const res = await fetch(`https://screeps.com/api/game/time?shard=${shard}`, { headers: { "X-Token": token } });
    if (!res.ok) throw new Error(`Screeps API ${res.status}: ${await res.text()}`);
    const body = await res.json();
    if (!body.ok || !Number.isFinite(body.time)) throw new Error(`Screeps API rejected game time: ${JSON.stringify(body)}`);
    return body.time;
}

/** Merges the bot's problem log into `meta/problems`. Kept apart from collectShard, which
 * returns early on an already-stored tick and throws on an empty stats segment — both
 * happen at low bucket, exactly when problems matter. Failures warn and never fail the poll
 * (a game-time failure propagates to runShards' collectExtra guard, which warns). */
export async function collectProblems(db, shard) {
    const log = msg => console.log(`[${shard}] ${msg}`);
    let payload;
    try {
        payload = await fetchSegment(shard, PROBLEMS_SEGMENT);
    } catch (err) {
        console.warn(`::warning::[${shard}] problem log segment ${PROBLEMS_SEGMENT} failed: ${err.message}`);
        return;
    }
    if (payload === undefined) return;
    if (payload.v !== 1 || !Array.isArray(payload.e)) {
        console.warn(`::warning::[${shard}] problem log segment ${PROBLEMS_SEGMENT} has an unknown shape, skipping it.`);
        return;
    }

    const problemsRef = db.doc(shardPaths(shard).problems);
    const storedDoc = (await problemsRef.get()).data();
    if (storedDoc?.payloadTick === payload.t && storedDoc?.since === payload.since) return;

    const anchor = problemAnchor(await fetchGameTime(shard), Date.now(), storedDoc);
    const entries = mergeProblems(storedDoc?.entries, payload, anchor);
    await problemsRef.set({
        entries,
        since: payload.since,
        payloadTick: payload.t,
        anchorTick: anchor.headTick,
        anchorMs: anchor.headMs,
        updatedMs: Date.now(),
    });
    log(`Merged ${payload.e.length} problem entr${payload.e.length === 1 ? "y" : "ies"} (${entries.length} stored).`);
}

/**
 * Walks entries oldest-first, flagging the first one to land in each new
 * wall-clock bucket of every LOD_BUCKET_MS tier (shared via public/calc.js —
 * the dashboard's LOD_BY_RANGE maps ranges onto the same flags). `prevLod`
 * carries the last
 * bucket ids already flagged from a previous run (stored on meta/latest.lod),
 * so bucket boundaries stay correct across polls instead of resetting each
 * run. Returns the flagged docs plus the lod state to persist for next time.
 */
export function assignLodFlags(entries, prevLod) {
    const lod = { ...prevLod };
    const docs = entries.map(e => {
        const flags = {};
        for (const [flag, widthMs] of Object.entries(LOD_BUCKET_MS)) {
            const id = bucketId(e.tsMs, widthMs);
            if (id !== lod[flag]) { flags[flag] = true; lod[flag] = id; }
        }
        return { ...e, ...flags };
    });
    return { docs, lod };
}

/** The meta/latest doc: the newest snapshot doc plus `lod` and, when the head carries it, the op log.
 * `ops` rides the segment-90 head only, so it lands here and never on snapshot docs. */
export function buildLatestDoc(newestDoc, lod, payload) {
    return { ...newestDoc, lod, ...(Array.isArray(payload.ops) ? { ops: payload.ops } : {}) };
}

/** Maps one flagged entry (from assignLodFlags) to the Firestore doc shape. */
export function buildSnapshotDoc(entry) {
    const doc = {
        ts: Timestamp.fromMillis(entry.tsMs),
        tick: entry.t,
        gcl: entry.gcl,
        ...(entry.gpl ? { gpl: entry.gpl } : {}),
        cpu: entry.cpu,
        cr: entry.cr,
        rooms: entry.rooms,
        ...(entry.bmax ? { bmax: entry.bmax } : {}),
        // `?.length`, not truthiness: an empty array is truthy, and `rt: []` is the
        // one shape the dashboard cannot read — its "nothing cached" vs "degraded
        // away" branches both key off the field being ABSENT (hasThreatDetail in
        // public/calc.js), so an empty array renders a table with no rows and no
        // explanation. The bot omits `rt` on an empty list; this keeps that
        // invariant local instead of trusting the other repo for it.
        ...(entry.rt?.length ? { rt: entry.rt } : {}),
        // Same contract as `rt`: the bot omits `ar` when no army exists and
        // drops it under degradation, so it must never persist as `[]`.
        ...(entry.ar?.length ? { ar: entry.ar } : {}),
        // Power harvesting, same omit-on-empty contract as `rt`/`ar`: both ride
        // the bot's first degradation step, so absence has to keep meaning
        // "nothing live, or degraded away" rather than "an empty table".
        ...(entry.pb?.length ? { pb: entry.pb } : {}),
        ...(entry.ph?.length ? { ph: entry.ph } : {}),
        // NOT the `?.length`/truthiness pattern: `pba` is a scalar 0|1 (the bot's
        // autoHarvest gate) and `0` is the load-bearing value — dropping it
        // collapses "gate off" into "no banks", which is the one distinction this
        // field exists to keep. The undefined guard is still needed: firebase-admin
        // rejects `undefined` values, and ring entries published before the bot
        // started emitting `pba` carry none.
        ...(entry.pba !== undefined ? { pba: entry.pba } : {}),
        // Defense (`dv`) and siege (`sv`) planner verdicts. Omit-on-empty like
        // `ar`, but for a different reason: the bot never degrades these — they
        // are heap caches, so an absent field means "nothing planned" or "cache
        // still empty after a global reset", never "dropped to fit".
        ...(entry.dv?.length ? { dv: entry.dv } : {}),
        ...(entry.sv?.length ? { sv: entry.sv } : {}),
        // Player campaigns (one row per campaign, its lanes in `ln`): same never-degraded, omit-on-empty contract as `dv`/`sv`.
        ...(entry.pc?.length ? { pc: entry.pc } : {}),
        // Remote energy ledger: omit-on-empty like `rt`/`ar`, and it rides the
        // same first degradation step, so absence needs hasThreatDetail to read.
        ...(entry.rl?.length ? { rl: entry.rl } : {}),
        ...(entry.rd?.length ? { rd: entry.rd } : {}),
        // Open deposit ops: kept even when empty — `[]` is "no op running", while a
        // missing field is a bot that predates `dpo`. Never degraded by the bot.
        ...(Array.isArray(entry.dpo) ? { dpo: entry.dpo } : {}),
    };
    for (const flag of Object.keys(LOD_BUCKET_MS)) if (entry[flag]) doc[flag] = true;
    return doc;
}

// Manual sweep on purpose, not a Firestore TTL policy — TTL needs billing and
// a dedicated expireAt field (see README "Operations" for the full rationale);
// these deletes fit easily inside the 20k/day free quota.
// A db.batch() of 450 snapshot deletes fails with "Transaction too big": every map leaf is auto-indexed, and
// one commit cannot remove that many index entries. BulkWriter deletes are non-atomic, so no commit limit applies.
export async function pruneOldSnapshots(db, collectionPath) {
    const cutoff = Timestamp.fromMillis(Date.now() - RETENTION_DAYS * 864e5);
    let pruned = 0;
    const writer = db.bulkWriter();
    try {
        for (let i = 0; i < PRUNE_MAX_BATCHES; i++) {
            // .select() with no fields returns doc names only — we only need refs
            const old = await db.collection(collectionPath).where("ts", "<", cutoff).select().limit(PRUNE_BATCH).get();
            if (old.empty) break;
            const deletes = old.docs.map(doc => writer.delete(doc.ref));
            // BulkWriter holds a partial batch until flush(), so awaiting its deletes first never settles.
            await writer.flush();
            await Promise.all(deletes);
            pruned += old.size;
            if (old.size < PRUNE_BATCH) break; // fewer than a full batch means the query is exhausted
        }
    } finally {
        await writer.close();
    }
    return pruned;
}

/** Collects one shard into its nested collection. Returns whether the UTC day
 * rolled over since the shard's previous stored snapshot (the prune trigger). */
async function collectShard(db, shard) {
    const log = msg => console.log(`[${shard}] ${msg}`);
    const paths = shardPaths(shard);
    const latestRef = db.doc(paths.latest);

    // independent round trips (screeps.com and Firestore) — fetch both at once
    const [{ payload, failedBuckets }, latestSnap] = await Promise.all([fetchPayload(shard), latestRef.get()]);
    const latest = latestSnap.data();
    const latestTick = latest?.tick ?? null;
    const latestMs = latest?.ts?.toMillis() ?? null;

    const entries = unseenEntries(payload, latestTick);
    if (entries.length === 0) {
        log(`Tick ${payload.t} already stored — bot idle or slow ticks, skipping.`);
        return false;
    }

    const headMs = Date.now();
    const withTs = interpolateTimestamps(entries, { headTick: payload.t, headMs, latestTick, latestMs });
    const { docs, lod } = assignLodFlags(withTs, latest?.lod);

    const snapshots = db.collection(paths.snapshots);
    const batch = db.batch();
    let newestDoc;
    for (const entry of docs) {
        newestDoc = buildSnapshotDoc(entry);
        batch.set(snapshots.doc(), newestDoc);
    }
    batch.set(latestRef, buildLatestDoc(newestDoc, lod, payload));
    await batch.commit();

    const ringDepth = payload.h?.length ?? 0;
    log(
        `Stored ${docs.length} tick(s) [${docs[0].t}..${docs.at(-1).t}] (${Object.keys(payload.rooms).length} rooms), ring depth ${ringDepth}.`
    );
    // Suppressed before the first successful run (`latest == null`) — there's no
    // baseline yet to call a bucket fetch problem unusual.
    if (latest != null) {
        if (failedBuckets > 0) {
            log(`::warning::segment ${SEGMENT} had ${failedBuckets} bucket fetch failure(s) this poll (ring depth ${ringDepth}) — likely a fetch glitch.`);
        } else if (ringDepth === 0 && (payload.buckets ?? 0) > 0) {
            // The bot always writes the head into its bucket, so a named-but-empty
            // ring (with no fetch failures to blame) means the bot isn't writing it.
            log(`::warning::segment ${SEGMENT} names ${payload.buckets} bucket(s) but none carried history — check the bot's bucket writes.`);
        }
    }

    // retention sweep on the first run of each UTC day
    const prevDay = latest?.ts?.toDate().toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    if (!prevDay || prevDay === today) return false;
    const prunedCount = await pruneOldSnapshots(db, paths.snapshots);
    if (prunedCount) log(`Pruned ${prunedCount} snapshots older than ${RETENTION_DAYS} days.`);
    return true;
}

// Drains the pre-multi-shard root layout; remove with the root rules once empty.
async function sweepLegacy(db) {
    const prunedCount = await pruneOldSnapshots(db, "snapshots");
    if (prunedCount) console.log(`[legacy] Pruned ${prunedCount} root snapshots older than ${RETENTION_DAYS} days.`);
    await db.doc("meta/latest").delete();
}

async function main() {
    const shards = parseShards(process.env);
    initializeApp({ credential: applicationDefault() });
    const db = getFirestore();

    let rolledOver = false;
    const exitCode = await runShards(shards, async shard => {
        const rolled = await collectShard(db, shard);
        if (shard === DEFAULT_SHARD) rolledOver = rolled;
    }, shard => collectProblems(db, shard));
    if (rolledOver) {
        try {
            await sweepLegacy(db);
        } catch (err) {
            console.error("[legacy] sweep failed:", err);
            return 1;
        }
    }
    return exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    main().then(code => { process.exitCode = code; }).catch(err => {
        console.error(err);
        process.exit(1);
    });
}
