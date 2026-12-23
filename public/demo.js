// Synthetic data generator for ?demo=1 — renders a full dashboard with no
// Firestore, for local layout checks (see README). Excluded from deploy via
// firebase.json's hosting.ignore, so data.js only ever reaches this file
// through a dynamic import gated on the DEMO flag — a static import here
// would 404 in production.
import {
    MANIFEST_GUARD_ROLE, NUKER_GHODIUM_CAPACITY, NUKER_ENERGY_CAPACITY, NUKER_COOLDOWN,
} from "./calc.js";

// Real controller.progressTotal per level (1..7 → points to reach the next
// level); level 8 has none (max). Used only to make the demo RCL series walk
// through realistic level-ups.
const RCL_LEVEL_PT = { 1: 200, 2: 45000, 3: 135000, 4: 405000, 5: 1215000, 6: 2405000, 7: 4805000 };

// Adds `gain` points to a {level, progress} pair, rolling over into the next
// level(s) exactly like controller.progress does — so demo history can cross
// a level-up mid-window and exercise progressDelta's level-up branch.
function advanceRcl(level, progress, gain) {
    let l = level, p = progress + gain;
    while (RCL_LEVEL_PT[l] !== undefined && p >= RCL_LEVEL_PT[l]) {
        p -= RCL_LEVEL_PT[l];
        l += 1;
    }
    return { l, p, pt: RCL_LEVEL_PT[l] };
}

// Nuker state per room (k) at row i — covers the states real history will
// show: armed and ready; ghodium full with energy still trickling in;
// filling then launched partway through the window (the one case that
// exercises stockRate's cur < prev skip, since the fill drops to zero at the
// launch row); full and refilled but still on cooldown; no nuker at all; and
// a nuker that only starts publishing partway through the window (the real
// shape of history right after this field ships — exercises the null-gap
// skip in stockRate). Returns null/undefined for "room has no nuk this row",
// which the caller drops from the payload rather than storing.
function demoNuk(k, i, n, f) {
    switch (k) {
        case 0: // ready from the start
            return [NUKER_GHODIUM_CAPACITY, NUKER_ENERGY_CAPACITY, 0];
        case 1: { // ghodium full, energy trickling in (the slow, gated leg) — kept
                   // short of full even at the last row, so the rooms table
                   // shows a genuine "still filling" state, not a second "ready"
            const fill = 0.55 * f;
            return [NUKER_GHODIUM_CAPACITY, Math.round(NUKER_ENERGY_CAPACITY * fill), 0];
        }
        case 2: { // filling, then a launch empties it partway through the window
            const launchAt = Math.floor(n * 0.6);
            if (i < launchAt) {
                const fill = Math.min(1, (i / launchAt) * 1.1);
                return [Math.round(NUKER_GHODIUM_CAPACITY * fill), Math.round(NUKER_ENERGY_CAPACITY * fill), 0];
            }
            return [0, 0, Math.max(0, NUKER_COOLDOWN - (i - launchAt) * 120)]; // tick step matches rows.push below
        }
        case 3: // full and refilled, just counting down cooldown
            return [NUKER_GHODIUM_CAPACITY, NUKER_ENERGY_CAPACITY, Math.round(NUKER_COOLDOWN * (1 - f) * 0.4)];
        case 4: // no nuker in this room
            return null;
        case 6: case 7: // the two RCL8 extras: armed and idle
            return [NUKER_GHODIUM_CAPACITY, NUKER_ENERGY_CAPACITY, 0];
        case 5: { // nuker starts publishing partway through the window
            const appearAt = Math.floor(n * 0.3);
            if (i < appearAt) return null;
            const fill = Math.min(1, (i - appearAt) / (n - appearAt));
            return [Math.round(NUKER_GHODIUM_CAPACITY * fill), Math.round(NUKER_ENERGY_CAPACITY * fill * 0.5), 0];
        }
        default:
            return null;
    }
}

// Incoming nukes per room (k) at row i. Real nukes are rare, so most rooms
// carry none. Covers: one with plenty of time left, landed on room 0 — quiet
// and otherwise clear (demoThr case 0), exercising the dashboard's "surfaces
// even with a clear posture" override; one about to land, stacked onto room
// 1's already-active attack; two stacked on room 3, deliberately supplied out
// of soonest-first order to exercise the dashboard's own defensive re-sort
// (incomingNukes); and one on room 5 — whose thr is dropped entirely
// (demoThr case 5) — that only starts publishing partway through the window,
// the same leading-gap shape as demoNuk's case 5/demoGpl, proving a nuke row
// doesn't depend on threat detail. `tick`/`now` mirror the row.tick formula
// below (76680000 + i * 120) so ticksToLand counts down by exactly one tick
// step per row, the way a real nuke's timeToLand does.
function demoNukes(k, i, n) {
    const tick = 76680000 + i * 120;
    const now = 76680000 + (n - 1) * 120;
    switch (k) {
        case 0: // plenty of time left, on an otherwise-clear room
            return [[now + 40000 - tick, "W6N6", 30, 40]];
        case 1: // about to land
            return [[now + 300 - tick, "W5N5", 10, 20]];
        case 3: // two stacked, supplied unsorted
            return [
                [now + 30000 - tick, "W9N3", 25, 25],
                [now + 2000 - tick, "W6N6", 15, 35],
            ];
        case 5: { // starts publishing partway through the window
            const appearAt = Math.floor(n * 0.4);
            if (i < appearAt) return undefined;
            return [[now + 1000 - tick, "W5N5", 5, 45]];
        }
        default:
            return undefined;
    }
}

// Repair-queue length per room (k) at row i — [own, remotes]. Mirrors the
// bot's "omit when both are 0" contract: returns null for "nothing queued
// this row", which the caller drops from the payload rather than storing a
// zero pair. Covers: a steady own-only backlog; both legs fluctuating
// together; a room that never has anything queued (always omitted, so its
// chart renders as one continuous gap); and a backlog that only starts
// appearing partway through the window (the real shape right after this
// field ships, same idea as demoNuk's case 5).
function demoRq(k, i, n, f) {
    switch (k) {
        case 0: { // steady own-room backlog, remotes always clear
            const own = 3 + Math.round(2 * Math.sin(i / 6));
            return own > 0 ? [own, 0] : null;
        }
        case 1: { // own and remote backlogs both drifting with overall growth
            const own = Math.max(0, Math.round(4 * f + 2 * Math.sin(i / 5)));
            const remote = Math.max(0, Math.round(6 * f + 3 * Math.sin(i / 7 + 1)));
            return own > 0 || remote > 0 ? [own, remote] : null;
        }
        case 2: // never anything queued — always omitted
            return null;
        case 3: { // backlog only starts appearing partway through the window
            const appearAt = Math.floor(n * 0.4);
            if (i < appearAt) return null;
            return [1 + ((i - appearAt) % 4), (i - appearAt) % 3];
        }
        default:
            return null;
    }
}

// Defense payload per room (k) — six rooms, six distinct posture states so
// every roomPosture/defenderSummary branch is exercised at once: quiet &
// healthy (with guard slots — one healthy, one short); a boosted attack the
// towers are winning against; towers dry with no defense plan at all (an
// empty def[] can't itself add a "defender slots short" posture reason —
// .some() on [] is vacuously false, so this room's exposed badge still
// attributes to "no armed tower" alone, while defenderSummary separately
// renders the worst defender state, "no-plan", in its own cell); a defender
// deficit stacked with no safe-mode charge and a critical defender-zone
// rampart (def[] recovers over the window, f-driven, so the bar chart has
// real shape); safe mode absorbing unarmed intruders (smAvail:0 must NOT
// read as exposed here — the active mode is the fallback); and thr dropped
// entirely (payload degradation — the caller must also drop `roles`
// alongside it, see DEGRADATION_STEPS in StatsManager.ts, so this demo row
// never teaches a shape that can't occur in the real payload). Two RCL8
// extras follow with no threat at all: one healthy, and one whose defender
// zone decays under CRITICAL_RAMPART_HITS — the state the threat board's
// "watch" line exists for. Zone hits drift gently with f so they don't look
// frozen across a range switch.
function demoThr(k, i, n, f) {
    switch (k) {
        case 0: // quiet, healthy
            return {
                h: 0, twrArmed: 3, twrTotal: 3, dps: 0, smAvail: 1,
                defRmp: Math.round(42_000_000 * (0.9 + 0.1 * f)), def: [],
            };
        case 1: // boosted attack, towers holding
            return {
                h: 4, owners: ["Kasami"], melee: 480, ranged: 300, heal: 720, boosted: 26,
                twrArmed: 3, twrTotal: 3, dps: 450, smAvail: 1,
                defRmp: Math.round(3_100_000 * (0.7 + 0.3 * f)),
                def: [{ role: "home_defender", cur: 3, des: 3 }, { role: "home_melee_defender", cur: 1, des: 1 }],
            };
        case 2: // towers dry, no defense plan at all (defenderSummary's "no-plan" — the one bad empty def[])
            return {
                h: 2, melee: 120, ranged: 0, heal: 0,
                twrArmed: 0, twrTotal: 2, dps: 0, smAvail: 1, def: [],
            };
        case 3: { // defender deficit + no safe mode + critical defender-zone rampart, recovering over the window.
            const cur = Math.max(1, Math.floor(4 * f));
            return {
                h: 6, melee: 640, ranged: 420, heal: 200, boosted: 12,
                twrArmed: 2, twrTotal: 3, dps: 300, smAvail: 0, smCd: 42000,
                defRmp: Math.round(3200 * (0.9 + 0.2 * f)),
                def: [{ role: "home_defender", cur, des: 4 }, { role: "home_melee_defender", cur: 0, des: 2 }],
            };
        }
        case 4: // safe mode active, unarmed intruders — smAvail:0 must not read as exposed
            return {
                h: 3, owners: ["Scout"], melee: 0, ranged: 0, heal: 240, boosted: 0,
                sm: 12000, smAvail: 0, smCd: 0, twrArmed: 1, twrTotal: 1, dps: 150, def: [],
            };
        case 5: // thr dropped entirely (payload degradation)
            return undefined;
        case 6: // RCL8, quiet, healthy, well-walled — the common real state
            return {
                h: 0, twrArmed: 6, twrTotal: 6, dps: 0, smAvail: 7,
                defRmp: Math.round(180_000_000 * (0.95 + 0.05 * f)), def: [],
            };
        case 7: // RCL8, no hostiles, but the defender zone decaying under the
                // critical cliff — "clear" to the bot's posture, not to a reader
            return {
                h: 0, twrArmed: 6, twrTotal: 6, dps: 0, smAvail: 6,
                defRmp: Math.round(40_000 - 37_300 * f), def: [],
            };
        default:
            return undefined;
    }
}

// Spawn structure count per room (k) — independent of demoThr, so it can
// pair a spawn-loss scenario with any combat state (or none at all): the
// dashboard must flag a spawnless room whether it's mid-raid or long quiet.
// Room 2 ("towers dry, no defense plan") is the one picked to also have lost
// its spawn — a raid that broke through the towers plausibly took the spawn
// with it — proving the highlight doesn't depend on a fresh `thr` reading.
// Storage class per room (k), only shapes the real payload can take: RCL ≤ 6
// rooms (0, 1, 4) are always an automatic outpost with no `scm`; room 2
// (RCL7, no zone at all) is a console-pinned vault — a pin beats the rampart
// latch; room 3 (RCL8, critical zone) is outpost by config override (config
// can only ever say outpost); room 5 omits `sc` like a pre-sc snapshot.
function demoSc(k) {
    switch (k) {
        case 2: return { sc: "vault", scm: "pin" };
        case 3: return { sc: "outpost", scm: "config" };
        case 5: return {};
        case 6: return { sc: "vault" };
        case 7: return { sc: "vault", scm: "pin" };
        default: return { sc: "outpost" };
    }
}

function demoSpawns(k) {
    return k === 2 ? 0 : 1;
}

// GPL (empire-wide, not per-room) state at row i. Modeled as a staircase, not
// a ramp: real GPL only advances while some room sits at EnergyLevel.HIGH
// (isPowerProcessingActive, screeps2 config.powerSpawn.ts), so gain happens
// in bursts separated by flat stretches, unlike GCL's steady climb. Also
// starts partway through the window — mirrors demoNuk's case 5 — since the
// field is new: real history will look exactly like this (a leading gap)
// until RETENTION_DAYS of collector runs catch up. Returns null before the
// field "starts publishing", which the caller drops from the row entirely
// rather than storing, exercising the null-gap path the live dashboard must
// also survive.
const GPL_LEVEL = 5;
const GPL_PT = 1000 * (GPL_LEVEL + 1) ** 2; // POWER_LEVEL_MULTIPLY * (level+1) ** POWER_LEVEL_POW
function demoGpl(i, n) {
    const appearAt = Math.floor(n * 0.25);
    if (i < appearAt) return null;
    const j = i - appearAt;
    const period = Math.max(6, Math.floor((n - appearAt) / 5)); // ~5 burst cycles across the visible span
    const burstSteps = Math.max(1, Math.floor(period * 0.3));   // processing only runs ~30% of each cycle
    const gainPerStep = 40;
    const fullCycles = Math.floor(j / period);
    const activeInPartial = Math.min((j % period) + 1, burstSteps);
    const p = Math.min(GPL_PT * 0.9, (fullCycles * burstSteps + activeInPartial) * gainPerStep);
    return { l: GPL_LEVEL, p, pt: GPL_PT };
}

// Role slots per room (k). Rooms 0 and 4 carry army_member guard rows (room
// 0: one healthy, one short) since their hostile state doesn't suppress
// remote requirements (no hostiles, and heal-only hostiles, respectively —
// see `suppressed` in defenderSummary); rooms 1-3 have combat hostiles, so
// generateSpawnManifest would suppress those rows in the real bot, and
// they're omitted here for the same reason. Room 5's thr is dropped, and
// `roles` is dropped alongside it (DEGRADATION_STEPS drops both together).
function demoRoles(k) {
    if (k === 5) return undefined;
    const base = [
        { r: "hauler", c: 3, d: 3 }, { r: "upgrader", c: 2 + k % 2, d: 3 },
        { r: "source_miner", c: 2, d: 2 }, { r: "builder", c: 1, d: 2 },
        { r: "remote_miner", rm: "E16S57", c: 1, d: 2 },
    ];
    if (k === 0) base.push({ r: "remote_hauler", rm: "E16S57", c: 3, d: 3 }, { r: "reserver", rm: "E16S57", c: 1, d: 1 });
    if (k === 1) base.push({ r: "remote_miner", rm: "E19S59", c: 1, d: 1 }, { r: "remote_hauler", rm: "E19S59", c: 2, d: 2 });
    if (k === 2) {
        base.push({ r: "remote_miner", rm: "E22S41", c: 2, d: 2 }, { r: "remote_hauler", rm: "E22S41", c: 4, d: 5 },
            { r: "keeper_hunter", rm: "E22S41", c: 1, d: 1 });
    }
    if (k === 0) {
        return [...base,
            { r: MANIFEST_GUARD_ROLE, rm: "E16S57", c: 1, d: 1 },
            { r: MANIFEST_GUARD_ROLE, rm: "E14S58", c: 0, d: 1 }];
    }
    if (k === 4) return [...base, { r: MANIFEST_GUARD_ROLE, c: 1, d: 1 }];
    return base;
}

// Snapshot-level remote threats (rt) at row i — hostiles cached in NON-owned
// rooms. One pinned case per entry, chosen to cover every branch the renderers
// and remoteEpisodes() have:
//
//   - an armed stronghold, present the whole window (never logs as an episode
//     that closes, so the "still open at the end" path gets walked);
//   - a raid that both starts AND ends mid-window, the only case that
//     exercises the episode-close path;
//   - a level-0 reserving core with h: 0 — the hostiles cell must print "0",
//     not an em dash, since "a core and no creeps" is real information;
//   - a Source Keeper room, permanently cached, which must appear in the
//     latest-snapshot table but never in the activity log;
//   - a corridor sighting with no `home` at all;
//   - an entry whose `age` runs past REMOTE_STALE_AGE_TICKS, which must render
//     de-emphasised rather than as a live reading;
//   - a dark carried stronghold (`mem: 1`, h: 0, coreLvl but NO core hits),
//     re-scouted once mid-window. Covers the "no vision" copy, fmtHits(undefined)
//     rendering as an em dash, and — since it is present every row — an episode
//     that never closes whose toTick freezes between passes and jumps on one.
//
// Returns null for "no remote hostiles cached this row", which the caller
// drops from the payload rather than storing — the bot omits `rt` on an empty
// list, which is exactly what makes hasThreatDetail() necessary.
function demoRt(i, n, f) {
    const entries = [];
    // Armed stronghold, core slowly chewed down over the window, with a fixed
    // future collapse tick so the Deploys/Expires column shows a live
    // "expires in ~Xm" countdown.
    entries.push({
        room: "E16S57", home: "E15S57", h: 4, owners: ["Invader"],
        melee: 420, ranged: 240, heal: 180,
        core: Math.round(2_000_000 * (1 - 0.35 * f)), coreLvl: 3,
        age: 2 + (i % 5),
        exp: 76680000 + Math.floor(n * 1.4) * 120,
        nd: "stronghold",
    });
    // A core still deploying — negative exp, the "before deployment" case the
    // bot commit added. Its activation tick sits past the end of the demo
    // window (deliberately never reached), so the live remote table — which
    // only ever shows the latest row — keeps reading "deploys in ~Xm" rather
    // than flashing past the transition on the very last sample. It carries
    // its level (a stronghold knows it before deploying), which is what puts
    // it on the threat board.
    const deployAtTick = 76680000 + Math.floor(n * 1.5) * 120;
    entries.push({ room: "E25S48", home: "E24S48", h: 0, coreLvl: 4, age: 3, exp: -deployAtTick });
    // A raid with a beginning and an end — the episode-close path.
    const raidFrom = Math.floor(n * 0.3), raidTo = Math.floor(n * 0.65);
    if (i >= raidFrom && i < raidTo) {
        entries.push({
            room: "E19S59", home: "E18S59", h: 3, owners: ["Kasami"],
            melee: 240, ranged: 180, heal: 90, age: 1 + (i % 3),
        });
    }
    // Level-0 reserving core: harmless, and no creeps with it.
    if (i >= Math.floor(n * 0.5)) {
        entries.push({ room: "E22S41", home: "E21S41", h: 0, core: 100_000, coreLvl: 0, age: 4 });
    }
    // SK room's standing guards — routine, and must stay out of the log.
    entries.push({
        room: "E24S44", home: "E23S44", h: 3, owners: ["Source Keeper"],
        melee: 360, ranged: 0, heal: 0, age: 1,
    });
    // Incidental corridor sighting: no home room farms this one.
    if (f > 0.8) {
        entries.push({ room: "E20S50", h: 1, owners: ["Tigga"], melee: 0, ranged: 60, heal: 30, age: 6, nd: "non-combat" });
    }
    // Cached memory of a room that has gone dark — age past the cache TTL.
    entries.push({
        room: "E28S41", home: "E27S41", h: 2, owners: ["Invader"],
        melee: 120, ranged: 0, heal: 0, age: 260 + Math.round(900 * f),
    });
    // Dark stronghold carried from the bot's Memory: no vision, so no hostile
    // detail and no core hits. One scout pass at the window's midpoint resets
    // `age`, which is what makes its episode's toTick jump exactly once.
    const lastPass = i < Math.floor(n * 0.5) ? 0 : Math.floor(n * 0.5);
    entries.push({
        room: "E31S38", home: "E30S38", h: 0, coreLvl: 5,
        age: 120 + (i - lastPass) * 40, mem: 1,
    });
    return entries.length ? entries : null;
}

// Snapshot-level army routes (ar) at row i — squads home rooms have fielded
// for other rooms, tied to the rt entries above so the Response column and the
// stronghold card have something to join on. One case per phase the
// renderers distinguish:
//
//   - E15S57 → E16S57 (the armed stronghold): an engaged, boosted squad
//     deployed in the room with one member lost — the permanent-loss case —
//     and, late in the window, a second squad forming behind it;
//   - E18S59 → E19S59 (the mid-window raid): a route that walks forming →
//     in transit → deployed over the raid's own span, so the log and the
//     latest table can disagree about its phase exactly as they would live;
//   - E27S41 → E28S41: a manual (console-spawned) squad still en route,
//     covering the `kind` field and the "in transit" word;
//   - E21S41 → E22S41: an engaged squad stuck staging at home under holdHome.
//
// Returns null for "no army exists this row", which the caller drops from the
// payload rather than storing — the bot omits `ar` on an empty list, the
// same contract as `rt`.
function demoAr(i, n, f) {
    const routes = [];
    const sq = [{ id: 4, st: "engaged", n: [0, 0, 2, 1], at: [0, 2, 0], b: 1 }];
    if (f > 0.6) sq.push({ id: 5, st: "forming", n: [1, 1, 1, 0], at: [1, 0, 0] });
    routes.push({ home: "E15S57", target: "E16S57", sq });

    const raidFrom = Math.floor(n * 0.3), raidTo = Math.floor(n * 0.65);
    if (i >= raidFrom && i < raidTo) {
        const g = (i - raidFrom) / (raidTo - raidFrom);
        routes.push({
            home: "E18S59", target: "E19S59",
            sq: [g < 0.3 ? { id: 7, st: "forming", n: [1, 1, 1, 0], at: [1, 0, 0] }
                : g < 0.5 ? { id: 7, st: "engaged", n: [0, 0, 3, 0], at: [0, 0, 3] }
                : { id: 7, st: "engaged", n: [0, 0, 3, 0], at: [0, 3, 0] }],
        });
    }
    routes.push({ home: "E27S41", target: "E28S41", kind: "manual", sq: [{ id: 9, st: "engaged", n: [0, 0, 1, 0], at: [0, 0, 1] }] });
    // Power-harvest armies: kind 'offense' at the bank room, each squad tagged
    // `pw` (harvest wave). The E45N35 route outlives
    // its bank: from 0.8n demoPh drops that bank's `lv`, so the squad reads
    // "gone" on its walk home, and from 0.9n the route itself is over.
    routes.push({
        home: "E15S57", target: "E15N5", kind: "offense",
        sq: [{ id: 21, st: "engaged", n: [0, 0, 4, 0], at: [0, 4, 0], b: 1, pw: 1 },
             { id: 22, st: "engaged", n: [0, 0, 2, 0], at: [0, 2, 0], pw: 2 }],
    });
    // A second home on the same bank — four squads in all.
    routes.push({
        home: "E18S59", target: "E15N5", kind: "offense",
        sq: [{ id: 41, st: "engaged", n: [0, 0, 3, 0], at: [0, 0, 3], pw: 1 },
             { id: 42, st: "forming", n: [2, 0, 0, 0], at: [2, 0, 0], pw: 2 }],
    });
    if (i < Math.floor(n * 0.9)) {
        const home = i >= Math.floor(n * 0.8);
        routes.push({ home: "E27S41", target: "E45N35", kind: "offense",
            sq: [{ id: 31, st: "engaged", n: [0, 0, 4, 1], at: home ? [0, 0, 4] : [0, 4, 0], pw: 2 }] });
    }
    if (i >= Math.floor(n * 0.5)) {
        routes.push({ home: "E21S41", target: "E22S41", sq: [{ id: 11, st: "engaged", n: [0, 0, 1, 1], at: [1, 0, 0], hold: 1 }] });
    }
    // A manual squad parked on a bank room — not power (it isn't offense),
    // so it must stay in the Army table.
    routes.push({ home: "E27S41", target: "E25N15", kind: "manual", sq: [{ id: 13, st: "engaged", n: [0, 0, 1, 0], at: [0, 1, 0] }] });
    // A boosted siege squad on the reserving core demoSv commits to.
    if (i >= Math.floor(n * 0.3)) {
        routes.push({ home: "E21S41", target: "E22S41", kind: "offense", sq: [{ id: 12, st: "engaged", n: [0, 0, 2, 0], at: [0, 2, 0], b: 1 }] });
    }
    // One record shared by a denial raider and a defense squad: a "denial" row and a "defense" row.
    routes.push({
        home: "E27S41", target: "E26S41", kind: "offense",
        sq: [{ id: 51, st: "engaged", k: "denial", n: [0, 0, 2, 0], at: [0, 2, 0] },
             { id: 52, st: "engaged", k: "defense", n: [0, 0, 1, 0], at: [0, 1, 0] }],
    });
    return routes.length ? routes : null;
}

// Planner verdicts (dv / sv), one per branch the Army section distinguishes:
//   - dv E16S57 covered, joined to its defense route;
//   - dv E19S59 holding, only while that raid runs;
//   - dv E24S44 undefendable with no squad sent — a verdict-only row naming
//     the home that gave up, with a retry countdown;
//   - dv E22S43 not_worth with its wait-vs-respond economy;
//   - dv E26S41 holding, joined to the defense squad of a record it shares with a denial squad;
//   - sv E22S41 core committed, joined to the offense route above;
//   - sv E25S48 awaiting deploy (the pre-activation core in demoRt);
//   - sv E31S38 above the auto-siege limit — the dark L5 stronghold;
//   - sv E20S50 boost missing, no route.
// Heap caches on the bot, never degraded, so they ride through the degraded
// stretch untouched.
function demoDv(i, n) {
    const rows = [{ rm: "E16S57", v: "covered" }];
    const raidFrom = Math.floor(n * 0.3), raidTo = Math.floor(n * 0.65);
    if (i >= raidFrom && i < raidTo) rows.push({ rm: "E19S59", v: "holding" });
    rows.push({ rm: "E24S44", v: "undefendable", uh: ["E23S44"], in: 100 - (i % 100) });
    rows.push({ rm: "E22S43", v: "not_worth", ec: [12300, 30100] });
    rows.push({ rm: "E26S41", v: "holding" });
    return rows;
}

function demoSv(i, n) {
    const rows = [
        { h: "E24S48", rm: "E25S48", k: "awaiting-deploy", in: Math.max(0, 900 - i * 3) },
        { h: "E30S38", rm: "E31S38", k: "above-bar", d: "L5" },
        { h: "E21S49", rm: "E20S50", k: "boost-missing", d: "XGHO2", in: 100 - (i % 100) },
    ];
    if (i >= Math.floor(n * 0.3)) rows.push({ h: "E21S41", rm: "E22S41", k: "core" });
    return rows;
}

// Player campaigns. E33S31 has three lanes whose weakest barrier falls in steps,
// one per vision (every 50 rows here), while its best lane ratio climbs; E19S53
// is paused on a safe mode with a no-seat lane beside it; E31S35 and E27S41 are in cleanup with an open and a walled controller; E36S29 is a fresh assess
// with no lanes yet; E28S33 ended. Never degraded, like dv / sv.
function demoPc(i, n) {
    const vision = Math.floor(i / 50);
    const rows = [
        {
            tg: "E33S31", ow: "Marauder", va: (i % 50) * 120,
            rg: [24, 11, 0], wb: [21000000 - vision * 1700000, 22, 31], ke: 9, sm: [2, 0], cl: 14, rp: 120, te: Math.max(0, 180000 - vision * 40000),
            ln: [
                ["E24S48", "pair", Math.round((0.18 + vision * 0.06) * 100) / 100, null, 0, 0, 807400, 2, [48, 32, 21000000 - vision * 1700000]],
                ["E30S38", "trio", 0.31, null, 0, 0, 3144500, 3, [12, 40, null]],
                ["E21S49", null, null, "no-seat", 0, 0, null, null, null],
            ],
            nf: { h: "E24S48", b: 807400, l0: 34300000, l1: 32500000 - vision * 100000, o: 1, t: Math.max(0, 1200 - i * 10) },
            cp: { n: 120, s: 300 },
            nc: { l: 1, r: ["E33S30", "towers"], s: [["E32S31", 1, null], ["E34S31", 0, 400], ["E33S30", 0, null], ["E33S32", 1, 150]] },
            sp: { wv: { e: 41000 + vision * 2000, c: { XGHO2: 240 } }, dn: 7800 + vision * 450 },
        },
        {
            tg: "E19S53", ow: "BigCatCat", va: (i % 50) * 120,
            rg: [30, 8, 0], wb: [15000000, 14, 3], ke: 6, sm: [7, 0], te: 412000, ta: 1,
            ln: [["E24S48", "pair", null, "safe-mode", 0, 1, null, null, null], ["E21S41", "quad", 0.4, "boosts", 0, 0, 120000, 4, [20, 30, 15000000]]],
            cp: {},
        },
        { tg: "E36S29", ow: "Drifter", va: 4000, ln: [] },
        {
            tg: "E31S35", ow: "Holdout", va: (i % 50) * 120, rg: [18, 6, 0], ke: 0, cl: 0, sm: [0, 0],
            ct: [8, Math.max(0, 420000 - i * 6000), Math.max(0, 1000 - (i * 120) % 1000), 1], ln: [["E24S48", null, null, "cleanup", 0, 0, null, null, null]],
        },
        {
            tg: "E27S41", ow: "Walled", va: 3000, rg: [26, 9, 0], ke: 0, cl: 0, sm: [0, 0],
            ct: [6, 84000, 0, 0], ln: [["E24S48", null, null, "cleanup", 0, 0, null, null, null]],
        },
    ];
    if (i >= Math.floor(n * 0.5)) {
        rows[0].sm = [1, Math.max(0, 15000 - (i - Math.floor(n * 0.5)) * 120)];
        rows[0].ln[0][3] = "safe-mode";
    }
    if (i >= Math.floor(n * 0.2)) {
        rows.push({ tg: "E28S33", ow: "Squatter", oc: "unclaimed", ln: [] });
    }
    return rows;
}

// Remote energy ledger. Mature routes swing their window between 10,500 and
// 12,000 ticks the way the bot's bucketed ring does, so the "mature" cutoff is
// exercised; E24S48 is only booked partway through (a young row that ramps up
// to mature), and E30S38 is a fresh colony with spend and no income yet.
function demoRl(i, f) {
    const swing = 12000 - (i * 97) % 1500;
    const rows = [
        { h: "E15S57", rm: "E16S57", in: Math.round(swing * 14.2), out: Math.round(swing * 3.1), ct: Math.round(swing * 5), w: swing },
        { h: "E18S59", rm: "E19S59", in: Math.round(swing * 5.4), out: Math.round(swing * 7.9), ct: Math.round(swing * 3), w: swing },
        { h: "E21S41", rm: "E22S41", in: Math.round(swing * 17.8), out: Math.round(swing * 4.6), ct: Math.round(swing * 11), w: swing },
    ];
    if (f > 0.25) {
        const w = Math.min(12000, Math.round((f - 0.25) * 16000));
        rows.push({ h: "E24S48", rm: "E25S48", in: Math.round(w * 6.5), out: Math.round(w * 9.0), ct: Math.round(w * 6), w });
    }
    rows.push({ h: "E30S38", rm: "E31S38", in: 0, out: Math.round(Math.min(swing, 2400) * 5), ct: Math.round(Math.min(swing, 2400) * 2), w: Math.min(swing, 2400) });
    return rows;
}

// Per-room power stock (pw): [storage, terminal, power spawn, processing 0|1].
// Only the first two rooms hold power, and only from the window's midpoint —
// a room with no power spawn and no power in store publishes no `pw` at all,
// and a snapshot where NO room does predates the field entirely. That first
// half is the blank left edge the stock chart must draw instead of a zero
// line, and it is the only way to see it in a browser.
function demoPw(k, i, n, f) {
    if (i < Math.floor(n * 0.5) || k > 1) return null;  // see synthDemo's prePower note
    const g = (i - Math.floor(n * 0.5)) / (n - Math.floor(n * 0.5));
    // k === 0 owns a power spawn and is processing; k === 1 is a vault holding
    // stray power with no spawn, which must read as NOT processing.
    return k === 0
        ? [Math.round(4000 + 26000 * g), 2000, Math.round(80 * (1 - g)), 1]
        : [Math.round(1500 * g), 0, 0, 0];
}

// Every power hauler, grouped by bank room (ph). E15N5's are still spawning
// for the first stretch, then out on the road, with the bank live (`lv`).
// E45N35 is the bank our own squad finishes at 0.8n: the intel record goes,
// `lv` with it, and the row becomes the loot leg home — the sequence `lv`
// exists to mark.
function demoPh(i, n) {
    const rows = [{ rm: "E15N5", hl: i > Math.floor(n * 0.6) ? [2, 2400, 890] : [2, 0, 0], lv: 1 }];
    rows.push(i < Math.floor(n * 0.8)
        ? { rm: "E45N35", hl: [2, 1200, 640], lv: 1 }
        : { rm: "E45N35", hl: [2, 5200, 760] });
    return rows;
}

// Op log (ops), one row per branch the tables distinguish: power E15S57 -> E15N5
// boosted and still open, E27S41 -> E45N35 finished loot-only (no `c`), E18S59 ->
// E20N10 open with spend booked and nothing delivered (no yield); deposit
// E21S41 -> E20S40 open hauling two types, E23S44 -> E22S43 finished,
// E21S49 -> E20S50 open with nothing delivered. Never degraded, like `dpo`.
function demoOps(tick) {
    return [
        { k: "power", h: "E27S41", rm: "E45N35", s: tick - 9000, e: tick - 6200, en: 7400, g: { power: 3100 } },
        { k: "deposit", h: "E23S44", rm: "E22S43", s: tick - 7000, e: tick - 3100, en: 9100, g: { biomass: 2600 } },
        { k: "power", h: "E15S57", rm: "E15N5", s: tick - 3400, en: 41000, g: { power: 5200 }, c: { XUH2O: 1200, XGHO2: 600, XLHO2: 900 } },
        { k: "deposit", h: "E21S41", rm: "E20S40", s: tick - 2400, en: 10400, g: { silicon: 1800, mist: 450 } },
        { k: "deposit", h: "E21S49", rm: "E20S50", s: tick - 600, en: 3200, g: {} },
        { k: "power", h: "E18S59", rm: "E20N10", s: tick - 500, en: 6100, g: {}, c: { XUH2O: 300 } },
        { k: "mineral", h: "E23S44", rm: "E24S44", s: tick - 8200, e: tick - 2600, en: 5200, g: { H: 4100 } },
        { k: "mineral", h: "E23S44", rm: "E24S44", s: tick - 1400, en: 2300, g: { H: 900 } },
        { k: "mineral", h: "E23S44", rm: "E23S43", s: tick - 1100, en: 3100, g: { O: 1400 } },
    ];
}

// Paused minerals (mp): one far deadline in a home with mineral ops, one already due in a home with none.
function demoMp(tick) {
    return [
        { h: "E23S44", rm: "E25S44", m: "H", y: 0.0125, at: tick + 38000 },
        { h: "E27S41", rm: "E26S41", m: "O", y: 0, at: tick - 60 },
    ];
}

// Dropped remotes (dr): a CPU drop with a net, a CPU drop of a young ledger, a negative-net drop.
function demoDr(tick) {
    return [
        { h: "E23S44", rm: "E22S44", t: tick - 21000, n: 0.42 },
        { h: "E27S41", rm: "E28S41", t: tick - 9500 },
        { h: "E21S49", rm: "E21S48", t: tick - 1200, n: -0.87, c: "net" },
    ];
}

// Open deposit ops (dpo): E21S41 and E21S49 running. Always published and never degraded, like `pba`.
function demoDpo(tick) {
    return [
        { h: "E21S41", rm: "E20S40", t: "silicon", s: tick - 2400 },
        { h: "E21S49", rm: "E20S50", t: "biomass", s: tick - 600 },
    ];
}

// One contiguous stretch mid-window where the published payload outgrew its
// budget and DEGRADATION_STEPS[0] fired, dropping roles/thr/rt/ar together
// across the WHOLE snapshot — which is how the bot actually degrades, and the
// only thing that makes either activity log report coverage below 100%. Kept
// away from both ends: the first row feeds renderTiles' creep delta and the
// last row is `latest`, which every latest-snapshot section reads.
//
const degradedRow = (i, n) => i >= Math.floor(n * 0.45) && i < Math.floor(n * 0.52);

// ?demo=degraded strips the NEWEST row's threat detail, which the mid-window
// stretch above deliberately cannot do. That reaches the branches that need
// `latest` itself to be degraded — the remote table's two empty states, and
// the one that matters most: the threat board must headline "no threat data"
// rather than anything that reads like an all-clear (empireVerdict.degraded).
export function degradeLatest(rows) {
    if (!rows.length) return rows;
    const last = { ...rows.at(-1), rooms: {} };
    for (const [name, room] of Object.entries(rows.at(-1).rooms)) {
        const { thr, roles, ...rest } = room;
        last.rooms[name] = rest;
    }
    delete last.rt;
    delete last.ar;
    delete last.rl;
    // ph rides the same degradation step; `pba` does NOT and must survive,
    // or the section reads "gate off"/"nothing out" instead of "degraded away".
    delete last.ph;
    return [...rows.slice(0, -1), last];
}

export function synthDemo(rangeHours, maxPoints) {
    // The last two are RCL8 extras with no threat at all (see demoThr 6/7), so
    // the "N rooms clear" paths have something to fold.
    const roomNames = ["E15S57", "E18S59", "E21S41", "E21S55", "E23S44", "E27S41", "E19S54", "E22S42"];
    // Per-room fill band for the boosts matrix — spans empty/low/mid/high/full,
    // last room deliberately empty (mirrors a freshly-claimed room with no stock at all).
    const fillFrac = [0.08, 0.92, 0.45, 0.68, 0.28, 0, 0.8, 0.55];
    // Per-room RCL trajectory over the visible window: starting {level, progress},
    // total points gained by the last row, and an oscillation so the rate chart
    // has real shape (same reasoning as the gcl series below). E18S59 is seeded
    // just short of its level-6 threshold so it levels up partway through the
    // window; E21S55 starts already at level 8 (maxed, no next-level pt).
    // oscAmp is capped well under (totalGain / maxPoints) * oscPeriod — the
    // point where the oscillation's slope would exceed the trend's and the
    // rate would dip negative — so RCL/tick stays positive at every range,
    // including 21d where n hits the maxPoints ceiling and the trend is weakest.
    const rclSpecs = [
        { level: 5, progress: 300000, totalGain: 350000, oscAmp: 3500, oscPeriod: 9 },
        { level: 6, progress: 2100000, totalGain: 500000, oscAmp: 4000, oscPeriod: 7 },
        { level: 7, progress: 800000, totalGain: 300000, oscAmp: 2800, oscPeriod: 8 },
        { level: 8, progress: 5000000, totalGain: 200000, oscAmp: 1400, oscPeriod: 6 },
        { level: 4, progress: 150000, totalGain: 200000, oscAmp: 2300, oscPeriod: 10 },
        { level: 6, progress: 400000, totalGain: 250000, oscAmp: 3200, oscPeriod: 11 },
        { level: 8, progress: 0, totalGain: 300000, oscAmp: 1800, oscPeriod: 7 },
        { level: 8, progress: 0, totalGain: 150000, oscAmp: 1200, oscPeriod: 9 },
    ];
    const now = Date.now();
    const n = Math.min(maxPoints, rangeHours * 6);
    const rows = [];
    for (let i = 0; i < n; i++) {
        const f = i / n;
        const degraded = degradedRow(i, n);
        const date = new Date(now - (n - i) * (rangeHours / n) * 3600e3);
        const rooms = {};
        roomNames.forEach((name, k) => {
            const frac = fillFrac[k];
            const spec = rclSpecs[k];
            const nuk = demoNuk(k, i, n, f);
            const nukes = demoNukes(k, i, n);
            const rq = demoRq(k, i, n, f);
            const pw = demoPw(k, i, n, f);
            const roles = degraded ? null : demoRoles(k);
            const thr = degraded ? undefined : demoThr(k, i, n, f);
            const gained = spec.totalGain * f + spec.oscAmp * Math.sin(i / spec.oscPeriod + k);
            rooms[name] = {
                rcl: advanceRcl(spec.level, spec.progress, Math.max(0, gained)),
                upw: Math.max(0, (spec.totalGain / n + (spec.oscAmp / spec.oscPeriod) * Math.cos(i / spec.oscPeriod + k)) / 120),
                sp: demoSpawns(k),
                ...demoSc(k),
                e: 1200 + Math.round(600 * Math.sin(i / 5 + k)), ec: 1800,
                se: 200000 + f * 80000 + 20000 * Math.sin(i / 9 + k), te: k * 40000,
                q: (i + k) % 9,
                ...(roles ? { roles } : {}),
                ...(thr ? { thr } : {}),
                lab: k === 0
                    ? { s: "reaction", o: "XGH2O",
                        i1: ["GH2O", Math.round(3000 * (1 - f))], i2: ["X", Math.round(2800 * (1 - f))],
                        ot: Math.round(2500 * f), cd: i % 10, lc: [2, 4, 0] }
                    : k === 1 ? { s: "boost", lc: [2, 4, 2] } : { s: "idle", lc: [0, 0, 0] },
                // spread across several purposes/tiers so the boosts matrix shows the
                // full ramp; compounds all-zero for the last room to exercise the
                // all-zero row, but with trace raw stock (below MIN_RAW_STOCK) to
                // exercise the "raw under 100" grey state.
                bst: frac === 0 ? { OH: 60, X: 12 } : {
                    UH: Math.round(3000 * frac), UH2O: Math.round(1000 * frac * 0.6),
                    KO: Math.round(3000 * Math.min(1, frac * 1.1)), KHO2: Math.round(1000 * frac * 0.5),
                    LO: Math.round(3000 * frac * 0.9), LHO2: Math.round(1000 * frac * 0.4),
                    GO: Math.round(3000 * frac * 0.7),
                    ZO: Math.round(3000 * frac), ZHO2: Math.round(1000 * frac * 0.3),
                    KH: Math.round(3000 * frac * 0.5),
                    LH: Math.round(3000 * frac * 0.6),
                    GH2O: Math.round(1000 * frac * frac),
                    OH: Math.round(11000 * frac),
                    X: Math.round(21000 * frac * 0.8),
                    G: Math.round(500 * frac), // present in bst but absent from bmax below — exercises "no max" chip
                },
                ...(nuk ? { nuk } : {}),
                ...(nukes ? { nukes } : {}),
                ...(rq ? { rq } : {}),
                ...(pw ? { pw } : {}),
            };
        });
        const gpl = demoGpl(i, n);
        const rt = degraded ? null : demoRt(i, n, f);
        const ar = degraded ? null : demoAr(i, n, f);
        const rl = degraded ? null : demoRl(i, f);
        // The first quarter of the window predates the power fields entirely —
        // snapshots the collector stored before it began persisting them. That
        // is the only way to see the chart's blank left edge, and the only way
        // to tell it apart from the stretch that follows, where `pba` is
        // present and no room holds power: a genuine empire-wide zero.
        const prePower = i < Math.floor(n * 0.25);
        const ph = degraded || prePower ? null : demoPh(i, n);
        rows.push({
            ts: { toDate: () => date }, date, tick: 76680000 + i * 120,
            // mild oscillation on top of the upward trend so the GCL/tick chart
            // has real shape in demo mode, and a steeper trend than the live
            // shard's so the ETA lands in a legible few-day range rather than
            // months. Phased on row index (not wall-clock time) so the cycle
            // count scales with n like every other synthetic series here,
            // instead of aliasing once 500 samples must cover 30 days.
            gcl: { l: 9, p: 6000000 + f * 6000000 + 60000 * Math.sin(i / 6), pt: 48032810 },
            ...(gpl ? { gpl } : {}),
            cpu: { u: 20 + 8 * Math.sin(i / 7), l: 110, b: Math.min(10000, 6000 + i * 40) },
            cr: 323000000 + i * 9000,
            rooms,
            ...(rt ? { rt } : {}),
            ...(ar ? { ar } : {}),
            ...(rl ? { rl } : {}),
            ...(ph?.length ? { ph } : {}),
            dv: demoDv(i, n),
            sv: demoSv(i, n),
            pc: demoPc(i, n),
            // Always published and never degraded — that is the whole point of
            // the scalar, so it stays outside the `degraded` branch above. It
            // is absent only in the pre-power stretch, where the bot had no
            // such field at all.
            ...(prePower ? {} : { pba: 1 }),
            ...(prePower ? {} : { dpo: demoDpo(76680000 + i * 120), ops: demoOps(76680000 + i * 120), mp: demoMp(76680000 + i * 120), dr: demoDr(76680000 + i * 120) }),
            bmax: {
                UH: 3000, UH2O: 1000, XUH2O: 500,
                KO: 3000, KHO2: 1000,
                LO: 3000, LHO2: 1000,
                GO: 3000,
                ZO: 3000, ZHO2: 1000,
                KH: 3000, KH2O: 1000,
                LH: 3000,
                GH2O: 1000,
                OH: 11000, X: 21000,
                // G intentionally omitted — no configured max, shows the outline chip
            },
        });
    }
    return rows;
}

// Problem-log rows for ?demo=1: a fresh error with a creep, an older warning with only a room, and a stale one
// that has recurred across a global reset (prevN > 0), so every cell variant renders.
export function demoProblems(nowMs) {
    const HOUR = 3600e3;
    return {
        entries: [
            { id: "d1", k: "e", s: "Error running role \"remote_hauler\" for creep remote_hauler_E1N1_42", m: "[BotError] source is missing",
              n: 12, prevN: 0, epochN: 12, total: 12, f: 76_000_100, l: 76_000_900, fMs: nowMs - 2 * HOUR, lMs: nowMs - 5 * 60e3,
              rm: "W1N1", cr: "remote_hauler_E1N1_42", ro: "remote_hauler",
              st: "at runHauler (main.js:1:1)\nat roleLoop (main.js:2:2)" },
            { id: "d2", k: "w", s: "warnOnce", m: "pruneAbandonedRooms: skipped", n: 3, prevN: 0, epochN: 3, total: 3,
              f: 75_900_000, l: 75_950_000, fMs: nowMs - 30 * HOUR, lMs: nowMs - 6 * HOUR, rm: "W1N1" },
            { id: "d3", k: "e", s: "Error in Global Phase of SpawnManager", m: "TypeError: x is undefined", n: 2, prevN: 40, epochN: 2,
              total: 42, f: 75_000_000, l: 75_100_000, fMs: nowMs - 9 * 24 * HOUR, lMs: nowMs - 8 * 24 * HOUR, mg: "SpawnManager" },
        ],
    };
}
