import type { CareerStore } from '@rovdo/storage';

type Request = {
  origin: string;
  background: boolean;
  start: () => void;
};

// All collectors for one store share live capacity. The store remains the authority for
// persisted quotas and cooldowns, which callers check after acquiring an origin.
class DiscoveryRequests {
  private readonly pending: Request[] = [];
  private readonly active = new Set<string>();
  private backgroundActive = false;
  private foregroundStarts = 0;

  private dispatch() {
    while (this.active.size < 3) {
      const available = (request: Request) => !this.active.has(request.origin);
      const foreground = this.pending.findIndex(
        (request) => !request.background && available(request),
      );
      const background = this.backgroundActive
        ? -1
        : this.pending.findIndex((request) => request.background && available(request));
      // Prefer foreground work, but give a waiting archive a slot under sustained demand.
      const index =
        background >= 0 && (foreground < 0 || this.foregroundStarts >= 6) ? background : foreground;
      if (index < 0) return;
      this.foregroundStarts = index === background ? 0 : Math.min(6, this.foregroundStarts + 1);
      this.pending.splice(index, 1)[0]!.start();
    }
  }

  async withOrigin<T>(
    origin: string,
    background: boolean,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        this.pending.splice(this.pending.indexOf(request), 1);
        reject(signal.reason);
      };
      const request = {
        origin,
        background,
        start: () => {
          signal.removeEventListener('abort', abort);
          this.active.add(origin);
          if (background) this.backgroundActive = true;
          resolve();
        },
      };
      this.pending.push(request);
      signal.addEventListener('abort', abort, { once: true });
      this.dispatch();
    });
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      this.active.delete(origin);
      if (background) this.backgroundActive = false;
      this.dispatch();
    }
  }
}

const requestsByStore = new WeakMap<CareerStore, DiscoveryRequests>();

export function discoveryRequests(store: CareerStore) {
  const existing = requestsByStore.get(store);
  if (existing) return existing;
  const requests = new DiscoveryRequests();
  requestsByStore.set(store, requests);
  return requests;
}
