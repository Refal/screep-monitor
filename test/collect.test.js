import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    unseenEntries, interpolateTimestamps, assignLodFlags, buildSnapshotDoc, buildLatestDoc, mergeBuckets, bucketSegmentIds, parseSegment, parseShards, runShards, mergeProblems, problemAnchor, collectProblems,
    pruneOldSnapshots, PRUNE_BATCH, PRUNE_MAX_BATCHES,
} from "../scripts/collect.mjs";
import { LOD_BUCKET_MS, RETENTION_DAYS, SHARDS, shardPaths } from "../public/calc.js";

const room = { rcl: { l: 8, p: 1, pt: 2 }, e: 1, ec: 1, se: 1, te: 1, q: 0 };
const entry = t => ({
    t, gcl: { l: 1, p: 1, pt: 2 }, gpl: { l: 3, p: 200, pt: 2000 },
    cpu: { u: 1, l: 20, b: 1000 }, cr: 0, rooms: { W1N1: room },
});

describe("unseenEntries", () => {
    test("payload with no ring returns just the head", () => {
        const payload = { ...entry(100) };
        assert.deepEqual(unseenEntries(payload, null).map(e => e.t), [100]);
    });

    test("payload with no prior tick returns head + ring, oldest-first", () => {
        const payload = { ...entry(140), h: [entry(120), entry(100)] };
        assert.deepEqual(unseenEntries(payload, null).map(e => e.t), [100, 120, 140]);
    });

    test("payload only returns entries strictly newer than the stored tick", () => {
        const payload = { ...entry(140), h: [entry(120), entry(100)] };
        assert.deepEqual(unseenEntries(payload, 100).map(e => e.t), [120, 140]);
    });

    test("payload fully caught up returns nothing", () => {
        const payload = { ...entry(140), h: [entry(120), entry(100)] };
        assert.deepEqual(unseenEntries(payload, 140), []);
    });

    test("dedups a tick that appears in both the head and the ring", () => {
        const payload = { ...entry(140), h: [entry(140), entry(100)] };
        assert.deepEqual(unseenEntries(payload, null).map(e => e.t), [100, 140]);
    });

    test("on a tick collision, the head wins over its bucket copy, not the reverse", () => {
        // The bot always writes the exact same JSON into both the head and its
        // bucket, so this can't happen in practice today — but the dedup must
        // still honor "head wins" if that guarantee is ever relaxed.
        const degradedCopy = { ...entry(140), rt: undefined };
        const payload = { ...entry(140), rt: [{ room: "W2N1" }], h: [degradedCopy] };
        const [head] = unseenEntries(payload, null);
        assert.deepEqual(head.rt, [{ room: "W2N1" }]);
    });
});

describe("mergeBuckets", () => {
    test("no buckets yields a head-only payload", () => {
        const head = entry(140);
        assert.deepEqual(mergeBuckets(head, []), { ...head, h: [] });
    });

    test("flattens buckets in fetched order; bucket order is not tick order and unseenEntries sorts", () => {
        const head = entry(140);
        const bucketEntries = [
            [entry(120), entry(140)],
            [entry(80), entry(100)],
        ];
        const merged = mergeBuckets(head, bucketEntries);
        assert.deepEqual(merged.h.map(e => e.t), [120, 140, 80, 100]);
        assert.deepEqual(unseenEntries(merged, null).map(e => e.t), [80, 100, 120, 140]);
    });

    test("a bucket missing from the fetched list (e.g. it failed) is simply absent", () => {
        const head = entry(140);
        const bucketEntries = [
            [entry(120)],
            [entry(80)],
        ];
        assert.deepEqual(mergeBuckets(head, bucketEntries).h.map(e => e.t), [120, 80]);
    });

    test("preserves every head field alongside the merged h", () => {
        const head = entry(140);
        const merged = mergeBuckets(head, []);
        assert.equal(merged.t, 140);
        assert.deepEqual(merged.rooms, head.rooms);
    });
});

describe("bucketSegmentIds", () => {
    for (const [label, head, expected] of [
        ["no buckets field (older wire format)", {}, []],
        ["buckets: 0", { buckets: 0 }, []],
        ["buckets: 6", { buckets: 6 }, [91, 92, 93, 94, 95, 96]],
        ["buckets above the cap", { buckets: 12 }, [91, 92, 93, 94, 95, 96, 97, 98, 99]],
    ]) {
        test(label, () => {
            assert.deepEqual(bucketSegmentIds(head, 90), expected);
        });
    }
});

describe("parseSegment", () => {
    test("parses a valid numeric string", () => {
        assert.equal(parseSegment("90"), 90);
    });

    test("throws on an empty string instead of silently defaulting to segment 0", () => {
        assert.throws(() => parseSegment(""), /non-negative integer/);
    });

    test("throws on a negative number", () => {
        assert.throws(() => parseSegment("-1"), /non-negative integer/);
    });

    test("throws on a non-numeric string", () => {
        assert.throws(() => parseSegment("abc"), /non-negative integer/);
    });

    test("throws on a non-integer number", () => {
        assert.throws(() => parseSegment("90.5"), /non-negative integer/);
    });
});

describe("interpolateTimestamps", () => {
    test("with a prior anchor, spreads entries proportionally across real elapsed time", () => {
        const entries = [{ t: 100 }, { t: 120 }, { t: 140 }];
        const out = interpolateTimestamps(entries, { headTick: 140, headMs: 2_000, latestTick: 100, latestMs: 1_000 });
        // 40 ticks spanned 1000ms real time -> 25ms/tick
        assert.deepEqual(out.map(e => e.tsMs), [1_000, 1_500, 2_000]);
    });

    test("with no prior anchor (first run ever), every entry gets the current fetch time", () => {
        const entries = [{ t: 100 }, { t: 120 }];
        const out = interpolateTimestamps(entries, { headTick: 120, headMs: 5_000, latestTick: null, latestMs: null });
        assert.deepEqual(out.map(e => e.tsMs), [5_000, 5_000]);
    });

    test("guards against a non-positive tick delta (stale/equal anchor)", () => {
        const entries = [{ t: 100 }];
        const out = interpolateTimestamps(entries, { headTick: 100, headMs: 5_000, latestTick: 100, latestMs: 4_000 });
        assert.deepEqual(out.map(e => e.tsMs), [5_000]);
    });
});

describe("assignLodFlags", () => {
    // One case per tier, driven off the shared tier map so a new tier is
    // covered (here and in the index-file check below) without a new test.
    for (const [flag, widthMs] of Object.entries(LOD_BUCKET_MS)) {
        test(`flags the first entry in each new ${flag} bucket`, () => {
            const entries = [
                { tsMs: 0 },            // bucket 0
                { tsMs: widthMs - 1 },  // still bucket 0
                { tsMs: widthMs },      // bucket 1
            ];
            const { docs } = assignLodFlags(entries, null);
            assert.deepEqual(docs.map(d => Boolean(d[flag])), [true, false, true]);
        });
    }

    test("flags the first entry in each new 30-minute bucket independently of b5", () => {
        const entries = [{ tsMs: 0 }, { tsMs: 30 * 60_000 }];
        const { docs } = assignLodFlags(entries, null);
        assert.deepEqual(docs.map(d => Boolean(d.b30)), [true, true]);
    });

    test("carries bucket state across calls so a later run doesn't re-flag the same bucket", () => {
        const first = assignLodFlags([{ tsMs: 0 }], null);
        assert.equal(first.docs[0].b5, true);
        const second = assignLodFlags([{ tsMs: 1 * 60_000 }], first.lod); // same 5-min bucket as tsMs=0
        assert.equal(second.docs[0].b5, undefined);
    });

    test("returns lod state reflecting the last entry processed", () => {
        const { lod } = assignLodFlags([{ tsMs: 0 }, { tsMs: 6 * 60_000 }], null);
        assert.deepEqual(lod, { b5: 1, b30: 0, b120: 0 });
    });
});

describe("buildSnapshotDoc", () => {
    test("maps core fields and converts tsMs to a Timestamp", () => {
        const doc = buildSnapshotDoc({ ...entry(100), tsMs: 12_345 });
        assert.equal(doc.tick, 100);
        assert.equal(doc.ts.toMillis(), 12_345);
        assert.deepEqual(doc.rooms, { W1N1: room });
        assert.deepEqual(doc.gpl, { l: 3, p: 200, pt: 2000 });
    });

    test("omits gpl/bmax/rt/ar/b5/b30/b120 when absent, includes them when present", () => {
        const noGpl = { ...entry(100), tsMs: 0 };
        delete noGpl.gpl; // e.g. a ring entry rehydrated from a pre-gpl segment after a global reset
        const bare = buildSnapshotDoc(noGpl);
        assert.equal("gpl" in bare, false);
        assert.equal("bmax" in bare, false);
        // The bot omits `rt` on an empty list, and drops it entirely under
        // payload degradation — both must persist as an absent field rather
        // than an empty array, or the dashboard can't tell "quiet" from
        // "degraded away" (see hasThreatDetail in public/calc.js).
        assert.equal("rt" in bare, false);
        // ...and an EMPTY rt must be omitted too: an array is truthy, so a
        // truthiness test would store `rt: []`, which reads as neither
        // "quiet" nor "degraded" and renders a table with no rows at all.
        assert.equal("rt" in buildSnapshotDoc({ ...entry(100), tsMs: 0, rt: [] }), false);
        // `ar` (army routes) follows the same omit-on-empty contract as `rt`.
        assert.equal("ar" in bare, false);
        assert.equal("ar" in buildSnapshotDoc({ ...entry(100), tsMs: 0, ar: [] }), false);
        assert.equal("b5" in bare, false);
        assert.equal("b120" in bare, false);

        // `exp` (invader core deploy/collapse tick, screeps2 8e22d802) is just
        // another opaque field on an rt entry — no collector change needed for
        // it to reach Firestore, which this deepEqual below locks in.
        const rt = [{ room: "W2N1", home: "W1N1", h: 1, owners: ["Invader"], melee: 30, ranged: 0, heal: 12, age: 30, exp: -500 }];
        const ar = [{ home: "W1N1", target: "W2N1", sq: [{ id: 1, st: "engaged", n: [0, 0, 2, 1], at: [0, 2, 0], b: 1 }] }];
        const full = buildSnapshotDoc({ ...entry(100), tsMs: 0, bmax: { XGHO2: 3000 }, rt, ar, b5: true, b30: true, b120: true });
        assert.deepEqual(full.bmax, { XGHO2: 3000 });
        assert.deepEqual(full.rt, rt);
        assert.deepEqual(full.ar, ar);
        assert.equal(full.b5, true);
        assert.equal(full.b30, true);
        assert.equal(full.b120, true);
    });

    test("power harvesting: pb/ph omit-on-empty, pba persists even as 0", () => {
        const bare = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        // `pb`/`ph` ride the bot's first degradation step alongside rt/ar, so
        // they follow the same contract: absent, never `[]`.
        assert.equal("pb" in bare, false);
        assert.equal("ph" in bare, false);
        assert.equal("pb" in buildSnapshotDoc({ ...entry(100), tsMs: 0, pb: [] }), false);
        assert.equal("ph" in buildSnapshotDoc({ ...entry(100), tsMs: 0, ph: [] }), false);
        // A ring entry published before the bot emitted `pba` carries none —
        // the field has to stay absent rather than become `undefined`, which
        // firebase-admin rejects outright.
        assert.equal("pba" in bare, false);

        // The trap: `pba: 0` is "autoHarvest gate is off", the single reading
        // this scalar exists to keep apart from "no live banks". A truthiness
        // test here would drop exactly that state.
        const gateOff = buildSnapshotDoc({ ...entry(100), tsMs: 0, pba: 0 });
        assert.equal(gateOff.pba, 0);

        const pb = [{
            rm: "W5N5", p: 4200, hits: 1_800_000, dec: 3100, age: 12, ft: 3,
            con: [2, 300, 120], dps: 600,
            pl: [{ h: "W1N1", k: "committed", m: "loot" }],
            sq: [{ id: 1, home: "W1N1", w: 2 }],
            hl: [2, 1600, 0],
        }];
        const ph = [{ rm: "W6N6", hl: [1, 800, 940] }];
        const full = buildSnapshotDoc({ ...entry(100), tsMs: 0, pb, ph, pba: 1 });
        assert.deepEqual(full.pb, pb);
        assert.deepEqual(full.ph, ph);
        assert.equal(full.pba, 1);
    });

    test("planner verdicts: dv/sv omit-on-empty, pass through whole", () => {
        const bare = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        assert.equal("dv" in bare, false);
        assert.equal("sv" in bare, false);
        const empty = buildSnapshotDoc({ ...entry(100), tsMs: 0, dv: [], sv: [] });
        assert.equal("dv" in empty, false);
        assert.equal("sv" in empty, false);
        const dv = [{ rm: "W2N1", v: "undefendable", uh: ["W1N1"], in: 60 }];
        const sv = [{ h: "W1N1", rm: "W3N1", k: "above-bar", d: "L4" }];
        const full = buildSnapshotDoc({ ...entry(100), tsMs: 0, dv, sv });
        assert.deepEqual(full.dv, dv);
        assert.deepEqual(full.sv, sv);
    });

    test("player campaigns: pc omit-on-empty, passes through whole", () => {
        const bare = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        assert.equal("pc" in bare, false);
        assert.equal("pc" in buildSnapshotDoc({ ...entry(100), tsMs: 0, pc: [] }), false);
        const pc = [{ tg: "W9N9", ow: "Foe", sm: [1, 0], wb: [900000, 5, 6], rg: [24, 11, 0], ln: [["W1N1", "pair", 0.4, null], ["W2N1", null, null, "no-seat"]] }];
        assert.deepEqual(buildSnapshotDoc({ ...entry(100), tsMs: 0, pc }).pc, pc);
    });

    test("remote ledger: rl omit-on-empty, pass through whole", () => {
        const bare = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        assert.equal("rl" in bare, false);
        assert.equal("rl" in buildSnapshotDoc({ ...entry(100), tsMs: 0, rl: [] }), false);
        const rl = [{ h: "W1N1", rm: "W2N1", in: 90000, out: 30000, w: 11200 }];
        assert.deepEqual(buildSnapshotDoc({ ...entry(100), tsMs: 0, rl }).rl, rl);
    });

    test("denial spend: rd omit-on-empty, pass through whole", () => {
        assert.equal("rd" in buildSnapshotDoc({ ...entry(100), tsMs: 0 }), false);
        assert.equal("rd" in buildSnapshotDoc({ ...entry(100), tsMs: 0, rd: [] }), false);
        const rd = [{ rm: "W2N1", a: "Foe", out: 3000, w: 1500, c: "t" }];
        assert.deepEqual(buildSnapshotDoc({ ...entry(100), tsMs: 0, rd }).rd, rd);
    });

    test("op log: ops never lands on a snapshot doc, only on meta/latest", () => {
        const ops = [{ k: "power", h: "W1N1", rm: "W5N0", s: 100, e: 900, en: 52000, g: { power: 4000 }, c: { XUH2O: 900 } }];
        assert.equal("ops" in buildSnapshotDoc({ ...entry(100), tsMs: 0, ops }), false);
        const newest = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        assert.deepEqual(buildLatestDoc(newest, {}, { ops }).ops, ops);
        assert.deepEqual(buildLatestDoc(newest, {}, { ops: [] }).ops, []);
        assert.equal("ops" in buildLatestDoc(newest, {}, {}), false);
    });

    test("paused minerals: mp never lands on a snapshot doc, only on meta/latest", () => {
        const mp = [{ h: "W1N1", rm: "W2N5", m: "H", y: 0.0123, at: 60000 }];
        assert.equal("mp" in buildSnapshotDoc({ ...entry(100), tsMs: 0, mp }), false);
        const newest = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        assert.deepEqual(buildLatestDoc(newest, {}, { mp }).mp, mp);
        assert.deepEqual(buildLatestDoc(newest, {}, { mp: [] }).mp, []);
        assert.equal("mp" in buildLatestDoc(newest, {}, {}), false);
    });

    test("dropped remotes: dr never lands on a snapshot doc, only on meta/latest", () => {
        const dr = [{ h: "W1N1", rm: "W2N5", t: 500, n: -0.5, c: "net" }];
        assert.equal("dr" in buildSnapshotDoc({ ...entry(100), tsMs: 0, dr }), false);
        const newest = buildSnapshotDoc({ ...entry(100), tsMs: 0 });
        assert.deepEqual(buildLatestDoc(newest, {}, { dr }).dr, dr);
        assert.deepEqual(buildLatestDoc(newest, {}, { dr: [] }).dr, []);
        assert.equal("dr" in buildLatestDoc(newest, {}, {}), false);
    });

    test("op log: the merged head payload keeps ops", () => {
        const ops = [{ k: "deposit", h: "W1N1", rm: "W0N3", s: 1, en: 2, g: {} }];
        assert.deepEqual(mergeBuckets({ t: 1, ops }, [[]]).ops, ops);
        assert.deepEqual(mergeBuckets({ t: 1, mp: [] }, [[]]).mp, []);
    });

    test("deposit ops: dpo absent stays absent, empty passes through, rows pass through whole", () => {
        assert.equal("dpo" in buildSnapshotDoc({ ...entry(100), tsMs: 0 }), false);
        assert.deepEqual(buildSnapshotDoc({ ...entry(100), tsMs: 0, dpo: [] }).dpo, []);
        const dpo = [{ h: "W1N1", rm: "W0N5", t: "silicon", s: 5000 }];
        assert.deepEqual(buildSnapshotDoc({ ...entry(100), tsMs: 0, dpo }).dpo, dpo);
    });

    test("per-room pw rides through `rooms` with no collector change", () => {
        const pwRoom = { ...room, pw: [12_000, 3000, 80, 1] };
        const doc = buildSnapshotDoc({ ...entry(100), tsMs: 0, rooms: { W1N1: pwRoom } });
        assert.deepEqual(doc.rooms.W1N1.pw, [12_000, 3000, 80, 1]);
    });
});

describe("firestore.indexes.json", () => {
    // A missing composite index is invisible locally — the collector writes
    // the flag happily and the failure only surfaces as FAILED_PRECONDITION
    // in a viewer's browser console. Keep the tier map and the index file
    // mechanically in sync instead of by comment.
    test("every LOD flag has its (flag ASC, ts ASC) composite index on snapshots", () => {
        const { indexes } = JSON.parse(
            readFileSync(new URL("../firestore.indexes.json", import.meta.url), "utf8"));
        for (const flag of Object.keys(LOD_BUCKET_MS)) {
            const found = indexes.some(ix => ix.collectionGroup === "snapshots"
                && JSON.stringify(ix.fields) === JSON.stringify([
                    { fieldPath: flag, order: "ASCENDING" },
                    { fieldPath: "ts", order: "ASCENDING" },
                ]));
            assert.ok(found, `missing composite index for ${flag}`);
        }
    });

    const snapshotOverrides = () => JSON.parse(
        readFileSync(new URL("../firestore.indexes.json", import.meta.url), "utf8"),
    ).fieldOverrides.filter(o => o.collectionGroup === "snapshots");

    test("every snapshot field except ts and tick is exempt from single-field indexing", () => {
        const full = {
            ...entry(100), bmax: 1, rt: [1], ar: [1], pb: [1], ph: [1], pba: 0,
            dv: [1], sv: [1], pc: [1], rl: [1], rd: [1], dpo: [], tsMs: 1000,
            ...Object.fromEntries(Object.keys(LOD_BUCKET_MS).map(f => [f, true])),
        };
        const exempt = new Set(snapshotOverrides().filter(o => o.indexes.length === 0).map(o => o.fieldPath));
        for (const field of Object.keys(buildSnapshotDoc(full)).filter(k => k !== "ts" && k !== "tick")) {
            assert.ok(exempt.has(field), `snapshot field ${field} has no index exemption`);
        }
    });

    test("ts and tick keep their single-field indexes", () => {
        const names = snapshotOverrides().map(o => o.fieldPath);
        assert.ok(!names.includes("ts") && !names.includes("tick"));
    });
});

describe("parseShards", () => {
    for (const [label, env, expected] of [
        ["no env var defaults to every known shard", {}, SHARDS],
        ["the list form splits on commas and trims", { SCREEPS_SHARDS: " shard3 , shard2" }, ["shard3", "shard2"]],
        ["the legacy single-shard var is the fallback", { SCREEPS_SHARD: "shard3" }, ["shard3"]],
        ["the list form wins over the legacy var", { SCREEPS_SHARDS: "shard2", SCREEPS_SHARD: "shard3" }, ["shard2"]],
    ]) {
        test(label, () => assert.deepEqual(parseShards(env), expected));
    }

    for (const raw of ["", " ", ",,"]) {
        test(`an empty value ${JSON.stringify(raw)} throws`, () => {
            assert.throws(() => parseShards({ SCREEPS_SHARDS: raw }), /at least one shard/);
        });
    }
});

describe("runShards", () => {
    test("every shard is collected in order and a clean run exits 0", async () => {
        const seen = [];
        assert.equal(await runShards(["a", "b"], async s => { seen.push(s); }), 0);
        assert.deepEqual(seen, ["a", "b"]);
    });

    test("a failing shard still lets the next one run, then exits 1", async () => {
        const seen = [];
        const errors = [];
        const original = console.error;
        console.error = (...args) => errors.push(args);
        try {
            const code = await runShards(["a", "b"], async s => {
                seen.push(s);
                if (s === "a") throw new Error("boom");
            });
            assert.equal(code, 1);
        } finally {
            console.error = original;
        }
        assert.deepEqual(seen, ["a", "b"]);
        assert.equal(errors.length, 1);
    });
});

describe("runShards collectExtra", () => {
    test("runs after every shard, even one whose collect threw, and a failing extra never changes the exit code", async () => {
        const extraSeen = [];
        const originalError = console.error;
        const originalWarn = console.warn;
        const warnings = [];
        console.error = () => {};
        console.warn = msg => warnings.push(msg);
        try {
            const code = await runShards(["a", "b"], async s => { if (s === "a") throw new Error("boom"); }, async s => {
                extraSeen.push(s);
                if (s === "b") throw new Error("extra boom");
            });
            assert.equal(code, 1);
        } finally {
            console.error = originalError;
            console.warn = originalWarn;
        }
        assert.deepEqual(extraSeen, ["a", "b"]);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /::warning::\[b\]/);
    });

    test("a clean collect with a failing extra still exits 0", async () => {
        const originalWarn = console.warn;
        console.warn = () => {};
        try {
            assert.equal(await runShards(["a"], async () => {}, async () => { throw new Error("x"); }), 0);
        } finally {
            console.warn = originalWarn;
        }
    });
});

describe("mergeProblems", () => {
    const HEAD_TICK = 10_000;
    const HEAD_MS = Date.UTC(2026, 10, 21);
    const MS_PER_TICK = 4_000;
    const anchor = { headTick: HEAD_TICK, headMs: HEAD_MS, latestTick: HEAD_TICK - 100, latestMs: HEAD_MS - 100 * MS_PER_TICK };
    const msAt = tick => HEAD_MS - (HEAD_TICK - tick) * MS_PER_TICK;
    const incoming = (over = {}) => ({ id: "a1", k: "e", s: "site", m: "boom", n: 3, f: 9_000, l: 9_900, ...over });
    const payload = (e, since = 5_000) => ({ v: 1, t: HEAD_TICK, since, x: 0, e });

    test("a first sighting stores its epoch count as the total and wall-clock times from the anchor", () => {
        const [row] = mergeProblems(undefined, payload([incoming()]), anchor);
        assert.deepEqual(
            { total: row.total, prevN: row.prevN, epochN: row.epochN, fMs: row.fMs, lMs: row.lMs },
            { total: 3, prevN: 0, epochN: 3, fMs: msAt(9_000), lMs: msAt(9_900) },
        );
    });

    test("the same epoch replaces the count instead of adding to it", () => {
        const first = mergeProblems(undefined, payload([incoming()]), anchor);
        const [row] = mergeProblems(first, payload([incoming({ n: 5, l: 9_950 })]), anchor);
        assert.equal(row.total, 5);
        assert.equal(row.fMs, msAt(9_000));
    });

    test("a new since carries the old epoch count into prevN", () => {
        const first = mergeProblems(undefined, payload([incoming()], 5_000), anchor);
        const [row] = mergeProblems(first, payload([incoming({ n: 2 })], 9_500), anchor);
        assert.deepEqual({ prevN: row.prevN, epochN: row.epochN, total: row.total }, { prevN: 3, epochN: 2, total: 5 });
    });

    test("a lower n under the same since is treated as an eviction restart", () => {
        const first = mergeProblems(undefined, payload([incoming({ n: 7 })]), anchor);
        const [row] = mergeProblems(first, payload([incoming({ n: 1 })]), anchor);
        assert.deepEqual({ prevN: row.prevN, total: row.total }, { prevN: 7, total: 8 });
    });

    test("an unchanged re-poll keeps lMs even if the anchor moved", () => {
        const first = mergeProblems(undefined, payload([incoming()]), anchor);
        const moved = { ...anchor, headMs: HEAD_MS + 60_000, latestMs: anchor.latestMs + 60_000 };
        const [row] = mergeProblems(first, payload([incoming()]), moved);
        assert.equal(row.lMs, first[0].lMs);
    });

    test("entries older than retention drop and entries missing from the payload are kept", () => {
        const dayMs = 864e5;
        const stale = { ...incoming({ id: "old" }), since: 1, prevN: 0, epochN: 1, total: 1, fMs: 0, lMs: HEAD_MS - (RETENTION_DAYS + 1) * dayMs };
        const kept = { ...incoming({ id: "kept" }), since: 1, prevN: 0, epochN: 1, total: 1, fMs: 0, lMs: HEAD_MS - dayMs };
        const rows = mergeProblems([stale, kept], payload([incoming()]), anchor);
        assert.deepEqual(rows.map(r => r.id), ["a1", "kept"]);
    });

    test("the doc is capped at 200 entries, keeping the newest", () => {
        const many = Array.from({ length: 230 }, (_, i) => incoming({ id: `id${i}`, l: 9_000 + i }));
        const rows = mergeProblems(undefined, payload(many), anchor);
        assert.equal(rows.length, 200);
        assert.equal(rows[0].id, "id229");
        assert.equal(rows.at(-1).id, "id30");
    });
});

describe("problemAnchor", () => {
    test("anchors on the current tick and poll time, with the previous poll's anchor for the rate", () => {
        const anchor = problemAnchor(1_000, 5_000_000, { anchorTick: 900, anchorMs: 4_600_000 });
        assert.deepEqual(anchor, { headTick: 1_000, headMs: 5_000_000, latestTick: 900, latestMs: 4_600_000 });
    });

    test("falls back to a synthetic previous point when there is none or it has not advanced", () => {
        for (const stored of [undefined, { anchorTick: 1_000, anchorMs: 5_000_000 }]) {
            const anchor = problemAnchor(1_000, 5_000_000, stored);
            assert.ok(anchor.latestTick < anchor.headTick);
            assert.ok(anchor.latestMs < anchor.headMs);
        }
    });
});

describe("collectProblems", () => {
    const SHARD = "shard2";
    const paths = shardPaths(SHARD);
    const STATS_TICK = 20_000;
    const problemEntry = { id: "a1", k: "w", s: "warnOnce", m: "thin", n: 2, f: STATS_TICK - 500, l: STATS_TICK - 100 };

    function fakeDb(docs) {
        const writes = [];
        return {
            writes,
            doc: path => ({
                get: async () => ({ data: () => docs.get(path) }),
                set: async value => { writes.push([path, value]); docs.set(path, value); },
            }),
        };
    }

    async function withSegment(body, run) {
        const originalFetch = globalThis.fetch;
        const originalToken = process.env.SCREEPS_TOKEN;
        process.env.SCREEPS_TOKEN = "test";
        globalThis.fetch = async url => ({
            ok: true,
            json: async () => (url.includes("/game/time") ? { ok: true, time: STATS_TICK } : body),
            text: async () => "",
        });
        try {
            return await run();
        } finally {
            globalThis.fetch = originalFetch;
            if (originalToken === undefined) delete process.env.SCREEPS_TOKEN; else process.env.SCREEPS_TOKEN = originalToken;
        }
    }

    const segment = payload => ({ ok: true, data: JSON.stringify(payload) });

    test("merges into meta/problems with no stats snapshot stored, timed from the current game tick", async () => {
        const db = fakeDb(new Map());
        const body = segment({ v: 1, t: STATS_TICK - 100, since: 7, x: 0, e: [problemEntry] });
        const before = Date.now();

        await withSegment(body, () => collectProblems(db, SHARD));

        const [[path, written]] = db.writes;
        assert.equal(path, paths.problems);
        assert.equal(written.entries[0].total, problemEntry.n);
        assert.equal(written.payloadTick, STATS_TICK - 100);
        assert.equal(written.anchorTick, STATS_TICK);
        assert.ok(written.entries[0].lMs < written.anchorMs && written.anchorMs >= before);
    });

    test("an unchanged segment is not rewritten", async () => {
        const db = fakeDb(new Map());
        const body = segment({ v: 1, t: STATS_TICK - 100, since: 7, x: 0, e: [problemEntry] });

        await withSegment(body, async () => {
            await collectProblems(db, SHARD);
            await collectProblems(db, SHARD);
        });

        assert.equal(db.writes.length, 1);
    });

    test("an empty segment and a failing fetch write nothing and do not throw", async () => {
        const db = fakeDb(new Map());
        const originalWarn = console.warn;
        const warnings = [];
        console.warn = msg => warnings.push(msg);
        try {
            await withSegment({ ok: true, data: null }, () => collectProblems(db, SHARD));
            await withSegment({ ok: false }, () => collectProblems(db, SHARD));
        } finally {
            console.warn = originalWarn;
        }
        assert.equal(db.writes.length, 0);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /::warning::/);
    });
});

/** Fake Firestore for pruneOldSnapshots: get() serves the next page size; deletes settle only on flush/close. */
function pruneDb(pageSizes, { failDelete = false } = {}) {
    const pages = [...pageSizes];
    const deleted = [];
    let closed = false;
    let next = 0;
    const query = {
        where: () => query, select: () => query, limit: () => query,
        get: async () => {
            const size = pages.shift() ?? 0;
            const docs = Array.from({ length: size }, () => ({ ref: `doc${next++}` }));
            return { empty: size === 0, size, docs };
        },
    };
    const db = {
        collection: () => query,
        batch: () => { throw new Error("pruneOldSnapshots must not use an atomic batch"); },
        bulkWriter: () => {
            let pending = [];
            const send = () => {
                for (const { ref, resolve, reject } of pending) {
                    if (failDelete) reject(new Error("delete failed"));
                    else { deleted.push(ref); resolve(); }
                }
                pending = [];
            };
            return {
                delete: ref => new Promise((resolve, reject) => pending.push({ ref, resolve, reject })),
                flush: async () => send(),
                close: async () => { send(); closed = true; },
            };
        },
    };
    return { db, deleted, isClosed: () => closed };
}

describe("pruneOldSnapshots", () => {
    for (const [label, pages, expected] of [
        ["an empty collection prunes nothing", [0], 0],
        ["a short first page ends the loop", [10, PRUNE_BATCH], 10],
        ["full pages continue until a short page", [PRUNE_BATCH, PRUNE_BATCH, 7], 2 * PRUNE_BATCH + 7],
        ["a backlog stops at PRUNE_MAX_BATCHES full pages", Array(PRUNE_MAX_BATCHES + 5).fill(PRUNE_BATCH), PRUNE_MAX_BATCHES * PRUNE_BATCH],
    ]) {
        test(`${label}: every served doc is deleted through the bulk writer`, { timeout: 2000 }, async () => {
            const { db, deleted, isClosed } = pruneDb(pages);
            assert.equal(await pruneOldSnapshots(db, "snapshots"), expected);
            assert.equal(deleted.length, expected);
            assert.equal(isClosed(), true);
        });
    }

    test("a failed delete rejects and still closes the bulk writer", { timeout: 2000 }, async () => {
        const { db, isClosed } = pruneDb([5], { failDelete: true });
        await assert.rejects(pruneOldSnapshots(db, "snapshots"), /delete failed/);
        assert.equal(isClosed(), true);
    });
});
