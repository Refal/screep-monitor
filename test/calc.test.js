import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dashboardFiles, readDashboardFile } from "./dashboard-files.js";
import {
    compact, pct, progressDelta, rateSeries, observedMsPerTick, windowRate, stockRate,
    netRateSeries, netWindowRate, netEta, average,
    levelEta, fmtDuration, downsample, detectGaps, rampLevel, boostFillLevel, boostFloor,
    PARTS_PER_BOOST, MIN_RAW_STOCK, LOD_BUCKET_MS, LOD_BY_RANGE, RETENTION_DAYS,
    RANGES, DEFAULT_RANGE,
    fmtHits, zoneTarget, zoneLevel, isCriticalZone, storageClassInfo, roomPosture, defenderSummary,
    netTowerDps, sortByPosture, hostileEpisodes, CRITICAL_RAMPART_HITS, MANIFEST_GUARD_ROLE,
    SHARDS, DEFAULT_SHARD, shardPaths, roomUrl, roomHistoryUrl,
    remoteThreatClass, sortRemoteThreats, hasThreatDetail, remoteEpisodes, remoteDeployPhase,
    empireVerdict, threatItems, clearRooms, watchItems, quietRooms, isOutgunned, hasIncomingNuke, incomingNukes,
    squadSummary, routeSummary, routePhase, routeStatusText, armyRoutes, armyRouteFor, armyRoutesForHome,
    excludeRoutedGuards, routeOrAbsence,
    armyOperations, armySummary, verdictInfo, siegeDetailText,
    DEFENSE_VERDICT, SIEGE_VERDICT, DEFENSE_SKIP, defenseSkipInfo, defenseVerdictFor, remoteResponse, siegeVerdictFor, worstTone,
    powerGateState, powerFleetRows, haulerSummary, powerStockPoint, powerStockSeries,
    campaigns, campaignTargets, campaignTrend, campaignLanes, campaignPauseInfo, campaignOutcomeText, campaignSafeModeText, campaignRing, campaignController, campaignSpend, campaignNow,
    laneDecisionText, laneMeasuredText, laneTargetText, campaignNukeDecision, campaignNodeCut, nodeCutRoomText,
    remoteLedgerRows, remoteLedgerSummary, LEDGER_MATURE_TICKS, opRows, pausedMineralRows, droppedRemoteRows, raidLedgerRows, raidSummary,
  newProblemCount, postmortemLine,
} from "../public/calc.js";
import { degradeLatest, demoProblems } from "../public/demo.js";

describe("pct", () => {
    test("returns the percentage of progress toward the total", () => {
        assert.equal(pct(50, 200), 25);
    });
    test("returns 0 when the total is falsy (avoids divide by zero)", () => {
        assert.equal(pct(50, 0), 0);
        assert.equal(pct(50, undefined), 0);
    });
});

describe("compact", () => {
    test("formats numbers compactly", () => {
        assert.equal(compact(1500), "1.5K");
    });
    test("renders an em dash for null/undefined", () => {
        assert.equal(compact(null), "—");
        assert.equal(compact(undefined), "—");
    });
    test("strips the sign off a negative value that rounds to zero, unlike a real negative", () => {
        assert.equal(compact(-0.04), "0");
        assert.equal(compact(-0.4), "-0.4");
        assert.equal(compact(-4), "-4");
    });
});

describe("progressDelta", () => {
    test("returns null when either reading is missing (room absent from a snapshot)", () => {
        assert.equal(progressDelta(null, { l: 1, p: 10, pt: 100 }), null);
        assert.equal(progressDelta({ l: 1, p: 10, pt: 100 }, null), null);
    });
    test("returns the plain progress delta within the same level", () => {
        assert.equal(progressDelta({ l: 3, p: 100, pt: 1000 }, { l: 3, p: 250, pt: 1000 }), 150);
    });
    test("attributes points correctly across a single level-up", () => {
        // prev: 900/1000 into level 3; cur: 50/2000 into level 4.
        // gained = (1000 - 900) + 50 = 150
        const prev = { l: 3, p: 900, pt: 1000 };
        const cur = { l: 4, p: 50, pt: 2000 };
        assert.equal(progressDelta(prev, cur), 150);
    });
    test("returns null on a multi-level jump (intermediate progressTotal unknown)", () => {
        const prev = { l: 3, p: 900, pt: 1000 };
        const cur = { l: 5, p: 50, pt: 4000 };
        assert.equal(progressDelta(prev, cur), null);
    });
});

describe("rateSeries", () => {
    test("first point is always null (no predecessor)", () => {
        const history = [
            { tick: 100, gcl: { l: 1, p: 0, pt: 200 } },
            { tick: 200, gcl: { l: 1, p: 100, pt: 200 } },
        ];
        const series = rateSeries(r => r.gcl, history);
        assert.equal(series[0], null);
        assert.equal(series[1], 1); // 100 points / 100 ticks
    });
    test("returns null for an interval where tick didn't advance", () => {
        const history = [
            { tick: 100, gcl: { l: 1, p: 0, pt: 200 } },
            { tick: 100, gcl: { l: 1, p: 50, pt: 200 } },
        ];
        assert.equal(rateSeries(r => r.gcl, history)[1], null);
    });
});

describe("observedMsPerTick", () => {
    test("returns null with fewer than 2 rows", () => {
        assert.equal(observedMsPerTick([]), null);
        assert.equal(observedMsPerTick([{ tick: 1, date: new Date(0) }]), null);
    });
    test("computes wall-clock ms per tick across the window", () => {
        const history = [
            { tick: 100, date: new Date(0) },
            { tick: 200, date: new Date(10_000) },
        ];
        assert.equal(observedMsPerTick(history), 100); // 10s / 100 ticks
    });
    test("returns null when ticks didn't advance across the window", () => {
        const history = [
            { tick: 100, date: new Date(0) },
            { tick: 100, date: new Date(10_000) },
        ];
        assert.equal(observedMsPerTick(history), null);
    });
});

describe("windowRate", () => {
    test("returns null with fewer than 2 history rows", () => {
        assert.equal(windowRate(r => r.gcl, []), null);
        assert.equal(windowRate(r => r.gcl, [{ tick: 1, gcl: { l: 1, p: 0, pt: 200 } }]), null);
    });
    test("aggregates gain over the whole window rather than the last interval alone", () => {
        const history = [
            { tick: 0, date: new Date(0), gcl: { l: 1, p: 0, pt: 45000 } },
            { tick: 100, date: new Date(1000), gcl: { l: 1, p: 1000, pt: 45000 } }, // noisy fast interval
            { tick: 200, date: new Date(2000), gcl: { l: 1, p: 1100, pt: 45000 } }, // slow interval
        ];
        const wr = windowRate(r => r.gcl, history);
        // total gain 1100 over 200 ticks = 5.5/tick, not skewed by the last interval's 1/tick
        assert.equal(wr.rate, 5.5);
        assert.equal(wr.msPerTick, 10); // 2000ms / 200 ticks
    });
    test("skips intervals with no tick advance and intervals with no attributable delta", () => {
        const history = [
            { tick: 0, gcl: { l: 1, p: 0, pt: 45000 } },
            { tick: 0, gcl: { l: 1, p: 500, pt: 45000 } }, // dTick <= 0, skipped
            { tick: 50, gcl: { l: 3, p: 10, pt: 135000 } }, // multi-level jump, skipped
            { tick: 150, gcl: { l: 3, p: 110, pt: 135000 } }, // usable: +100 over 100 ticks
        ];
        const wr = windowRate(r => r.gcl, history);
        assert.equal(wr.rate, 1);
    });
    test("returns null when there is no positive gain in range", () => {
        const history = [
            { tick: 0, gcl: { l: 1, p: 100, pt: 45000 } },
            { tick: 100, gcl: { l: 1, p: 100, pt: 45000 } },
        ];
        assert.equal(windowRate(r => r.gcl, history), null);
    });
});

describe("stockRate", () => {
    test("returns null with no data", () => {
        assert.equal(stockRate(r => r.nuk, []), null);
    });
    test("skips a launch that empties the store instead of poisoning the trend", () => {
        const history = [
            { tick: 0, nuk: 1000 },
            { tick: 100, nuk: 4000 }, // filling: +3000/100 ticks
            { tick: 200, nuk: 0 },    // launch — value dropped, this interval skipped
            { tick: 300, nuk: 1000 }, // refilling again: +1000/100 ticks
        ];
        const rate = stockRate(r => r.nuk, history);
        // only the two non-dropping intervals count: (3000 + 1000) / (100 + 100)
        assert.equal(rate, 20);
    });
    test("skips intervals touching a null reading (field absent from that snapshot)", () => {
        const history = [
            { tick: 0, nuk: null },
            { tick: 100, nuk: null },
            { tick: 200, nuk: 500 },
            { tick: 300, nuk: 1000 },
        ];
        assert.equal(stockRate(r => r.nuk, history), 5); // 500 / 100
    });
    test("returns null when nothing was gained", () => {
        const history = [
            { tick: 0, nuk: 500 },
            { tick: 100, nuk: 500 },
        ];
        assert.equal(stockRate(r => r.nuk, history), null);
    });
});

describe("netRateSeries", () => {
    test("first point is always null (no predecessor)", () => {
        assert.deepEqual(netRateSeries(r => r.hits, [{ tick: 0, hits: 100 }]), [null]);
    });
    test("a drop yields a negative rate, not null — unlike stockRate", () => {
        const history = [
            { tick: 0, hits: 1000 },
            { tick: 100, hits: 4000 }, // +3000/100 ticks
            { tick: 200, hits: 0 },    // combat drop — real signal, not skipped
        ];
        assert.deepEqual(netRateSeries(r => r.hits, history), [null, 30, -40]);
    });
    test("returns null for an interval touching a null reading", () => {
        const history = [
            { tick: 0, hits: null },
            { tick: 100, hits: 500 },
        ];
        assert.deepEqual(netRateSeries(r => r.hits, history), [null, null]);
    });
    test("returns null for a non-positive dTick", () => {
        const history = [
            { tick: 0, hits: 100 },
            { tick: 0, hits: 500 },
        ];
        assert.deepEqual(netRateSeries(r => r.hits, history), [null, null]);
    });
});

describe("netWindowRate", () => {
    test("a window that nets a decrease overall returns a negative rate, not null", () => {
        const history = [
            { tick: 0, hits: 1000 },
            { tick: 100, hits: 1500 }, // +500/100 ticks
            { tick: 200, hits: 700 },  // -800/100 ticks — net decrease over the window
        ];
        const wr = netWindowRate(r => r.hits, history);
        assert.equal(wr.rate, -1.5); // (500 - 800) / 200 ticks
    });
    test("aggregates net change including a drop — same input as stockRate's launch fixture, different result", () => {
        const history = [
            { tick: 0, nuk: 1000 },
            { tick: 100, nuk: 4000 }, // +3000/100 ticks
            { tick: 200, nuk: 0 },    // -4000/100 ticks — counted here, unlike stockRate
            { tick: 300, nuk: 1000 }, // +1000/100 ticks
        ];
        const wr = netWindowRate(r => r.nuk, history);
        assert.equal(wr.rate, 0); // (3000 - 4000 + 1000) / 300 ticks
    });
    test("returns null with fewer than 2 history rows", () => {
        assert.equal(netWindowRate(r => r.hits, []), null);
        assert.equal(netWindowRate(r => r.hits, [{ tick: 0, hits: 100 }]), null);
    });
    test("skips only intervals touching a null reading or a non-positive dTick", () => {
        const history = [
            { tick: 0, hits: null },
            { tick: 100, hits: null },
            { tick: 200, hits: 500 },
            { tick: 300, hits: 1000 },
        ];
        assert.equal(netWindowRate(r => r.hits, history).rate, 5); // 500 / 100
    });
});

describe("average", () => {
    test("returns the arithmetic mean of the values", () => {
        assert.equal(average([10, 20, 30]), 20);
    });
    test("ignores null/undefined entries rather than counting them as 0", () => {
        assert.equal(average([10, null, 20, undefined, 30]), 20);
    });
    test("returns null for an empty or all-null series", () => {
        assert.equal(average([]), null);
        assert.equal(average([null, undefined]), null);
    });
});

describe("netEta", () => {
    const growing = [
        { tick: 0, date: new Date(0), hits: 100 },
        { tick: 100, date: new Date(1000), hits: 200 },
    ];
    const shrinking = [
        { tick: 0, hits: 1000 },
        { tick: 100, hits: 1500 },
        { tick: 200, hits: 700 },
    ];
    // netEta takes an already-computed netWindowRate result rather than
    // sel/history — every real caller (zoneGrowthTile) already has `wr`
    // in scope, so these fixtures compute it once here too.
    const growingWr = netWindowRate(r => r.hits, growing);
    const shrinkingWr = netWindowRate(r => r.hits, shrinking);
    test("returns null when already at or above target", () => {
        assert.equal(netEta(500, 500, growingWr), null);
        assert.equal(netEta(600, 500, growingWr), null);
    });
    test("returns null when there's no rate to project (wr null)", () => {
        assert.equal(netEta(100, 500, null), null);
    });
    test("returns null when the window's net rate is negative", () => {
        assert.equal(netEta(700, 2000, shrinkingWr), null);
    });
    test("computes etaTicks/etaMs correctly for a positive rate", () => {
        const eta = netEta(200, 300, growingWr);
        assert.equal(eta.rate, 1); // 100 gained / 100 ticks
        assert.equal(eta.etaTicks, 100); // (300 - 200) / 1
        assert.equal(eta.etaMs, 1000); // 100 ticks * 10ms/tick
    });
    test("an RCL8-scale target against a small positive rate resolves to a large but finite ETA", () => {
        const eta = netEta(3000, 300_000_000, growingWr);
        assert.equal(Number.isFinite(eta.etaTicks), true);
        assert.equal(Number.isFinite(eta.etaMs), true);
        assert.equal(eta.etaTicks, 300_000_000 - 3000); // rate is 1/tick
    });
});

describe("levelEta", () => {
    const history = [
        { tick: 0, date: new Date(0), gcl: { l: 1, p: 0, pt: 200 } },
        { tick: 100, date: new Date(1000), gcl: { l: 1, p: 100, pt: 200 } },
    ];
    test("returns null at max level (falsy pt)", () => {
        assert.equal(levelEta(r => r.gcl, { l: 8, p: 100, pt: undefined }, history), null);
    });
    test("returns null when there's no window rate to extrapolate from", () => {
        assert.equal(levelEta(r => r.gcl, { l: 1, p: 100, pt: 200 }, []), null);
    });
    test("computes eta ticks/ms from the observed rate", () => {
        const eta = levelEta(r => r.gcl, { l: 1, p: 100, pt: 200 }, history);
        assert.equal(eta.rate, 1); // 100 points / 100 ticks
        assert.equal(eta.etaTicks, 100); // (200 - 100) / 1
        assert.equal(eta.etaMs, 1000); // 100 ticks * 10ms/tick
    });
});

describe("optional per-tick fields (e.g. gpl before it started publishing)", () => {
    // Mirrors the real gpl rollout: the collector starts persisting gpl on a
    // given deploy, so existing snapshots predate the field and only later
    // rows carry it. progressDelta's !prev/!cur guard (both undefined and a
    // missing key read as absent) means rateSeries, windowRate and levelEta
    // must all skip across that gap without any gpl-specific handling.
    const history = [
        { tick: 0, date: new Date(0) },                                     // pre-gpl
        { tick: 100, date: new Date(1000) },                                // pre-gpl
        { tick: 200, date: new Date(2000), gpl: { l: 5, p: 0, pt: 1000 } },  // gpl starts here
        { tick: 300, date: new Date(3000), gpl: { l: 5, p: 100, pt: 1000 } },
    ];
    test("rateSeries stays null until both sides of an interval carry the field", () => {
        assert.deepEqual(rateSeries(r => r.gpl, history), [null, null, null, 1]);
    });
    test("windowRate aggregates only the covered interval", () => {
        const wr = windowRate(r => r.gpl, history);
        assert.equal(wr.rate, 1); // 100 points / 100 ticks, the one interval with both readings
        assert.equal(wr.msPerTick, 10); // observedMsPerTick still spans the full first/last window
    });
    test("levelEta extrapolates from the covered rate alone", () => {
        const eta = levelEta(r => r.gpl, { l: 5, p: 100, pt: 1000 }, history);
        assert.equal(eta.rate, 1);
        assert.equal(eta.etaTicks, 900);
    });
});

describe("fmtDuration", () => {
    test("returns null for invalid input", () => {
        assert.equal(fmtDuration(null), null);
        assert.equal(fmtDuration(NaN), null);
        assert.equal(fmtDuration(-1), null);
    });
    test("formats minutes under an hour", () => {
        assert.equal(fmtDuration(30 * 60_000), "30m");
    });
    test("formats hours and minutes under a day", () => {
        assert.equal(fmtDuration(2 * 3600_000 + 15 * 60_000), "2h 15m");
    });
    test("formats days and hours under a month", () => {
        assert.equal(fmtDuration(3 * 86400_000 + 5 * 3600_000), "3d 5h");
    });
    test("formats bare days at/after a month", () => {
        assert.equal(fmtDuration(35 * 86400_000), "35d");
    });
});

describe("downsample", () => {
    test("returns the input unchanged when under the cap", () => {
        const rows = [1, 2, 3];
        assert.deepEqual(downsample(rows, 10), rows);
    });
    test("downsamples to exactly max points and always keeps the last row", () => {
        const rows = Array.from({ length: 1000 }, (_, i) => i);
        const out = downsample(rows, 500);
        assert.equal(out.length, 500);
        assert.equal(out[out.length - 1], 999);
    });
});

describe("detectGaps", () => {
    const row = ms => ({ date: new Date(ms) });
    test("no gaps at normal cadence", () => {
        const history = [row(0), row(300_000), row(600_000), row(900_000)];
        assert.deepEqual(detectGaps(history, 300_000), []);
    });
    test("flags a step well past the expected interval", () => {
        const history = [row(0), row(300_000), row(300_000 + 3_600_000)];
        const gaps = detectGaps(history, 300_000);
        assert.equal(gaps.length, 1);
        assert.deepEqual(gaps[0], {
            afterIndex: 2, startMs: 300_000, endMs: 300_000 + 3_600_000, durationMs: 3_600_000,
        });
    });
    test("does not flag a step just under the threshold", () => {
        const history = [row(0), row(300_000 * 3 - 1)];
        assert.deepEqual(detectGaps(history, 300_000), []);
    });
    test("no expected interval (unflagged range with no cadence to compare against) reports nothing", () => {
        const history = [row(0), row(10_000_000)];
        assert.deepEqual(detectGaps(history, null), []);
    });
    test("fewer than two rows can't have a gap", () => {
        assert.deepEqual(detectGaps([row(0)], 300_000), []);
        assert.deepEqual(detectGaps([], 300_000), []);
    });
});

describe("rampLevel", () => {
    test("buckets fill fractions into 1..5", () => {
        assert.equal(rampLevel(0.1), 1);
        assert.equal(rampLevel(0.3), 2);
        assert.equal(rampLevel(0.5), 3);
        assert.equal(rampLevel(0.7), 4);
        assert.equal(rampLevel(0.99), 5);
    });
    test("bucket boundaries are inclusive of the upper bucket", () => {
        assert.equal(rampLevel(0.20), 2);
        assert.equal(rampLevel(0.40), 3);
        assert.equal(rampLevel(0.60), 4);
        assert.equal(rampLevel(0.85), 5);
    });
});

describe("boostFillLevel", () => {
    test("raw reagent below the lab minimum reads as absent, not short", () => {
        assert.equal(boostFillLevel(MIN_RAW_STOCK - 1, undefined, true), 0);
    });
    test("raw reagent past the floor with no configured max is uncapped (null)", () => {
        assert.equal(boostFillLevel(MIN_RAW_STOCK + 1, undefined, true), null);
    });
    test("raw reagent past the floor with a max ramps normally", () => {
        assert.equal(boostFillLevel(5000, 10000, true), rampLevel(0.5));
    });
    test("compound with no configured max renders as outline (null), even above the boost floor", () => {
        assert.equal(boostFillLevel(500, undefined, false), null);
    });
    test("compound under a single boost's worth of parts is dust (0), even with a max configured", () => {
        assert.equal(boostFillLevel(PARTS_PER_BOOST - 1, 3000, false), 0);
    });
    test("compound at zero stock is empty (0)", () => {
        assert.equal(boostFillLevel(0, 3000, false), 0);
    });
    test("compound past the boost floor with a max ramps normally", () => {
        assert.equal(boostFillLevel(1500, 3000, false), rampLevel(0.5));
    });
});

describe("boostFloor", () => {
    test("raw reagents use the lab minimum floor", () => {
        assert.deepEqual(boostFloor(true), { amount: MIN_RAW_STOCK, reason: `below lab minimum (${MIN_RAW_STOCK})` });
    });
    test("boostable compounds use the one-boost floor", () => {
        assert.deepEqual(boostFloor(false), { amount: PARTS_PER_BOOST, reason: `under one boost (${PARTS_PER_BOOST})` });
    });
});

describe("fmtHits", () => {
    test("mirrors the bot's own console formatter, including its sub-1K/1M quirks", () => {
        assert.equal(fmtHits(999), "999");
        assert.equal(fmtHits(1000), "1.0K");
        assert.equal(fmtHits(1500), "1.5K");
        // Deliberately matching the bot's own fmtHits, not "fixing" it here:
        // 999_999 stays in the K bucket rather than rounding up into "1.0M".
        assert.equal(fmtHits(999_999), "1000.0K");
        assert.equal(fmtHits(1_000_000), "1.0M");
        assert.equal(fmtHits(2_500_000), "2.5M");
        assert.equal(fmtHits(0), "0");
    });
    test("renders an em dash for a missing reading", () => {
        assert.equal(fmtHits(null), "—");
        assert.equal(fmtHits(undefined), "—");
    });
});

describe("zoneTarget", () => {
    test("resolves the RCL-scaled defender-zone ladder", () => {
        assert.equal(zoneTarget(1), 2000);
        assert.equal(zoneTarget(4), 30_000);
        assert.equal(zoneTarget(5), 50_000);
        assert.equal(zoneTarget(6), 1_000_000);
        assert.equal(zoneTarget(7), 15_200_000);
        assert.equal(zoneTarget(8), 300_000_000);
    });
    test("falls back to the ladder's default outside RCL 1-8", () => {
        assert.equal(zoneTarget(0), 10_000);
        assert.equal(zoneTarget(9), 10_000);
    });
});

describe("storageClassInfo", () => {
    test("returns null for a snapshot that predates sc", () => {
        assert.equal(storageClassInfo({ rcl: { l: 8 } }), null);
        assert.equal(storageClassInfo(undefined), null);
    });
    test("automatic class explains the rule that picked it", () => {
        assert.deepEqual(storageClassInfo({ rcl: { l: 5 }, sc: "outpost" }),
            { word: "outpost", why: "RCL ≤ 6 — always outpost" });
        assert.deepEqual(storageClassInfo({ rcl: { l: 8 }, sc: "vault" }),
            { word: "vault", why: "auto: zone ≥ 10.0M graduates to vault, < 5.0M reverts" });
    });
    test("an override that decided the class is named in word and reason", () => {
        assert.deepEqual(storageClassInfo({ rcl: { l: 7 }, sc: "vault", scm: "pin" }),
            { word: "vault (pinned)", why: "pinned via console setStorageClass" });
        assert.deepEqual(storageClassInfo({ rcl: { l: 8 }, sc: "outpost", scm: "config" }),
            { word: "outpost (config)", why: "STORAGE_CLASS_BY_SHARD_AND_ROOM override" });
        assert.deepEqual(storageClassInfo({ rcl: { l: 5 }, sc: "drain", scm: "pin" }),
            { word: "drain (pinned)", why: "pinned via console setStorageClass" });
        assert.deepEqual(storageClassInfo({ rcl: { l: 5 }, sc: "drain", scm: "siege" }),
            { word: "drain (siege)", why: "auto: safe zone breached, defence insufficient" });
    });
});

describe("zoneLevel", () => {
    test("returns null when hits are absent (unknown, never good)", () => {
        assert.equal(zoneLevel(null, 1), null);
    });
    test("ramps against the RCL target", () => {
        assert.equal(zoneLevel(2000, 1), 5);  // at target
        assert.equal(zoneLevel(200, 1), 1);   // 10% of target
    });
    test("clamps above-target hits to the top bucket instead of overflowing", () => {
        assert.equal(zoneLevel(4000, 1), 5);  // 2x target
    });
});

describe("isCriticalZone", () => {
    test("flags a defender zone just under the absolute critical-repair floor", () => {
        assert.equal(isCriticalZone(CRITICAL_RAMPART_HITS - 1), true);
    });
    test("does not flag a defender zone at or above the floor", () => {
        assert.equal(isCriticalZone(CRITICAL_RAMPART_HITS), false);
    });
    test("does not flag an absent reading", () => {
        assert.equal(isCriticalZone(null), false);
    });
});

describe("roomPosture", () => {
    test("a missing thr is unknown, not clear", () => {
        assert.deepEqual(roomPosture(undefined), { level: "unknown", label: "unknown", reasons: [] });
    });
    test("no hostiles is clear", () => {
        assert.deepEqual(roomPosture({ h: 0 }), { level: "clear", label: "clear", reasons: [] });
    });
    test("an unarmed tower alone is exposed with exactly that reason", () => {
        const p = roomPosture({ h: 1, twrArmed: 0, twrTotal: 3, smAvail: 1, def: [] });
        assert.equal(p.level, "exposed");
        assert.deepEqual(p.reasons, ["no armed tower"]);
    });
    test("no towers built reads distinctly from an unarmed tower", () => {
        const p = roomPosture({ h: 1, twrArmed: 0, twrTotal: 0, smAvail: 1, def: [] });
        assert.deepEqual(p.reasons, ["no tower built"]);
    });
    test("no inactive safe-mode charge alone is exposed with exactly that reason", () => {
        const p = roomPosture({ h: 1, twrArmed: 1, twrTotal: 1, smAvail: 0, def: [] });
        assert.equal(p.level, "exposed");
        assert.deepEqual(p.reasons, ["no safe-mode charge"]);
    });
    test("a defender deficit alone is exposed with exactly that reason", () => {
        const p = roomPosture({ h: 1, twrArmed: 1, twrTotal: 1, smAvail: 1, def: [{ role: "home_defender", cur: 1, des: 2 }] });
        assert.equal(p.level, "exposed");
        assert.deepEqual(p.reasons, ["defender slots short"]);
    });
    test("all three red conditions at once report all three reasons", () => {
        const p = roomPosture({ h: 1, twrArmed: 0, twrTotal: 2, smAvail: 0, def: [{ role: "home_defender", cur: 1, des: 2 }] });
        assert.equal(p.level, "exposed");
        assert.equal(p.reasons.length, 3);
    });
    test("hostiles present but every defense layer holding is engaged, not exposed", () => {
        const p = roomPosture({ h: 2, twrArmed: 1, twrTotal: 1, smAvail: 1, def: [] });
        assert.deepEqual(p, { level: "engaged", label: "engaged", reasons: [] });
    });
    test("active safe mode with smAvail 0 is not a reason (the mode itself is the fallback)", () => {
        const p = roomPosture({ h: 1, twrArmed: 1, twrTotal: 1, sm: 100, smAvail: 0, def: [] });
        assert.deepEqual(p.reasons, []);
    });
    test("does not throw when def is absent from an otherwise-valid thr", () => {
        assert.doesNotThrow(() => roomPosture({ h: 1, twrArmed: 1, twrTotal: 1, smAvail: 1 }));
    });
});

describe("defenderSummary", () => {
    test("unknown when thr is absent, but guards are still read from roles", () => {
        const s = defenderSummary(undefined, [{ r: MANIFEST_GUARD_ROLE, c: 1, d: 1 }]);
        assert.equal(s.state, "unknown");
        assert.equal(s.cur, 0);
        assert.equal(s.des, 0);
        assert.equal(s.guards.length, 1);
        assert.equal(s.suppressed, false);
    });
    test("safe-mode: active safe mode explains an empty def[]", () => {
        assert.equal(defenderSummary({ h: 2, sm: 100, def: [] }, []).state, "safe-mode");
    });
    test("none-needed: no hostiles explains an empty def[]", () => {
        assert.equal(defenderSummary({ h: 0, def: [] }, []).state, "none-needed");
    });
    test("unarmed: hostiles with no attack parts explain an empty def[]", () => {
        assert.equal(defenderSummary({ h: 2, melee: 0, ranged: 0, def: [] }, []).state, "unarmed");
    });
    test("no-plan: armed hostiles and an empty def[] is the only bad empty state", () => {
        assert.equal(defenderSummary({ h: 2, melee: 100, ranged: 0, def: [] }, []).state, "no-plan");
    });
    test("staffed: def[] fully meets desired", () => {
        const thr = { h: 2, melee: 100, def: [{ role: "home_defender", cur: 2, des: 2 }] };
        const s = defenderSummary(thr, []);
        assert.equal(s.state, "staffed");
        assert.equal(s.cur, 2);
        assert.equal(s.des, 2);
    });
    test("short: def[] under desired", () => {
        const thr = { h: 2, melee: 100, def: [{ role: "home_defender", cur: 1, des: 2 }, { role: "home_melee_defender", cur: 0, des: 1 }] };
        const s = defenderSummary(thr, []);
        assert.equal(s.state, "short");
        assert.equal(s.cur, 1);
        assert.equal(s.des, 3);
    });
    test("suppressed is true when hostiles carry attack parts (remote slots vanish by design)", () => {
        const thr = { h: 2, melee: 50, ranged: 0, def: [{ role: "home_defender", cur: 1, des: 1 }] };
        assert.equal(defenderSummary(thr, []).suppressed, true);
    });
    test("suppressed is false for heal-only hostiles (not combat hostiles to the manifest gate)", () => {
        const thr = { h: 2, melee: 0, ranged: 0, heal: 50, def: [{ role: "home_defender", cur: 1, des: 1 }] };
        assert.equal(defenderSummary(thr, []).suppressed, false);
    });
    for (const { sm, suppressed } of [
        { sm: 5000, suppressed: false },
        { sm: 151, suppressed: false },
        { sm: 150, suppressed: true },
        { sm: undefined, suppressed: true },
    ]) {
        test(`armed hostiles with safe mode ticks ${sm} read suppressed=${suppressed}`, () => {
            const thr = { h: 2, melee: 50, sm, def: [] };
            assert.equal(defenderSummary(thr, []).suppressed, suppressed);
        });
    }
    test("guards default to empty when roles is undefined", () => {
        const thr = { h: 0, def: [] };
        assert.deepEqual(defenderSummary(thr, undefined).guards, []);
    });
});

describe("excludeRoutedGuards", () => {
    test("drops a guard whose target room is already covered by an ar route", () => {
        const guards = [{ r: MANIFEST_GUARD_ROLE, rm: "W2N1", c: 1, d: 1 }];
        const routes = [{ home: "W1N1", target: "W2N1" }];
        assert.deepEqual(excludeRoutedGuards(guards, routes), []);
    });
    test("keeps a guard whose room has no matching route", () => {
        const guards = [{ r: MANIFEST_GUARD_ROLE, rm: "W3N1", c: 1, d: 1 }];
        const routes = [{ home: "W1N1", target: "W2N1" }];
        assert.deepEqual(excludeRoutedGuards(guards, routes), guards);
    });
    test("passes everything through when there are no routes at all", () => {
        const guards = [{ r: MANIFEST_GUARD_ROLE, rm: "W3N1", c: 1, d: 1 }];
        assert.deepEqual(excludeRoutedGuards(guards, []), guards);
    });
});

describe("netTowerDps", () => {
    test("towers outpacing heal is positive", () => {
        assert.equal(netTowerDps({ dps: 450, heal: 200 }), 250);
    });
    test("heal outpacing towers is negative", () => {
        assert.equal(netTowerDps({ dps: 100, heal: 300 }), -200);
    });
    test("treats an absent heal as zero", () => {
        assert.equal(netTowerDps({ dps: 150 }), 150);
    });
});

describe("sortByPosture", () => {
    test("orders exposed, then engaged, then unknown, then clear", () => {
        const exposed = { thr: { h: 1, twrArmed: 0, twrTotal: 1, smAvail: 1, def: [] } };
        const engaged = { thr: { h: 1, twrArmed: 1, twrTotal: 1, smAvail: 1, def: [] } };
        const unknown = { thr: undefined };
        const clear = { thr: { h: 0 } };
        const sorted = sortByPosture([["D", clear], ["C", unknown], ["B", engaged], ["A", exposed]]);
        assert.deepEqual(sorted.map(([name]) => name), ["A", "B", "C", "D"]);
    });
    test("ties within a posture level break alphabetically by room name", () => {
        const exposed = { thr: { h: 1, twrArmed: 0, twrTotal: 1, smAvail: 1, def: [] } };
        const sorted = sortByPosture([["W2N2", exposed], ["W1N1", exposed]]);
        assert.deepEqual(sorted.map(([name]) => name), ["W1N1", "W2N2"]);
    });
});

describe("hostileEpisodes", () => {
    // rooms: { name: {h,melee,...} | null }; null means that room's thr was
    // dropped from this row entirely (degraded), not that it's quiet.
    function row(tick, ms, rooms) {
        const out = {};
        for (const [name, t] of Object.entries(rooms)) out[name] = t ? { thr: t } : {};
        return { tick, date: new Date(ms), rooms: out };
    }

    test("empty history yields no episodes and zero coverage", () => {
        assert.deepEqual(hostileEpisodes([]), { episodes: [], covered: 0, total: 0 });
    });
    test("merges consecutive hostile rows into one episode, tracking peaks", () => {
        const history = [
            row(0, 0, { W1: { h: 1, melee: 50, ranged: 0 } }),
            row(100, 1000, { W1: { h: 3, melee: 100, ranged: 20 } }),
            row(200, 2000, { W1: { h: 0 } }),
        ];
        const { episodes, covered, total } = hostileEpisodes(history);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].room, "W1");
        assert.equal(episodes[0].peakH, 3);
        assert.equal(episodes[0].peakMelee, 100);
        assert.equal(episodes[0].peakRanged, 20);
        assert.equal(episodes[0].fromTick, 0);
        assert.equal(episodes[0].toTick, 100);
        assert.equal(covered, 3);
        assert.equal(total, 3);
    });
    test("splits into separate episodes across a quiet gap", () => {
        const history = [
            row(0, 0, { W1: { h: 2, melee: 50, ranged: 0 } }),
            row(100, 1000, { W1: { h: 0 } }),
            row(200, 2000, { W1: { h: 1, melee: 30, ranged: 0 } }),
        ];
        const { episodes } = hostileEpisodes(history);
        assert.equal(episodes.length, 2);
        // newest first
        assert.equal(episodes[0].fromTick, 200);
        assert.equal(episodes[1].fromTick, 0);
    });
    test("a degraded row (thr absent) mid-fight does not split the episode or end it early", () => {
        const history = [
            row(0, 0, { W1: { h: 1, melee: 50, ranged: 0 } }),
            row(100, 1000, { W1: null }), // degraded — room present but no thr this tick
            row(200, 2000, { W1: { h: 2, melee: 80, ranged: 0 } }),
        ];
        const { episodes, covered, total } = hostileEpisodes(history);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].fromTick, 0);
        assert.equal(episodes[0].toTick, 200);
        assert.equal(episodes[0].peakH, 2);
        assert.equal(covered, 2);
        assert.equal(total, 3);
    });
    test("an episode still open at the end of history is still reported", () => {
        const history = [row(0, 0, { W1: { h: 1, melee: 10, ranged: 0 } })];
        const { episodes } = hostileEpisodes(history);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].toTick, 0);
    });
    test("aggregates owners and boosted-part sightings across an episode", () => {
        const history = [
            row(0, 0, { W1: { h: 1, melee: 50, ranged: 0, owners: ["Bob"], boosted: 0 } }),
            row(100, 1000, { W1: { h: 2, melee: 80, ranged: 0, owners: ["Bob", "Alice"], boosted: 5 } }),
        ];
        const { episodes } = hostileEpisodes(history);
        assert.deepEqual([...episodes[0].owners].sort(), ["Alice", "Bob"]);
        assert.equal(episodes[0].boosted, true);
    });
    test("tracks two rooms under attack in the same row as independent episodes", () => {
        const history = [
            row(0, 0, { W1: { h: 1, melee: 10, ranged: 0 }, W2: { h: 2, melee: 20, ranged: 0 } }),
        ];
        const { episodes } = hostileEpisodes(history);
        assert.equal(episodes.length, 2);
        assert.deepEqual(episodes.map(e => e.room).sort(), ["W1", "W2"]);
    });
});

describe("remoteThreatClass", () => {
    test("an armed core outranks everything", () => {
        assert.equal(remoteThreatClass({ room: "W1", h: 0, age: 1, core: 5e6, coreLvl: 3 }), "stronghold");
    });
    test("any non-Keeper owner is a real threat", () => {
        assert.equal(remoteThreatClass({ room: "W1", h: 2, age: 1, owners: ["Invader"] }), "hostiles");
        assert.equal(remoteThreatClass({ room: "W1", h: 4, age: 1, owners: ["Source Keeper", "Kasami"] }), "hostiles");
    });
    // The two traps the bot's own remoteThreatRank comment calls out.
    test("a level-0 reserving core does not outrank a room holding real hostiles", () => {
        const core0 = { room: "W1", h: 0, age: 1, core: 1e5, coreLvl: 0 };
        const raid = { room: "W2", h: 3, age: 1, owners: ["Kasami"] };
        assert.equal(remoteThreatClass(core0), "core");
        assert.deepEqual(sortRemoteThreats([core0, raid]).map(e => e.room), ["W2", "W1"]);
    });
    test("a Source Keeper-only room ranks last", () => {
        assert.equal(remoteThreatClass({ room: "W1", h: 3, age: 1, owners: ["Source Keeper"] }), "keepers");
    });
    test("no owners and no core at all is keepers, not hostiles", () => {
        assert.equal(remoteThreatClass({ room: "W1", h: 0, age: 1 }), "keepers");
    });
    // coreLvl is the load-bearing field, not core: a Memory-carried row has no
    // vision and so no hit count, and must still rank as an armed stronghold.
    test("a carried row with a level but no core hits is still a stronghold", () => {
        assert.equal(remoteThreatClass({ room: "W1", h: 0, age: 800, coreLvl: 5, mem: 1 }), "stronghold");
    });
});

describe("remoteDeployPhase", () => {
    test("undefined exp means no lifecycle timer is known", () => {
        assert.equal(remoteDeployPhase(undefined, 1000), null);
    });
    test("positive exp counts down to the core's own collapse", () => {
        assert.deepEqual(remoteDeployPhase(1500, 1000), { phase: "expires", ticks: 500 });
    });
    test("negative exp counts down to activation — the pre-deployment case", () => {
        assert.deepEqual(remoteDeployPhase(-1500, 1000), { phase: "deploys", ticks: 500 });
    });
});

describe("sortRemoteThreats", () => {
    test("orders by class, then hostile count, then freshness", () => {
        const entries = [
            { room: "W5", h: 3, age: 1, owners: ["Source Keeper"] },          // keepers
            { room: "W4", h: 1, age: 1, owners: ["Invader"] },                // hostiles, fewer
            { room: "W3", h: 5, age: 9, owners: ["Invader"] },                // hostiles, more
            { room: "W2", h: 0, age: 1, core: 1e5, coreLvl: 0 },              // core
            { room: "W1", h: 2, age: 1, core: 5e6, coreLvl: 2 },              // stronghold
        ];
        assert.deepEqual(sortRemoteThreats(entries).map(e => e.room), ["W1", "W3", "W4", "W2", "W5"]);
    });
    test("breaks a full tie on freshness, then room name, and does not mutate its input", () => {
        const entries = [
            { room: "W2", h: 2, age: 5, owners: ["Invader"] },
            { room: "W1", h: 2, age: 5, owners: ["Invader"] },
            { room: "W3", h: 2, age: 2, owners: ["Invader"] },
        ];
        const before = [...entries];
        assert.deepEqual(sortRemoteThreats(entries).map(e => e.room), ["W3", "W1", "W2"]);
        assert.deepEqual(entries, before);
    });
});

describe("hasThreatDetail", () => {
    test("true when any room still carries thr", () => {
        assert.equal(hasThreatDetail({ rooms: { W1: {}, W2: { thr: { h: 0 } } } }), true);
    });
    test("false for a fully degraded snapshot, an empty rooms map, and no rooms at all", () => {
        assert.equal(hasThreatDetail({ rooms: { W1: {}, W2: {} } }), false);
        assert.equal(hasThreatDetail({ rooms: {} }), false);
        assert.equal(hasThreatDetail({}), false);
    });
});

describe("remoteEpisodes", () => {
    // thr on a throwaway room is what marks a row as carrying first-step
    // detail (see hasThreatDetail) — `covered: false` degrades the whole row,
    // which is how DEGRADATION_STEPS[0] actually behaves.
    function row(tick, ms, rt, covered = true) {
        return {
            tick, date: new Date(ms),
            rooms: { W1N1: covered ? { thr: { h: 0 } } : {} },
            ...(rt ? { rt } : {}),
        };
    }
    const raid = (extra = {}) => ({ room: "W2N1", home: "W1N1", h: 2, age: 0, owners: ["Invader"], melee: 60, ranged: 30, heal: 10, ...extra });

    test("empty history yields no episodes and zero coverage", () => {
        assert.deepEqual(remoteEpisodes([]), { episodes: [], covered: 0, total: 0 });
    });

    test("merges consecutive appearances into one episode, tracking peaks and owners", () => {
        const history = [
            row(0, 0, [raid({ h: 2, melee: 60, ranged: 30, heal: 10 })]),
            row(100, 1000, [raid({ h: 5, melee: 120, ranged: 40, heal: 90, owners: ["Invader", "Kasami"] })]),
            row(200, 2000, null),
        ];
        const { episodes, covered, total } = remoteEpisodes(history);
        assert.equal(episodes.length, 1);
        const [ep] = episodes;
        assert.equal(ep.room, "W2N1");
        assert.equal(ep.home, "W1N1");
        assert.equal(ep.peakH, 5);
        assert.equal(ep.peakMelee, 120);
        assert.equal(ep.peakRanged, 40);
        assert.equal(ep.peakHeal, 90);
        assert.deepEqual(ep.owners.sort(), ["Invader", "Kasami"]);
        assert.equal(ep.toTick, 100);
        assert.equal(covered, 3);
        assert.equal(total, 3);
    });

    test("closes an episode on a covered row that no longer lists the room", () => {
        const history = [
            row(0, 0, [raid()]),
            row(100, 1000, null),
            row(200, 2000, [raid()]),
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes.length, 2);
        assert.equal(episodes[0].fromTick, 200); // newest first
        assert.equal(episodes[1].fromTick, 0);
    });

    // Standing stronghold defenders are a fixture the remote threats table already shows.
    const carriedCore = (age) => ({ room: "W3N1", home: "W1N1", h: 0, age, coreLvl: 5, mem: 1 });
    const strongholdRow = (owners) => ({ room: "W3N1", home: "W1N1", h: owners.length, age: 0, coreLvl: 4, owners });

    test("a stronghold carried across rows yields no episodes", () => {
        const history = [row(0, 0, [carriedCore(0)]), row(300, 1000, [carriedCore(300)]), row(600, 2000, [carriedCore(600)])];
        assert.deepEqual(remoteEpisodes(history).episodes, []);
    });

    test("a stronghold with Invader defenders yields no episodes", () => {
        const defenders = strongholdRow(Array(8).fill("Invader"));
        assert.deepEqual(remoteEpisodes([row(0, 0, [defenders]), row(100, 1000, [defenders])]).episodes, []);
    });

    test("a stronghold row listing a player owner still logs", () => {
        const { episodes } = remoteEpisodes([row(0, 0, [strongholdRow(["Invader", "Kasami"])])]);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].peakCoreLvl, 4);
    });

    test("a level-0 core still yields one episode", () => {
        const core0 = { room: "W3N1", home: "W1N1", h: 0, age: 0, core: 1e5, coreLvl: 0 };
        assert.equal(remoteEpisodes([row(0, 0, [core0]), row(100, 1000, [core0])]).episodes.length, 1);
    });

    test("an episode with no re-sighting freezes at the last pass and reads stale", () => {
        const history = [row(0, 0, [raid({ age: 0 })]), row(300, 1000, [raid({ age: 300 })]), row(900, 2000, [raid({ age: 900 })])];
        const [ep] = remoteEpisodes(history).episodes;
        assert.equal(ep.toTick, 0);
        assert.equal(ep.staleTicks, 900);
    });

    test("a degraded row mid-incursion neither splits the episode nor ends it early", () => {
        const history = [
            row(0, 0, [raid()]),
            row(100, 1000, null, false), // rt AND thr dropped together — no information
            row(200, 2000, [raid({ h: 4 })]),
        ];
        const { episodes, covered, total } = remoteEpisodes(history);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].toTick, 200);
        assert.equal(episodes[0].peakH, 4);
        assert.equal(covered, 2);
        assert.equal(total, 3);
    });

    test("reports zero coverage when nothing in range kept its first-step detail", () => {
        const { episodes, covered, total } = remoteEpisodes([row(0, 0, null, false), row(100, 1000, null, false)]);
        assert.deepEqual(episodes, []);
        assert.equal(covered, 0);
        assert.equal(total, 2);
    });

    // An SK remote permanently caches its three standing guards, so logging
    // them would give every SK room one endless episode in every range.
    test("excludes Source Keeper-only entries entirely", () => {
        const keepers = { room: "W9N9", home: "W1N1", h: 3, age: 1, owners: ["Source Keeper"], melee: 360 };
        const { episodes, covered } = remoteEpisodes([row(0, 0, [keepers]), row(100, 1000, [keepers])]);
        assert.deepEqual(episodes, []);
        assert.equal(covered, 2); // the rows still carried detail — they just held nothing worth logging
    });

    test("logs a level-0 core with its core level", () => {
        const history = [
            row(0, 0, [{ room: "W3N1", home: "W1N1", h: 0, age: 2, core: 1e5, coreLvl: 0 }]),
            row(100, 1000, [{ room: "W3N1", home: "W1N1", h: 0, age: 2, core: 1e5, coreLvl: 0 }]),
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].peakCoreLvl, 0);
        assert.deepEqual(episodes[0].owners, []);
    });

    test("peakCoreLvl stays undefined when no core was ever seen", () => {
        const { episodes } = remoteEpisodes([row(0, 0, [raid()])]);
        assert.equal(episodes[0].peakCoreLvl, undefined);
    });

    // `age` is the sighting's own lookback, so it recovers arrival ticks the
    // LOD sampling threw away — the replay link should land there, not on
    // whichever snapshot happened to be that bucket's leader.
    test("back-dates both ends by the sighting's age, keeping the extremes", () => {
        const history = [
            row(1000, 0, [raid({ age: 40 })]),
            row(1100, 1000, [raid({ age: 300 })]), // 800 — earlier than 960
            row(1200, 2000, [raid({ age: 5 })]),
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes[0].fromTick, 800);
        assert.equal(episodes[0].toTick, 1195); // last SEEN, not the 1200 snapshot that listed it
        assert.equal(episodes[0].staleTicks, 5);
    });

    // The bot's hostileCache holds an entry for REMOTE_STALE_AGE_TICKS after
    // the room goes dark, so every snapshot in that tail still lists the same
    // sighting at a growing `age`. Taking toTick from the snapshot would drag
    // the episode ~300 ticks past its actual end and let renderRemoteLog call
    // a finished raid "just now".
    test("a raid that ended does not keep extending through its cached tail", () => {
        const history = [
            row(1000, 0, [raid({ age: 0 })]),
            row(1100, 1000, [raid({ age: 100 })]), // same sighting, aging in cache
            row(1300, 2000, [raid({ age: 300 })]),
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes.length, 1);
        assert.equal(episodes[0].fromTick, 1000);
        assert.equal(episodes[0].toTick, 1000);   // never seen after tick 1000
        assert.equal(episodes[0].staleTicks, 300); // ...and the last snapshot was 300 ticks later
        assert.equal(episodes[0].toMs.getTime(), 2000); // toMs stays the observing row's clock
    });

    // Back-dating only fromTick used to let a re-sighting open an episode that
    // began before the previous one's (snapshot-derived) end.
    test("consecutive episodes in one room never overlap", () => {
        const history = [
            row(1000, 0, [raid({ age: 0 })]),
            row(1200, 1000, [raid({ age: 200 })]), // still the tick-1000 sighting
            row(1400, 2000, null),                 // cache expired — episode closes
            row(1600, 3000, [raid({ age: 100 })]), // genuinely new arrival at 1500
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes.length, 2);
        const [newer, older] = episodes; // newest first
        assert.deepEqual([older.fromTick, older.toTick], [1000, 1000]);
        assert.deepEqual([newer.fromTick, newer.toTick], [1500, 1500]);
        assert.ok(newer.fromTick > older.toTick);
    });

    // The log's When column shows the last SIGHTING, so the rows have to be
    // ordered by that too: ordering on toMs would rank a raid that ended hours
    // ago above a live one purely because a later snapshot still carried its
    // cached entry.
    test("orders episodes by when the hostiles were last seen, not last listed", () => {
        const history = [
            row(1000, 0, [raid({ room: "W7N7", age: 0 })]),
            // both still listed at the final row, but W7N7's sighting is long dead
            row(2000, 1000, [raid({ room: "W7N7", age: 1000 }), raid({ room: "W8N8", age: 5 })]),
        ];
        const { episodes } = remoteEpisodes(history);
        assert.deepEqual(episodes.map(e => e.room), ["W8N8", "W7N7"]);
        assert.deepEqual(episodes.map(e => e.toTick), [1995, 1000]);
    });

    test("keeps a corridor sighting's missing home, and adopts one if it appears later", () => {
        const history = [
            row(0, 0, [{ room: "W4N4", h: 1, age: 1, owners: ["Tigga"] }]),
            row(100, 1000, [{ room: "W4N4", home: "W1N1", h: 1, age: 1, owners: ["Tigga"] }]),
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes[0].home, "W1N1");
        const { episodes: corridorOnly } = remoteEpisodes([row(0, 0, [{ room: "W4N4", h: 1, age: 1, owners: ["Tigga"] }])]);
        assert.equal(corridorOnly[0].home, undefined);
    });

    test("tracks concurrent incursions in different rooms independently", () => {
        const history = [
            row(1000, 0, [raid(), { room: "W5N1", h: 1, age: 1, owners: ["Kasami"] }]),
            row(1100, 1000, [raid()]), // W5N1 gone — closes, W2N1 continues
        ];
        const { episodes } = remoteEpisodes(history);
        assert.equal(episodes.length, 2);
        assert.deepEqual(episodes.map(e => e.room).sort(), ["W2N1", "W5N1"]);
        assert.equal(episodes.find(e => e.room === "W5N1").toTick, 999); // age 1 at its only row
        assert.equal(episodes.find(e => e.room === "W2N1").toTick, 1100);
    });
});

describe("roomUrl / roomHistoryUrl", () => {
    for (const shard of SHARDS) {
        test(`roomUrl links to the room view on ${shard}`, () => {
            assert.equal(roomUrl(shard, "E23S45"), `https://screeps.com/a/#!/room/${shard}/E23S45`);
        });
        test(`roomHistoryUrl links to the history viewer on ${shard} at the given tick`, () => {
            assert.equal(roomHistoryUrl(shard, "E23S45", 76746600), `https://screeps.com/a/#!/history/${shard}/E23S45?t=76746600`);
        });
    }
    test("roomHistoryUrl floors a mid-block tick to its 100-tick file boundary", () => {
        assert.equal(roomHistoryUrl(DEFAULT_SHARD, "E23S45", 76746637), `https://screeps.com/a/#!/history/${DEFAULT_SHARD}/E23S45?t=76746600`);
    });
    test("roomHistoryUrl leaves a tick already on a boundary unchanged", () => {
        assert.equal(roomHistoryUrl(DEFAULT_SHARD, "E23S45", 76746700), `https://screeps.com/a/#!/history/${DEFAULT_SHARD}/E23S45?t=76746700`);
    });
});

describe("shardPaths", () => {
    for (const shard of SHARDS) {
        test(`${shard} nests snapshots, latest and problems under shards/${shard}`, () => {
            assert.deepEqual(shardPaths(shard), {
                snapshots: `shards/${shard}/snapshots`,
                latest: `shards/${shard}/meta/latest`,
                problems: `shards/${shard}/meta/problems`,
            });
        });
    }
    test("the default shard is the first listed shard", () => {
        assert.equal(DEFAULT_SHARD, SHARDS[0]);
    });
});


// ---------------------------------------------------------------------------

const thr = (over = {}) => ({ h: 0, twrArmed: 2, twrTotal: 2, dps: 300, smAvail: 1, def: [], ...over });
const room = (over = {}) => ({ rcl: { l: 6, p: 1, pt: 2 }, e: 0, ec: 0, se: 0, te: 0, q: 0, ...over });

// An "engaged" room by every posture measure the bot reports — towers armed,
// safe-mode charge in hand, defender slots staffed — that is nonetheless losing,
// because the hostiles heal back more than the towers can put out. This is the
// case the page exists to catch, and the one a posture ladder alone cannot see.
const outHealed = (over = {}) => thr({ h: 2, dps: 300, heal: 400, ...over });

describe("isOutgunned", () => {
    test("hostiles healing past the towers is outgunned", () => {
        assert.equal(isOutgunned(outHealed()), true);
    });

    test("posture is irrelevant — an otherwise nominal room still counts", () => {
        // Nothing here trips roomPosture, so the room reads "engaged".
        assert.equal(roomPosture(outHealed()).level, "engaged");
        assert.equal(isOutgunned(outHealed()), true);
    });

    test("a break-even room is not outgunned", () => {
        // Net 0 holds; only a negative net means the towers cannot finish.
        assert.equal(isOutgunned(thr({ h: 2, dps: 300, heal: 300 })), false);
    });

    test("no hostiles is never outgunned, however much heal is reported", () => {
        assert.equal(isOutgunned(thr({ h: 0, dps: 0, heal: 900 })), false);
    });

    test("an absent thr is not outgunned — that is unknown, not losing", () => {
        assert.equal(isOutgunned(undefined), false);
    });
});

describe("empireVerdict", () => {
    test("all rooms clear reads clear", () => {
        const v = empireVerdict({ rooms: { A: room({ thr: thr() }), B: room({ thr: thr() }) } });
        assert.equal(v.level, "clear");
        assert.equal(v.counts.clear, 2);
        assert.equal(v.degraded, false);
    });

    test("a degraded snapshot NEVER reads clear", () => {
        // thr/roles/rt ride the first degradation step, so the busiest
        // snapshots are the ones most likely to arrive stripped. A calm
        // verdict here would be actively dangerous.
        const v = empireVerdict({ rooms: { A: room(), B: room() } });
        assert.equal(v.degraded, true);
        assert.notEqual(v.level, "clear");
        assert.equal(v.level, "unknown");
        assert.equal(v.counts.unknown, 2);
    });

    test("one room without thr among rooms that have it is not 'degraded'", () => {
        // hasThreatDetail is about the payload, not the room: some detail
        // survived, so the snapshot is trustworthy about the rooms it covers.
        const v = empireVerdict({ rooms: { A: room({ thr: thr() }), B: room() } });
        assert.equal(v.degraded, false);
        assert.equal(v.counts.unknown, 1);
        assert.equal(v.level, "unknown", "an uncovered room still outranks clear");
    });

    test("worst posture wins, and unknown outranks clear", () => {
        const engaged = thr({ h: 3 });
        const exposed = thr({ h: 3, twrArmed: 0 });
        assert.equal(empireVerdict({ rooms: { A: room({ thr: engaged }) } }).level, "engaged");
        assert.equal(empireVerdict({ rooms: { A: room({ thr: exposed }), B: room({ thr: engaged }) } }).level, "exposed");
        assert.equal(empireVerdict({ rooms: { A: room({ thr: thr() }), B: room() } }).level, "unknown");
    });

    test("a deploying stronghold shows up when every owned room is quiet", () => {
        const v = empireVerdict({
            tick: 1000,
            rooms: { A: room({ thr: thr() }) },
            rt: [{ room: "E1S1", h: 2, coreLvl: 3, age: 4, exp: -1500 }],
        });
        assert.equal(v.strongholds, 1);
        assert.equal(v.deploying, 1);
        assert.equal(v.level, "stronghold");
    });

    // A deployed stronghold gets no card (the remote threats table has it), but
    // it must still keep the verdict off "all clear".
    for (const [why, exp] of [["deployed", 5000], ["past its deploy tick", -900], ["with no timer", undefined]]) {
        test(`a stronghold ${why} is counted but not as deploying`, () => {
            const v = empireVerdict({
                tick: 1000,
                rooms: { A: room({ thr: thr() }) },
                rt: [{ room: "E1S1", h: 2, coreLvl: 3, age: 4, exp }],
            });
            assert.equal(v.strongholds, 1);
            assert.equal(v.deploying, 0);
            assert.equal(v.level, "stronghold");
        });
    }

    test("a level-0 core is not a stronghold", () => {
        const v = empireVerdict({ rooms: { A: room({ thr: thr() }) }, rt: [{ room: "E1S1", h: 0, coreLvl: 0, age: 1 }] });
        assert.equal(v.strongholds, 0);
        assert.equal(v.level, "clear");
    });

    test("an empty snapshot is not reported as degraded", () => {
        assert.equal(empireVerdict({ rooms: {} }).degraded, false);
        assert.equal(empireVerdict({}).level, "clear");
    });

    test("an out-healed room outranks every posture", () => {
        // It reads "engaged" to roomPosture, so a posture-only ladder would
        // headline the exposed room instead and bury the room that is losing.
        const v = empireVerdict({
            rooms: { Losing: room({ thr: outHealed() }), Exposed: room({ thr: thr({ h: 3, twrArmed: 0 }) }) },
        });
        assert.equal(v.level, "outgunned");
    });

    test("each room is counted exactly once", () => {
        // `outgunned` replaces the posture in `counts` rather than sitting
        // beside it, or the subtitle would report one room as two.
        const v = empireVerdict({ rooms: { Losing: room({ thr: outHealed() }), Ok: room({ thr: thr() }) } });
        assert.equal(v.counts.outgunned, 1);
        assert.equal(v.counts.engaged, 0);
        assert.equal(v.counts.exposed, 0);
        assert.equal(v.counts.clear, 1);
        const total = Object.values(v.counts).reduce((a, n) => a + n, 0);
        assert.equal(total, v.rooms, "every room lands in exactly one bucket");
    });

    test("a degraded snapshot still never reads outgunned", () => {
        const v = empireVerdict({ rooms: { A: room(), B: room() } });
        assert.equal(v.counts.outgunned, 0);
        assert.equal(v.level, "unknown");
    });

    test("a spawnless room outranks an outgunned one", () => {
        const v = empireVerdict({
            rooms: { NoSpawn: room({ sp: 0, thr: thr() }), Losing: room({ thr: outHealed() }) },
        });
        assert.equal(v.counts.spawnless, 1);
        assert.equal(v.counts.outgunned, 1);
        assert.equal(v.level, "spawnless");
    });

    test("a spawnless room counts even with no thr at all", () => {
        // Structural, not combat — an aftermath room with no cached threat
        // reading must still be flagged, not folded into 'unknown'.
        const v = empireVerdict({ rooms: { NoSpawn: room({ sp: 0 }) } });
        assert.equal(v.counts.spawnless, 1);
        assert.equal(v.counts.unknown, 0);
        assert.equal(v.level, "spawnless");
    });

    test("a nuked room outranks a spawnless one", () => {
        const v = empireVerdict({
            rooms: { Nuked: room({ nukes: [[500, "W1N1", 1, 1]], thr: thr() }), NoSpawn: room({ sp: 0 }) },
        });
        assert.equal(v.counts.nuked, 1);
        assert.equal(v.counts.spawnless, 1);
        assert.equal(v.level, "nuked");
    });

    test("a nuked room counts even with no thr at all", () => {
        const v = empireVerdict({ rooms: { Nuked: room({ nukes: [[500, "W1N1", 1, 1]] }) } });
        assert.equal(v.counts.nuked, 1);
        assert.equal(v.counts.unknown, 0);
        assert.equal(v.level, "nuked");
    });
});

describe("incomingNukes / hasIncomingNuke", () => {
    test("no nukes field reads as none", () => {
        assert.deepEqual(incomingNukes(room()), []);
        assert.equal(hasIncomingNuke(room()), false);
    });

    test("re-sorts soonest-first even if the source wasn't", () => {
        const r = room({ nukes: [[5000, "W2N2", 2, 2], [500, "W1N1", 1, 1]] });
        assert.deepEqual(incomingNukes(r), [[500, "W1N1", 1, 1], [5000, "W2N2", 2, 2]]);
        assert.equal(hasIncomingNuke(r), true);
    });
});

describe("threatItems", () => {
    test("clear rooms are dropped, unknown ones are kept", () => {
        const items = threatItems({ rooms: { A: room({ thr: thr() }), B: room() } });
        assert.deepEqual(items.map(i => i.room), ["B"]);
        assert.equal(items[0].kind, "unknown");
    });

    test("outgunned leads, then exposed, engaged, stronghold, unknown", () => {
        const items = threatItems({
            rooms: {
                Unknown: room(),
                Engaged: room({ thr: thr({ h: 2 }) }),
                // exposed (no armed tower) and heal beats dps -> outgunned
                Outgunned: room({ thr: thr({ h: 2, twrArmed: 0, dps: 0, heal: 400 }) }),
                Exposed: room({ thr: thr({ h: 2, twrArmed: 0 }) }),
            },
            tick: 1000,
            rt: [{ room: "Hold", h: 1, coreLvl: 4, age: 2, exp: -2000 }],
        });
        assert.deepEqual(items.map(i => i.room), ["Outgunned", "Exposed", "Engaged", "Hold", "Unknown"]);
        assert.deepEqual(items.map(i => i.kind), ["outgunned", "exposed", "engaged", "stronghold", "unknown"]);
    });

    test("an engaged room that is out-healed still leads the list", () => {
        // The bug this pins: gating "outgunned" on posture === "exposed" left
        // the room whose towers cannot break the heal ranked below a room whose
        // only complaint is a missing safe-mode charge.
        const items = threatItems({
            rooms: {
                Losing: room({ thr: outHealed() }),
                Exposed: room({ thr: thr({ h: 9, smAvail: 0 }) }),
            },
        });
        assert.deepEqual(items.map(i => i.room), ["Losing", "Exposed"]);
        assert.deepEqual(items.map(i => i.kind), ["outgunned", "exposed"]);
        assert.equal(items[0].net, -100, "the card prints the net the ranking used");
    });

    test("an armed stronghold sorts below an engaged owned room", () => {
        // A remote has nothing to lose; an owned room has everything.
        const items = threatItems({
            tick: 1000,
            rooms: { Owned: room({ thr: thr({ h: 1 }) }) },
            rt: [{ room: "Hold", h: 9, coreLvl: 5, age: 1, exp: -2000 }],
        });
        assert.deepEqual(items.map(i => i.room), ["Owned", "Hold"]);
    });

    test("only deploying strongholds come from rt", () => {
        const items = threatItems({
            tick: 1000,
            rooms: {},
            rt: [
                { room: "Keep", h: 2, owners: ["Source Keeper"], age: 1 },
                { room: "Core", h: 0, coreLvl: 0, age: 1, exp: -2000 },
                { room: "Hold", h: 1, coreLvl: 2, age: 1, exp: -2000 },
                { room: "Armed", h: 3, coreLvl: 3, age: 1, exp: 9000 },
                { room: "Late", h: 0, coreLvl: 3, age: 1, exp: -1000 },
                { room: "NoTimer", h: 1, coreLvl: 2, age: 1 },
            ],
        });
        assert.deepEqual(items.map(i => i.room), ["Hold"]);
    });

    test("within a kind, the hardest hit first, then by name", () => {
        const items = threatItems({
            rooms: {
                Bb: room({ thr: thr({ h: 5 }) }),
                Aa: room({ thr: thr({ h: 5 }) }),
                Cc: room({ thr: thr({ h: 9 }) }),
            },
        });
        assert.deepEqual(items.map(i => i.room), ["Cc", "Aa", "Bb"]);
    });

    test("the ordering is stable across repeated calls", () => {
        const snap = { rooms: { A: room({ thr: thr({ h: 2 }) }), B: room({ thr: thr({ h: 2 }) }) } };
        assert.deepEqual(threatItems(snap).map(i => i.room), threatItems(snap).map(i => i.room));
    });

    test("an empty or missing snapshot yields nothing rather than throwing", () => {
        assert.deepEqual(threatItems({}), []);
        assert.deepEqual(threatItems(undefined), []);
    });

    test("a spawnless room surfaces even with a clear posture, and leads outgunned", () => {
        const items = threatItems({
            rooms: {
                NoSpawn: room({ sp: 0, thr: thr() }), // thr() is a clear reading
                Outgunned: room({ thr: outHealed() }),
            },
        });
        assert.deepEqual(items.map(i => i.room), ["NoSpawn", "Outgunned"]);
        assert.deepEqual(items.map(i => i.kind), ["spawnless", "outgunned"]);
    });

    test("a nuked room surfaces even with a clear posture, and leads a spawnless one", () => {
        const items = threatItems({
            rooms: {
                Nuked: room({ nukes: [[500, "W1N1", 1, 1]], thr: thr() }), // thr() is a clear reading
                NoSpawn: room({ sp: 0, thr: thr() }),
            },
        });
        assert.deepEqual(items.map(i => i.room), ["Nuked", "NoSpawn"]);
        assert.deepEqual(items.map(i => i.kind), ["nuked", "spawnless"]);
        assert.deepEqual(items[0].nukes, [[500, "W1N1", 1, 1]], "the card gets every inbound nuke, not just the soonest");
    });
});

describe("clearRooms", () => {
    test("names the clear rooms, sorted", () => {
        const snap = { rooms: { Zz: room({ thr: thr() }), Aa: room({ thr: thr() }), Hot: room({ thr: thr({ h: 1 }) }), Dark: room() } };
        assert.deepEqual(clearRooms(snap), ["Aa", "Zz"]);
    });
    test("clearRooms and threatItems together account for every room", () => {
        const snap = { rooms: { A: room({ thr: thr() }), B: room({ thr: thr({ h: 1 }) }), C: room() } };
        const named = new Set([...clearRooms(snap), ...threatItems(snap).filter(i => i.scope === "room").map(i => i.room)]);
        assert.deepEqual([...named].sort(), ["A", "B", "C"]);
    });
    test("a spawnless room is never counted as clear, even with a calm thr reading", () => {
        // Otherwise it renders as a critical card on the threat board AND gets
        // named in the "clear" summary line right below it.
        const snap = { rooms: { NoSpawn: room({ sp: 0, thr: thr() }) } };
        assert.deepEqual(clearRooms(snap), []);
    });

    test("a nuked room is never counted as clear, even with a calm thr reading", () => {
        const snap = { rooms: { Nuked: room({ nukes: [[500, "W1N1", 1, 1]], thr: thr() }) } };
        assert.deepEqual(clearRooms(snap), []);
    });
});

describe("watchItems", () => {
    const rcl8 = (over = {}) => room({ rcl: { l: 8 }, ...over });

    test("names clear RCL8 rooms under the critical zone cliff, weakest first", () => {
        const snap = { rooms: {
            Thin: rcl8({ thr: thr({ defRmp: 3000 }) }),
            Thinner: rcl8({ thr: thr({ defRmp: 1200 }) }),
            Walled: rcl8({ thr: thr({ defRmp: 50_000_000 }) }),
        } };
        assert.deepEqual(watchItems(snap).map(i => i.room), ["Thinner", "Thin"]);
        assert.equal(watchItems(snap)[0].hits, 1200);
    });

    test("a room already on the threat board is not repeated as a watch item", () => {
        const snap = { rooms: { Hot: rcl8({ thr: thr({ h: 3, defRmp: 100 }) }) } };
        assert.deepEqual(watchItems(snap), []);
    });

    test("below RCL8 a small zone is just a young room", () => {
        const snap = { rooms: { Young: room({ thr: thr({ defRmp: 100 }) }) } };
        assert.deepEqual(watchItems(snap), []);
    });

    test("no zone at all and no thr at all are not watch items", () => {
        // "no zone" is its own page-wide state, and a missing thr is the
        // threat board's "unknown" — neither is a measured thin wall.
        const snap = { rooms: { NoZone: rcl8({ thr: thr() }), Dark: rcl8() } };
        assert.deepEqual(watchItems(snap), []);
    });

    test("never changes the verdict", () => {
        const snap = { rooms: { Thin: rcl8({ thr: thr({ defRmp: 10 }) }) } };
        assert.equal(empireVerdict(snap).level, "clear");
    });
});

describe("quietRooms", () => {
    const rcl8 = (over = {}) => room({ rcl: { l: 8 }, ...over });
    const snap = { rooms: {
        Calm: rcl8({ thr: thr({ defRmp: 50_000_000 }) }),
        Thin: rcl8({ thr: thr({ defRmp: 1000 }) }),
        Young: room({ thr: thr() }),
        Hot: rcl8({ thr: thr({ h: 2 }) }),
        NoSpawn: rcl8({ sp: 0, thr: thr({ defRmp: 50_000_000 }) }),
        Nuked: rcl8({ nukes: [[500, "W1N1", 1, 1]], thr: thr({ defRmp: 50_000_000 }) }),
    } };

    test("never shares a room with watchItems", () => {
        const watched = new Set(watchItems(snap).map(w => w.room));
        assert.ok(quietRooms(snap).every(name => !watched.has(name)));
    });

    test("together with watchItems it is exactly clearRooms", () => {
        const both = [...quietRooms(snap), ...watchItems(snap).map(w => w.room)].sort();
        assert.deepEqual(both, clearRooms(snap));
    });

    test("spawnless, nuked and hostile rooms are in neither", () => {
        assert.deepEqual(quietRooms(snap), ["Calm", "Young"]);
        assert.deepEqual(watchItems(snap).map(w => w.room), ["Thin"]);
    });
});

const indexHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

describe("header shard toggle vs SHARDS", () => {
    // index.html carries static buttons as the no-JS fallback; nav.js only
    // flips aria-pressed on them, so the list must match SHARDS mechanically.
    test("the #shard-group buttons are exactly SHARDS, in order", () => {
        const group = indexHtml.match(/id="shard-group"[^>]*>([\s\S]*?)<\/div>/);
        assert.ok(group, "#shard-group not found in index.html");
        const buttons = [...group[1].matchAll(/<button[^>]*data-shard="([^"]+)"[^>]*>([^<]*)</g)];
        assert.deepEqual(buttons.map(m => m[1]), SHARDS);
        assert.deepEqual(buttons.map(m => m[2]), SHARDS);
    });
});

// The dashboard is split across public/**/*.js (app.js is only the entry point),
// so greps over "the page's source" have to cover every module — vendor/ is
// third-party. Asserting more than one file keeps a grep from going vacuous if
// the module tree is ever flattened or moved.
const dashboardSource = dashboardFiles.map(readDashboardFile).join("\n");

describe("no information is hover-only", () => {
    // A tooltip is fine as a second channel and useless as the only one: touch
    // has no hover at all. These two greps are what stops the page drifting
    // back — column definitions belong in the renderTable column spec (which
    // renders them as visible text), and a cell whose only content is an em
    // dash is an absence with its meaning hidden in a title.
    test("no <th> in index.html carries a title", () => {
        const offenders = [...indexHtml.matchAll(/<th[^>]*\stitle=/g)].map(m => m[0]);
        assert.deepEqual(offenders, [], "move the definition to the column spec's `hint`");
    });

    test("no cell renders a bare em dash as its whole content", () => {
        // naCell(word, why) exists for this; see its comment in ui/table.js.
        assert.ok(dashboardFiles.length > 10, "expected the split dashboard modules under public/");
        const offenders = [...dashboardSource.matchAll(/textContent = "\u2014"/g)].map(m => m[0]);
        assert.deepEqual(offenders, [], "use naCell(word, why) instead of a bare em dash");
    });
});

describe("time-range buttons vs retention", () => {
    // The range buttons, the LOD_BY_RANGE map and the collector's prune window
    // live in three different files; a range outside retention fails silently
    // (the query just returns the shorter window under the longer label). Keep
    // them mechanically in sync, like the composite-index check in
    // collect.test.js. RANGES is the single source the buttons are built from
    // (controller.js renderRangeButtons), so this checks the constant rather than the
    // markup it produces.
    const ranges = RANGES;

    test("RANGES is non-empty and sorted ascending", () => {
        assert.ok(ranges.length > 0);
        assert.deepEqual([...ranges].sort((a, b) => a - b), ranges);
    });
    test("DEFAULT_RANGE is one of the buttons", () => {
        assert.ok(ranges.includes(DEFAULT_RANGE));
    });
    test("no button offers a window longer than retention", () => {
        for (const hours of ranges) {
            assert.ok(hours <= RETENTION_DAYS * 24, `${hours}h button exceeds ${RETENTION_DAYS}d retention`);
        }
    });
    test("the longest button spans exactly the retention window", () => {
        assert.equal(Math.max(...ranges), RETENTION_DAYS * 24);
    });
    test("every LOD_BY_RANGE key has a matching button, and every flag a bucket width", () => {
        for (const [hours, flag] of Object.entries(LOD_BY_RANGE)) {
            assert.ok(ranges.includes(Number(hours)), `LOD_BY_RANGE has ${hours}h but RANGES has no such window`);
            assert.ok(flag in LOD_BUCKET_MS, `LOD_BY_RANGE flag ${flag} missing from LOD_BUCKET_MS`);
        }
    });
});

// ---------------------------------------------------------------------------
// Army routes (ar)

const sq = (over = {}) => ({ id: 1, st: "engaged", n: [0, 0, 2, 0], at: [0, 2, 0], ...over });

describe("squadSummary", () => {
    test("unpacks the status and location tuples and derives total", () => {
        const s = squadSummary(sq({ n: [1, 1, 2, 3], at: [1, 1, 0], b: 1, hold: 1 }));
        assert.deepEqual(s, {
            id: 1, status: "engaged",
            queued: 1, spawning: 1, alive: 2, dead: 3, total: 7,
            atHome: 1, atTarget: 1, inTransit: 0,
            boosted: true, held: true,
            wave: null,
        });
    });
    test("power-bank tags: `pw` is the harvest wave, absent for any other squad", () => {
        assert.deepEqual([squadSummary(sq({ pw: 2 })), squadSummary(sq({}))].map(s => s.wave), [2, null]);
    });
    test("boosted/held default to false when the flags are absent", () => {
        const s = squadSummary(sq());
        assert.equal(s.boosted, false);
        assert.equal(s.held, false);
    });
});

describe("routeSummary / routePhase", () => {
    test("sums across squads, counts forming/engaged, defaults kind to defense", () => {
        const r = routeSummary({ home: "W1N1", target: "W2N1", sq: [
            sq({ id: 1, n: [0, 0, 2, 1], at: [0, 1, 1] }),
            sq({ id: 2, st: "forming", n: [1, 1, 1, 0], at: [1, 0, 0] }),
        ] });
        assert.equal(r.kind, "defense");
        assert.equal(r.forming, 1);
        assert.equal(r.engaged, 1);
        assert.equal(r.alive, 3);
        assert.equal(r.dead, 1);
        assert.equal(r.queued, 1);
        assert.equal(r.atHome, 1);
        assert.equal(r.atTarget, 1);
        assert.equal(r.inTransit, 1);
        assert.equal(r.phase, "deployed");
    });
    test("passes kind through when the bot sent one", () => {
        assert.equal(routeSummary({ home: "a", target: "b", kind: "manual", sq: [sq()] }).kind, "manual");
    });
    test("forming: no squad has engaged yet", () => {
        assert.equal(routePhase(routeSummary({ home: "a", target: "b", sq: [sq({ st: "forming", n: [2, 0, 1, 0], at: [1, 0, 0] })] })), "forming");
    });
    test("staging: engaged but every live member is still at home", () => {
        assert.equal(routePhase(routeSummary({ home: "a", target: "b", sq: [sq({ at: [2, 0, 0] })] })), "staging");
    });
    test("in transit: engaged, nobody at the target, someone between rooms", () => {
        assert.equal(routePhase(routeSummary({ home: "a", target: "b", sq: [sq({ at: [1, 0, 1] })] })), "in transit");
    });
    test("deployed outranks in-transit stragglers", () => {
        assert.equal(routePhase(routeSummary({ home: "a", target: "b", sq: [sq({ n: [0, 0, 3, 0], at: [0, 1, 2] })] })), "deployed");
    });
    test("wiped: nothing alive, spawning or queued — dead members only", () => {
        // An engaged squad never respawns, so this is a loss, not a pending roster.
        assert.equal(routePhase(routeSummary({ home: "a", target: "b", sq: [sq({ n: [0, 0, 0, 3], at: [0, 0, 0] })] })), "wiped");
    });
    test("a forming squad with only queued slots is forming, not wiped", () => {
        assert.equal(routePhase(routeSummary({ home: "a", target: "b", sq: [sq({ st: "forming", n: [3, 0, 0, 0], at: [0, 0, 0] })] })), "forming");
    });
});

describe("routeStatusText", () => {
    const text = over => routeStatusText(routeSummary({ home: "a", target: "b", ...over }));
    test("forming counts spawned against the live roster, not tombstones", () => {
        assert.equal(text({ sq: [sq({ st: "forming", n: [1, 1, 1, 1], at: [1, 0, 0] })] }), "forming · 2 of 3 spawned · 1 lost");
    });
    test("deployed names members in the room and any still en route", () => {
        assert.equal(text({ sq: [sq({ n: [0, 0, 3, 0], at: [0, 2, 1] })] }), "deployed · 2 in room, 1 en route");
    });
    test("losses are reported as lost, never as a shortfall", () => {
        const t = text({ sq: [sq({ n: [0, 0, 2, 1], at: [0, 2, 0] })] });
        assert.equal(t, "deployed · 2 in room · 1 lost");
        assert.doesNotMatch(t, /of 3/);
    });
    test("a second forming squad behind a deployed one is appended", () => {
        assert.equal(text({ sq: [sq({ at: [0, 2, 0] }), sq({ id: 2, st: "forming", n: [2, 0, 0, 0], at: [0, 0, 0] })] }),
            "deployed · 2 in room · +1 forming");
    });
    test("staging says so when the squad is held at home", () => {
        assert.equal(text({ sq: [sq({ at: [2, 0, 0], hold: 1 })] }), "staging · 2 at home (held)");
    });
    test("boosted squads are flagged", () => {
        assert.equal(text({ sq: [sq({ at: [0, 0, 2], b: 1 })] }), "in transit · 2 en route · boosted");
    });
    test("wiped leads with the loss", () => {
        assert.equal(text({ sq: [sq({ n: [0, 0, 0, 2], at: [0, 0, 0] })] }), "wiped · 2 lost");
    });
});

describe("armyRoutes / armyRouteFor / armyRoutesForHome", () => {
    const latest = { rooms: { W1N1: { thr: thr() } }, ar: [
        { home: "W1N1", target: "W2N1", sq: [sq()] },
        { home: "W1N1", target: "W0N1", sq: [sq({ st: "forming", n: [1, 0, 0, 0], at: [0, 0, 0] })] },
        { home: "W5N5", target: "W6N5", sq: [sq()] },
    ] };
    test("armyRoutes is empty when ar is absent — the caller reads that through hasThreatDetail", () => {
        assert.deepEqual(armyRoutes({ rooms: {} }), []);
        assert.deepEqual(armyRoutes(null), []);
    });
    test("armyRouteFor joins an rt entry to its route by (home, room)", () => {
        assert.equal(armyRouteFor(latest, "W1N1", "W2N1").phase, "deployed");
        assert.equal(armyRouteFor(latest, "W1N1", "W9N9"), null);
        assert.equal(armyRouteFor(latest, undefined, "W2N1"), null); // a corridor sighting has no home
    });
    test("armyRoutesForHome lists a home's routes sorted by target", () => {
        assert.deepEqual(armyRoutesForHome(latest, "W1N1").map(r => r.target), ["W0N1", "W2N1"]);
        assert.deepEqual(armyRoutesForHome(latest, "W7N7"), []);
    });
    test("a route with no squads is excluded, not read as wiped", () => {
        const noSquads = { rooms: {}, ar: [
            { home: "W1N1", target: "W2N1", sq: [] },
            { home: "W1N1", target: "W3N1" }, // sq omitted entirely
        ] };
        assert.deepEqual(armyRoutes(noSquads), []);
        assert.deepEqual(armyRoutesForHome(noSquads, "W1N1"), []);
        assert.equal(armyRouteFor(noSquads, "W1N1", "W2N1"), null);
        assert.equal(armyRouteFor(noSquads, "W1N1", "W3N1"), null);
    });
    test("armyRouteFor picks the most urgent phase when two routes share (home, target)", () => {
        const dup = { rooms: {}, ar: [
            { home: "W1N1", target: "W2N1", sq: [sq({ n: [0, 0, 0, 2], at: [0, 0, 0] })] }, // wiped
            { home: "W1N1", target: "W2N1", kind: "manual", sq: [sq({ n: [0, 0, 3, 0], at: [0, 3, 0] })] }, // deployed
        ] };
        assert.equal(armyRouteFor(dup, "W1N1", "W2N1").phase, "wiped");
    });
    test("armyRouteFor returns the single match unchanged when there's no duplicate", () => {
        const single = { rooms: {}, ar: [{ home: "W1N1", target: "W2N1", sq: [sq({ n: [0, 0, 3, 0], at: [0, 3, 0] })] }] };
        assert.equal(armyRouteFor(single, "W1N1", "W2N1").phase, "deployed");
    });
    test("two different snapshots in immediate succession don't share a stale cached result", () => {
        const a = { rooms: {}, ar: [{ home: "W1N1", target: "W2N1", sq: [sq()] }] };
        const b = { rooms: {}, ar: [{ home: "W1N1", target: "W3N1", sq: [sq()] }] };
        assert.deepEqual(armyRoutes(a).map(r => r.target), ["W2N1"]);
        assert.deepEqual(armyRoutes(b).map(r => r.target), ["W3N1"]);
        assert.deepEqual(armyRoutes(a).map(r => r.target), ["W2N1"]);
    });
});

describe("defenseSkipInfo", () => {
    for (const [nd, expected] of [["stronghold", DEFENSE_SKIP.stronghold], ["non-combat", DEFENSE_SKIP["non-combat"]], [undefined, null]]) {
        test(`rt row nd=${nd} maps to its DEFENSE_SKIP entry`, () => {
            assert.equal(defenseSkipInfo({ room: "W2N1", h: 2, age: 1, ...(nd ? { nd } : {}) }), expected);
        });
    }
    test("an unknown nd code falls back to verdictInfo's unrecognized entry", () => {
        assert.equal(defenseSkipInfo({ nd: "brand-new" }).tone, "na");
    });
});

describe("remoteResponse", () => {
    const entry = (over = {}) => ({ room: "W2N1", home: "W1N1", h: 1, age: 0, ...over });
    const deployed = [{ home: "W1N1", target: "W2N1", sq: [sq({ n: [0, 0, 1, 0], at: [0, 1, 0], b: 1 })] }];
    const detail = { rooms: { W1N1: { thr: thr() } } };
    const cases = [
        ["undefendable over a leftover deployed squad leads with the verdict",
            { ...detail, ar: deployed, dv: [{ rm: "W2N1", v: "undefendable", in: 63, uh: ["W1N1"] }] }, entry(),
            { text: "undefendable · retry in 63 · 1 left from earlier (deployed, boosted) · gave up: W1N1", tone: "critical" }],
        ["undefendable with no route", { ...detail, dv: [{ rm: "W2N1", v: "undefendable", in: 10 }] }, entry(),
            { text: "undefendable · retry in 10", tone: "critical" }],
        ["not_worth shows the economy", { ...detail, dv: [{ rm: "W2N1", v: "not_worth", ec: [12300, 30100] }] }, entry(),
            { text: "waited out · wait 12.3k vs respond 30.1k", tone: "short" }],
        ["holding prefixes the route", { ...detail, ar: deployed, dv: [{ rm: "W2N1", v: "holding" }] }, entry(),
            { text: "holding · deployed · 1 in room · boosted", tone: "short" }],
        ["covered keeps the plain route", { ...detail, ar: deployed, dv: [{ rm: "W2N1", v: "covered" }] }, entry(),
            { text: "deployed · 1 in room · boosted", tone: undefined }],
        ["no verdict falls back to the skip reason", detail, entry({ nd: "non-combat" }),
            { text: DEFENSE_SKIP["non-combat"].word, tone: "na" }],
        ["a verdict for another room is ignored", { ...detail, ar: deployed, dv: [{ rm: "W9N9", v: "undefendable" }] }, entry(),
            { text: "deployed · 1 in room · boosted", tone: undefined }],
    ];
    for (const [name, latest, e, expected] of cases) {
        test(name, () => {
            const r = remoteResponse(latest, e);
            assert.deepEqual({ text: r.text, tone: r.tone }, expected);
        });
    }
    test("absence states: none with detail, unknown without, corridor with no home", () => {
        assert.equal(remoteResponse(detail, entry()).absent, "none");
        assert.equal(remoteResponse({ rooms: {} }, entry()).absent, "unknown");
        assert.equal(remoteResponse(detail, entry({ home: undefined })).absent, "corridor");
    });
    describe("a record shared with denial squads", () => {
        const record = squads => [{ home: "W1N1", target: "W2N1", kind: "offense", sq: squads }];
        const denial = sq({ id: 1, k: "denial", n: [0, 0, 2, 0], at: [0, 2, 0] });
        const defense = sq({ id: 2, k: "defense", n: [0, 0, 1, 0], at: [0, 1, 0] });
        test("a losing verdict counts only the defense squad as left from earlier", () => {
            const l = { ...detail, ar: record([denial, defense]), dv: [{ rm: "W2N1", v: "undefendable", in: 63 }] };
            const r = remoteResponse(l, entry());
            assert.equal(r.text, "undefendable · retry in 63 · 1 left from earlier (deployed)");
            assert.deepEqual(r.route.squads.map(q => q.id), [2]);
        });
        test("with no verdict the route status counts only the defense squad", () => {
            const r = remoteResponse({ ...detail, ar: record([denial, defense]) }, entry());
            assert.equal(r.text, "deployed · 1 in room");
            assert.deepEqual(r.route.squads.map(q => q.id), [2]);
        });
        test("a denial-only record is no response", () => {
            assert.equal(remoteResponse({ ...detail, ar: record([denial]) }, entry()).absent, "none");
        });
        test("a siege squad stays the response", () => {
            const r = remoteResponse({ ...detail, ar: record([denial, sq({ id: 3, k: "siege", n: [0, 0, 1, 0], at: [0, 1, 0] })]) }, entry());
            assert.deepEqual(r.route.squads.map(q => q.id), [3]);
        });
        test("a squad without k on an offense record stays the response", () => {
            const r = remoteResponse({ ...detail, ar: record([sq({ id: 4, n: [0, 0, 1, 0], at: [0, 1, 0] })]) }, entry());
            assert.deepEqual(r.route.squads.map(q => q.id), [4]);
        });
    });
    test("defenseVerdictFor finds the row by room", () => {
        assert.equal(defenseVerdictFor({ dv: [{ rm: "W2N1", v: "covered" }] }, "W2N1").v, "covered");
        assert.equal(defenseVerdictFor({}, "W2N1"), null);
    });
});

describe("routeOrAbsence", () => {
    const withRoutes = { rooms: { W1N1: { thr: thr() } }, ar: [{ home: "W1N1", target: "W2N1", sq: [sq()] }] };
    const noArButThr = { rooms: { W1N1: { thr: thr() } } };
    const degraded = { rooms: { W1N1: {} } };
    test("routeOrAbsence returns the route when one exists", () => {
        assert.equal(routeOrAbsence(withRoutes, "W1N1", "W2N1").route.phase, "deployed");
    });
    test("routeOrAbsence reads 'none' vs 'unknown' through hasThreatDetail", () => {
        assert.deepEqual(routeOrAbsence(noArButThr, "W1N1", "W2N1"), { absent: "none" });
        assert.deepEqual(routeOrAbsence(degraded, "W1N1", "W2N1"), { absent: "unknown" });
    });
});

describe("planner verdicts (dv / sv)", () => {
    test("verdictInfo maps known codes and passes unknown ones through muted", () => {
        assert.equal(verdictInfo(DEFENSE_VERDICT, "undefendable").tone, "critical");
        const odd = verdictInfo(DEFENSE_VERDICT, "covered-elsewhere");
        assert.equal(odd.word, "covered-elsewhere");
        assert.equal(odd.tone, "na");
    });
    test("siegeDetailText reads `d` per hold reason", () => {
        assert.equal(siegeDetailText({ k: "above-bar", d: "L4" }), "core L4");
        assert.equal(siegeDetailText({ k: "boost-missing", d: "XUH2O" }), "XUH2O");
        assert.equal(siegeDetailText({ k: "energy-low", d: "MODERATE" }), "MODERATE");
        assert.equal(verdictInfo(SIEGE_VERDICT, "energy-low").word, "energy low");
        assert.equal(siegeDetailText({ k: "core" }), null);
    });
    test("sector-hold has a readable label", () => {
        assert.equal(verdictInfo(SIEGE_VERDICT, "sector-hold").word, "sector hold");
    });
    for (const [d, text] of [
        ["no-expiry", "core decay time unknown, waiting for vision"],
        ["near-collapse", "core decays in under 10k ticks, not worth a siege"],
        ["rival-window", "core activated under 1.5k ticks ago, waiting"],
        ["rival", "another player is attacking it"],
    ]) {
        test(`siegeDetailText reads sector-hold ${d} as words`, () => {
            assert.equal(siegeDetailText({ k: "sector-hold", d }), text);
        });
    }
    test("verdict lookups", () => {
        const latest = { dv: [{ rm: "W2N1", v: "holding" }], sv: [{ h: "W1N1", rm: "W3N1", k: "core" }] };
        assert.equal(siegeVerdictFor(latest, "W1N1", "W3N1").k, "core");
        assert.equal(siegeVerdictFor(latest, "W2N1", "W3N1"), null);
    });
    test("worstTone picks the most urgent, null for none", () => {
        assert.equal(worstTone(["good", "short", "critical", "na"]), "critical");
        assert.equal(worstTone(["good", "na"]), "na");
        assert.equal(worstTone([]), null);
    });
});

describe("armyOperations", () => {
    const latest = () => ({
        rooms: {},
        ar: [
            { home: "W1N1", target: "W2N1", sq: [sq({ id: 1 })] },
            { home: "W1N1", target: "W3N1", kind: "offense", sq: [sq({ id: 2 })] },
            { home: "W1N1", target: "W4N1", kind: "manual", sq: [sq({ id: 3, n: [0, 0, 1, 1] })] },
            { home: "W1N1", target: "W9N9", kind: "offense", sq: [sq({ id: 4, pw: 1 })] },
        ],
        dv: [{ rm: "W2N1", v: "covered" }, { rm: "W5N1", v: "undefendable", uh: ["W1N1"], in: 40 }],
        sv: [{ h: "W1N1", rm: "W3N1", k: "core" }, { h: "W6N1", rm: "W7N1", k: "boost-missing", d: "XGHO2", in: 100 }],
    });
    test("joins dv to defense routes and sv to offense routes, excludes power routes", () => {
        const ops = armyOperations(latest());
        const by = t => ops.find(o => o.target === t);
        assert.equal(by("W2N1").verdict.word, "covered");
        assert.equal(by("W2N1").route.home, "W1N1");
        assert.equal(by("W3N1").kind, "siege");
        assert.equal(by("W3N1").route.target, "W3N1");
        assert.equal(by("W9N9"), undefined);
        assert.equal(ops.length, 5);
    });
    test("not_worth reads as waited out, shows the economy as detail and is counted in the summary", () => {
        const l = { rooms: {}, ar: [], dv: [{ rm: "W8N1", v: "not_worth", ec: [12300, 30100] }] };
        assert.deepEqual([verdictInfo(DEFENSE_VERDICT, "not_worth").word, verdictInfo(DEFENSE_VERDICT, "not_worth").tone], ["waited out", "short"]);
        assert.equal(armyOperations(l)[0].detail, "wait 12.3k vs respond 30.1k");
        assert.deepEqual(armySummary(l).notWorth, ["W8N1"]);
        assert.equal(armyOperations({ rooms: {}, ar: [], dv: [{ rm: "W8N1", v: "covered" }] })[0].detail, null);
    });
    test("a legacy top-level ds no longer yields army rows", () => {
        assert.equal(armyOperations({ rooms: {}, ar: [], ds: [{ rm: "W2N1", r: "stronghold", h: 5 }] }).length, 0);
    });
    test("an offense route without power tags or haulers stays an operation", () => {
        const l = { rooms: {}, ar: [{ home: "W1N1", target: "W8N8", kind: "offense", sq: [sq({ id: 8 })] }] };
        assert.equal(armyOperations(l).length, 1);
        assert.equal(armySummary(l).powerSquads, 0);
    });
    test("an untagged route stays an operation even with haulers in ph — no active army is hidden", () => {
        const l = { rooms: {}, ar: [{ home: "W1N1", target: "W8N8", kind: "offense", sq: [sq({ id: 8 })] }], ph: [{ rm: "W8N8", hl: [1, 800, 900] }] };
        assert.equal(armyOperations(l).length, 1);
        assert.equal(armySummary(l).powerSquads, 0);
    });
    test("untagged defense or manual squads sent to a bank room stay operations", () => {
        const l = {
            rooms: {},
            ar: [
                { home: "W1N1", target: "W9N9", sq: [sq({ id: 5 })] },
                { home: "W1N1", target: "W9N9", kind: "manual", sq: [sq({ id: 6 })] },
                { home: "W1N1", target: "W9N9", kind: "offense", sq: [sq({ id: 7, pw: 1 })] },
            ],
        };
        assert.deepEqual(armyOperations(l).map(o => o.kind).sort(), ["defense", "manual"]);
        assert.equal(armySummary(l).powerSquads, 1);
    });
    test("a defense route carrying harvest waves keeps only its untagged squad as an operation", () => {
        const l = {
            rooms: {},
            ar: [{ home: "W1N1", target: "W9N9", sq: [sq({ id: 0, n: [0, 0, 1, 0] }), sq({ id: 1, pw: 1 }), sq({ id: 2, pw: 2 })] }],
        };
        const ops = armyOperations(l);
        assert.deepEqual(ops.map(o => [o.kind, o.route.squads.map(q => q.id), o.route.alive]), [["defense", [0], 1]]);
        const s = armySummary(l);
        assert.equal(s.powerSquads, 2);
        assert.equal(s.alive, 1);
    });
    test("a manual route never absorbs a siege verdict", () => {
        const l = {
            rooms: {},
            ar: [{ home: "W1N1", target: "W3N1", kind: "manual", sq: [sq({ id: 9 })] }],
            sv: [{ h: "W1N1", rm: "W3N1", k: "core" }],
        };
        const ops = armyOperations(l);
        assert.equal(ops.length, 2);
        assert.equal(ops.find(o => o.kind === "siege").route, null);
        assert.equal(ops.find(o => o.kind === "manual").route.target, "W3N1");
    });
    test("verdicts with no route still get a row", () => {
        const ops = armyOperations(latest());
        const und = ops.find(o => o.target === "W5N1");
        assert.equal(und.route, null);
        assert.equal(und.home, null);
        assert.deepEqual(und.gaveUp, ["W1N1"]);
        assert.equal(und.retryIn, 40);
        const boost = ops.find(o => o.target === "W7N1");
        assert.equal(boost.detail, "XGHO2");
    });
    test("most urgent first: undefendable, then serious holds, then losses, then the rest", () => {
        assert.deepEqual(armyOperations(latest()).map(o => o.target), ["W5N1", "W7N1", "W4N1", "W2N1", "W3N1"]);
    });
    describe("per-squad kind", () => {
        const shared = (over = {}) => ({
            home: "W1N1", target: "W2N1", kind: "offense",
            sq: [sq({ id: 1, k: "denial", n: [0, 0, 1, 1] }), sq({ id: 2, k: "defense" }), sq({ id: 3, k: "defense", n: [0, 0, 3, 0] })],
            ...over,
        });
        const dvOnly = { dv: [{ rm: "W2N1", v: "covered" }] };
        const byKind = (ops, kind) => ops.filter(o => o.kind === kind);
        for (const [title, record] of [["offense record", shared()], ["record with no kind", shared({ kind: undefined })]]) {
            test(`${title} with denial and defense squads splits into a defense and a denial operation`, () => {
                const ops = armyOperations({ rooms: {}, ar: [record], ...dvOnly });
                assert.equal(ops.length, 2);
                const [def] = byKind(ops, "defense");
                const [den] = byKind(ops, "denial");
                assert.equal(def.verdict.word, "covered");
                assert.equal(def.home, "W1N1");
                assert.deepEqual(def.route.squads.map(q => q.id), [2, 3]);
                assert.equal(def.route.alive, 5);
                assert.equal(den.verdict, null);
                assert.deepEqual(den.route.squads.map(q => q.id), [1]);
            });
        }
        test("a denial-only record is one denial operation and no siege operation", () => {
            const ops = armyOperations({ rooms: {}, ar: [shared({ sq: [sq({ id: 1, k: "denial" })] })] });
            assert.deepEqual(ops.map(o => o.kind), ["denial"]);
        });
        test("a dv for a target holding only denial squads has no home or route, beside a standalone denial row", () => {
            const ops = armyOperations({ rooms: {}, ar: [shared({ sq: [sq({ id: 1, k: "denial" })] })], ...dvOnly });
            const def = byKind(ops, "defense")[0];
            assert.equal(def.route, null);
            assert.equal(def.home, null);
            assert.equal(byKind(ops, "denial")[0].route.home, "W1N1");
        });
        test("an sv for a home and target holding only def squads gets a siege row with no route", () => {
            const l = { rooms: {}, ar: [shared({ sq: [sq({ id: 2, k: "defense" })] })], sv: [{ h: "W1N1", rm: "W2N1", k: "core" }] };
            const ops = armyOperations(l);
            assert.equal(byKind(ops, "siege")[0].route, null);
            assert.deepEqual(byKind(ops, "defense")[0].route.squads.map(q => q.id), [2]);
        });
        test("a stronghold cleanup record joins sv to its siege squads and dv to its defense squad", () => {
            const l = {
                rooms: {},
                ar: [shared({ sq: [sq({ id: 1, k: "siegeCleanup" }), sq({ id: 2, k: "siege" }), sq({ id: 3, k: "defense" })] })],
                dv: [{ rm: "W2N1", v: "covered" }],
                sv: [{ h: "W1N1", rm: "W2N1", k: "stronghold" }],
            };
            const ops = armyOperations(l);
            assert.equal(ops.length, 2);
            const siege = byKind(ops, "siege")[0];
            assert.equal(siege.verdict.word, verdictInfo(SIEGE_VERDICT, "stronghold").word);
            assert.deepEqual(siege.route.squads.map(q => q.id), [1, 2]);
            const def = byKind(ops, "defense")[0];
            assert.equal(def.verdict.word, "covered");
            assert.deepEqual(def.route.squads.map(q => q.id), [3]);
        });
        test("a playerSiege squad reads as siege", () => {
            const ops = armyOperations({ rooms: {}, ar: [shared({ sq: [sq({ id: 1, k: "playerSiege" })] })] });
            assert.deepEqual(ops.map(o => o.kind), ["siege"]);
        });
        test("a squad without k on an offense record reads as siege", () => {
            const ops = armyOperations({ rooms: {}, ar: [shared({ sq: [sq({ id: 1 })] })] });
            assert.deepEqual(ops.map(o => o.kind), ["siege"]);
        });
        test("armySummary sums every squad of a shared record", () => {
            const s = armySummary({ rooms: {}, ar: [shared()] });
            assert.equal(s.alive, 1 + 2 + 3);
            assert.equal(s.lost, 1);
            assert.equal(s.total, 1 + 2 + 3);
        });
        test("a bank room record with a power wave and a defense squad is one defense operation with the verdict", () => {
            const l = {
                rooms: {},
                ar: [shared({ sq: [sq({ id: 1, pw: 1, k: "powerBank" }), sq({ id: 2, k: "defense" })] })],
                ...dvOnly,
            };
            const ops = armyOperations(l);
            assert.equal(ops.length, 1);
            assert.equal(ops[0].kind, "defense");
            assert.equal(ops[0].verdict.word, "covered");
            assert.deepEqual(ops[0].route.squads.map(q => q.id), [2]);
        });
    });
    test("armySummary counts verdicts and non-power squads", () => {
        const s = armySummary(latest());
        assert.deepEqual(s.undefendable, ["W5N1"]);
        assert.equal(s.siegeCommitted, 1);
        assert.equal(s.siegeHolding, 1);
        assert.equal(s.powerSquads, 1);
        assert.equal(s.lost, 1);
        assert.equal(s.alive, 5);
    });
});

// --- Power harvesting (ar power squads / ph / pba / pw) -------------

describe("powerGateState", () => {
    test("separates gate-off from a snapshot that never carried the field", () => {
        assert.equal(powerGateState({ pba: 1 }), "on");
        assert.equal(powerGateState({ pba: 0 }), "off");
        assert.equal(powerGateState({}), "uncollected");
        assert.equal(powerGateState(undefined), "uncollected");
    });
});

describe("powerFleetRows", () => {
    const latest = (over = {}) => ({
        ar: [
            { home: "W1N1", target: "W5N5", kind: "offense", sq: [sq({ id: 7, pw: 2 }), sq({ id: 8, pw: 3, n: [0, 0, 1, 1] })] },
            { home: "W2N2", target: "W6N6", kind: "offense", sq: [sq({ id: 3, pw: 1, at: [2, 0, 0] })] },
            // a siege and a manual squad: no power tags, never fleet rows
            { home: "W1N1", target: "W3N1", kind: "offense", sq: [sq({ id: 1 })] },
            { home: "W1N1", target: "W5N5", kind: "manual", sq: [sq({ id: 9 })] },
        ],
        rooms: { W1N1: { thr: thr() } },
        ...over,
    });
    test("each power-tagged squad in ar is its own row, carrying the squad's own stats", () => {
        const rows = powerFleetRows(latest()).filter(r => r.kind === "squad");
        assert.deepEqual(rows.map(r => [r.rm, r.home, r.id, r.wave, r.live]),
            [["W5N5", "W1N1", 7, 2, true], ["W5N5", "W1N1", 8, 3, true], ["W6N6", "W2N2", 3, 1, true]]);
        assert.equal(rows[0].status, "engaged");
        // the squad's OWN counts, not the route's: one harvest route carries
        // several harvest waves.
        assert.equal(rows[1].squad.dead, 1);
        assert.equal(rows[1].squad.alive, 1);
    });
    test("harvest waves appended to a defense route are fleet rows; its untagged squad is not", () => {
        const rows = powerFleetRows({
            ar: [{ home: "W1N1", target: "W9N9", sq: [sq({ id: 0 }), sq({ id: 1, pw: 1 }), sq({ id: 2, pw: 2 })] }],
        });
        assert.deepEqual(rows.map(r => [r.rm, r.id, r.wave]), [["W9N9", 1, 1], ["W9N9", 2, 2]]);
    });
    test("ph rows are hauler rows, live only with lv: 1", () => {
        const rows = powerFleetRows(latest({ ph: [{ rm: "W5N5", hl: [2, 0, 0], lv: 1 }, { rm: "W8N8", hl: [1, 800, 400] }] }))
            .filter(r => r.kind === "haulers");
        assert.deepEqual(rows, [
            { kind: "haulers", rm: "W5N5", live: true, hl: [2, 0, 0] },
            { kind: "haulers", rm: "W8N8", live: false, hl: [1, 800, 400] },
        ]);
    });
    test("a squad reads gone only when ph says its bank is gone", () => {
        const rows = powerFleetRows(latest({ ph: [{ rm: "W6N6", hl: [1, 2000, 300] }] }));
        assert.deepEqual(rows.map(r => `${r.rm}:${r.kind}:${r.live}`),
            ["W5N5:squad:true", "W5N5:squad:true", "W6N6:squad:false", "W6N6:haulers:false"]);
    });
    test("sorted by room, then squads by (home, id), then that room's haulers", () => {
        const rows = powerFleetRows({
            ar: [
                { home: "W2N2", target: "W7N7", kind: "offense", sq: [sq({ id: 3, pw: 1 })] },
                { home: "W1N1", target: "W7N7", kind: "offense", sq: [sq({ id: 5, pw: 1 }), sq({ id: 1, pw: 2 })] },
            ],
            ph: [{ rm: "W7N7", hl: [1, 0, 0], lv: 1 }, { rm: "W4N4", hl: [1, 0, 0] }],
        });
        assert.deepEqual(rows.map(r => `${r.rm}:${r.kind === "squad" ? `${r.home}#${r.id}` : "haulers"}`),
            ["W4N4:haulers", "W7N7:W1N1#1", "W7N7:W1N1#5", "W7N7:W2N2#3", "W7N7:haulers"]);
    });
    test("no ar still yields the ph rows; nothing is empty", () => {
        assert.deepEqual(powerFleetRows({ ph: [{ rm: "W6N6", hl: [1, 0, 0] }] }).map(r => r.rm), ["W6N6"]);
        assert.deepEqual(powerFleetRows({}), []);
    });
    test("an old snapshot's pb is not read", () => {
        assert.deepEqual(powerFleetRows({ pb: [{ rm: "W5N5", sq: [{ id: 7, home: "W1N1", w: 1 }], hl: [2, 0, 0] }] }), []);
    });
});

describe("haulerSummary", () => {
    test("min ttl 0 means every hauler is still spawning, not about to die", () => {
        assert.deepEqual(haulerSummary([2, 1600, 0]), { count: 2, carrying: 1600, minTtl: 0, spawning: true });
        assert.equal(haulerSummary([1, 800, 940]).spawning, false);
    });
    test("no hl at all is null", () => {
        assert.equal(haulerSummary(undefined), null);
    });
});

describe("powerStockPoint / powerStockSeries", () => {
    test("sums storage + terminal + power spawn and counts processing rooms", () => {
        const row = { rooms: {
            W1N1: { pw: [10_000, 2000, 80, 1] },
            W2N2: { pw: [500, 0, 0, 0] },
            W3N3: {},
        } };
        assert.deepEqual(powerStockPoint(row), { stock: 12_580, processing: 1 });
    });
    test("no pw anywhere and no pba means the snapshot predates the field — null, not 0", () => {
        assert.equal(powerStockPoint({ rooms: { W1N1: {}, W2N2: {} } }), null);
    });
    test("no pw anywhere but pba present is a genuine zero — the bot published both together", () => {
        assert.deepEqual(powerStockPoint({ pba: 0, rooms: { W1N1: {}, W2N2: {} } }), { stock: 0, processing: 0 });
    });
    test("the series keeps the row beside each point so a blank left edge stays plottable", () => {
        const series = powerStockSeries([{ rooms: { W1N1: {} } }, { pba: 1, rooms: { W1N1: { pw: [5, 0, 0, 0] } } }]);
        assert.deepEqual(series.map(s => s.point?.stock ?? null), [null, 5]);
    });
});

describe("remote ledger", () => {
    const row = (h, rm, inn, out, w) => ({ h, rm, in: inn, out, w });
    const snap = rl => ({ rooms: { W1N1: { thr: { h: 0 } } }, rl });

    test("rates divide by each row's own window", () => {
        const { rows } = remoteLedgerRows(snap([row("W1N1", "W2N1", 12000, 6000, 3000)]));
        assert.equal(rows[0].inRate, 4);
        assert.equal(rows[0].outRate, 2);
        assert.equal(rows[0].netRate, 2);
    });

    test("a row is mature from exactly LEDGER_MATURE_TICKS", () => {
        const { rows } = remoteLedgerRows(snap([
            row("W1N1", "W2N1", 1, 1, LEDGER_MATURE_TICKS - 1),
            row("W1N1", "W3N1", 1, 1, LEDGER_MATURE_TICKS),
        ]));
        assert.deepEqual(rows.map(r => [r.remote, r.mature]), [["W3N1", true], ["W2N1", false]]);
    });

    test("w of 0 gives zero rates instead of NaN and never counts as mature", () => {
        const { rows } = remoteLedgerRows(snap([row("W1N1", "W2N1", 500, 100, 0)]));
        assert.equal(rows[0].netRate, 0);
        assert.equal(rows[0].mature, false);
    });

    test("sorts mature rows worst net first, then young rows oldest first", () => {
        const { rows } = remoteLedgerRows(snap([
            row("W1N1", "Young1", 0, 0, 500),
            row("W1N1", "Good", 120000, 12000, 12000),
            row("W1N1", "Young2", 0, 0, 4000),
            row("W1N1", "Bad", 12000, 60000, 12000),
        ]));
        assert.deepEqual(rows.map(r => r.remote), ["Bad", "Good", "Young2", "Young1"]);
    });

    test("with a home, keeps only that colony's routes in the usual order", () => {
        const latest = snap([
            row("W2N1", "B-Good", 120000, 12000, 12000),
            row("W1N1", "A-Young", 0, 0, 500),
            row("W2N1", "B-Bad", 12000, 60000, 12000),
            row("W1N1", "A-Bad", 12000, 60000, 12000),
        ]);
        assert.deepEqual(remoteLedgerRows(latest, "W1N1").rows.map(r => r.remote), ["A-Bad", "A-Young"]);
        assert.deepEqual(remoteLedgerRows(latest, "W3N1").rows, []);
    });

    test("net per creep is (in - out) over the booked creep-ticks, not the per-tick net", () => {
        const WINDOW = LEDGER_MATURE_TICKS + 1500;
        const IN = 120000, OUT = 60000, CT = 4 * WINDOW;
        const [r] = remoteLedgerRows(snap([{ ...row("W1N1", "W2N1", IN, OUT, WINDOW), ct: CT }])).rows;
        assert.equal(r.creepTicks, CT);
        assert.equal(r.netPerCreep, (IN - OUT) / CT);
    });

    test("average creeps is the booked creep-ticks over the window", () => {
        const WINDOW = LEDGER_MATURE_TICKS + 1500;
        const CT = 3 * WINDOW;
        const [r] = remoteLedgerRows(snap([{ ...row("W1N1", "W2N1", 1, 1, WINDOW), ct: CT }])).rows;
        assert.equal(r.avgCreeps, CT / WINDOW);
    });

    test("a row without ct leaves creepTicks, avgCreeps and netPerCreep null", () => {
        const [r] = remoteLedgerRows(snap([row("W1N1", "W2N1", 120000, 60000, 12000)])).rows;
        assert.deepEqual([r.creepTicks, r.avgCreeps, r.netPerCreep], [null, null, null]);
    });

    test("a ct of 0 gives creepTicks 0, avgCreeps 0 and netPerCreep null", () => {
        const [r] = remoteLedgerRows(snap([{ ...row("W1N1", "W2N1", 0, 0, 12000), ct: 0 }])).rows;
        assert.deepEqual([r.creepTicks, r.avgCreeps, r.netPerCreep], [0, 0, null]);
    });

    test("absent rl reads as none when threat detail survived, unknown when degraded", () => {
        assert.equal(remoteLedgerRows({ rooms: { W1N1: { thr: { h: 0 } } } }).absent, "none");
        assert.equal(remoteLedgerRows({ rooms: { W1N1: {} } }).absent, "unknown");
        assert.equal(remoteLedgerRows(snap([row("W1N1", "W2N1", 1, 1, 12000)])).absent, null);
    });

    test("summary aggregates mature rows only; losing needs a mature negative net", () => {
        const s = remoteLedgerSummary(snap([
            row("W1N1", "Long", 12000, 24000, 12000),   // -1/t, mature
            row("W1N1", "Good", 60000, 12000, 12000),    // +4/t, mature
            row("W1N1", "Fresh", 0, 3000, 50),           // -60/t but only 50 ticks: noise
            row("W1N1", "Short", 3000, 1000, 1000),      // young
        ]));
        assert.equal(s.inRate, 6);
        assert.equal(s.outRate, 3);
        assert.equal(s.netRate, 3);
        assert.deepEqual(s.losing.map(r => r.remote), ["Long"]);
        assert.equal(s.counted, 2);
        assert.equal(s.measuring, 2);
        assert.equal(s.routes, 4);
        assert.equal(s.rows.length, 4);
    });

    test("summary with only young rows counts nothing and reports none losing", () => {
        const s = remoteLedgerSummary(snap([row("W1N1", "Fresh", 0, 3000, 50)]));
        assert.equal(s.counted, 0);
        assert.equal(s.netRate, 0);
        assert.equal(s.measuring, 1);
        assert.deepEqual(s.losing, []);
    });

    test("null latest reads unknown, and an empty rl is no rows rather than absent", () => {
        assert.equal(remoteLedgerRows(null).absent, "unknown");
        assert.deepEqual(remoteLedgerRows({ ...snap([]) }), { rows: [], absent: null });
    });

    test("malformed rows are dropped instead of throwing", () => {
        const { rows } = remoteLedgerRows(snap([
            { h: "W1N1", in: 1, out: 1, w: 12000 },
            row("W1N1", "Ok", 1, 1, 12000),
            { h: "W1N1", rm: "Bad", in: "x", out: 1, w: 12000 },
        ]));
        assert.deepEqual(rows.map(r => r.remote), ["Ok"]);
    });

    test("the demo's degraded row drops rl, so it reads unknown", () => {
        const rows = [{ rooms: { W1N1: { thr: { h: 0 }, roles: {} } }, rl: [row("W1N1", "W2N1", 1, 1, 12000)] }];
        assert.equal(remoteLedgerRows(rows[0]).absent, null);
        assert.equal(remoteLedgerRows(degradeLatest(rows).at(-1)).absent, "unknown");
    });
});

describe("remote ledger without mineral columns", () => {
    const row = (rm, w, extra = {}) => ({ h: "W1N1", rm, in: 0, out: 0, w, ...extra });
    const snap = rl => ({ rooms: { W1N1: { thr: { h: 0 } } }, rl });

    test("remoteLedgerRows returns no mineralRows", () => {
        assert.equal("mineralRows" in remoteLedgerRows(snap([row("A", LEDGER_MATURE_TICKS, { out: 5 })])), false);
        assert.equal("mineralRows" in remoteLedgerRows({}), false);
    });

    test("a row carrying legacy mo, mi and m from an old snapshot is a plain energy row", () => {
        const { rows } = remoteLedgerRows(snap([row("Legacy", LEDGER_MATURE_TICKS, { out: 5000, mo: 5000, mi: 10, m: 1 })]));
        assert.deepEqual(rows.map(r => r.remote), ["Legacy"]);
        assert.deepEqual(Object.keys(rows[0]).filter(k => k.startsWith("mineral")), []);
        assert.equal(rows[0].out, 5000);
    });

    test("remoteLedgerSummary has no mineralSpendRate and counts the legacy mineral-only row as an energy route", () => {
        const OUT = 3 * LEDGER_MATURE_TICKS;
        const s = remoteLedgerSummary(snap([row("Legacy", LEDGER_MATURE_TICKS, { out: OUT, mo: 1, m: 1 })]));
        assert.equal("mineralSpendRate" in s, false);
        assert.equal("mineralRows" in s, false);
        assert.equal(s.outRate, 3);
        assert.equal(s.routes, 1);
    });
});

describe("raid ledger", () => {
    const raid = (rm, out, w, c) => ({ rm, a: "Foe", out, w, ...(c ? { c } : {}) });
    const snap = rd => ({ rooms: { W1N1: { thr: { h: 0 } } }, rd });

    test("rate is out over the row's own window", () => {
        const { rows } = raidLedgerRows(snap([raid("W2N1", 3000, 1500, "t")]));
        assert.equal(rows[0].rate, 2);
    });

    test("w of 0 gives rate 0 instead of NaN", () => {
        assert.equal(raidLedgerRows(snap([raid("W2N1", 3000, 0, "t")])).rows[0].rate, 0);
    });

    test("splits territory, protect and campaign-scope rooms by class", () => {
        const s = raidSummary(snap([
            raid("T1", 3000, 1500, "t"), raid("T2", 1500, 1500, "t"),
            raid("P1", 6000, 1500, "p"), raid("C1", 750, 1500),
        ]));
        assert.equal(s.territoryRooms, 2);
        assert.equal(s.territoryRate, 3);
        assert.equal(s.protectRate, 4);
        assert.equal(s.campaignRate, 0.5);
        assert.deepEqual(s.rows.map(r => [r.room, r.kind]), [["P1", "protect"], ["T1", "territory"], ["T2", "territory"], ["C1", "campaign"]]);
    });

    test("absent rd reads none when threat detail survived and unknown when degraded", () => {
        assert.equal(raidLedgerRows({ rooms: { W1N1: { thr: { h: 0 } } } }).absent, "none");
        assert.equal(raidLedgerRows({ rooms: { W1N1: {} } }).absent, "unknown");
        assert.equal(raidLedgerRows(snap([raid("W2N1", 1, 1, "t")])).absent, null);
        assert.equal(raidSummary(null).absent, "unknown");
    });

    test("malformed rows are dropped instead of throwing", () => {
        const { rows } = raidLedgerRows(snap([{ a: "Foe", out: 1, w: 1 }, raid("Ok", 1, 1, "t"), { rm: "Bad", a: "Foe", out: "x", w: 1 }]));
        assert.deepEqual(rows.map(r => r.room), ["Ok"]);
    });
});

describe("opRows", () => {
    const TICK = 5000;
    const op = (extra = {}) => ({ k: "power", h: "W1N1", rm: "W5N0", s: 1000, en: 40000, g: { power: 2000 }, ...extra });
    const snap = ops => ({ tick: TICK, ops });

    test("a finished op reads its own duration, totals and yield per 1k energy", () => {
        const [r] = opRows(snap([op({ e: 3000, g: { power: 1500, ZK: 500 } })]), "power");
        assert.equal(r.status, "finished");
        assert.equal(r.duration, 2000);
        assert.equal(r.e, 3000);
        assert.equal(r.gotTotal, 2000);
        assert.deepEqual(r.got, [["power", 1500], ["ZK", 500]]);
        assert.equal(r.yieldPer1k, (2000 / 40000) * 1000);
        assert.equal(r.agoTicks, TICK - 3000);
    });

    test("an open op measures its duration against the latest tick and has no ago", () => {
        const [r] = opRows(snap([op()]), "power");
        assert.equal(r.status, "active");
        assert.equal(r.e, null);
        assert.equal(r.duration, TICK - 1000);
        assert.equal(r.agoTicks, null);
    });

    test("a finished op in a snapshot without a tick has no ago", () => {
        assert.equal(opRows({ ops: [op({ e: 3000 })] }, "power")[0].agoTicks, null);
    });

    for (const en of [0, -500]) {
        test(`net energy out of ${en} yields no ratio`, () => {
            assert.equal(opRows(snap([op({ en })]), "power")[0].yieldPer1k, null);
        });
    }

    test("a mineral op reads its totals, yield and status like the other kinds", () => {
        const mineral = (extra = {}) => op({ k: "mineral", rm: "W2N5", en: 2000, g: { H: 300, O: 100 }, ...extra });
        const [done, open] = opRows(snap([mineral({ s: 100, e: 900 }), mineral({ s: 2000 })]), "mineral").reverse();
        assert.equal(done.status, "finished");
        assert.equal(done.gotTotal, 400);
        assert.equal(done.yieldPer1k, (400 / 2000) * 1000);
        assert.equal(open.status, "active");
        assert.equal(open.duration, TICK - 2000);
        assert.deepEqual(opRows(snap([mineral()]), "power"), []);
    });

    test("kinds are separated, boost compounds sorted, newest start first", () => {
        const latest = snap([
            op({ s: 10, rm: "W1N5", c: { XUH2O: 300, XGHO2: 120 } }),
            op({ s: 30, rm: "W3N5" }),
            op({ s: 20, rm: "W2N5", k: "deposit", g: { mist: 4 } }),
        ]);
        const power = opRows(latest, "power");
        assert.deepEqual(power.map(r => r.rm), ["W3N5", "W1N5"]);
        assert.deepEqual(power[1].compounds, [["XGHO2", 120], ["XUH2O", 300]]);
        assert.deepEqual(opRows(latest, "deposit").map(r => r.rm), ["W2N5"]);
    });

    test("malformed rows are skipped", () => {
        const rows = opRows(snap([op({ h: 3 }), op({ s: "x" }), op({ en: undefined }), null, op()]), "power");
        assert.equal(rows.length, 1);
    });

    test("absent, empty or non-array ops read as no rows, never as unknown", () => {
        for (const latest of [null, {}, { ops: [] }, { ops: "bad" }]) assert.deepEqual(opRows(latest, "power"), []);
    });

    test("an open op with no current tick has no duration", () => {
        assert.equal(opRows({ ops: [op()] }, "power")[0].duration, null);
    });

    test("the demo's degraded row keeps ops (they are never degraded)", () => {
        const rows = [{ rooms: { W1N1: { thr: { h: 0 }, roles: {} } }, tick: TICK, ops: [op()] }];
        assert.equal(opRows(degradeLatest(rows).at(-1), "power").length, 1);
    });
});

describe("pausedMineralRows", () => {
    const TICK = 5000;
    const pause = (extra = {}) => ({ h: "W1N1", rm: "W2N5", m: "H", y: 0.0123, at: TICK + 700, ...extra });
    const snap = mp => ({ tick: TICK, mp });

    test("a row carries home, remote, mineral, yield per 1000 energy and the ticks to the re-check", () => {
        assert.deepEqual(pausedMineralRows(snap([pause()])), {
            rows: [{ home: "W1N1", rm: "W2N5", mineral: "H", yieldPer1k: 0.0123 * 1000, at: TICK + 700, remaining: 700, due: false }],
            absent: null,
        });
    });

    test("rows are sorted by the soonest re-check", () => {
        const { rows } = pausedMineralRows(snap([pause({ rm: "W3N5", at: TICK + 900 }), pause({ rm: "W4N5", at: TICK + 100 })]));
        assert.deepEqual(rows.map(r => r.rm), ["W4N5", "W3N5"]);
    });

    for (const [name, at, due] of [["past the deadline", TICK - 1, true], ["at the deadline", TICK, true], ["before the deadline", TICK + 1, false]]) {
        test(`a row ${name} has due=${due}`, () => {
            assert.equal(pausedMineralRows(snap([pause({ at })])).rows[0].due, due);
        });
    }

    test("the home filter keeps only that home's remotes, and reads none when it has none", () => {
        const latest = snap([pause(), pause({ h: "W3N1", rm: "W4N5" })]);
        assert.deepEqual(pausedMineralRows(latest, "W3N1").rows.map(r => r.rm), ["W4N5"]);
        assert.deepEqual(pausedMineralRows(latest, "W9N9"), { rows: [], absent: "none" });
    });

    test("an empty mp reads none", () => {
        assert.deepEqual(pausedMineralRows(snap([])), { rows: [], absent: "none" });
    });

    test("a missing or non-array mp reads unknown", () => {
        for (const latest of [null, {}, snap(undefined), snap("bad")]) {
            assert.deepEqual(pausedMineralRows(latest), { rows: [], absent: "unknown" });
        }
    });

    test("a zero yield is kept and reads 0", () => {
        assert.equal(pausedMineralRows(snap([pause({ y: 0 })])).rows[0].yieldPer1k, 0);
    });

    test("malformed rows are skipped", () => {
        const bad = [pause({ h: 3 }), pause({ rm: undefined }), pause({ m: null }), pause({ y: "x" }), pause({ at: undefined }), null];
        assert.equal(pausedMineralRows(snap([...bad, pause()])).rows.length, 1);
    });

    test("without a snapshot tick there is no countdown and nothing is due", () => {
        const [row] = pausedMineralRows({ mp: [pause({ at: 1 })] }).rows;
        assert.equal(row.remaining, null);
        assert.equal(row.due, false);
    });
});

describe("player campaigns (pc)", () => {
    const row = (tg, extra = {}) => ({ tg, ow: "Foe", ln: [], ...extra });

    test("active campaigns come first by target, ended ones last", () => {
        const latest = { pc: [row("W3N3", { oc: "unclaimed" }), row("W2N2"), row("W9N9", { oc: "owner-changed" }), row("W1N1"), row("W0N1")] };
        assert.deepEqual(campaigns(latest).map(c => c.tg), ["W0N1", "W1N1", "W2N2", "W3N3", "W9N9"]);
        assert.deepEqual(campaigns({}), []);
    });

    test("trend carries the cheapest line and the best lane ratio, one value per row", () => {
        const at = (hits, ln) => ({ pc: [row("W1N1", { wb: [hits, 5, 6], ln })] });
        const rows = [at(900, [["E1S1", "pair", 0.2, null]]), at(900, [["E1S1", "pair", 0.2, null], ["E2S2", "trio", 0.7, null]]),
            at(800, [["E1S1", "pair", 0.3, null], ["E2S2", null, null, "no-seat"]]), at(800, [["E2S2", null, null, "no-seat"]])];
        const t = campaignTrend(rows, "W1N1");
        assert.deepEqual(t.wb, [900, 900, 800, 800]);
        assert.deepEqual(t.ratio, [0.2, 0.7, 0.3, null]);
    });

    test("trend is null where the target or the field is absent", () => {
        const rows = [{ pc: [row("W1N1")] }, {}, { pc: [row("W2N2", { wb: [5, 1, 2] })] },
            { pc: [row("W1N1", { wb: [7, 1, 2] })] }, { pc: [row("W1N1", { wb: [7, 1, 2] })] }];
        assert.deepEqual(campaignTrend(rows, "W1N1").wb, [null, null, null, 7, 7]);
        assert.deepEqual(campaignTrend(rows, "W3N3").wb, [null, null, null, null, null]);
        assert.deepEqual(campaignTrend(rows, "W3N3").ratio, [null, null, null, null, null]);
    });

    test("every target in the loaded rows is listed, the active ones of the latest snapshot first", () => {
        const rows = [{ pc: [row("W9N9")] }, { pc: [row("W5N5", { oc: "unclaimed" })] }];
        assert.deepEqual(campaignTargets(rows, { pc: [row("W1N1")] }), ["W1N1", "W9N9", "W5N5"]);
    });

    test("unknown pause and outcome codes render as themselves, muted", () => {
        assert.deepEqual(campaignPauseInfo("regroup"), { word: "regroup", tone: "na", explain: 'unrecognized planner code "regroup"' });
        assert.equal(campaignOutcomeText(row("W1N1", { oc: "new-outcome" })), "new-outcome");
        assert.equal(campaignOutcomeText(row("W1N1")), null);
        assert.deepEqual(campaignLanes(row("W1N1", { ln: [["E1S1", "hexa", 1, null]] })).map(l => l.doctrine), ["hexa"]);
    });

    test("lanes read home, doctrine, ratio and a labelled pause; null fields stay null", () => {
        const lanes = campaignLanes(row("W1N1", { ln: [["E1S1", "pair", 0.46, "safe-mode"], ["E2S2", "quad", 1.2, null], ["E3S3", null, null, "no-seat"]] }));
        assert.deepEqual(lanes.map(l => [l.home, l.doctrine, l.ratio, l.pause?.word ?? null]), [
            ["E1S1", "pair", 0.46, "safe mode"], ["E2S2", "square squad", 1.2, null], ["E3S3", null, null, "no seat"],
        ]);
        assert.deepEqual(campaignLanes({ tg: "W1N1" }), []);
    });

    describe("lane decision numbers", () => {
        const HOLD_AT = 1;
        const lane = (doctrine, ratio, hold, seatless, extra = {}) => campaignLanes(row("W1N1", { ln: [["E1S1", doctrine, ratio, null, hold, seatless, ...(extra.tail ?? [null, null, null])]] }))[0];
        const DECISION_CASES = [
            { name: "a seatless pair on an open ring", l: lane("pair", null, 0, 1), text: "seatless pair" },
            { name: "a seatless pair on a closed ring (ratio present)", l: lane("pair", 0.5, 0, 1), text: "seatless pair" },
            { name: "a seatless trio keeps its own ratio, not the seatless pair text", l: lane("trio", 0.5, 0, 1), text: "ratio 0.50" },
            { name: "a pair whose trio does not size", l: lane("pair", null, 0, 0), text: "trio does not size" },
            { name: "a pair held by a trio at ratio at least 1", l: lane("pair", HOLD_AT + 0.2, 1, 0), text: "trio holds · ratio 1.20 ≥ 1" },
            { name: "a pair held by a trio at exactly the published ratio 1", l: lane("pair", HOLD_AT, 1, 0), text: "trio holds · ratio 1.00 ≥ 1" },
            { name: "a pair held by a trio below ratio 1 (melee seen)", l: lane("pair", 0.5, 1, 0), text: "trio holds · melee seen" },
            { name: "a pair whose true ratio 0.996 is published floored as 0.99 with hold 0", l: lane("pair", 0.99, 0, 0), text: "trio ratio 0.99, below hold" },
            { name: "a pair whose true ratio 0.996 is published floored as 0.99 with hold 1 (melee seen)", l: lane("pair", 0.99, 1, 0), text: "trio holds · melee seen" },
            { name: "a pair with a ratio below hold", l: lane("pair", 0.46, 0, 0), text: "trio ratio 0.46, below hold" },
            { name: "a trio keeps its own ratio", l: lane("trio", 0.31, 0, 0), text: "ratio 0.31" },
            { name: "a quad keeps its own ratio", l: lane("quad", 1.4, 0, 0), text: "ratio 1.40" },
            { name: "a no-seat lane has no note", l: lane(null, null, 0, 0), text: null },
            { name: "an old 4-element lane keeps today's text", l: campaignLanes(row("W1N1", { ln: [["E1S1", "pair", 0.46, null]] }))[0], text: "ratio 0.46" },
            { name: "an old 4-element lane without a ratio", l: campaignLanes(row("W1N1", { ln: [["E1S1", "pair", null, null]] }))[0], text: "no ratio" },
        ];
        for (const { name, l, text } of DECISION_CASES) {
            test(`laneDecisionText: ${name}`, () => {
                assert.equal(laneDecisionText(l), text);
            });
        }

        test("campaignLanes reads net, member count and target; an old row gives nulls", () => {
            const read = tail => lane("pair", 0.5, 0, 0, { tail });
            assert.deepEqual([read([807400, 2, [48, 32, 32500000]])].map(l => [l.net, l.netMembers, l.target])[0], [807400, 2, { x: 48, y: 32, hits: 32500000 }]);
            assert.equal(read([-120000, 2, null]).net, -120000);
            assert.deepEqual(read([null, null, [48, 32, null]]).target, { x: 48, y: 32, hits: null });
            const old = campaignLanes(row("W1N1", { ln: [["E1S1", "pair", 0.5, null]] }))[0];
            assert.deepEqual([old.net, old.netMembers, old.target, old.hold, old.seatless], [null, null, null, null, null]);
        });

        test("the measured and target texts", () => {
            assert.equal(laneMeasuredText(lane("pair", 0.5, 0, 0, { tail: [4500000, 2, null] })), "measured 4.5M/life");
            assert.equal(laneMeasuredText(lane("pair", 0.5, 0, 0, { tail: [4500000, 3, null] })), "measured 4.5M/life (3 creeps)");
            assert.equal(laneMeasuredText(lane("pair", 0.5, 0, 0, { tail: [-120000, 2, null] })), "measured -120K/life");
            assert.equal(laneMeasuredText(lane("pair", 0.5, 0, 0)), null);
            assert.equal(laneTargetText(lane("pair", 0.5, 0, 0, { tail: [null, null, [48, 32, 32500000]] })), "seat 48,32 · target 32.5M");
            assert.equal(laneTargetText(lane("pair", 0.5, 0, 0, { tail: [null, null, [48, 32, null]] })), "seat 48,32 · target hits unknown");
            assert.equal(laneTargetText(lane("pair", 0.5, 0, 0)), null);
        });
    });

    describe("campaignNukeDecision", () => {
        const NF = { h: "E25S43", b: 807400, l0: 34300000, l1: 32500000, o: 1, t: 120 };
        const CASES = [
            { name: "the nuke lower", c: { cp: { n: 120, s: 300 } }, winner: "nuke" },
            { name: "the squad lower", c: { cp: { n: 400, s: 300 } }, winner: "squad" },
            { name: "only the nuke", c: { cp: { n: 120 } }, winner: "nuke" },
            { name: "only the squad", c: { cp: { s: 300 } }, winner: "squad" },
            { name: "an empty comparison", c: { cp: {} }, winner: "squad" },
            { name: "a flight without a comparison", c: { nf: NF }, winner: null },
        ];
        for (const { name, c, winner } of CASES) {
            test(`winner: ${name}`, () => {
                assert.equal(campaignNukeDecision(row("W1N1", c)).winner, winner);
            });
        }

        test("the flight and the per-hit numbers are read; neither published gives null", () => {
            const d = campaignNukeDecision(row("W1N1", { nf: NF, cp: { n: 120, s: 300 } }));
            assert.deepEqual(d, {
                flight: { home: "E25S43", budget: 807400, lineAtLaunch: 34300000, lineNow: 32500000, opens: true, landsIn: 120 },
                nukePerHit: 120, squadPerHit: 300, winner: "nuke",
            });
            assert.deepEqual(campaignNukeDecision(row("W1N1", { nf: { ...NF, o: 0 } })).flight.opens, false);
            assert.equal(campaignNukeDecision(row("W1N1")), null);
        });
    });

    describe("campaignNodeCut", () => {
        const SIDES = [["W2N1", 1, 500], ["W0N1", 0, null]];
        test("is null without nc", () => {
            assert.equal(campaignNodeCut(row("W1N1")), null);
        });
        test("link: connected, cut and unknown", () => {
            assert.equal(campaignNodeCut(row("W1N1", { nc: { l: 1, s: [] } })).link, true);
            assert.equal(campaignNodeCut(row("W1N1", { nc: { l: 0, s: [] } })).link, false);
            assert.equal(campaignNodeCut(row("W1N1", { nc: { s: [] } })).link, null);
        });
        test("refusal word and explain; an unknown code renders raw", () => {
            const known = campaignNodeCut(row("W1N1", { nc: { r: ["W2N1", "towers"], s: [] } })).refusal;
            assert.deepEqual([known.room, known.word], ["W2N1", "towers"]);
            assert.ok(known.explain.length > 0);
            const unknown = campaignNodeCut(row("W1N1", { nc: { r: ["W2N1", "mystery"], s: [] } })).refusal;
            assert.deepEqual([unknown.word, unknown.tone], ["mystery", "na"]);
            assert.equal(campaignNodeCut(row("W1N1", { nc: { s: [] } })).refusal, null);
        });
        test("rooms carry striker flag and ticks until active", () => {
            assert.deepEqual(campaignNodeCut(row("W1N1", { nc: { s: SIDES } })).rooms, [
                { room: "W2N1", striker: true, activeIn: 500 }, { room: "W0N1", striker: false, activeIn: null },
            ]);
        });
        for (const { name, room, text } of [
            { name: "striker and node down", room: { striker: true, activeIn: 500 }, text: "striker · node down for <500>" },
            { name: "node down only", room: { striker: false, activeIn: 300 }, text: "node down for <300>" },
            { name: "striker only", room: { striker: true, activeIn: null }, text: "striker" },
            { name: "nothing", room: { striker: false, activeIn: null }, text: "no striker" },
        ]) {
            test(`room text: ${name}`, () => assert.equal(nodeCutRoomText(room, t => `<${t}>`), text));
        }
    });

    test("armyOperations names a playerSiegeNode squad a node strike, not a siege", () => {
        const l = { rooms: {}, ar: [{ home: "W1N1", target: "W2N1", kind: "offense", sq: [sq({ id: 1, k: "playerSiegeNode" })] }] };
        const ops = armyOperations(l);
        assert.deepEqual(ops.map(o => o.kind), ["node strike"]);
    });

    test("ring and safe mode: missing optional fields give null", () => {
        const bare = row("W1N1");
        assert.equal(campaignSafeModeText(bare), null);
        assert.equal(campaignRing(bare), null);
        assert.equal(campaignOutcomeText(bare), null);
        assert.match(campaignSafeModeText(row("W1N1", { sm: [1, 5000] })), /^active/);
        assert.match(campaignSafeModeText(row("W1N1", { sm: [0, 0] })), /^inactive/);
        assert.deepEqual(campaignRing(row("W1N1", { rg: [24, 11, 1] })), { ramparts: 24, walls: 11, open: true });
        assert.deepEqual(campaignRing(row("W1N1", { rg: [24, 11, 0] })), { ramparts: 24, walls: 11, open: false });
    });

    test("controller reads level, downgrade, block and access from ct; null when absent", () => {
        assert.equal(campaignController(row("W1N1")), null);
        assert.deepEqual(campaignController(row("W1N1", { ct: [8, 150000, 640, 1] })), { level: 8, downgradeTicks: 150000, blockedTicks: 640, open: true });
        assert.deepEqual(campaignController(row("W1N1", { ct: [3, 900, 0, 0] })), { level: 3, downgradeTicks: 900, blockedTicks: 0, open: false });
    });

    test("spend parses the waves track with sorted boosts and is null when absent or empty", () => {
        assert.equal(campaignSpend(row("W1N1")), null);
        assert.equal(campaignSpend(row("W1N1", { sp: {} })), null);
        assert.deepEqual(campaignSpend(row("W1N1", { sp: { wv: { e: 100, c: { XUH2O: 30, KH: 5 } }, dn: 7 } })), {
            waves: { energy: 100, boosts: [["KH", 5], ["XUH2O", 30]] }, denial: 7,
        });
        assert.deepEqual(campaignSpend(row("W1N1", { sp: { dn: 4 } })), { waves: null, denial: 4 });
    });

    const NOW_CASES = [
        { name: "no lanes yet", c: row("W1N1"), text: "waiting for the first assess", tone: "na" },
        { name: "every lane fielding", c: row("W1N1", { ln: [["E1S1", "pair", 0.3, null], ["E2S2", "trio", 1.1, null]] }),
            text: "2 lanes fielding", tone: "good" },
        { name: "one fielding, one paused, two without a seat",
            c: row("W1N1", { ln: [["E1S1", "pair", 0.3, null], ["E2S2", "pair", 0.3, "safe-mode"], ["E3S3", null, null, "no-seat"], ["E4S4", null, null, "no-seat"]] }),
            text: "1 lane fielding · 1 safe mode · 2 no seat", tone: "good" },
        { name: "nothing fielding, one safe-mode pause", c: row("W1N1", { ln: [["E1S1", "pair", 0.3, "safe-mode"], ["E3S3", null, null, "no-seat"]] }),
            text: "0 lanes fielding · 1 safe mode · 1 no seat", tone: "serious" },
        { name: "nothing fielding, only a short pause", c: row("W1N1", { ln: [["E1S1", "pair", 0.3, "boosts"]] }),
            text: "0 lanes fielding · 1 boosts", tone: "short" },
        { name: "six lanes with no seat (the pair does not size yet)",
            c: row("W1N1", { ln: Array.from({ length: 6 }, (_, i) => [`E${i}S1`, null, null, "no-seat"]) }),
            text: "0 lanes fielding · 6 no seat", tone: "short" },
        { name: "ended", c: row("W1N1", { oc: "unclaimed", ln: [["E1S1", "pair", 0.3, null]] }), text: "target room was unclaimed", tone: "na" },
    ];
    for (const { name, c, text, tone } of NOW_CASES) {
        test(`campaignNow: ${name}`, () => {
            assert.deepEqual(campaignNow(c), { text, tone });
        });
    }
});

describe("droppedRemoteRows", () => {
    const TICK = 5000;
    const drop = (extra = {}) => ({ h: "W1N1", rm: "W2N5", t: TICK - 700, n: 0.42, ...extra });
    const snap = dr => ({ tick: TICK, dr });

    test("a row carries home, remote, reason, net and the ticks since the drop", () => {
        assert.deepEqual(droppedRemoteRows(snap([drop()])), {
            rows: [{ home: "W1N1", rm: "W2N5", reason: "cpu", net: 0.42, t: TICK - 700, ago: 700 }],
            absent: null,
        });
    });

    test("rows are sorted newest drop first", () => {
        const { rows } = droppedRemoteRows(snap([drop({ rm: "W3N5", t: TICK - 900 }), drop({ rm: "W4N5", t: TICK - 100 })]));
        assert.deepEqual(rows.map(r => r.rm), ["W4N5", "W3N5"]);
    });

    for (const [name, extra, reason] of [["c net", { c: "net" }, "net"], ["no c", {}, "cpu"]]) {
        test(`a row with ${name} has reason ${reason}`, () => {
            assert.equal(droppedRemoteRows(snap([drop(extra)])).rows[0].reason, reason);
        });
    }

    for (const [name, n, net] of [["no n", undefined, null], ["n 0", 0, 0]]) {
        test(`a row with ${name} has net ${net}`, () => {
            assert.equal(droppedRemoteRows(snap([drop({ n })])).rows[0].net, net);
        });
    }

    test("an empty dr reads none", () => {
        assert.deepEqual(droppedRemoteRows(snap([])), { rows: [], absent: "none" });
    });

    for (const [name, latest] of [["no latest", null], ["no dr", { tick: TICK }], ["a non-array dr", { tick: TICK, dr: "bad" }]]) {
        test(`${name} reads unknown`, () => {
            assert.deepEqual(droppedRemoteRows(latest), { rows: [], absent: "unknown" });
        });
    }

    test("malformed rows are skipped", () => {
        const { rows } = droppedRemoteRows(snap([drop({ h: 3 }), drop({ rm: undefined }), drop({ t: "x" }), null, drop()]));
        assert.equal(rows.length, 1);
    });

    test("a row with no current tick has no age", () => {
        assert.equal(droppedRemoteRows({ dr: [drop()] }).rows[0].ago, null);
    });
});

describe("problem log helpers", () => {
    const NOW = Date.UTC(2026, 10, 21);
    const DAY = 864e5;

    test("newProblemCount counts keys first seen inside the window", () => {
        const entries = [{ fMs: NOW - 1000 }, { fMs: NOW - DAY + 1 }, { fMs: NOW - DAY - 1 }];
        assert.equal(newProblemCount(entries, NOW, DAY), 2);
    });

    for (const [label, entry, expected] of [
        ["the creep and its room", { cr: "hauler_1", rm: "E1N1", mg: "M", s: "site", l: 7 }, "/postmortem hauler_1 E1N1 tick 7"],
        ["the room without a creep", { rm: "E1N1", mg: "M", s: "site", l: 7 }, "/postmortem E1N1 tick 7"],
        ["the manager without room or creep", { mg: "SpawnManager", s: "site", l: 7 }, "/postmortem SpawnManager tick 7"],
        ["the site as the last resort", { s: "boot step", l: 7 }, "/postmortem boot step tick 7"],
    ]) {
        test(`postmortemLine names ${label}`, () => {
            assert.equal(postmortemLine(entry), expected);
        });
    }

    test("the demo rows carry what the section reads", () => {
        for (const e of demoProblems(NOW).entries) {
            assert.ok(e.id && e.k && e.s && e.m && Number.isFinite(e.total) && Number.isFinite(e.lMs) && Number.isFinite(e.l));
        }
    });
});
