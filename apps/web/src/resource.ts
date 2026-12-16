import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { request } from './api-client.js';
import type { Page, Scope } from './portal-models.js';

/**
 * A remotely loaded value. Every load gets a sequence number so a response
 * that arrives after a newer request was started is ignored.
 */
export class Resource<T> {
  data: T | undefined;
  error = '';
  loading = false;
  stale = true;
  protected sequence = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly scope: Scope,
    private readonly fetcher: () => Promise<T>,
    protected readonly fallbackError: string,
  ) {}

  get active(): boolean {
    return this.listeners.size > 0;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  markStale(): void {
    this.stale = true;
  }

  reset(): void {
    this.sequence++;
    this.data = undefined;
    this.error = '';
    this.loading = false;
    this.stale = true;
    this.notify();
  }

  update(change: (data: T) => T): void {
    if (this.data === undefined) return;
    this.data = change(this.data);
    this.notify();
  }

  retry(): Promise<void> {
    return this.load();
  }

  async load(): Promise<void> {
    const sequence = ++this.sequence;
    this.loading = true;
    this.stale = false;
    this.error = '';
    this.notify();
    try {
      const data = await this.fetcher();
      if (sequence !== this.sequence) return;
      this.data = data;
    } catch (error) {
      if (sequence !== this.sequence) return;
      this.error = error instanceof Error ? error.message : this.fallbackError;
      this.stale = true;
    }
    this.loading = false;
    this.notify();
  }

  protected notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** A cursor-paginated list (`{ entries, nextCursor }`) that can append older pages. */
export class PagedResource<E> extends Resource<E[]> {
  cursor: Page<E>['nextCursor'] = null;
  private appending = false;

  constructor(scope: Scope, private readonly path: string, fallbackError: string) {
    super(scope, () => Promise.resolve([]), fallbackError);
  }

  override reset(): void {
    this.cursor = null;
    super.reset();
  }

  override retry(): Promise<void> {
    return this.load(this.appending);
  }

  loadMore(): Promise<void> {
    return this.cursor ? this.load(true) : Promise.resolve();
  }

  override async load(append = false): Promise<void> {
    const sequence = ++this.sequence;
    this.loading = true;
    this.stale = false;
    this.error = '';
    this.appending = append;
    this.notify();
    try {
      const query = new URLSearchParams();
      if (append && this.cursor) {
        query.set('beforeDate', this.cursor.beforeDate);
        query.set('beforeId', this.cursor.beforeId);
      }
      const page = await request<Page<E>>(`${this.path}${query.size ? `?${query}` : ''}`);
      if (sequence !== this.sequence) return;
      this.data = append ? [...(this.data ?? []), ...page.entries] : page.entries;
      this.cursor = page.nextCursor;
    } catch (error) {
      if (sequence !== this.sequence) return;
      this.error = error instanceof Error ? error.message : this.fallbackError;
      this.stale = true;
    }
    this.loading = false;
    this.notify();
  }
}

/** One resource per key (for example per week), created on demand. */
export class ResourceFamily<T> {
  private readonly members = new Map<string, Resource<T>>();

  constructor(private readonly create: (key: string) => Resource<T>) {}

  get(key: string): Resource<T> {
    let resource = this.members.get(key);
    if (!resource) {
      resource = this.create(key);
      this.members.set(key, resource);
    }
    return resource;
  }

  all(): Resource<T>[] {
    return [...this.members.values()];
  }

  clear(): void {
    for (const resource of this.members.values()) resource.reset();
    this.members.clear();
  }
}

/**
 * Subscribes a host to the resources it displays, re-rendering it on change and
 * loading any that are stale. The selector is re-evaluated before every render
 * so keyed resources (such as the visible week) follow the host's state.
 */
export class ResourceController implements ReactiveController {
  private readonly subscriptions = new Map<Resource<unknown>, () => void>();

  constructor(
    private readonly host: ReactiveControllerHost,
    private readonly select: () => Array<Resource<unknown> | null>,
  ) {
    host.addController(this);
  }

  hostConnected(): void {
    this.sync();
  }

  hostUpdate(): void {
    this.sync();
  }

  hostDisconnected(): void {
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
  }

  private sync(): void {
    const desired = new Set(this.select().filter((resource): resource is Resource<unknown> => resource !== null));
    for (const [resource, unsubscribe] of this.subscriptions) {
      if (desired.has(resource)) continue;
      unsubscribe();
      this.subscriptions.delete(resource);
    }
    for (const resource of desired) {
      if (this.subscriptions.has(resource)) continue;
      this.subscriptions.set(resource, resource.subscribe(() => this.host.requestUpdate()));
      if (resource.stale && !resource.loading) queueMicrotask(() => { if (resource.stale && resource.active) void resource.load(); });
    }
  }
}
