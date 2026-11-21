// Shared mutable dashboard state. Readers import the bindings directly (they are live);
// writers go through the setters at the bottom.
import { DEFAULT_RANGE, DEFAULT_SHARD } from "./calc.js";
import { OVERVIEW } from "./route.js";

export let rangeHours = DEFAULT_RANGE;

// The view, mirrored from location.hash. Every control writes the hash and
// lets onHashChange drive the state, so a bookmark, the Back button and a
// click all take exactly the same path.
export let route = { view: OVERVIEW, room: null, range: DEFAULT_RANGE, shard: DEFAULT_SHARD };

export let currentShard = DEFAULT_SHARD;

export let selectedRoom = null;

export let latest = null;

export let problems = null;     // meta/problems doc: {entries, ...}, or null before the first load

export let history = [];        // downsampled [{date, tick, gcl, gpl?, cpu, cr, rooms}]

export let historyRaw = [];     // every fetched row for the current range, un-downsampled

export let historyGaps = [];    // detectGaps(history, ...) — collection outages within `history`

// historyRaw of every shard|range viewed this page session, so returning to one
// fetches only the rows written since instead of the whole window again.
const historyCache = new Map();

export const charts = {};

// ES imports are read-only for the importer, so a module that needs to change
// one of the bindings above goes through its setter. Readers just import the
// name and always see the current value. The arrays are replaced, never
// mutated in place, so every write to shared state is one of these setters.
export const setLatest = value => { latest = value; };
export const setProblems = value => { problems = value; };
export const setHistory = value => { history = value; };
export const setHistoryRaw = value => { historyRaw = value; };
export const setHistoryGaps = value => { historyGaps = value; };
export const setRoute = value => { route = value; };
export const setSelectedRoom = value => { selectedRoom = value; };
export const setRangeHours = value => { rangeHours = value; };
export const setCurrentShard = value => { currentShard = value; };
export const historyKey = (shard, range) => `${shard}|${range}`;
export const stashHistory = (key, rows) => { if (rows.length > 0) historyCache.set(key, rows); };
export const cachedHistory = key => historyCache.get(key) ?? [];
