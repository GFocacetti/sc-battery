import React, { useEffect, useState } from 'react';
import { definePlugin, IconsModule, ToggleField } from '@steambrew/client';
import { isHidden, loadSettings, onSettingsChanged, saveSettings, setShown, settings, Settings, TOGGLES } from 'settings';
import { batteries } from 'battery';
import { getHistory, onHistoryChanged } from 'history';
import { startTopBar } from 'topbar';
import { loadLanguage, t as tr } from 'lang';

declare global {
	interface Window {
		__scb_started__?: boolean;
	}
}

// Millennium's plugin settings panel; the display switches are also above the chart
function PluginPanel() {
	const [config, setConfig] = useState<Settings>(settings());
	useEffect(() => onSettingsChanged(setConfig) as unknown as () => void, []);

	return (
		<>
			{TOGGLES.map(({ key, label }) => (
				<ToggleField key={key} label={tr(label)} checked={config[key]} onChange={(value: boolean) => saveSettings({ ...config, [key]: value })} />
			))}
			<ControllerList config={config} />
		</>
	);
}

// Every controller seen so far (connected now or with a saved history), each with a switch to show or hide it
// in the top bar. A hidden controller has nothing left to click there: this is the way to bring it back.
function ControllerList({ config }: { config: Settings }) {
	const [, refresh] = useState(0);
	useEffect(() => {
		const stop = onHistoryChanged(() => refresh((n) => n + 1));
		const timer = setInterval(() => refresh((n) => n + 1), 5000);
		return () => {
			(stop as unknown as () => void)();
			clearInterval(timer);
		};
	}, []);
	const names = new Map<string, string>();
	for (const [serial, entry] of Object.entries(getHistory())) names.set(serial, entry.name);
	for (const c of batteries()) if (!names.get(c.serial)) names.set(c.serial, c.name);
	if (!names.size) return null;
	return (
		<>
			<div style={{ margin: '18px 0 4px', fontWeight: 'bold', textTransform: 'uppercase', fontSize: '12px', color: '#8b929a' }}>{tr('Controller visibility')}</div>
			{[...names].map(([serial, name]) => (
				<ToggleField
					key={serial}
					label={name || serial}
					description={tr('Show in the top bar')}
					checked={!isHidden(config, serial)}
					onChange={(value: boolean) => setShown(serial, value)}
				/>
			))}
		</>
	);
}

// Right after Steam starts the backend may not answer yet: retry until it does
async function loadSettingsWhenReady() {
	for (let attempt = 0; attempt < 30; attempt++) {
		try {
			return await Promise.race([loadSettings(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))]);
		} catch {
			await new Promise((r) => setTimeout(r, 2000));
		}
	}
	return settings();
}

export default definePlugin(async () => {
	if (!window.__scb_started__) {
		window.__scb_started__ = true;
		// Texts follow Steam's language: known before the indicator draws any
		loadLanguage().finally(startTopBar);
		loadSettingsWhenReady().catch((err) => console.error('[SC-Battery] settings failed', err));
	}

	return {
		title: 'SC-Battery',
		icon: <IconsModule.Settings />,
		content: <PluginPanel />,
	};
});
