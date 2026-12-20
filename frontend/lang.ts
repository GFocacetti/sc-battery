// Texts of the plugin in Steam's language: English, Italian; any other language shows the English ones
const ITALIAN: Record<string, string> = {
	Options: 'Opzioni',
	'Use general settings': 'Usa impostazioni generali',
	Colour: 'Colore',
	Numbers: 'Numeri',
	'Controller icons': 'Icone controller',
	Battery: 'Batteria',
	Percentage: 'Percentuale',
	'Dot colour': 'Colore del pallino',
	'Back to the LED colour set in Steam': 'Torna al colore del LED impostato in Steam',
	'Xbox Wireless Adapter, slot {n}': 'Adattatore Xbox Wireless, slot {n}',
	'Serial {n}': 'Seriale {n}',
	'Scroll to zoom': 'Usa la rotella per lo zoom',
	'Last {n} h': 'Ultime {n} h',
	'Last {n} days': 'Ultimi {n} giorni',
	'Now: {n}%': 'Ora: {n}%',
	' (charging)': ' (in carica)',
	'In game: {n}% per hour': 'In gioco: {n}% all’ora',
	'Outside games: {n}% per hour': 'Fuori dai giochi: {n}% all’ora',
	'About {n} of play left': 'Circa {n} di gioco rimasto',
	'About {n} left': 'Circa {n} rimasto',
	'Wait for more data for a more precise estimate.': 'Servono più dati per una stima più precisa.',
	'No readings yet.': 'Ancora nessuna lettura.',
	'Controller visibility': 'Visibilità controller',
	'Show in the top bar': 'Mostra nella barra in alto',
	Delete: 'Elimina',
	On: 'On',
	Off: 'Off',
	'Delete {n}?': 'Eliminare {n}?',
	'delete-controller':
		'Vengono cancellati la sua cronologia della batteria e le sue impostazioni. Se è collegato o si ricollega, ricompare nell’elenco con una cronologia nuova.',
	'Battery level not available': 'Livello della batteria non disponibile',
	'Battery level not available over a USB cable': 'Livello della batteria non disponibile col cavo USB',
	'xbox-usb-note': 'Col cavo USB il livello della batteria non si può leggere: collega il controller in Bluetooth.',
	'xbox-usb-howto':
		'Associalo nelle impostazioni Bluetooth di Windows. Con il ricevitore wireless Xbox il livello si vede a quattro gradini (vuota, bassa, media, piena). I controller Xbox One precedenti al modello 1708 (2016) non hanno il Bluetooth.',
	'Level from the Xbox Wireless Adapter: in four steps': 'Livello dal ricevitore wireless Xbox: a quattro gradini',
};

const ENGLISH: Record<string, string> = {
	'delete-controller':
		'Its battery history and its own settings are deleted. If it is connected or connects again, it comes back in the list with a new history.',
	'xbox-usb-note': "Over a USB cable the battery level can't be read: connect the controller over Bluetooth.",
	'xbox-usb-howto':
		"Pair it in Windows' Bluetooth settings. Through the Xbox Wireless Adapter the level shows in four steps (empty, low, medium, full). Xbox One controllers older than model 1708 (2016) have no Bluetooth.",
};

let language = 'english';

export async function loadLanguage() {
	try {
		language = String(await (window as any).SteamClient.Settings.GetCurrentLanguage()).replace(/^"|"$/g, '') || 'english';
	} catch {
		language = 'english';
	}
}

// The text in Steam's language, with {n} replaced by the value given
export function t(text: string, n?: string | number) {
	const found = (language === 'italian' ? ITALIAN[text] : undefined) ?? ENGLISH[text] ?? text;
	return n === undefined ? found : found.replace('{n}', String(n));
}
