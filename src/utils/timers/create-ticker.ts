export interface Ticker {
	readonly interval: number;
	unwatch: (this: void, tick: () => void) => void;
	watch: (this: void, tick: () => void) => void;
}

export const createTicker = (interval: number): Ticker => {
	const ticks = new Set<() => void>();

	let timer: ReturnType<typeof setInterval> | undefined;

	const tickAll = (): void => {
		if (ticks.size === 0) {
			clearInterval(timer);
			timer = undefined;

			return;
		}

		for (const tick of ticks) {
			tick();
		}
	};

	return {
		interval,
		unwatch: (tick): void => {
			ticks.delete(tick);
		},
		watch: (tick): void => {
			ticks.add(tick);

			if (timer === undefined) {
				timer = setInterval(tickAll, interval);
				timer.unref();
			}
		},
	};
};
