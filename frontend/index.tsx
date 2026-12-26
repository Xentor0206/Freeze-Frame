import { definePlugin, DropdownItem, Field, pluginConfig, Router, ToggleField } from 'millennium';
import { useEffect, useState } from 'react';
import { ArtType, DEFAULTS, Freezer, Settings } from './engine';

declare const g_PopupManager: any;
declare const SteamClient: any;

const freezer = new Freezer({
	// The same list that turns a game's PLAY button into STOP. Includes non-Steam games.
	runningAppIds: () => {
		const apps: any[] = Router?.RunningApps ?? (window as any).SteamUIStore?.RunningApps ?? [];
		return apps.map((app) => String(app.appid));
	},
	documents: () =>
		Array.from<any>(g_PopupManager?.GetPopups?.() ?? [])
			.map((popup) => popup.window ?? popup.m_popup)
			.filter((win) => win && !win.closed && win.document?.documentElement)
			.map((win) => win.document),
});

function sync() {
	try {
		freezer.sync();
	} catch (error) {
		console.error('[Freeze Frame]', error);
	}
}

const ART_TYPES: [ArtType, string][] = [
	['hero', 'Banners (heroes)'],
	['logo', 'Logos'],
	['vertical', 'Vertical grids'],
	['horizontal', 'Horizontal grids'],
	['icon', 'Icons'],
];

function status(): string {
	if (!freezer.active) return 'No game running, everything animates.';
	const count = freezer.frozenCount();
	return count ? `Game running: ${count} image(s) frozen.` : 'Game running: nothing animated on screen right now.';
}

function SettingsContent() {
	const [settings, setSettings] = useState<Settings>(freezer.settings);
	const [text, setText] = useState(status);

	useEffect(() => {
		const timer = setInterval(() => {
			setText(status());
			setSettings(freezer.settings);
		}, 1000);
		return () => clearInterval(timer);
	}, []);

	const change = (patch: Partial<Settings>) => {
		freezer.settings = { ...freezer.settings, ...patch };
		setSettings(freezer.settings);
		freezer.refresh();
		pluginConfig.set('settings', JSON.stringify(freezer.settings));
	};

	return (
		<>
			<Field label="Right now" description={text} />
			<DropdownItem
				label="What to freeze while a game runs"
				rgOptions={[
					{ data: 'all', label: 'All animated art (recommended)' },
					{ data: 'running', label: "Only the running game's art" },
				]}
				selectedOption={settings.scope}
				onChange={(option) => change({ scope: option.data })}
			/>
			<DropdownItem
				label="Frozen art shows as"
				rgOptions={[
					{ data: 'still', label: 'Still frame (recommended)' },
					{ data: 'hidden', label: 'Hidden' },
				]}
				selectedOption={settings.style}
				onChange={(option) => change({ style: option.data })}
			/>
			{ART_TYPES.map(([type, label]) => (
				<ToggleField key={type} label={`Freeze ${label.toLowerCase()}`} checked={settings[type]} onChange={(checked) => change({ [type]: checked })} />
			))}
		</>
	);
}

async function start() {
	try {
		const saved = await pluginConfig.get<string>('settings');
		if (saved) freezer.settings = { ...DEFAULTS, ...JSON.parse(saved) };
	} catch (error) {
		console.warn('[Freeze Frame] using default settings', error);
	}

	// React to game start/stop right away; the timer catches new windows and missed events.
	const lifetime = SteamClient.GameSessions.RegisterForAppLifetimeNotifications(() => {
		sync();
		setTimeout(sync, 500);
	});
	const timer = setInterval(sync, 1500);
	sync();

	return () => {
		clearInterval(timer);
		lifetime.unregister();
		freezer.dispose();
	};
}

export default definePlugin(() => {
	const started = start();

	return {
		title: 'Freeze Frame',
		icon: <span style={{ marginRight: '5px' }}>⏸</span>,
		content: <SettingsContent />,
		onDismount: () => void started.then((stop) => stop()),
	};
});
