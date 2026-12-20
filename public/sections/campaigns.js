// Player campaigns section (pc). Stronghold sieges are the Army section's.
import {
    campaignController, campaignLanes, campaignNodeCut, campaignNow, campaignNukeDecision, nodeCutRoomText, laneDecisionText, laneMeasuredText, laneTargetText, campaignRing, campaignSafeModeText, campaignSpend, campaignTargets, campaignTrend, campaigns, compact,
} from "../calc.js";
import { lineDataset, renderLine } from "../charts/core.js";
import { $, cssVar, fmtInt } from "../dom.js";
import { history, latest } from "../state.js";
import { TONE_COLOR, ticksText, toneClass } from "../ui/format.js";
import { makeBadge, roomLinkCell } from "../ui/links.js";
import { naCell, renderTable, textCell } from "../ui/table.js";
import { renderTileRow } from "../ui/tiles.js";

const SERIES = ["--series-1", "--series-2", "--series-3", "--series-4"];
const NOT_PUBLISHED = "the bot did not publish this field for this campaign yet";
const VISION_NOTE = "known only when the bot has vision of the room, about every 1000 ticks, so it changes in steps";

function nowCell(c) {
    const now = campaignNow(c);
    const td = textCell(now.text, toneClass(now.tone));
    td.title = "what the bot is doing to this campaign right now";
    return td;
}

function lanePauseBadge(pause) {
    return makeBadge(cssVar(TONE_COLOR[pause.tone] ?? TONE_COLOR.na), pause.word);
}

function lanesCell(c) {
    const lanes = campaignLanes(c);
    if (!lanes.length) return naCell("none yet", "the lanes appear at the first assess of the target");
    const td = document.createElement("td");
    td.title = "one lane per home: its squad, what decided pair or trio (the ratio belongs to the hold-in-place trio: its work over the barrier line plus repair; 1 or more holds it), why it is paused, the measured hits cut per squad life and the barrier it works";
    for (const lane of lanes) {
        const el = document.createElement("div");
        el.className = "cell-note";
        const decision = laneDecisionText(lane);
        el.append(`${[lane.home, lane.doctrine ?? "no squad", decision].filter(Boolean).join(" · ")} · `);
        el.append(lane.pause ? lanePauseBadge(lane.pause) : "fielding");
        if (lane.pause) el.title = lane.pause.explain;
        td.append(el);
        const extra = [laneMeasuredText(lane), laneTargetText(lane)].filter(Boolean);
        if (extra.length) {
            const detail = document.createElement("div");
            detail.className = "cell-note";
            detail.textContent = extra.join(" · ");
            td.append(detail);
        }
    }
    return td;
}

const perHitText = value => (value == null ? "n/a" : `${compact(value)} cr/hit`);

function nukeDecisionCell(c) {
    const decision = campaignNukeDecision(c);
    const rule = "the nuke wins when its credits per hit removed are lower than the squad's credits per net hit, or when the squad's net is 0 or less";
    if (!decision) return naCell("—", `no nuke flight and no comparison yet. ${rule}`);
    const td = document.createElement("td");
    td.title = rule;
    const { flight, nukePerHit, squadPerHit, winner } = decision;
    const lines = [];
    if (flight) {
        lines.push(`salvo ${flight.home} · line ${compact(flight.lineAtLaunch)} → ${compact(flight.lineNow)} · ${flight.opens ? "opens" : "does not open"} · vs squad net ${compact(flight.budget)} · lands in ${flight.landsIn}t`);
    }
    if (winner) {
        const compared = nukePerHit == null && squadPerHit == null ? "squad (nuke removed no hits)"
            : `nuke ${perHitText(nukePerHit)} vs squad ${perHitText(squadPerHit)} → ${winner}`;
        lines.push(`last comparison: ${compared}`);
    }
    for (const text of lines) {
        const el = document.createElement("div");
        el.className = "cell-note";
        el.textContent = text;
        td.append(el);
    }
    return td;
}

function nodeCutCell(c) {
    const cut = campaignNodeCut(c);
    if (!cut) return naCell("off", "the node cut is switched off for this campaign (siegeNodeCut in the console)");
    const td = document.createElement("td");
    td.title = "the node cut fields a boosted striker into each side room of the target so its terminal loses its terminal-node link";
    const link = cut.link == null ? "link unknown" : cut.link ? "target connected" : "target cut off";
    const head = document.createElement("div");
    head.textContent = `on · ${link}`;
    td.append(head);
    if (cut.refusal) {
        const el = document.createElement("div");
        el.className = "cell-note";
        el.append(`${cut.refusal.room} · `, makeBadge(cssVar(TONE_COLOR[cut.refusal.tone] ?? TONE_COLOR.na), `refused: ${cut.refusal.word}`));
        el.title = cut.refusal.explain;
        td.append(el);
    }
    for (const room of cut.rooms) {
        const el = document.createElement("div");
        el.className = "cell-note";
        el.textContent = `${room.room}: ${nodeCutRoomText(room, ticksText)}`;
        td.append(el);
    }
    return td;
}

function numberCell(value, why) {
    if (value == null) return naCell("—", `${why ?? NOT_PUBLISHED}`);
    const td = textCell(compact(value));
    td.title = VISION_NOTE;
    return td;
}

function weakestBarrierCell(c) {
    const td = numberCell(c.wb?.[0]);
    if (c.wb) {
        const el = document.createElement("div");
        el.className = "cell-note";
        el.textContent = `at ${c.wb[1]},${c.wb[2]}`;
        td.append(el);
    }
    return td;
}

function ringCell(c) {
    const ring = campaignRing(c);
    if (!ring) return naCell("—", NOT_PUBLISHED);
    const td = textCell(`${ring.ramparts} ramparts · ${ring.walls} walls${ring.open ? " · open approach" : ""}`);
    td.title = "barrier counts of the target's ring, and whether an approach is left open";
    return td;
}

function safeModeCell(c) {
    const text = campaignSafeModeText(c);
    if (text == null) return naCell("—", NOT_PUBLISHED);
    return textCell(text, c.sm[1] > 0 ? toneClass("serious") : undefined);
}

function repairCell(c) {
    if (c.rp == null) return naCell("—", "the defender's repair rate is measured from the pair's step-outs; none yet");
    const td = textCell(`${compact(c.rp)} hits/tick`);
    td.title = "hits the defender regains per tick while nobody dismantles, measured from step-outs";
    return td;
}

function trackText(label, t) {
    const boosts = t.boosts.map(([compound, units]) => ` + ${compound} ${compact(units)}`).join("");
    return `${label} ${compact(t.energy)} E${boosts}`;
}

function spendTotal(s) {
    return (s.waves?.energy ?? 0) + (s.denial ?? 0);
}

function spendCell(c) {
    const s = campaignSpend(c);
    if (!s) return naCell("—", "nothing booked yet");
    const total = spendTotal(s);
    const parts = [
        `${compact(total)} E`,
        s.waves ? trackText("waves", s.waves) : null,
        s.denial != null ? `denial ${compact(s.denial)} E` : null,
    ].filter(Boolean);
    const td = textCell(parts.join(" · "));
    td.title = [
        "lifetime totals since the campaign opened, not a window; spend booked before this deploy is not counted",
        s.waves ? `waves: ${fmtInt.format(s.waves.energy)} E` : null,
        s.denial != null ? `denial: ${fmtInt.format(s.denial)} E` : null,
    ].filter(Boolean).join("\n");
    return td;
}

function keyStructuresCell(c) {
    return c.ke == null ? naCell("—", NOT_PUBLISHED) : textCell(`${c.ke} spawns + towers`);
}

function cleanupTargetsCell(c) {
    return c.cl == null ? naCell("—", NOT_PUBLISHED) : textCell(`${c.cl} priority structures`);
}

function controllerCell(c) {
    const ct = campaignController(c);
    if (!ct) return naCell("—", NOT_PUBLISHED);
    const td = textCell(`L${ct.level} · ${ticksText(ct.downgradeTicks)} to downgrade · block ${ticksText(ct.blockedTicks)} · ${ct.open ? "open" : "walled"}`,
        ct.open ? undefined : toneClass("short"));
    td.title = "the target controller at the last vision: level, ticks until it downgrades, ticks of upgrade block left, and whether a tile beside it is reachable for the attacker";
    return td;
}

function targetEnergyCell(c) {
    if (c.te == null) return naCell("—", NOT_PUBLISHED);
    return c.ta ? textCell(`${compact(c.te)} · armed creep present`, toneClass("na")) : textCell(compact(c.te));
}

function visionAgeCell(c) {
    return c.va == null ? naCell("—", NOT_PUBLISHED) : textCell(ticksText(c.va), c.va > 2000 ? toneClass("short") : undefined);
}

const CAMPAIGN_COLUMNS = [
    { key: "target", label: "Target", primary: true, sort: c => c.tg, cell: c => roomLinkCell(c.tg) },
    { key: "owner", label: "Owner", sort: c => c.ow, cell: c => textCell(c.ow) },
    { key: "now", label: "Now", hint: "what the bot is doing to this campaign right now", cell: nowCell },
    { key: "lanes", label: "Lanes", hint: "one lane per home: its squad, what decided pair or trio, pause, measured net and target", cell: lanesCell },
    { key: "nuke", label: "Nuke vs squad", hint: "the fired salvo and the last credits-per-hit comparison of the nuke against the squad", cell: nukeDecisionCell },
    { key: "nodeCut", label: "Node cut", hint: "whether the node cut is on, whether the target's terminal is still connected, the room that blocks the cut and per side room the striker and when the node is active again", cell: nodeCutCell },
    { key: "ring", label: "Ring", tier: 3, cell: ringCell },
    { key: "weakest", label: "Cheapest line", hint: `hits summed over every line from outside to the nearest spawn or tower, at its first barrier; equals the weakest cover rampart once the ring is open — ${VISION_NOTE}`, sort: c => c.wb?.[0], cell: weakestBarrierCell },
    { key: "energy", label: "Target energy", hint: `owner energy in spawns, extensions, storage, terminal, links and containers at the last vision; a reading taken with an armed creep in the room is marked and not trusted by the bot — ${VISION_NOTE}`, sort: c => c.te, cell: targetEnergyCell },
    { key: "keys", label: "Key structures", tier: 3, hint: "hostile spawns plus towers", sort: c => c.ke, cell: keyStructuresCell },
    { key: "cleanup", label: "Cleanup targets", tier: 3, hint: "hostile priority structures the cleanup dismantler takes", sort: c => c.cl, cell: cleanupTargetsCell },
    { key: "controller", label: "Controller", hint: "level, ticks to downgrade, upgrade block left and whether an attacker can reach it", cell: controllerCell },
    { key: "safeMode", label: "Safe mode", hint: "charges left and ticks of active safe mode", cell: safeModeCell },
    { key: "repair", label: "Repair", tier: 3, hint: "measured defender repair rate", sort: c => c.rp, cell: repairCell },
    { key: "spend", label: "Spend", sort: c => { const s = campaignSpend(c); return s ? spendTotal(s) : null; }, hint: "what the campaign has cost us: body and boost energy of the waves, denial raiders, boost compounds; lifetime totals since siege() opened it", cell: spendCell },
    { key: "vision", label: "Vision age", tier: 3, hint: "ticks since the bot last saw the target room", sort: c => c.va, cell: visionAgeCell },
];

function campaignTiles(list) {
    const active = list.filter(c => c.oc == null);
    const tiles = [{
        label: "Active campaigns", value: String(active.length),
        delta: list.length > active.length ? `${list.length - active.length} finished` : active.length ? active.map(c => c.tg).join(" ") : "none",
    }];
    for (const c of list) {
        const now = campaignNow(c);
        const safe = c.sm?.[1] > 0;
        const parts = [now.text, safe ? `SAFE MODE ${ticksText(c.sm[1])} left` : null].filter(Boolean);
        tiles.push({
            label: `${c.tg} · ${c.ow}`, value: c.oc == null ? `${campaignLanes(c).length} lanes` : "ended",
            delta: parts.join(" · "),
            tone: safe ? "serious" : now.tone === "short" ? "short" : undefined,
        });
    }
    return tiles;
}

export function renderCampaignTiles() {
    const list = campaigns(latest);
    renderTileRow("campaign-tiles", list.length ? campaignTiles(list) : [{ label: "Active campaigns", value: "0", delta: "none" }]);
}

export function renderCampaignTable() {
    renderTable("campaign-table", CAMPAIGN_COLUMNS, campaigns(latest),
        { text: "no player campaigns", why: "the bot publishes pc only while a campaign exists" });
}

// Steps, not slopes: wb only changes at a vision (see campaignTrend).
function stepDataset(label, data, colorVar) {
    const ds = lineDataset(label, data, colorVar);
    Object.assign(ds, { stepped: "after", spanGaps: false, pointRadius: 0, tension: 0 });
    return ds;
}

export function renderCampaignCharts() {
    const targets = campaignTargets(history, latest);
    $("campaign-charts").hidden = !targets.length;
    if (!targets.length) return;
    const ring = [], ratio = [];
    targets.forEach((tg, i) => {
        const t = campaignTrend(history, tg);
        const color = SERIES[i % SERIES.length];
        ring.push(stepDataset(`${tg} cheapest line`, t.wb, color));
        ratio.push(stepDataset(`${tg} best lane ratio`, t.ratio, color));
    });
    renderLine("campaignRing", "c-campaign-ring", ring);
    renderLine("campaignRatio", "c-campaign-ratio", ratio);
}
