// Remote economy section.
import { opRows, pausedMineralRows } from "../calc.js";
import { latest } from "../state.js";
import { fmtRate, fmtSignedRate } from "../ui/cells-economy.js";
import { mineralOpColumns, pausedMineralColumns } from "../ui/cells-ops.js";
import { renderTable } from "../ui/table.js";
import { renderTileRow } from "../ui/tiles.js";

function raidTile(raids) {
    if (raids.absent === "unknown") return { value: "—", delta: "unknown — economy detail dropped" };
    const rooms = `${raids.territoryRooms} room${raids.territoryRooms === 1 ? "" : "s"}`;
    return {
        value: `${fmtRate.format(raids.territoryRate)} /tick`,
        delta: `${rooms} · campaign scope ${fmtRate.format(raids.campaignRate)} /tick · protect ${fmtRate.format(raids.protectRate)} /tick (also in Spend)`,
    };
}

export function renderRemoteEconomyTiles(s, raids) {
    if (s.absent === "unknown") {
        const dropped = { value: "—", delta: "unknown — economy detail dropped" };
        renderTileRow("remote-economy-tiles", [
            { label: "Net energy", ...dropped },
            { label: "Income", ...dropped },
            { label: "Spend", ...dropped },
            { label: "Territory raids", ...dropped },
            { label: "Losing remotes", ...dropped },
        ]);
        return;
    }
    // Nothing counted yet is a different state from a counted zero: the tiles
    // would otherwise read "+0.0" over routes that are all still measuring.
    if (s.routes > 0 && s.counted === 0) {
        const measuring = { value: "—", delta: `all ${s.routes} route${s.routes === 1 ? "" : "s"} still measuring` };
        renderTileRow("remote-economy-tiles", [
            { label: "Net energy", ...measuring },
            { label: "Income", ...measuring },
            { label: "Spend", ...measuring },
            { label: "Territory raids", ...raidTile(raids) },
            { label: "Losing remotes", ...measuring },
        ]);
        return;
    }
    const counted = s.measuring
        ? `${s.counted} route${s.counted === 1 ? "" : "s"} · ${s.measuring} measuring, not counted`
        : `${s.counted} route${s.counted === 1 ? "" : "s"}`;
    renderTileRow("remote-economy-tiles", [
        {
            label: "Net energy", value: `${fmtSignedRate(s.netRate)} /tick`,
            delta: s.routes ? counted : "nothing booked yet",
            tone: s.netRate < 0 ? "short" : undefined,
        },
        { label: "Income", value: `${fmtRate.format(s.inRate)} /tick`, delta: "delivered home by remote haulers" },
        { label: "Spend", value: `${fmtRate.format(s.outRate)} /tick`, delta: "spawn cost of remote energy creeps" },
        { label: "Territory raids", ...raidTile(raids) },
        {
            label: "Losing remotes", value: String(s.losing.length),
            delta: s.losing.length ? s.losing.map(r => r.remote).join(" ") : "none",
            tone: s.losing.length ? "short" : undefined,
        },
    ]);
}

export function renderPausedMineralsTable() {
    const { rows, absent } = pausedMineralRows(latest);
    renderTable("paused-minerals-table", pausedMineralColumns({ withHome: true }), rows,
        absent === "unknown"
            ? { text: "unknown", why: "the snapshot has no paused mineral list: the bot predates it, or it did not fit" }
            : { text: "no remote mineral paused", why: "no remote mineral is paused for losing money; a regenerating one is not listed" });
}

export function renderMineralOpsTable() {
    renderTable("mineral-ops-table", mineralOpColumns(), opRows(latest, "mineral"),
        { text: "no mineral op logged yet", why: "no mineral miner, hauler or guard has spawned since the bot began logging mineral ops" });
}
