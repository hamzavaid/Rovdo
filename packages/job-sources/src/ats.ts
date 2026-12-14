import { setImmediate as yieldTurn } from 'node:timers/promises';
import { postingTimestamp } from './dates';
/**
 * ATS-specific public endpoints, schema validation and normalized job records.
 * Malformed entries are quarantined individually where possible; adapters retain source-specific provenance.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { JobSchema, SourceConfigSchema } from '@rovdo/shared';
import type { Job, SourceConfig, SourceState } from '@rovdo/shared';
import { extractRequirements, roleOf } from '@rovdo/career';
import { inspectCareerPage, permittedPage, robotsAllow } from './directory';
import { readPublic } from '@rovdo/shared/network';
import type { PublicResponse, ReadOptions } from '@rovdo/shared/network';

const text = z.string().max(200000);
const id = z.union([z.string().min(1).max(200), z.number().int().nonnegative()]);
function retryDelay(raw: string | undefined): number {
  if (!raw) return 0;
  const numeric = Number(raw);
  const delay = Number.isFinite(numeric) ? numeric * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}
const gh = z.looseObject({
  id,
  title: text,
  absolute_url: text,
  location: z.object({ name: text }),
  content: text,
  requisition_id: text.nullable().optional(),
  updated_at: text.optional(),
});
const lever = z.looseObject({
  id,
  text,
  hostedUrl: text,
  categories: z.looseObject({ location: text.optional(), commitment: text.optional() }).optional(),
  descriptionPlain: text.optional(),
  description: text.optional(),
  workplaceType: text.optional(),
  createdAt: z.number().optional(),
  salaryRange: z
    .looseObject({
      min: z.number().optional(),
      max: z.number().optional(),
      currency: text,
      interval: text,
    })
    .optional(),
  lists: z.array(z.object({ text, content: text })).optional(),
});
const ashby = z.looseObject({
  id: id.optional(),
  title: text,
  location: text.optional(),
  jobUrl: text,
  descriptionPlain: text,
  isListed: z.boolean().optional(),
  isRemote: z.boolean().nullish(),
  workplaceType: text.nullish(),
  employmentType: text.optional(),
  publishedAt: text.optional(),
  compensation: z
    .looseObject({
      summaryComponents: z
        .array(
          z.looseObject({
            compensationType: text,
            interval: text.optional(),
            currencyCode: text.nullable().optional(),
            minValue: z.number().nullable().optional(),
            maxValue: z.number().nullable().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});
export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
function careerLevel(title: string, commitment: string): Job['level'] {
  if (/\bintern(?:ship)?\b/i.test(`${title} ${commitment}`)) return 'internship';
  if (/\bnew[ -]?grad(?:uate)?\b/i.test(title)) return 'new-grad';
  const level = roleOf(title).level;
  return ['senior', 'staff', 'principal', 'lead'].includes(level)
    ? 'senior'
    : level === 'junior'
      ? 'junior'
      : level === 'mid'
        ? 'mid'
        : 'unknown';
}
export function canonicalUrl(value: string): string {
  const u = new URL(value);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    !u.hostname.includes('.') ||
    /^(\d|\[)/.test(u.hostname)
  )
    throw new Error('INVALID_JOB_URL');
  u.hash = '';
  for (const key of [...u.searchParams.keys()])
    if (/^(utm_|gh_src$|lever-source$|source$|ref$|referrer$)/i.test(key))
      u.searchParams.delete(key);
  u.searchParams.sort();
  return u.href.replace(/\/$/, '');
}
export function plain(value: string): string {
  // ATS HTML is data only. Decode entities before dropping markup, including
  // Greenhouse's entity-encoded descriptions. Never render source HTML.
  let out = value;
  for (let i = 0; i < 2; i++)
    out = out.replace(
      /&(?:amp|lt|gt|quot|apos|nbsp);/g,
      (e) =>
        ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' })[
          e
        ]!,
    );
  return out
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/?(?:p|div|li|h[1-6]|br|section)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/[\t ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 100000);
}
/** Resolve a supported tenant to its documented public feed; there is no universal ATS search endpoint. */
export function sourceEndpoint(s: SourceConfig): string {
  SourceConfigSchema.parse(s);
  if (s.ats === 'greenhouse')
    return `https://boards-api.greenhouse.io/v1/boards/${s.tenant}/jobs?content=true`;
  if (s.ats === 'lever')
    return `https://${s.region === 'eu' ? 'api.eu.lever.co' : 'api.lever.co'}/v0/postings/${s.tenant}?mode=json&limit=100`;
  if (s.ats === 'smartrecruiters')
    return `https://api.smartrecruiters.com/v1/companies/${s.tenant}/postings?limit=20&offset=0`;
  // Documented /api/accounts/{tenant}?details=true redirects to this exact public GET.
  // Use its reviewed destination directly; the public transport still never follows redirects.
  if (s.ats === 'workable')
    return `https://apply.workable.com/api/v1/widget/accounts/${s.tenant}?details=true`;
  if (s.ats === 'jsonld') {
    if (!s.pageUrl || !permittedPage(s.pageUrl) || !s.directoryId)
      throw new Error('PAGE_NOT_APPROVED');
    return s.pageUrl;
  }
  return `https://api.ashbyhq.com/posting-api/job-board/${s.tenant}?includeCompensation=true`;
}
export const AtsComputeInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('page'),
    body: z.instanceof(Uint8Array).refine((body) => body.byteLength <= 8 * 1024 * 1024),
    url: z.string().url().max(2048),
  }),
  z.strictObject({
    kind: z.literal('listing'),
    body: z.instanceof(Uint8Array).refine((body) => body.byteLength <= 8 * 1024 * 1024),
    offset: z.number().int().nonnegative(),
  }),
  z.strictObject({ kind: z.literal('details'), rows: z.array(z.unknown()).max(100) }),
]);
const AtsNormalizedSchema = z.object({
  jobs: z.array(JobSchema).max(10000),
  quarantine: z
    .array(
      z.strictObject({
        hash: z.string().regex(/^[a-f0-9]{64}$/),
        code: z.string().max(100),
        index: z.number().int().nonnegative(),
      }),
    )
    .max(10000),
});
export const AtsComputeResultSchema = z.discriminatedUnion('kind', [
  AtsNormalizedSchema.extend({ kind: z.literal('page'), returned: z.number().int().nonnegative() }),
  AtsNormalizedSchema.extend({ kind: z.literal('details') }),
  z.strictObject({
    kind: z.literal('listing'),
    rows: z.array(z.unknown()).max(100),
    totalFound: z.number().int().nonnegative(),
  }),
]);
export type AtsCompute = (
  source: SourceConfig,
  input: z.infer<typeof AtsComputeInputSchema>,
  signal: AbortSignal,
) => Promise<z.infer<typeof AtsComputeResultSchema>>;
export type Quarantine = { hash: string; code: string; index: number };
export type JobPage = {
  jobs: Job[];
  nextCursor: string | null;
  status: number;
  headers: Record<string, string>;
  returned: number;
  quarantine?: Quarantine[];
};
export class SourceError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs: number,
    readonly code = 'HTTP_ERROR',
  ) {
    super(code);
  }
}
export interface JobSourceAdapter {
  setReadGate?(gate: (url: string, signal: AbortSignal) => Promise<void>): void;
  fetchPage(state: SourceState, signal: AbortSignal): Promise<JobPage>;
  normalize(raw: unknown): Job[];
  verifyActive(job: Job, signal: AbortSignal): Promise<'open' | 'closed' | 'unknown'>;
}
/** Decode one source protocol and preserve provenance while producing the shared normalized job shape. */
export class AtsAdapter implements JobSourceAdapter {
  private gate: ((url: string, signal: AbortSignal) => Promise<void>) | undefined;
  setReadGate(gate: (url: string, signal: AbortSignal) => Promise<void>) {
    this.gate = gate;
  }
  private async read(url: string, options: ReadOptions = {}) {
    await this.gate?.(url, options.signal ?? new AbortController().signal);
    return this.transport(url, options);
  }
  private readonly observed = new Map<string, Job['activeStatus']>();
  constructor(
    readonly source: SourceConfig,
    private readonly transport: (
      url: string,
      options?: ReadOptions,
    ) => Promise<PublicResponse> = readPublic,
    private readonly options: { lightweight?: boolean; compute?: AtsCompute } = {},
  ) {
    SourceConfigSchema.parse(source);
  }
  async fetchPage(state: SourceState, signal: AbortSignal): Promise<JobPage> {
    signal.throwIfAborted();
    const url = new URL(sourceEndpoint(this.source));
    const light = this.source.ats === 'greenhouse' && this.options.lightweight === true;
    if (light) url.searchParams.delete('content');
    if (state.cursor !== null) {
      if (
        (!['lever', 'smartrecruiters'].includes(this.source.ats) && !light) ||
        !/^\d{1,6}$/.test(state.cursor)
      )
        throw new SourceError(0, 0, 'INVALID_CURSOR');
      if (!light)
        url.searchParams.set(this.source.ats === 'lever' ? 'skip' : 'offset', state.cursor);
    }
    const headers: Record<string, string> = {};
    if (
      state.cursor === null &&
      !['lever', 'smartrecruiters', 'jsonld'].includes(this.source.ats)
    ) {
      if (state.etag) headers['if-none-match'] = state.etag;
      if (state.lastModified) headers['if-modified-since'] = state.lastModified;
    }
    if (this.source.ats === 'jsonld' || this.source.ats === 'workable') {
      const robots = await this.read(new URL('/robots.txt', url).href, { signal });
      if (
        robots.status !== 404 &&
        (robots.status !== 200 ||
          !robotsAllow(robots.body.toString('utf8'), url.pathname + url.search))
      )
        throw new SourceError(
          robots.status,
          retryDelay(robots.headers['retry-after']),
          'ROBOTS_BLOCKED',
        );
    }
    const response = await this.read(url.href, { headers, signal });
    if (response.status === 304)
      return { jobs: [], nextCursor: null, returned: 0, status: 304, headers: response.headers };
    if (response.status !== 200) {
      throw new SourceError(response.status, retryDelay(response.headers['retry-after']));
    }
    const compute = this.options.compute;
    const listing = light || this.source.ats === 'smartrecruiters';
    const prepared = compute
      ? await compute(
          this.source,
          listing
            ? {
                kind: 'listing',
                body: new Uint8Array(response.body),
                offset: Number(state.cursor ?? 0),
              }
            : { kind: 'page', body: new Uint8Array(response.body), url: url.href },
          signal,
        )
      : undefined;
    let payload: unknown;
    if (!prepared) {
      try {
        payload = this.decodeBody(response.body, url.href);
      } catch {
        throw new SourceError(200, 0, 'SCHEMA_DRIFT');
      }
    }
    if (prepared && prepared.kind !== (listing ? 'listing' : 'page'))
      throw new Error('COMPUTE_RETRY');
    const detailObserved = new Map<string, number>();
    const detailQuarantine: Quarantine[] = [];
    let listedCount: number | undefined;
    let greenhouseNext: string | null | undefined;
    if (light) {
      const offset = Number(state.cursor ?? 0);
      const selection = prepared?.kind === 'listing' ? prepared : this.listing(payload, offset);
      const slice = selection.rows;
      const details: unknown[] = [];
      for (const [index, item] of slice.entries()) {
        const parsed = z.object({ id, content: z.string().optional() }).safeParse(item);
        if (!parsed.success || parsed.data.content !== undefined) {
          details.push(item);
          continue;
        }
        const result = await this.read(
          `https://boards-api.greenhouse.io/v1/boards/${this.source.tenant}/jobs/${encodeURIComponent(String(parsed.data.id))}`,
          { signal },
        );
        if ([404, 410].includes(result.status)) {
          detailQuarantine.push({
            hash: sha256(JSON.stringify(item)),
            code: `DETAIL_UNAVAILABLE_${result.status}`,
            index: offset + index,
          });
          continue;
        }
        if (result.status !== 200)
          throw new SourceError(
            result.status,
            retryDelay(result.headers['retry-after']),
            'DETAIL_UNAVAILABLE',
          );
        const observed = Number(result.headers['x-rovdo-observed-at']);
        detailObserved.set(
          String(parsed.data.id),
          Number.isFinite(observed) && observed >= 0 ? observed : Date.now(),
        );
        try {
          details.push(JSON.parse(result.body.toString('utf8')));
        } catch {
          details.push({ malformed: true });
        }
      }
      listedCount = slice.length;
      greenhouseNext =
        offset + slice.length < selection.totalFound ? String(offset + slice.length) : null;
      payload = { jobs: details };
    }

    if (this.source.ats === 'smartrecruiters') {
      const selection = prepared?.kind === 'listing' ? prepared : this.listing(payload, 0);
      const list = { content: selection.rows, totalFound: selection.totalFound };
      listedCount = list.content.length;
      const details: unknown[] = [];
      for (const [index, item] of list.content.entries()) {
        const parsed = z.object({ id }).safeParse(item);
        if (!parsed.success) {
          details.push(item);
          continue;
        }
        const detail = await this.read(
          `https://api.smartrecruiters.com/v1/companies/${this.source.tenant}/postings/${encodeURIComponent(String(parsed.data.id))}`,
          { signal },
        );
        if (detail.status === 404 || detail.status === 410) {
          detailQuarantine.push({
            hash: sha256(JSON.stringify(item)),
            code: `DETAIL_UNAVAILABLE_${detail.status}`,
            index,
          });
          continue;
        }
        if (detail.status !== 200)
          throw new SourceError(
            detail.status,
            Math.max(1000, retryDelay(detail.headers['retry-after'])),
            'DETAIL_UNAVAILABLE',
          );
        const checked = Number(detail.headers['x-rovdo-observed-at']);
        detailObserved.set(
          String(parsed.data.id),
          Number.isFinite(checked) && checked >= 0 ? checked : Date.now(),
        );
        try {
          details.push(JSON.parse(detail.body.toString('utf8')));
        } catch {
          details.push({ malformed: true });
        }
      }
      payload = { content: details, totalFound: list.totalFound };
    }
    const computedDetails =
      compute &&
      listing &&
      (await compute(this.source, { kind: 'details', rows: this.records(payload) }, signal));
    if (computedDetails && computedDetails.kind !== 'details') throw new Error('COMPUTE_RETRY');
    const normalized =
      (prepared?.kind === 'page' ? prepared : computedDetails) ||
      (light
        ? await (async () => {
            await yieldTurn();
            const quarantine: Quarantine[] = [];
            const jobs = this.records(payload).flatMap((raw, index) =>
              this.normalizeRecord(raw, index, quarantine),
            );
            return { jobs, quarantine };
          })()
        : await this.normalizeDetailedAsync(payload, signal));
    const jobs = normalized.jobs;
    for (const job of jobs) {
      this.observed.set(job.sourceJobId, job.activeStatus);
      const header = Number(response.headers['x-rovdo-observed-at']);
      const observed =
        detailObserved.get(job.sourceJobId) ??
        (Number.isFinite(header) && header >= 0 ? header : Date.now());
      job.firstSeenAt = observed;
      job.lastSeenAt = observed;
      for (const p of job.provenance) p.collectedAt = observed;
    }
    const count =
      listedCount ??
      (prepared?.kind === 'page' ? prepared.returned : undefined) ??
      (Array.isArray(payload)
        ? payload.length
        : this.source.ats === 'smartrecruiters'
          ? z.object({ content: z.array(z.unknown()) }).parse(payload).content.length
          : z.object({ jobs: z.array(z.unknown()) }).parse(payload).jobs.length);
    signal.throwIfAborted();
    const next = Number(state.cursor ?? 0) + count;
    const nextCursor =
      greenhouseNext !== undefined
        ? greenhouseNext
        : this.source.ats === 'lever' && count === 100
          ? String(next)
          : this.source.ats === 'smartrecruiters' &&
              count &&
              next < z.object({ totalFound: z.number() }).parse(payload).totalFound
            ? String(next)
            : null;
    return {
      jobs,
      nextCursor,
      returned: count,
      status: 200,
      headers: response.headers,
      quarantine: [...normalized.quarantine, ...detailQuarantine],
    };
  }
  private decodeBody(body: Uint8Array, url: string) {
    const text = Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8');
    return this.source.ats === 'jsonld'
      ? { jobs: inspectCareerPage(text, url, this.source.company).postings }
      : (JSON.parse(text) as unknown);
  }
  private listing(payload: unknown, offset: number) {
    if (this.source.ats === 'greenhouse') {
      const { jobs } = z.object({ jobs: z.array(z.unknown()).max(10000) }).parse(payload);
      return { rows: jobs.slice(offset, offset + 8), totalFound: jobs.length };
    }
    const { content, totalFound } = z
      .object({
        content: z.array(z.unknown()).max(100),
        totalFound: z.number().int().nonnegative(),
      })
      .parse(payload);
    return { rows: content, totalFound };
  }
  /** Only pure processing crosses the worker boundary; the adapter retains endpoint authorization. */
  computeBody(
    input: z.infer<typeof AtsComputeInputSchema>,
  ): z.infer<typeof AtsComputeResultSchema> {
    if (input.kind === 'listing')
      return { kind: 'listing', ...this.listing(this.decodeBody(input.body, ''), input.offset) };
    if (input.kind === 'details') {
      const quarantine: Quarantine[] = [];
      const jobs = input.rows.flatMap((raw, index) => this.normalizeRecord(raw, index, quarantine));
      if (
        this.source.ats !== 'greenhouse' &&
        input.rows.length &&
        !jobs.length &&
        quarantine.length
      )
        throw new SourceError(200, 0, 'SCHEMA_DRIFT');
      return { kind: 'details', jobs, quarantine };
    }
    const payload = this.decodeBody(input.body, input.url);
    return {
      kind: 'page',
      returned: this.records(payload).length,
      ...this.normalizeDetailed(payload),
    };
  }
  normalize(payload: unknown): Job[] {
    return this.normalizeDetailed(payload).jobs;
  }
  normalizeDetailed(payload: unknown): { jobs: Job[]; quarantine: Quarantine[] } {
    try {
      const records = this.records(payload);
      const quarantine: Quarantine[] = [];
      const jobs = records.flatMap((raw, index) => this.normalizeRecord(raw, index, quarantine));
      if (records.length && !jobs.length && quarantine.length)
        throw new SourceError(200, 0, 'SCHEMA_DRIFT');
      return { jobs: this.combineWorkableLocations(jobs), quarantine };
    } catch {
      throw new SourceError(200, 0, 'SCHEMA_DRIFT');
    }
  }
  private records(payload: unknown): unknown[] {
    try {
      return this.source.ats === 'smartrecruiters'
        ? z.object({ content: z.array(z.unknown()).max(10000) }).parse(payload).content
        : this.source.ats === 'lever'
          ? z.array(z.unknown()).max(10000).parse(payload)
          : z.object({ jobs: z.array(z.unknown()).max(10000) }).parse(payload).jobs;
    } catch {
      throw new SourceError(200, 0, 'SCHEMA_DRIFT');
    }
  }

  /** Network-fed normalization is cooperative; retain the synchronous adapter API for pure fixtures. */
  async normalizeDetailedAsync(
    payload: unknown,
    signal: AbortSignal,
  ): Promise<{ jobs: Job[]; quarantine: Quarantine[] }> {
    const records = this.records(payload);
    const jobs: Job[] = [],
      quarantine: Quarantine[] = [];
    await yieldTurn();
    let started = performance.now();
    for (let index = 0; index < records.length; index++) {
      signal.throwIfAborted();
      jobs.push(...this.normalizeRecord(records[index], index, quarantine));
      if (index % 8 === 7 || performance.now() - started >= 8) {
        await yieldTurn();
        started = performance.now();
      }
    }
    signal.throwIfAborted();
    if (records.length && !jobs.length && quarantine.length)
      throw new SourceError(200, 0, 'SCHEMA_DRIFT');
    return { jobs: this.combineWorkableLocations(jobs), quarantine };
  }
  /** The widget repeats a shortcode for each location; never let the last row erase restrictions. */
  private combineWorkableLocations(jobs: Job[]): Job[] {
    if (this.source.ats !== 'workable') return jobs;
    const groups = new Map<string, Job[]>();
    for (const job of jobs) {
      const group = groups.get(job.id) ?? [];
      group.push(job);
      groups.set(job.id, group);
    }
    return [...groups.values()].map((group) => {
      if (group.length === 1) return group[0]!;
      group.sort((a, b) => a.rawSha256.localeCompare(b.rawSha256));
      const first = group[0]!;
      const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort();
      const location = unique(group.flatMap((job) => job.location.split('; '))).join('; ');
      const combined = JobSchema.safeParse({
        ...first,
        location,
        details: {
          ...first.details!,
          remoteJurisdiction: unique(group.flatMap((job) => job.details!.remoteJurisdiction)),
        },
        contentSha256: sha256(JSON.stringify(unique(group.map((job) => job.contentSha256)))),
        rawSha256: sha256(JSON.stringify(unique(group.map((job) => job.rawSha256)))),
        provenance: group.flatMap((job) => job.provenance),
      });
      // Oversized combined locations are drift, never a silently truncated eligibility boundary.
      if (!combined.success) throw new SourceError(200, 0, 'SCHEMA_DRIFT');
      return combined.data;
    });
  }
  private normalizeRecord(raw: unknown, index: number, quarantine: Quarantine[]): Job[] {
    try {
      const s = this.source;
      let input = raw;
      if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>;
        const field = s.ats === 'lever' ? 'salaryRange' : s.ats === 'ashby' ? 'compensation' : null;
        const schema = s.ats === 'lever' ? lever.shape.salaryRange : ashby.shape.compensation;
        if (field && field in obj && !schema.safeParse(obj[field]).success) {
          quarantine.push({
            hash: sha256(JSON.stringify(raw)),
            code: 'INVALID_COMPENSATION',
            index,
          });
          input = { ...obj, [field]: undefined };
        }
      }
      let title: string;
      let url: string;
      let sourceId: string;
      let location: string;
      let description: string;
      let mode: string;
      let commitment = '';
      let posted: string | null = null;
      let updated: string | null = null;
      let validThrough: string | null = null;
      let expirationInvalid = false;
      let requisition: string | null = null;
      let salary: Job['salary'] = null;
      let country = '';
      let extraCountries: string[] = [];
      const timestamp = postingTimestamp;
      if (s.ats === 'greenhouse') {
        const r = gh.parse(raw);
        title = r.title;
        url = r.absolute_url;
        sourceId = String(r.id);
        location = r.location.name;
        description = plain(r.content);
        mode = /remote/i.test(location) ? 'remote' : 'unknown';
        updated = timestamp(r.updated_at);
        posted = timestamp((raw as { first_published?: string }).first_published);
        requisition = r.requisition_id ?? null;
        const metadata = z
          .array(z.looseObject({ name: text, value: z.unknown() }))
          .max(100)
          .safeParse((raw as { metadata?: unknown }).metadata);
        const employment = metadata.success
          ? metadata.data.find((m) => /employment[ _-]?type/i.test(m.name))?.value
          : null;
        commitment = typeof employment === 'string' ? employment : '';
      } else if (s.ats === 'lever') {
        const r = lever.parse(input);
        title = r.text;
        url = r.hostedUrl;
        sourceId = String(r.id);
        location = r.categories?.location ?? '';
        description = plain(
          [
            r.descriptionPlain ?? r.description ?? '',
            ...(r.lists ?? []).map((l) => `${l.text}: ${l.content}`),
          ].join('\n'),
        );
        mode = r.workplaceType ?? (/remote/i.test(location) ? 'remote' : 'unknown');
        commitment = r.categories?.commitment ?? '';
        posted = timestamp(r.createdAt);
        country = String((raw as { country?: string }).country ?? '').slice(0, 100);
        if (r.salaryRange)
          salary = {
            min: r.salaryRange.min ?? null,
            max: r.salaryRange.max ?? null,
            currency: r.salaryRange.currency,
            interval: r.salaryRange.interval,
            source: 'explicit',
          };
      } else if (s.ats === 'smartrecruiters') {
        const r = z
          .looseObject({
            id,
            name: text,
            location: z
              .looseObject({
                city: text.optional(),
                region: text.optional(),
                country: text.optional(),
                remote: z.boolean().optional(),
              })
              .optional(),
            company: z.looseObject({ identifier: text }).optional(),
            jobAd: z.object({ sections: z.record(z.string(), z.object({ text })) }).optional(),
            releasedDate: text.optional(),
            typeOfEmployment: z.object({ label: text }).optional(),
          })
          .parse(raw);
        if (r.company && r.company.identifier.toLowerCase() !== s.tenant.toLowerCase())
          throw new Error('EMPLOYER_MISMATCH');
        title = r.name;
        sourceId = String(r.id);
        url = `https://jobs.smartrecruiters.com/${s.tenant}/${sourceId}`;
        location = [r.location?.city, r.location?.region, r.location?.country]
          .filter(Boolean)
          .join(', ');
        country = r.location?.country ?? '';
        description = plain(
          Object.values(r.jobAd?.sections ?? {})
            .map((x) => x.text)
            .join('\n'),
        );
        mode = r.location?.remote ? 'remote' : 'unknown';
        posted = timestamp(r.releasedDate);
        commitment = r.typeOfEmployment?.label ?? '';
      } else if (s.ats === 'workable') {
        const place = z.looseObject({
          country: text.nullish(),
          countryCode: z
            .string()
            .regex(/^[A-Z]{2}$/)
            .nullish(),
          city: text.nullish(),
          region: text.nullish(),
          hidden: z.boolean().optional(),
        });
        const r = z
          .looseObject({
            shortcode: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
            title: text,
            url: text,
            description: text,
            employment_type: text.nullish(),
            telecommuting: z.boolean().optional(),
            published_on: text.optional(),
            country: text.optional(),
            city: text.optional(),
            state: text.optional(),
            locations: z.array(place).max(100).optional(),
          })
          .parse(raw);
        const link = new URL(r.url);
        if (
          link.origin !== 'https://apply.workable.com' ||
          link.username ||
          link.password ||
          ![`/j/${r.shortcode}`, `/${s.tenant}/j/${r.shortcode}`].includes(
            link.pathname.replace(/\/$/, ''),
          )
        )
          throw new Error('INVALID_JOB_URL');
        title = r.title;
        sourceId = r.shortcode;
        url = `https://apply.workable.com/j/${r.shortcode}`;
        description = plain(r.description);
        if (!description.trim()) throw new Error('INCOMPLETE_JOB');
        const places = r.locations?.filter((p) => !p.hidden) ?? [];
        extraCountries = places.flatMap((p) => (p.countryCode ? [p.countryCode] : []));
        country = extraCountries[0] ?? r.country ?? '';
        // Retain every published location. Telecommuting does not mean worldwide eligibility.
        location = [
          ...new Set(
            [
              [r.city, r.state, r.country].filter(Boolean).join(', '),
              ...places.map((p) =>
                [p.city, p.region, p.country ?? p.countryCode].filter(Boolean).join(', '),
              ),
            ].filter(Boolean),
          ),
        ].join('; ');
        mode = r.telecommuting === true ? 'remote' : 'unknown';
        commitment = r.employment_type ?? '';
        posted = timestamp(r.published_on);
      } else if (s.ats === 'jsonld') {
        const r = z
          .looseObject({
            title: text,
            url: text,
            description: text,
            datePosted: text.optional(),
            employmentType: z.union([text, z.array(text)]).optional(),
            jobLocationType: text.optional(),
            applicantLocationRequirements: z.unknown().optional(),
            jobLocation: z.unknown().optional(),
            baseSalary: z.unknown().optional(),
            validThrough: text.optional(),
          })
          .parse(raw);
        if (!s.pageUrl || new URL(r.url).origin !== new URL(s.pageUrl).origin)
          throw new Error('ORIGIN_MISMATCH');
        title = r.title;
        url = r.url;
        sourceId = sha256(canonicalUrl(url));
        description = plain(r.description);
        posted = timestamp(r.datePosted);
        validThrough = timestamp(r.validThrough);
        if (validThrough && /^\d{4}-\d{2}-\d{2}$/.test(r.validThrough ?? ''))
          validThrough = r.validThrough!;
        expirationInvalid = r.validThrough !== undefined && validThrough === null;
        if (expirationInvalid)
          quarantine.push({ hash: sha256(JSON.stringify(raw)), code: 'INVALID_EXPIRATION', index });
        commitment = String(r.employmentType ?? '');
        const places = Array.isArray(r.jobLocation) ? r.jobLocation : [r.jobLocation];
        location = places
          .flatMap((p) => {
            const result = z
              .object({
                address: z.object({
                  addressLocality: text.optional(),
                  addressRegion: text.optional(),
                  addressCountry: text.optional(),
                }),
              })
              .safeParse(p);
            return result.success ? [Object.values(result.data.address).join(', ')] : [];
          })
          .join('; ');
        const jurisdictions = Array.isArray(r.applicantLocationRequirements)
          ? r.applicantLocationRequirements
          : [r.applicantLocationRequirements];
        if (r.jobLocationType === 'TELECOMMUTE')
          location =
            'Remote ' +
            jurisdictions
              .flatMap((x) => {
                const p = z.object({ name: text }).safeParse(x);
                return p.success ? [p.data.name] : [];
              })
              .join(', ');
        mode = r.jobLocationType === 'TELECOMMUTE' ? 'remote' : location ? 'onsite' : 'unknown';
        const pay = z
          .object({
            currency: text,
            value: z.object({
              minValue: z.number().optional(),
              maxValue: z.number().optional(),
              value: z.number().optional(),
              unitText: text,
            }),
          })
          .safeParse(r.baseSalary);
        if (pay.success)
          salary = {
            min: pay.data.value.minValue ?? pay.data.value.value ?? null,
            max: pay.data.value.maxValue ?? pay.data.value.value ?? null,
            currency: pay.data.currency,
            interval: pay.data.value.unitText,
            source: 'explicit',
          };
      } else {
        const r = ashby.parse(input);
        if (r.isListed === false) return [];
        title = r.title;
        url = r.jobUrl;
        sourceId = String(r.id ?? sha256(canonicalUrl(r.jobUrl)));
        const secondary = z
          .array(
            z.looseObject({
              location: text.optional(),
              address: z.looseObject({ addressCountry: text.optional() }).optional(),
            }),
          )
          .max(20)
          .safeParse((raw as { secondaryLocations?: unknown }).secondaryLocations);
        extraCountries = secondary.success
          ? secondary.data.flatMap((x) =>
              x.address?.addressCountry ? [x.address.addressCountry] : [],
            )
          : [];
        location = [
          r.location ?? '',
          ...(secondary.success ? secondary.data.map((x) => x.location ?? '') : []),
        ]
          .filter(Boolean)
          .join('; ')
          .slice(0, 500);
        description = r.descriptionPlain.slice(0, 100000);
        mode = r.isRemote ? 'remote' : (r.workplaceType?.toLowerCase() ?? 'unknown');
        commitment = r.employmentType ?? '';
        posted = timestamp(r.publishedAt);
        country = String(
          (raw as { address?: { postalAddress?: { addressCountry?: string } } }).address
            ?.postalAddress?.addressCountry ?? '',
        ).slice(0, 100);
        const salaryPart = r.compensation?.summaryComponents?.find(
          (c) => c.compensationType === 'Salary',
        );
        if (salaryPart?.currencyCode && salaryPart.interval)
          salary = {
            min: salaryPart.minValue ?? null,
            max: salaryPart.maxValue ?? null,
            currency: salaryPart.currencyCode,
            interval: salaryPart.interval,
            source: 'explicit',
          };
      }
      if (!JobSchema.shape.salary.safeParse(salary).success) {
        quarantine.push({ hash: sha256(JSON.stringify(raw)), code: 'INVALID_COMPENSATION', index });
        salary = null;
      }
      const canonical = canonicalUrl(url);
      const now = Date.now();
      const hash = sha256(JSON.stringify(raw));
      const key = `${s.ats}:${s.tenant}:${sourceId}`;
      return [
        JobSchema.parse({
          id: key,
          source: s.ats,
          tenant: s.tenant,
          sourceJobId: sourceId,
          requisitionId: requisition,
          canonicalUrl: canonical,
          company: s.company,
          title: plain(title),
          location: plain(location),
          descriptionText: description,
          workMode: ['remote', 'hybrid', 'onsite'].includes(mode.toLowerCase())
            ? mode.toLowerCase()
            : 'unknown',
          level: careerLevel(title, commitment),
          postedAt: posted,
          updatedAt: updated,
          firstSeenAt: now,
          lastSeenAt: now,
          activeStatus:
            validThrough &&
            (validThrough.length === 10
              ? validThrough < new Date(now).toISOString().slice(0, 10)
              : Date.parse(validThrough) < now)
              ? 'closed'
              : expirationInvalid
                ? 'unknown'
                : 'open',
          validThrough,
          salary,
          contentSha256: sha256(
            JSON.stringify([
              title,
              description,
              location,
              mode,
              commitment,
              salary,
              posted,
              country,
              validThrough,
            ]),
          ),
          rawSha256: hash,
          parserVersion:
            s.ats === 'ashby' ? 'ashby-v2' : s.ats === 'workable' ? 'workable-v2' : 'ats-v1',
          duplicateGroup: null,
          details: {
            employmentType: /\bintern(?:ship)?\b/i.test(`${title} ${commitment}`)
              ? 'internship'
              : /part.?time/i.test(commitment)
                ? 'part-time'
                : /full.?time/i.test(commitment)
                  ? 'full-time'
                  : /contract/i.test(commitment)
                    ? 'contract'
                    : /temp/i.test(commitment)
                      ? 'temporary'
                      : 'unknown',
            roleFamily: roleOf(title).family,
            remoteJurisdiction:
              /remote/i.test(`${mode} ${location}`) && location
                ? [
                    ...new Set(
                      [
                        country,
                        ...extraCountries,
                        plain(location)
                          .replace(/remote\s*[-:?]?\s*/i, '')
                          .trim(),
                      ].filter(Boolean),
                    ),
                  ].slice(0, 20)
                : [],
            season:
              /\b(summer|spring|fall|winter)\b/i
                .exec(`${title} ${description.slice(0, 200)}`)?.[1]
                ?.toLowerCase() ?? 'unknown',
            country,
            requirements: extractRequirements(description, title),
          },
          provenance: [
            {
              sourceId: s.id,
              sourceKey: key,
              url,
              collectedAt: now,
              rawSha256: hash,
              fields: {
                title: s.ats === 'lever' ? 'text' : 'title',
                description:
                  s.ats === 'greenhouse'
                    ? 'content'
                    : s.ats === 'workable'
                      ? 'description'
                      : 'descriptionPlain',
                eligibility: 'explicit description excerpts only',
              },
            },
          ],
        }),
      ];
    } catch {
      quarantine.push({ hash: sha256(JSON.stringify(raw)), code: 'INVALID_RECORD', index });
      return [];
    }
  }
  async verifyActive(job: Job, signal: AbortSignal): Promise<'open' | 'closed' | 'unknown'> {
    // Public listing evidence can prove open; absence from one snapshot cannot
    // safely prove closed. The discovery store applies the removal grace rule.
    return !signal.aborted &&
      job.source === this.source.ats &&
      job.tenant === this.source.tenant &&
      this.observed.has(job.sourceJobId)
      ? this.observed.get(job.sourceJobId)!
      : 'unknown';
  }
}
