// Territory raids section.
import { fmtRate } from "../ui/cells-economy.js";
import { renderTileRow } from "../ui/tiles.js";

export function renderTerritoryTiles(raids) {
    if (raids.absent === "unknown") {
        const dropped = { value: "—", delta: "unknown — economy detail dropped" };
        renderTileRow("territory-tiles", [
            { label: "Territory raids", ...dropped },
            { label: "Campaign scope", ...dropped },
            { label: "Protect", ...dropped },
        ]);
        return;
    }
    const rooms = `${raids.territoryRooms} room${raids.territoryRooms === 1 ? "" : "s"}`;
    renderTileRow("territory-tiles", [
        { label: "Territory raids", value: `${fmtRate.format(raids.territoryRate)} /tick`, delta: rooms },
        { label: "Campaign scope", value: `${fmtRate.format(raids.campaignRate)} /tick`, delta: "rooms in scope of a siege campaign" },
        { label: "Protect", value: `${fmtRate.format(raids.protectRate)} /tick`, delta: "our remotes · also in Remote economy Spend" },
    ]);
}
