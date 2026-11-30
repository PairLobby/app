//! What `GET /metrics` reports, in the Prometheus text format: requests by method and outcome,
//! how long they took, what is in flight, and whether the relay is ready. Long-poll reads wait
//! on purpose, so they are counted but never timed or called slow. No room, person or route.

const BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export type RequestOutcome = {method: string; status: number | null; ms: number; longPoll: boolean; slow: boolean};

export type MetricsSnapshot = {ready: boolean; version?: string | undefined};

/** `2xx` to `5xx` for a response, `aborted` when the caller left before one was sent. */
function outcomeClass(status: number | null): string {
    return status === null ? 'aborted' : `${Math.floor(status / 100)}xx`;
}

function label(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export class RelayMetrics {
    private readonly started: number;
    private readonly requests = new Map<string, number>();
    private readonly buckets = BUCKETS_SECONDS.map(() => 0);
    private durationSum = 0;
    private durationCount = 0;
    private inFlight = 0;
    private longPolls = 0;
    private slow = 0;

    constructor(private readonly now: () => number = Date.now) {
        this.started = now();
    }

    begin(): void {
        this.inFlight += 1;
    }

    end({method, status, ms, longPoll, slow}: RequestOutcome): void {
        this.inFlight = Math.max(0, this.inFlight - 1);
        const key = `${METHODS.has(method) ? method : 'OTHER'} ${outcomeClass(status)}`;
        this.requests.set(key, (this.requests.get(key) ?? 0) + 1);
        if (longPoll) {
            this.longPolls += 1;
            return;
        }
        const seconds = ms / 1000;
        BUCKETS_SECONDS.forEach((bound, index) => {
            if (seconds <= bound) {
                this.buckets[index]! += 1;
            }
        });
        this.durationSum += seconds;
        this.durationCount += 1;
        if (slow) {
            this.slow += 1;
        }
    }

    render({ready, version}: MetricsSnapshot): string {
        const lines: string[] = [
            '# HELP pairlobby_relay_info The relay build.',
            '# TYPE pairlobby_relay_info gauge',
            `pairlobby_relay_info{version="${label(version ?? 'unknown')}"} 1`,
            '# HELP pairlobby_relay_ready 1 while the relay takes requests, 0 while it shuts down or its database does not answer.',
            '# TYPE pairlobby_relay_ready gauge',
            `pairlobby_relay_ready ${ready ? 1 : 0}`,
            '# HELP pairlobby_relay_uptime_seconds Seconds since the relay started.',
            '# TYPE pairlobby_relay_uptime_seconds gauge',
            `pairlobby_relay_uptime_seconds ${Math.floor((this.now() - this.started) / 1000)}`,
            '# HELP pairlobby_relay_requests_in_flight Requests being answered now, long-poll reads included.',
            '# TYPE pairlobby_relay_requests_in_flight gauge',
            `pairlobby_relay_requests_in_flight ${this.inFlight}`,
            '# HELP pairlobby_relay_requests_total Requests answered, by method and status class.',
            '# TYPE pairlobby_relay_requests_total counter',
        ];
        for (const [key, count] of [...this.requests.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            const [method, outcome] = key.split(' ');
            lines.push(`pairlobby_relay_requests_total{method="${method}",status="${outcome}"} ${count}`);
        }
        lines.push(
            '# HELP pairlobby_relay_long_poll_requests_total Long-poll reads, which wait for new events on purpose and are not timed.',
            '# TYPE pairlobby_relay_long_poll_requests_total counter',
            `pairlobby_relay_long_poll_requests_total ${this.longPolls}`,
            '# HELP pairlobby_relay_slow_requests_total Requests slower than the slow-request threshold.',
            '# TYPE pairlobby_relay_slow_requests_total counter',
            `pairlobby_relay_slow_requests_total ${this.slow}`,
            '# HELP pairlobby_relay_request_duration_seconds How long requests took, long-poll reads left out.',
            '# TYPE pairlobby_relay_request_duration_seconds histogram',
        );
        BUCKETS_SECONDS.forEach((bound, index) => lines.push(`pairlobby_relay_request_duration_seconds_bucket{le="${bound}"} ${this.buckets[index]}`));
        lines.push(
            `pairlobby_relay_request_duration_seconds_bucket{le="+Inf"} ${this.durationCount}`,
            `pairlobby_relay_request_duration_seconds_sum ${Number(this.durationSum.toFixed(6))}`,
            `pairlobby_relay_request_duration_seconds_count ${this.durationCount}`,
        );
        return `${lines.join('\n')}\n`;
    }
}
