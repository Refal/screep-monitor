// Remote minerals section.
import { opRows, pausedMineralRows } from "../calc.js";
import { latest } from "../state.js";
import { mineralOpColumns, pausedMineralColumns } from "../ui/cells-ops.js";
import { renderTable } from "../ui/table.js";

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
