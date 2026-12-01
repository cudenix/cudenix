import {
	type BenchScenario,
	runBench,
	sourceOf,
	sourceVariant,
} from "../../harness";

type Lifecycle = (streams: number) => number;

type Subject = (name: string) => Lifecycle;

const FILE = "src/utils/timers/create-ticker.ts";

const SHARED_TICKER =
	"(() => { const ticker = createTicker(15000); const anchor = () => {}; ticker.watch(anchor); return (streams) => { const ticks = []; for (let i = 0; i < streams; i++) { const tick = () => i; ticks.push(tick); ticker.watch(tick); } for (let i = 0; i < streams; i++) { ticker.unwatch(ticks[i]); } return streams; }; })()";

const INTERVAL_PER_STREAM =
	"return (streams) => { const timers = []; for (let i = 0; i < streams; i++) { const tick = () => i; const timer = setInterval(tick, 15000); timer.unref(); timers.push(timer); } for (let i = 0; i < streams; i++) { clearInterval(timers[i]); } return streams; };";

const counts = (streams: number): BenchScenario<number>["inputs"] => {
	const list = Array.from({ length: 4 }, () => streams);

	return () => list;
};

await runBench<Subject, number>({
	scenarios: [
		{ inputs: counts(1), name: "1 stream open + close" },
		{ inputs: counts(64), name: "64 streams open + close" },
	],
	target: (create, scenario) => create(scenario.name),
	title: "SSE keep-alive: shared ticker vs a native interval per stream",
	variants: [
		sourceVariant("current", (root) => sourceOf(root, FILE, SHARED_TICKER)),
		sourceVariant("setInterval per stream", () => INTERVAL_PER_STREAM, {
			decided: true,
		}),
	],
});
