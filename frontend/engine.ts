// Freezes animated custom artwork in Steam's UI while games run.
// No Millennium imports here, so it can be tested in a plain browser.

export type ArtType = 'hero' | 'logo' | 'vertical' | 'horizontal' | 'icon';

export type Settings = {
	/** 'all' = every animated image, 'running' = only the running game's art */
	scope: 'all' | 'running';
	style: 'still' | 'hidden';
} & Record<ArtType, boolean>;

export const DEFAULTS: Settings = {
	scope: 'all',
	style: 'still',
	hero: true,
	logo: true,
	vertical: true,
	horizontal: true,
	icon: true,
};

export interface Host {
	runningAppIds(): string[];
	/** Documents of every open Steam window (desktop, Big Picture, overlay...) */
	documents(): Document[];
}

interface Art {
	appid: string;
	type: ArtType;
}

interface Still {
	still: string;
	empty: string;
}

interface Frozen {
	url: string;
	applied: string;
	original: string;
}

const MARK = 'data-freeze-frame';
const BASE = `img[src*="customimages"], [style*="customimages"]`;
const SELECT = `${BASE}, [${MARK}]`;
const ART_URL = /\/customimages\/(\d+)(p|_hero|_logo|_icon)?\.(?:png|jpe?g|webp|gif)(?:\?|$)/i;
const BG_ART = /url\(["']?([^"')]*\/customimages\/[^"')]*)["']?\)/;
const TYPES: Record<string, ArtType> = { p: 'vertical', _hero: 'hero', _logo: 'logo', _icon: 'icon', '': 'horizontal' };

// While a game runs, custom art stays invisible until we have decided what to do with it.
// Every element we process gets a mark: "frozen" (still frame shown), "static" (not animated,
// shown as-is) or "off" (exempt by settings). Unmarked art is hidden, so freshly mounted
// artwork can never flash its animation before the still frame is ready.
const HIDE_CSS = `
img[src*="customimages"]:not([${MARK}]),
[style*="customimages"]:not([${MARK}]) {
	opacity: 0 !important;
	transition: none !important;
}
`;

export function parseArt(url: string): Art | null {
	const match = ART_URL.exec(url);
	return match ? { appid: match[1], type: TYPES[(match[2] ?? '').toLowerCase()] } : null;
}

/** Returns the MIME type if the file is animated, otherwise null. Reads only headers. */
export async function animatedType(blob: Blob): Promise<string | null> {
	const read = async (start: number, length: number) => new Uint8Array(await blob.slice(start, start + length).arrayBuffer());
	const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);
	const head = await read(0, 21);

	if (text(head.subarray(0, 4)) === 'GIF8') return 'image/gif';
	if (text(head.subarray(0, 4)) === 'RIFF' && text(head.subarray(8, 16)) === 'WEBPVP8X') {
		return head[20] & 0x02 ? 'image/webp' : null;
	}
	if (text(head.subarray(1, 4)) !== 'PNG') return null;

	// An APNG has an acTL chunk before its first IDAT chunk.
	for (let offset = 8; offset + 8 <= blob.size; ) {
		const chunk = await read(offset, 8);
		const type = text(chunk.subarray(4));
		if (type === 'acTL') return 'image/png';
		if (type === 'IDAT') break;
		offset += 12 + new DataView(chunk.buffer).getUint32(0);
	}
	return null;
}

function isBlank(frame: CanvasImageSource): boolean {
	const ctx = new OffscreenCanvas(32, 32).getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(frame, 0, 0, 32, 32);
	const pixels = ctx.getImageData(0, 0, 32, 32).data;
	for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 16) return false;
	return true;
}

/**
 * Decodes a frame without ever playing the animation. Prefers frame 0; if that is empty
 * (logos that fade in), uses a middle frame. Always returns an ImageBitmap so the caller
 * can rely on .width/.height (VideoFrames do not have those).
 */
async function extractFrame(blob: Blob, type: string): Promise<ImageBitmap | null> {
	const Decoder = (globalThis as any).ImageDecoder;
	if (!Decoder) return null;
	let decoder: any = null;
	try {
		decoder = new Decoder({ data: await blob.arrayBuffer(), type, preferAnimation: true });
		await decoder.tracks.ready;
		const first = await decoder.decode({ frameIndex: 0 });
		let frame = await createImageBitmap(first.image);
		first.image.close();

		if (isBlank(frame)) {
			await decoder.completed;
			const count: number = decoder.tracks.selectedTrack?.frameCount ?? 1;
			if (count > 1) {
				const mid = await decoder.decode({ frameIndex: Math.floor(count / 2) });
				frame.close();
				frame = await createImageBitmap(mid.image);
				mid.image.close();
			}
		}
		return frame;
	} catch {
		return null;
	} finally {
		try { decoder?.close(); } catch { /* already closed */ }
	}
}

async function makeStill(url: string): Promise<Still | null> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	const blob = await response.blob();
	const type = await animatedType(blob);
	if (!type) return null;

	const frame = (await extractFrame(blob, type)) ?? (await createImageBitmap(blob));
	const { width, height } = frame;
	const canvas = new OffscreenCanvas(width, height);
	canvas.getContext('2d')!.drawImage(frame, 0, 0);
	// Quality 1 = lossless WebP. Chrome can delay PNG encoding until the page is idle.
	const encoded = await canvas.convertToBlob({ type: 'image/webp', quality: 1 });
	frame.close();

	const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}'/>`;
	return { still: URL.createObjectURL(encoded), empty: `data:image/svg+xml,${encodeURIComponent(svg)}` };
}

/** Runs at most two jobs at once, so a game launch never causes a decode spike. */
function limiter(max: number) {
	let active = 0;
	const waiting: (() => void)[] = [];
	return async <T>(job: () => Promise<T>): Promise<T> => {
		if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
		else active++;
		try {
			return await job();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else active--;
		}
	};
}

export class Freezer {
	settings: Settings = { ...DEFAULTS };

	private observers = new Map<Document, MutationObserver>();
	private styles = new Map<Document, HTMLStyleElement>();
	private frozen = new WeakMap<Element, Frozen>();
	private stills = new Map<string, Promise<Still | null>>();
	private running: string[] = [];
	private runningKey = '';
	private limit = limiter(2);

	constructor(private host: Host) {}

	get active(): boolean {
		return this.observers.size > 0;
	}

	frozenCount(): number {
		let count = 0;
		for (const doc of this.observers.keys()) count += doc.querySelectorAll(`[${MARK}="frozen"]`).length;
		return count;
	}

	/** Matches the UI to the current state. Does nothing at all while no game runs. */
	sync(): void {
		const running = this.host.runningAppIds();
		if (!running.length) return this.stop();

		const key = [...running].sort().join();
		const changed = key !== this.runningKey;
		this.running = running;
		this.runningKey = key;

		const docs = new Set(this.host.documents());
		for (const [doc, observer] of this.observers) {
			if (docs.has(doc)) continue;
			observer.disconnect();
			this.observers.delete(doc);
			this.removeStyle(doc);
		}
		// Shows up in Steam's console, to help with bug reports.
		if (changed) console.log(`[Freeze Frame] running: ${key}, windows: ${docs.size}`);
		for (const doc of docs) {
			if (!this.observers.has(doc)) {
				this.injectStyle(doc);
				this.watch(doc);
			} else if (changed) {
				this.scan(doc);
			}
		}
	}

	/** Re-applies everything, e.g. after a settings change. */
	refresh(): void {
		this.stop();
		this.sync();
	}

	/** Puts every image back the way Steam had it. */
	stop(): void {
		for (const [doc, observer] of this.observers) {
			observer.disconnect();
			this.removeStyle(doc);
			doc.querySelectorAll<HTMLElement>(`[${MARK}]`).forEach((el) => this.thaw(el));
		}
		this.observers.clear();
		this.running = [];
		this.runningKey = '';
	}

	dispose(): void {
		this.stop();
		for (const job of this.stills.values()) job.then((s) => s && URL.revokeObjectURL(s.still));
		this.stills.clear();
	}

	private injectStyle(doc: Document): void {
		if (this.styles.has(doc)) return;
		const style = doc.createElement('style');
		style.textContent = HIDE_CSS;
		(doc.head ?? doc.documentElement).appendChild(style);
		this.styles.set(doc, style);
	}

	private removeStyle(doc: Document): void {
		const style = this.styles.get(doc);
		if (style) {
			style.remove();
			this.styles.delete(doc);
		}
	}

	private watch(doc: Document): void {
		const consider = (el: Element) => {
			if (el.matches(SELECT)) this.update(el as HTMLElement);
		};
		const observer = new MutationObserver((mutations) => {
			for (const mutation of mutations) {
				if (mutation.type === 'attributes') {
					consider(mutation.target as Element);
					continue;
				}
				mutation.addedNodes.forEach((node) => {
					if (node.nodeType !== 1) return;
					consider(node as Element);
					(node as Element).querySelectorAll<HTMLElement>(SELECT).forEach((el) => this.update(el));
				});
			}
		});
		observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'style'] });
		this.observers.set(doc, observer);
		this.scan(doc);
	}

	private scan(doc: Document): void {
		doc.querySelectorAll<HTMLElement>(SELECT).forEach((el) => this.update(el));
	}

	/** The artwork URL Steam wants this element to show (ignoring our own override). */
	private sourceOf(el: HTMLElement): string {
		if (el.tagName === 'IMG') return el.getAttribute('src') ? (el as HTMLImageElement).src : '';

		const current = el.style.backgroundImage;
		const state = this.frozen.get(el);
		if (state && current === state.applied) return state.url;
		const match = BG_ART.exec(current);
		return match ? new URL(match[1], el.ownerDocument.baseURI).href : '';
	}

	private wanted(art: Art | null): boolean {
		return !!art && this.settings[art.type] && (this.settings.scope === 'all' || this.running.includes(art.appid));
	}

	private update(el: HTMLElement): void {
		const url = this.sourceOf(el);
		const art = parseArt(url);
		const wanted = this.wanted(art);
		const state = this.frozen.get(el);

		if (state && (!wanted || state.url !== url)) this.thaw(el, !wanted);
		else if (state && this.isApplied(el, state)) return;
		if (!wanted) {
			this.mark(el, 'off');
			return;
		}

		let job = this.stills.get(url);
		if (!job) {
			job = this.limit(() => makeStill(url)).catch((error: unknown): null => {
				console.warn('[Freeze Frame] could not read', url, error);
				this.stills.delete(url);
				return null;
			});
			this.stills.set(url, job);
		}

		job.then((still) => {
			// The game may have closed, or Steam may have swapped the image, while we decoded.
			if (!this.observers.has(el.ownerDocument)) return;
			if (this.sourceOf(el) !== url || !this.wanted(art)) return;
			if (!still) {
				this.mark(el, 'static');
				return;
			}
			this.apply(el, url, this.settings.style === 'hidden' ? still.empty : still.still);
		});
	}

	private isApplied(el: HTMLElement, state: Frozen): boolean {
		const current = el.tagName === 'IMG' ? el.style.getPropertyValue('content') : el.style.backgroundImage;
		return current === state.applied;
	}

	private apply(el: HTMLElement, url: string, replacement: string): void {
		const state = this.frozen.get(el);
		if (state && state.url === url && this.isApplied(el, state)) return;

		if (el.tagName === 'IMG') {
			// CSS `content` swaps what is drawn without touching src, so Steam never notices,
			// and the hidden animation stops being decoded and redrawn.
			el.style.setProperty('content', `url("${replacement}")`, 'important');
			this.frozen.set(el, { url, original: '', applied: el.style.getPropertyValue('content') });
		} else {
			const original = el.style.backgroundImage;
			el.style.backgroundImage = original.replace(BG_ART, () => `url("${replacement}")`);
			this.frozen.set(el, { url, original, applied: el.style.backgroundImage });
		}
		el.setAttribute(MARK, 'frozen');
	}

	/** Reveals an element we are not freezing, so the hide-CSS stops applying to it. */
	private mark(el: HTMLElement, value: 'static' | 'off'): void {
		if (el.matches(BASE)) el.setAttribute(MARK, value);
		else el.removeAttribute(MARK);
	}

	private thaw(el: HTMLElement, reveal = false): void {
		const state = this.frozen.get(el);
		this.frozen.delete(el);
		if (el.tagName === 'IMG') el.style.removeProperty('content');
		else if (state && el.style.backgroundImage === state.applied) el.style.backgroundImage = state.original;
		if (reveal) this.mark(el, 'off');
		else el.removeAttribute(MARK);
	}
}
