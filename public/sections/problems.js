// Problems section: caught throws and warnings the bot published to its problem-log segment.
import { fmtDuration, newProblemCount, postmortemLine, roomHistoryUrl } from "../calc.js";
import { $, fmtInt } from "../dom.js";
import { currentShard, problems } from "../state.js";
import { roomLink, roomLinkCell } from "../ui/links.js";
import { naCell, renderTable, textCell } from "../ui/table.js";

const NEW_WINDOW_MS = 24 * 3600e3;
const MESSAGE_PREVIEW_CHARS = 140;

function ageCell(e) {
    const td = document.createElement("td");
    const ago = Date.now() - e.lMs;
    td.textContent = ago < 60000 ? "just now" : `${fmtDuration(ago)} ago`;
    td.title = `first ${new Date(e.fMs).toLocaleString()} · last ${new Date(e.lMs).toLocaleString()}`;
    return td;
}

function messageCell(e) {
    const td = textCell(e.m.length > MESSAGE_PREVIEW_CHARS ? `${e.m.slice(0, MESSAGE_PREVIEW_CHARS)}…` : e.m);
    td.title = e.st ? `${e.m}\n\n${e.st}` : e.m;
    return td;
}

function roleManagerCell(e) {
    const text = [e.ro, e.mg].filter(Boolean).join(" / ");
    return text ? textCell(text) : naCell("—", "no role or manager recorded");
}

function replayCell(e) {
    if (!e.rm) return naCell("—", "no room recorded, so there is no replay to open");
    const td = document.createElement("td");
    td.append(roomLink({
        href: roomHistoryUrl(currentShard, e.rm, e.l),
        text: "Replay",
        title: `screeps.com keeps room history for a limited window; ${e.rm} at tick ${e.l}`,
    }));
    return td;
}

function copyCell(e) {
    const td = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Copy /postmortem";
    button.title = postmortemLine(e);
    button.addEventListener("click", async () => {
        await navigator.clipboard.writeText(postmortemLine(e));
        button.textContent = "Copied";
    });
    td.append(button);
    return td;
}

function problemColumns() {
    return [
        { key: "kind", label: "Kind", primary: true, sort: e => e.k, cell: e => textCell(e.k === "e" ? "error" : "warn") },
        { key: "age", label: "Last", sort: e => e.lMs, cell: ageCell },
        { key: "total", label: "Count", sort: e => e.total, cell: e => textCell(fmtInt.format(e.total)) },
        { key: "site", label: "Site", sort: e => e.s, cell: e => textCell(e.s) },
        { key: "message", label: "Message", hint: "hover for the latest stack", cell: messageCell },
        { key: "room", label: "Room", sort: e => e.rm ?? "", cell: e => e.rm ? roomLinkCell(e.rm) : naCell("—", "no room recorded") },
        { key: "creep", label: "Creep", tier: 3, sort: e => e.cr ?? "",
          cell: e => e.cr ? textCell(e.cr) : naCell("—", "no creep recorded") },
        { key: "who", label: "Role / manager", tier: 3, cell: roleManagerCell },
        { key: "replay", label: "Replay", tier: 3, cell: replayCell },
        { key: "copy", label: "Postmortem", tier: 3, cell: copyCell },
    ];
}

export function renderProblems() {
    const entries = problems?.entries ?? [];
    const fresh = newProblemCount(entries, Date.now(), NEW_WINDOW_MS);
    $("problems-summary").textContent = entries.length === 0
        ? "Problems · none recorded"
        : `Problems · ${fresh} new in 24 h · ${entries.length} total`;
    renderTable("problems-table", problemColumns(), entries, { text: "no problems recorded" });
}
