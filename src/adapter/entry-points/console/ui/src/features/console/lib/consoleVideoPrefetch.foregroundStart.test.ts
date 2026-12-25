import {
	prefetchAttachmentVideos,
	type ConsoleMediaFetch,
} from "./consoleVideoPrefetch";
import { createConsoleRequestPriorityGate } from "./consoleRequestPriorityGate";
import { resetAttachmentKindCacheForTests } from "../hooks/useAttachmentKinds";

const itemUrl = "https://github.com/example/repository/issues/42";
const source = "https://github.com/user-attachments/assets/video";
const response = (body: unknown): Response =>
	({
		ok: true,
		status: 200,
		body,
		json: async () => body,
		blob: async () => new Blob(["video"]),
	}) as unknown as Response;

describe("console video prefetch foreground behavior", () => {
	afterEach(() => resetAttachmentKindCacheForTests());

	it("foreground media does not abort and restart a running prefetch", async () => {
		const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
		let resolveFetch!: (value: Response) => void;
		const cancel = jest.fn();
		const abortedSignals: AbortSignal[] = [];
		let mediaRequestCount = 0;
		const fetchUrl: ConsoleMediaFetch = jest.fn(async (url, signal) => {
			if (url.startsWith("/api/attachment-kind"))
				return response({ kind: "video" });
			mediaRequestCount += 1;
			if (mediaRequestCount > 1) return response({ cancel });
			if (signal !== undefined)
				signal.addEventListener("abort", () => {
					abortedSignals.push(signal);
					resolveFetch(response({ cancel }));
				});
			return new Promise<Response>((resolve) => {
				resolveFetch = resolve;
			});
		});
		const promise = prefetchAttachmentVideos(itemUrl, [source], fetchUrl, gate);
		for (let tick = 0; tick < 20 && resolveFetch === undefined; tick += 1)
			await new Promise((resolve) => setTimeout(resolve, 0));
		const foreground = gate.runForeground(async () => undefined);
		await foreground;
		resolveFetch?.(response({ cancel }));
		await promise;
		expect(
			(fetchUrl as jest.Mock).mock.calls.filter(
				(call: [string, AbortSignal?]) => call[0].includes("/api/media"),
			),
		).toHaveLength(1);
		expect(abortedSignals).toHaveLength(0);
		expect(cancel).not.toHaveBeenCalled();
	});
});
