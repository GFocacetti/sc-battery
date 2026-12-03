import { callable } from '@steambrew/client';
// Controller battery as Steam's own ControllerStore keeps it (the same data Big Picture shows).
// ucBatteryLevel is 0-100, bCharging is true while plugged in.

export interface ControllerBattery {
	index: number;
	serial: string;
	name: string;
	type: number;
	level: number;
	charging: boolean;
	// Colour of the controller's LED, as set in Steam ("rgb(...)"), and its place in Steam's controller order (1, 2, ...)
	led: string;
	player: number;
	// An Xbox controller on USB (cable or Xbox Wireless Adapter): Steam gives it a fake 100% and Windows no level,
	// so it shows without a battery and is left out of the history
	noLevel: boolean;
	// The level comes in four steps (Xbox Wireless Adapter), not in %
	steps: boolean;
}

// EControllerType values of the Steam Controller family (original, its second revision and the 2026 model).
// The Steam Deck's built-in controls report a battery through the system instead and are left out.
export const STEAM_CONTROLLER_TYPES = new Set([2, 3, 10]);

// The key a controller is remembered by (history, its own settings and colour). Steam's serial for an Xbox
// controller is "vendor-product-id", and the product part changes with the connection (Bluetooth, USB, Xbox
// Wireless Adapter): the same controller keeps one key without it. "Awaiting_Logon" is the placeholder Steam
// reports before signing in: no key.
export function controllerKey(serial: string): string {
	if (!serial || serial === 'Awaiting_Logon') return '';
	const parts = /^([0-9a-f]+)-[0-9a-f]+-([0-9a-f]+)$/i.exec(serial);
	return parts ? `${parts[1]}-${parts[2]}` : serial;
}

function store(): any {
	return (window as any).ControllerStore;
}

const MICROSOFT = 0x045e;
// Sony: DualShock 4 and DualSense, whose level Steam reads over USB as well as over Bluetooth
const SONY = 0x054c;

// Levels Windows knows for Bluetooth controllers (Xbox ones), refreshed from the backend
// steps: a level from the Xbox Wireless Adapter, which only knows empty, low, medium and full
// id: the Bluetooth MAC, or "xinput-N" for the adapter's slot N
interface WindowsLevel { id: string; name: string; level: number; steps?: boolean }
let windowsLevels: WindowsLevel[] = [];
const windowsBatteries = callable<[], string>('scb_windows_batteries');

// Steam gives no id that leads to Windows' device (the MAC is not exposed), so each Xbox controller is paired
// with a Windows reading once and keeps it while both stay connected. A new pairing takes the readings in the
// order they appeared; readings that appeared together go to the controller whose last recorded level is closest.
const pairs = new Map<string, string>();
const steamSince = new Map<string, number>();
const windowsSince = new Map<string, number>();
let lastLevel: (key: string) => number | undefined = () => undefined;
export function setLastLevelLookup(lookup: (key: string) => number | undefined) {
	lastLevel = lookup;
}

function pairXbox(keys: string[], now: number): Map<string, WindowsLevel> {
	const readings = windowsLevels.filter((w) => /xbox/i.test(w.name));
	const byId = new Map(readings.map((w) => [w.id, w]));
	for (const id of [...windowsSince.keys()]) if (!byId.has(id)) windowsSince.delete(id);
	for (const w of readings) if (!windowsSince.has(w.id)) windowsSince.set(w.id, now);
	for (const key of [...steamSince.keys()]) if (!keys.includes(key)) steamSince.delete(key);
	for (const key of keys) if (!steamSince.has(key)) steamSince.set(key, now);
	for (const [key, id] of [...pairs]) if (!keys.includes(key) || !byId.has(id)) pairs.delete(key);
	const taken = new Set(pairs.values());
	const free = readings.filter((w) => !taken.has(w.id)).sort((a, b) => windowsSince.get(a.id)! - windowsSince.get(b.id)!);
	const waiting = keys.filter((k) => !pairs.has(k)).sort((a, b) => steamSince.get(a)! - steamSince.get(b)!);
	for (const key of waiting) {
		if (!free.length) break;
		const first = windowsSince.get(free[0]!.id)!;
		const together = free.filter((w) => windowsSince.get(w.id) === first);
		const last = lastLevel(key);
		const pick = last === undefined ? together[0]! : together.reduce((a, b) => (Math.abs(b.level - last) < Math.abs(a.level - last) ? b : a));
		free.splice(free.indexOf(pick), 1);
		pairs.set(key, pick.id);
	}
	return new Map([...pairs].map(([key, id]) => [key, byId.get(id)!]));
}
export function startWindowsBatteries(pollMs: number) {
	const update = () =>
		windowsBatteries()
			.then((raw) => {
				let value = JSON.parse(String(raw ?? '[]'));
				// A JSON list sent back as a quoted string decodes to the string first
				if (typeof value === 'string') value = JSON.parse(value);
				windowsLevels = (Array.isArray(value) ? value : [value])
						.filter((v: any) => v && typeof v.level === 'number')
						.map((v: any, i: number) => ({ ...v, id: String(v.id ?? `${v.name}-${i}`) }));
			})
			.catch(() => {});
	update();
	setInterval(update, pollMs);
}

export function batteries(steamControllerOnly: boolean): ControllerBattery[] {
	const list: any[] = (store()?.m_controllerList ?? []).filter((c: any) => c);
	const needsWindows = (c: any) => Number(c.unVendorID) === MICROSOFT && !c.bWireless && !c.bBluetooth;
	const keyOf = (c: any) => controllerKey(String(c.strSerialNumber || `${c.unVendorID}-${c.unProductID}`));
	const paired = pairXbox(list.filter(needsWindows).map(keyOf).filter(Boolean), Date.now());
	// Player numbers follow Steam's controller order across every controller, wired ones included
	return [...list]
		.sort((a, b) => Number(a.nControllerIndex) - Number(b.nControllerIndex))
		.map((c, i) => {
			// Steam gets no level for Xbox controllers (it reports them as wired, at 100%): Windows'
			// level is used instead (see pairXbox)
			const fromWindows = needsWindows(c) ? paired.get(keyOf(c)) : undefined;
			return { c, player: i + 1, fromWindows };
		})
		// Wired controllers too when they have a real battery reading: PlayStation ones (Steam reads their level
		// over USB as well), or any that Steam reports charging or below 100%. Xbox ones on USB show without a
		// level (Steam gives them a fake 100%); other wired pads without a battery stay out
		.filter(({ c, fromWindows }) => c.bWireless || c.bBluetooth || fromWindows || Number(c.unVendorID) === SONY || Number(c.unVendorID) === MICROSOFT || !!c.bCharging || (Number(c.ucBatteryLevel) > 0 && Number(c.ucBatteryLevel) < 100))
		.filter(({ c }) => !steamControllerOnly || STEAM_CONTROLLER_TYPES.has(Number(c.eControllerType)))
		.map(({ c, player, fromWindows }) => ({
			index: Number(c.nControllerIndex),
			serial: keyOf(c),
			// A name starting with "#" is one of Steam's untranslated text ids ("#controller_xboxone"), not a name
			name: String(fromWindows?.name ?? (String(c.strName ?? '').startsWith('#') ? '' : c.strName ?? '')),
			type: Number(c.eControllerType),
			level: Math.max(0, Math.min(100, fromWindows ? fromWindows.level : Number(c.ucBatteryLevel) || 0)),
			charging: fromWindows ? false : !!c.bCharging,
			led: `rgb(${Number(c.nLEDColorR) || 0}, ${Number(c.nLEDColorG) || 0}, ${Number(c.nLEDColorB) || 0})`,
			player,
			noLevel: Number(c.unVendorID) === MICROSOFT && !c.bWireless && !c.bBluetooth && !fromWindows,
			steps: !!fromWindows?.steps,
		}))
		// Not signed in yet: Steam reports a placeholder instead of the serial, which would make a controller of its own
		.filter((c) => c.serial);
}

// What tells this controller apart, shown under its name in the options: the Bluetooth MAC of an Xbox
// controller (from Windows), the Xbox Wireless Adapter's slot, or else Steam's serial number. Steam
// itself exposes no MAC. Nothing while the controller is not connected.
export function controllerIdentity(key: string): { mac?: string; slot?: number; serial?: string } | undefined {
	const id = pairs.get(key);
	const reading = id ? windowsLevels.find((w) => w.id === id) : undefined;
	if (reading && /^[0-9a-f]{12}$/i.test(reading.id)) return { mac: reading.id.toUpperCase().match(/../g)!.join(':') };
	const slot = reading && /^xinput-(\d)$/.exec(reading.id);
	if (slot) return { slot: Number(slot[1]) + 1 };
	const c = (store()?.m_controllerList ?? []).find((c: any) => c && controllerKey(String(c.strSerialNumber || `${c.unVendorID}-${c.unProductID}`)) === key);
	return c?.strSerialNumber ? { serial: String(c.strSerialNumber) } : undefined;
}
