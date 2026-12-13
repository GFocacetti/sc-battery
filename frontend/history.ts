import { callable } from '@steambrew/client';
import { batteries, ControllerBattery, controllerKey, setLastLevelLookup } from 'battery';

// Per controller (by serial number): the level readings and the connection sessions.
// A sample is [time ms, level 0-100, charging 0/1, 1 when the level is one of four steps (Xbox Wireless Adapter)]; a session is [connected ms, disconnected ms or 0 while connected].
export type Sample = [number, number, number] | [number, number, number, number];

export interface ControllerHistory {
	name: string;
	samples: Sample[];
	sessions: [number, number][];
	// Periods with a game running while the controller was connected: [start ms, end ms or 0 while playing]
	play: [number, number][];
	// Last time the controller was seen connected, saved every few minutes: closes a session left open when Steam quits
	seen: number;
}

export type History = Record<string, ControllerHistory>;

const KEEP_MS = 31 * 24 * 60 * 60 * 1000;
const SAVE_DELAY_MS = 15_000;
const SEEN_EVERY_MS = 5 * 60 * 1000;
const STABLE_MS = 15_000;
// A 100% between two levels this close (in %) is Steam's placeholder, not a reading
const PEAK_RANGE = 5;
// A battery drains a few % at a time: a 100% followed in the same connection by a level more than this
// lower (100% -> 25%) was a placeholder too, however long it lasted
const DROP_RANGE = 20;
// A 100% (not charging), waiting for the next level to tell whether it was real
const held = new Map<string, Sample>();

const historyGet = callable<[], string>('scb_history_get');
const historySave = callable<[{ json: string }], boolean>('scb_history_save');

let history: History = {};
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
// Per controller, a new level waiting to hold for STABLE_MS before it is recorded
const pending = new Map<string, Sample>();

export const getHistory = () => history;

// Deletes a controller's whole history; if it connects again it starts a new one
export function deleteHistory(serial: string) {
	delete history[serial];
	pending.delete(serial);
	held.delete(serial);
	changed();
}

export function onHistoryChanged(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function parse(raw: unknown): History {
	try {
		let value = JSON.parse(String(raw ?? ''));
		// A JSON object sent back as a quoted string decodes to the string first
		if (typeof value === 'string') value = JSON.parse(value);
		if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
		const result: History = {};
		for (const [serial, entry] of Object.entries<any>(value)) {
			if (!entry || typeof entry !== 'object') continue;
			result[serial] = {
				name: String(entry.name ?? ''),
				samples: Array.isArray(entry.samples) ? entry.samples : [],
				sessions: Array.isArray(entry.sessions) ? entry.sessions : [],
				play: Array.isArray(entry.play) ? entry.play : [],
				seen: Number(entry.seen) || 0,
			};
		}
		return result;
	} catch {
		return {};
	}
}

// History saved under Steam's raw serials: the entries of one controller (an Xbox one under each connection's
// serial) become one, and the placeholder ones from before Steam signs in, with no key, are dropped. A name
// that is one of Steam's untranslated text ids ("#controller_xboxone") gives way to a real one.
function mergeByKey(saved: History): History {
	const result: History = {};
	const byTime = <T extends number[]>(a: T, b: T) => a[0]! - b[0]!;
	for (const [serial, entry] of Object.entries(saved)) {
		const key = controllerKey(serial);
		if (!key) continue;
		const name = entry.name.startsWith('#') ? '' : entry.name;
		const into = result[key];
		if (!into) {
			result[key] = { ...entry, name };
			continue;
		}
		if (!into.name || (name && entry.samples.length > into.samples.length)) into.name = name || into.name;
		into.samples = [...into.samples, ...entry.samples].sort(byTime);
		into.sessions = [...into.sessions, ...entry.sessions].sort(byTime);
		into.play = [...into.play, ...entry.play].sort(byTime);
		into.seen = Math.max(into.seen, entry.seen);
	}
	for (const [key, entry] of Object.entries(result)) {
		if (!entry.samples.length) delete result[key];
		else if (!entry.name) entry.name = key;
	}
	return result;
}

function prune(now: number) {
	const cutoff = now - KEEP_MS;
	for (const entry of Object.values(history)) {
		entry.samples = entry.samples.filter((s) => s[0] >= cutoff);
		entry.sessions = entry.sessions.filter((s) => s[1] === 0 || s[1] >= cutoff);
		entry.play = entry.play.filter((s) => s[1] === 0 || s[1] >= cutoff);
	}
}

function scheduleSave() {
	if (saveTimer) return;
	saveTimer = setTimeout(() => {
		saveTimer = undefined;
		historySave({ json: JSON.stringify(history) }).catch((err) => console.error('[SC-Battery] history save failed', err));
	}, SAVE_DELAY_MS);
}

function changed() {
	listeners.forEach((l) => l());
	scheduleSave();
}

// Sessions left open by a Steam exit are closed at the last reading taken before it
function closeStaleSessions() {
	for (const entry of Object.values(history)) {
		const open = entry.sessions[entry.sessions.length - 1];
		if (open && open[1] === 0) open[1] = Math.max(open[0], entry.seen, entry.samples[entry.samples.length - 1]?.[0] ?? 0);
		const playing = entry.play[entry.play.length - 1];
		if (playing && playing[1] === 0) playing[1] = Math.max(playing[0], open?.[1] ?? 0);
	}
}

// Readings saved before levels had to hold (see record): one replaced within STABLE_MS by another
// reading of the same connection was a placeholder or a flicker, and is dropped
function dropShortReadings() {
	for (const entry of Object.values(history)) {
		entry.samples = entry.samples.filter((s, i) => {
			const next = entry.samples[i + 1];
			if (!next || next[0] - s[0] >= STABLE_MS) return true;
			return !entry.sessions.some(([start, end]) => s[0] >= start && next[0] <= (end || Infinity));
		});
	}
}

const sameSession = (entry: ControllerHistory, a: number, b: number) =>
	entry.sessions.some(([start, end]) => a >= start && b <= (end || Infinity));

// Placeholder 100% readings already saved, as a run of 100% (not charging): the levels before and after
// it are within PEAK_RANGE of each other (85% -> 100% -> 85%), or the level after it, in the same
// connection, is more than DROP_RANGE lower (100% for hours, then 25%)
function dropPlaceholderHundreds() {
	for (const entry of Object.values(history)) {
		const samples = entry.samples;
		const drop = new Set<number>();
		// (a full battery in steps drops straight to medium: that 100% was real)
		const isHundred = (s?: Sample) => !!s && s[1] === 100 && !s[2] && !s[3];
		for (let i = 0; i < samples.length; ) {
			if (!isHundred(samples[i])) {
				i++;
				continue;
			}
			let j = i;
			while (isHundred(samples[j + 1])) j++;
			const first = samples[i]!;
			const prev = samples[i - 1];
			const next = samples[j + 1];
			const peak = !!prev && prev[1] < 100 && !!next && Math.abs(next[1] - prev[1]) <= PEAK_RANGE;
			const cliff = !!next && next[1] < 100 - DROP_RANGE && sameSession(entry, first[0], next[0]);
			if (peak || cliff) for (let k = i; k <= j; k++) drop.add(k);
			i = j + 1;
		}
		if (drop.size) entry.samples = samples.filter((_, i) => !drop.has(i));
	}
}

function record(list: ControllerBattery[], now: number) {
	let dirty = false;
	const connected = new Set(list.map((c) => c.serial));
	// Any game running, Steam or not (non-Steam shortcuts count too)
	const inGame = ((window as any).SteamUIStore?.RunningApps?.length ?? 0) > 0;
	for (const c of list) {
		const entry = (history[c.serial] ??= { name: c.name, samples: [], sessions: [], play: [], seen: now });
		if (c.name && entry.name !== c.name) entry.name = c.name;
		if (now - entry.seen >= SEEN_EVERY_MS) {
			entry.seen = now;
			dirty = true;
		}
		let session = entry.sessions[entry.sessions.length - 1];
		if (!session || session[1] !== 0) {
			session = [now, 0];
			entry.sessions.push(session);
			dirty = true;
		}
		const playing = entry.play[entry.play.length - 1];
		const playOpen = !!playing && playing[1] === 0;
		if (inGame && !playOpen) {
			entry.play.push([now, 0]);
			dirty = true;
		} else if (!inGame && playOpen) {
			playing[1] = now;
			dirty = true;
		}
		// A level is kept only once it has held for a while: right after connecting Steam reports a
		// placeholder (100%) for a few seconds, and the level can flicker by 1% before settling
		const charging = c.charging ? 1 : 0;
		const last = entry.samples[entry.samples.length - 1];
		const sessionHasReading = !!last && last[0] >= session[0];
		if (sessionHasReading && last[1] === c.level && last[2] === charging) {
			pending.delete(c.serial);
			// Back to the level before a held 100%: that 100% was the placeholder
			held.delete(c.serial);
			continue;
		}
		const candidate = pending.get(c.serial);
		if (!candidate || candidate[1] !== c.level || candidate[2] !== charging) {
			pending.set(c.serial, c.steps ? [now, c.level, charging, 1] : [now, c.level, charging]);
			continue;
		}
		if (now - candidate[0] >= STABLE_MS) {
			pending.delete(c.serial);
			// Steam's placeholder 100% can last minutes or hours: a 100% (not charging) waits for the next
			// level. Back within PEAK_RANGE of the level before it, or more than DROP_RANGE below 100%, it was
			// the placeholder and is dropped; a controller disconnected while it waits drops it too
			if (candidate[1] === 100 && !charging && !c.steps) {
				if (!held.has(c.serial)) held.set(c.serial, candidate);
				continue;
			}
			const peak = held.get(c.serial);
			held.delete(c.serial);
			const real =
				candidate[1] >= 100 - DROP_RANGE &&
				(!last || last[1] >= 100 || Math.abs(candidate[1] - last[1]) > PEAK_RANGE);
			if (peak && real) entry.samples.push(peak);
			entry.samples.push(candidate);
			dirty = true;
		}
	}
	for (const [serial, entry] of Object.entries(history)) {
		const session = entry.sessions[entry.sessions.length - 1];
		if (!connected.has(serial)) {
			pending.delete(serial);
			held.delete(serial);
			const playing = entry.play[entry.play.length - 1];
			if (playing && playing[1] === 0) {
				playing[1] = now;
				dirty = true;
			}
		}
		if (!connected.has(serial) && session && session[1] === 0) {
			session[1] = now;
			// The last level is repeated at the disconnection so the line reaches the end of the session
			// (only a level read in this session: one from before would draw a level the session never had)
			const last = entry.samples[entry.samples.length - 1];
			if (last && last[0] >= session[0]) entry.samples.push(last[3] ? [now, last[1], last[2], 1] : [now, last[1], last[2]]);
			dirty = true;
		}
	}
	if (dirty) {
		prune(now);
		changed();
	}
}

// Every controller with a battery is recorded, whatever the display settings say
export async function startHistory(pollMs: number) {
	if (loaded) return;
	loaded = true;
	const saved = parse(await historyGet());
	history = mergeByKey(saved);
	if (Object.keys(saved).join() !== Object.keys(history).join()) scheduleSave();
	closeStaleSessions();
	dropShortReadings();
	dropPlaceholderHundreds();
	prune(Date.now());
	setLastLevelLookup((key) => history[key]?.samples.at(-1)?.[1]);
	const tick = () =>
		record(
			batteries().filter((c) => !c.noLevel),
			Date.now(),
		);
	tick();
	setInterval(tick, pollMs);
}
