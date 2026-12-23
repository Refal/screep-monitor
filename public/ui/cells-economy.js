// Remote-economy columns and formatters shared by the overview section and the room view.
import { fmtDuration, LEDGER_MATURE_TICKS, observedMsPerTick, remoteLedgerRows } from "../calc.js";
import { $, fmtInt } from "../dom.js";
import { history, latest } from "../state.js";
import { ticksText } from "./format.js";
import { roomLinkCell } from "./links.js";
import { naCell, renderTable, textCell } from "./table.js";

const ECONOMY_DEGRADED_TITLE = "economy detail dropped from this snapshot (payload degradation)";

// Energy per tick, one decimal: a two-source remote tops out near 20/tick, so
// whole numbers would hide the difference between a thin and a healthy route.
export const fmtRate = new Intl.NumberFormat("en", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

export const fmtSignedRate = rate => `${rate > 0 ? "+" : ""}${fmtRate.format(rate)}`;

function economyNetCell(row) {
    if (!row.mature) {
        return naCell("measuring",
            `${fmtSignedRate(row.netRate)} /tick so far, but only ${fmtInt.format(row.w)} of ${fmtInt.format(LEDGER_MATURE_TICKS)} ticks are covered`);
    }
    const td = textCell(fmtSignedRate(row.netRate), row.netRate < 0 ? "short" : undefined);
    td.title = `${fmtInt.format(row.in)} in − ${fmtInt.format(row.out)} out over ${fmtInt.format(row.w)} ticks`;
    return td;
}

function economyUnmeasuredCell(row) {
    if (!row.mature) {
        return naCell("measuring",
            `only ${fmtInt.format(row.w)} of ${fmtInt.format(LEDGER_MATURE_TICKS)} ticks are covered`);
    }
    if (row.creepTicks === null) {
        return naCell("measuring", "the ledger still holds buckets written before the bot booked creep-ticks");
    }
    return null;
}

function economyCreepsCell(row) {
    const unmeasured = economyUnmeasuredCell(row);
    if (unmeasured) return unmeasured;
    const td = textCell(fmtRate.format(row.avgCreeps));
    td.title = `${fmtInt.format(row.creepTicks)} creep-ticks ÷ ${fmtInt.format(row.w)} ticks`;
    return td;
}

function economyNetPerCreepCell(row) {
    const unmeasured = economyUnmeasuredCell(row);
    if (unmeasured) return unmeasured;
    if (row.netPerCreep === null) return naCell("—", "no creep of this route was booked in the window");
    const td = textCell(fmtSignedRate(row.netPerCreep), row.netPerCreep < 0 ? "short" : undefined);
    td.title = `${fmtInt.format(row.in - row.out)} energy ÷ ${fmtInt.format(row.creepTicks)} creep-ticks`;
    return td;
}

// How much game time a ledger row covers, as wall time once the tick rate is known.
export function ledgerWindowCell(row, msPerTick) {
    const td = textCell(msPerTick != null ? fmtDuration(row.w * msPerTick) : `${fmtInt.format(row.w)} ticks`);
    td.title = `${fmtInt.format(row.w)} ticks`;
    return td;
}

const remoteColumn = { key: "remote", label: "Remote", primary: true, sort: r => r.remote, cell: r => roomLinkCell(r.remote) };

// Overview only: the room view lists one home's routes, so this column would
// repeat the same room on every row.
const homeColumn = { key: "home", label: "Home", hint: "the colony whose creeps farm this remote and receive its energy", sort: r => r.home, cell: r => roomLinkCell(r.home) };

function routeColumns(msPerTick) {
    return [
        { key: "in", label: "In /t",
          hint: "energy per tick remote haulers delivered to the home's storage, or to spawns and extensions before it has storage",
          sort: r => r.inRate, cell: r => textCell(fmtRate.format(r.inRate)) },
        { key: "out", label: "Out /t",
          hint: "energy per tick spent spawning this remote's miners, haulers, reservers, builders and defenders",
          sort: r => r.outRate, cell: r => textCell(fmtRate.format(r.outRate)) },
        { key: "net", label: "Net /t",
          hint: "in minus out. “measuring” = the route has not been booked for a full window yet, so a negative number is not a verdict",
          sort: r => (r.mature ? r.netRate : null), cell: economyNetCell },   // "measuring" is no verdict
        { key: "creeps", label: "Creeps",
          hint: "average energy creeps on this route over the window: the lifetimes the bot booked at spawn (1500 ticks, 600 with a CLAIM part) divided by the window",
          sort: r => (r.mature && r.avgCreeps !== null ? r.avgCreeps : null), cell: economyCreepsCell },
        { key: "netPerCreep", label: "Net /t/c",
          hint: "net energy per creep-tick, both over the same window: the lowest is the first remote to drop when CPU is short",
          sort: r => (r.mature && r.netPerCreep != null ? r.netPerCreep : null), cell: economyNetPerCreepCell },
        { key: "window", label: "Window", tier: 3,
          hint: "how much game time the in and out sums cover; a route added recently covers less than the full ring",
          sort: r => r.w, cell: r => ledgerWindowCell(r, msPerTick) },
    ];
}

export function renderRemoteEconomyTable({ rows, absent }) {
    const empty = absent === "unknown"
        ? { text: "unknown", why: ECONOMY_DEGRADED_TITLE }
        : { text: "no remote income booked yet", why: "no remote hauler has delivered and no remote creep has spawned within the ledger window" };
    renderTable("remote-economy-table",
        [remoteColumn, homeColumn, ...routeColumns(observedMsPerTick(history))], rows, empty);
}

const DROP_REASONS = {
    cpu: { label: "low CPU", why: "restored automatically once the bucket recovers, unless another home or player holds the room; remoteScaling() prints the block" },
    net: { label: "negative net", why: "never restored automatically; declare it again with addRemote" },
};

function dropReasonCell(row) {
    const reason = DROP_REASONS[row.reason];
    const td = textCell(reason.label);
    td.title = reason.why;
    return td;
}

const droppedColumns = [
    { ...homeColumn, primary: true, hint: "the colony that stopped mining this remote" },
    { ...remoteColumn, primary: false, sort: r => r.rm, cell: r => roomLinkCell(r.rm) },
    { key: "reason", label: "Reason",
      hint: "low CPU = dropped to save CPU; negative net = it cost more energy than it delivered",
      sort: r => r.reason, cell: dropReasonCell },
    { key: "netAtDrop", label: "Net /t/c at drop",
      hint: "net energy per creep-tick when the bot dropped it",
      sort: r => r.net,
      cell: r => r.net === null
          ? naCell("young ledger", "the ledger did not yet cover a full window at the drop")
          : textCell(fmtSignedRate(r.net), r.net < 0 ? "short" : undefined) },
    { key: "dropped", label: "Dropped", hint: "time since the drop",
      sort: r => r.ago,
      cell: r => (r.ago === null ? naCell("—", "the snapshot carries no tick") : textCell(`${ticksText(r.ago)} ago`)) },
];

export function renderDroppedRemotesTable({ rows, absent }) {
    const empty = absent === "unknown"
        ? { text: "unknown", why: "this snapshot carries no dropped-remote list: the bot predates it, or it did not fit the payload" }
        : { text: "no remote dropped", why: "every remote the bot dropped has been restored or declared again" };
    renderTable("dropped-remotes-table", droppedColumns, rows, empty);
}

const raidColumns = [
    { key: "room", label: "Raided room", primary: true, sort: r => r.room, cell: r => roomLinkCell(r.room) },
    { key: "kind", label: "Kind",
      hint: "territory = a free room whose rival reservation we raid; protect = one of our remotes (also in Spend); campaign = in scope of a siege campaign",
      sort: r => r.kind, cell: r => textCell(r.kind) },
    { key: "rate", label: "Spend /t",
      hint: "energy per tick spent spawning raiders for this room over the window",
      sort: r => r.rate, cell: r => textCell(fmtRate.format(r.rate)) },
    { key: "window", label: "Window", tier: 3,
      hint: "how much game time the spend covers; the bot keeps a short denial window",
      sort: r => r.w, cell: r => ledgerWindowCell(r, observedMsPerTick(history)) },
];

export function renderRaidTable({ rows, absent }) {
    const empty = absent === "unknown"
        ? { text: "unknown", why: ECONOMY_DEGRADED_TITLE }
        : { text: "no raiders spawned within the denial window", why: "no deny-squad creep has spawned recently" };
    renderTable("raid-spend-table", raidColumns, rows, empty);
}

// The selected room's own energy routes (it as the home), at the bottom of the
// room view; returns whether there were any. Hidden when the room has none —
// including when the payload dropped the ledger, so a degraded snapshot doesn't
// put an "unknown" table on every room, most of which have no remotes.
export function renderRoomRemoteEnergy(room) {
    const { rows } = remoteLedgerRows(latest, room);
    $("room-remote-energy").hidden = rows.length === 0;
    if (rows.length > 0) {
        renderTable("room-remote-economy-table",
            [remoteColumn, ...routeColumns(observedMsPerTick(history))], rows);
    }
    return rows.length > 0;
}
