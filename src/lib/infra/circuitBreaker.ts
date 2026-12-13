export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  resetTimeoutMs?: number;
  requestTimeoutMs?: number;
}

export interface CircuitSnapshot {
  name: string;
  state: CircuitState;
  failures: number;
  successes: number;
  lastFailureAt: string | null;
  openedAt: string | null;
}

export class CircuitOpenError extends Error {
  constructor(public readonly serviceName: string) {
    super(`Circuit breaker is OPEN for "${serviceName}" — failing fast.`);
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private totalSuccesses = 0;
  private lastFailureTime = 0;
  private openedTime = 0;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly requestTimeoutMs: number;

  constructor(public readonly name: string, options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 4;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 12_000;
  }

  private refreshState(now = Date.now()): void {
    if (this.state === 'OPEN' && now - this.openedTime >= this.resetTimeoutMs) {
      this.state = 'HALF_OPEN';
    }
  }

  async execute<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.refreshState();
    if (this.state === 'OPEN') {
      throw new CircuitOpenError(this.name);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`${this.name} timed out after ${this.requestTimeoutMs}ms`)), this.requestTimeoutMs);

    try {
      const result = await operation(controller.signal);
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private onSuccess(): void {
    this.consecutiveFailures = 0;
    this.totalSuccesses += 1;
    if (this.state !== 'CLOSED') {
      this.state = 'CLOSED';
      this.openedTime = 0;
    }
  }

  private onFailure(): void {
    this.consecutiveFailures += 1;
    this.lastFailureTime = Date.now();
    if (this.state === 'HALF_OPEN' || this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedTime = Date.now();
    }
  }

  getSnapshot(): CircuitSnapshot {
    this.refreshState();
    return {
      name: this.name,
      state: this.state,
      failures: this.consecutiveFailures,
      successes: this.totalSuccesses,
      lastFailureAt: this.lastFailureTime ? new Date(this.lastFailureTime).toISOString() : null,
      openedAt: this.openedTime ? new Date(this.openedTime).toISOString() : null,
    };
  }
}

declare global {
  // eslint-disable-next-line no-var
  var _circuitBreakers: Map<string, CircuitBreaker> | undefined;
}

const registry: Map<string, CircuitBreaker> = global._circuitBreakers ?? new Map();
if (!global._circuitBreakers) {
  global._circuitBreakers = registry;
}

export function getCircuitBreaker(name: string, options?: CircuitBreakerOptions): CircuitBreaker {
  let breaker = registry.get(name);
  if (!breaker) {
    breaker = new CircuitBreaker(name, options);
    registry.set(name, breaker);
  }
  return breaker;
}

export function getAllCircuitSnapshots(): CircuitSnapshot[] {
  return Array.from(registry.values()).map((breaker) => breaker.getSnapshot());
}
