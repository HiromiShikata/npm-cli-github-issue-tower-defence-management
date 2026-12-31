import type {
	RateLimitQueuedWrite,
	RateLimitWriteQueue,
} from "../../repositories/issue/rateLimitWriteQueue";
import { createConsolePressedOperationQueue } from "./consolePressedOperationQueue";

const now = new Date("2026-12-29T00:00:00.000Z");

const createCountingStore = () => {
	let items: RateLimitQueuedWrite[] = [];
	const calls = { list: 0, append: 0, update: 0, remove: 0, recordsRead: 0 };
	const queue: RateLimitWriteQueue = {
		list: () => {
			calls.list += 1;
			calls.recordsRead += items.length;
			return structuredClone(items);
		},
		append: (item) => {
			calls.append += 1;
			calls.recordsRead += items.length;
			items = [...items, structuredClone(item)];
		},
		update: (item) => {
			calls.update += 1;
			calls.recordsRead += items.length;
			items = items.map((stored) =>
				stored.id === item.id ? structuredClone(item) : stored,
			);
		},
		remove: (id) => {
			calls.remove += 1;
			calls.recordsRead += items.length;
			items = items.filter((item) => item.id !== id);
		},
		deadLetter: (id) => {
			items = items.filter((item) => item.id !== id);
		},
	};
	const reset = () => {
		calls.list = 0;
		calls.append = 0;
		calls.update = 0;
		calls.remove = 0;
		calls.recordsRead = 0;
	};
	return { queue, calls, reset };
};

const createHarness = () => {
	const pressed = createCountingStore();
	const outcomes = createCountingStore();
	const dispatchCalls = new Map<string, number>();
	const queue = createConsolePressedOperationQueue({
		queue: pressed.queue,
		outcomes: outcomes.queue,
		now: () => now,
		log: () => undefined,
		dispatch: async (path) => {
			dispatchCalls.set(path, (dispatchCalls.get(path) ?? 0) + 1);
			return path === "/api/predecessor"
				? { statusCode: 503, body: { ok: false } }
				: { statusCode: 200, body: { ok: true } };
		},
	});
	return { queue, pressed, outcomes, dispatchCalls };
};

const addFailedDependents = async (
	harness: ReturnType<typeof createHarness>,
	count: number,
) => {
	await harness.queue.run("/api/predecessor", { actionId: "predecessor" });
	for (let index = 0; index < count; index += 1) {
		await harness.queue.run(`/api/dependent/${index}`, {
			actionId: `dependent-${index}`,
			predecessorActionId: "predecessor",
		});
	}
};

describe("pressed operation stale failed dependents", () => {
	// Observed: dependent dispatch calls after predecessor failure: 0.
	it("never dispatches a failed dependent across five resend ticks", async () => {
		const harness = createHarness();
		await addFailedDependents(harness, 1);
		for (let tick = 0; tick < 5; tick += 1) await harness.queue.resend();
		const calls = harness.dispatchCalls.get("/api/dependent/0") ?? 0;
		console.log("A1 dependent dispatch calls:", calls);
		expect(calls).toBe(0);
	});

	// Observed: outcome calls with 0 and 20 failed dependents: 2 and 42.
	it("does not add outcome-store calls to a fresh press when failed dependents exist", async () => {
		const measure = async (count: number) => {
			const harness = createHarness();
			await addFailedDependents(harness, count);
			harness.outcomes.reset();
			const body = { actionId: "fresh" };
			const accepted = harness.queue.accept("/api/fresh", body);
			await harness.queue.resend();
			await harness.queue.run("/api/fresh", body, accepted);
			const { list, append, update } = harness.outcomes.calls;
			return list + append + update;
		};
		const empty = await measure(0);
		const stale = await measure(20);
		console.log("A2 outcome calls (0, 20):", empty, stale);
		expect(stale).toBe(empty);
	});

	// Observed: final press outcome list calls: 1; records read by list and append: 600.
	it("bounds outcome records read per press after 300 completions", async () => {
		const harness = createHarness();
		for (let index = 0; index < 300; index += 1) {
			await harness.queue.run("/api/fresh", { actionId: `completed-${index}` });
		}
		harness.outcomes.reset();
		await harness.queue.run("/api/fresh", { actionId: "last" });
		const { list, recordsRead } = harness.outcomes.calls;
		console.log("A3 outcome list calls, records read:", list, recordsRead);
		expect(recordsRead).toBeLessThanOrEqual(100);
	});
});
