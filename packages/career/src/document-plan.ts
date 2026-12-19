/** Deterministic projection of approved fields. Posting/evidence text never becomes instructions. */
import {
  canonicalJson,
  contentHash,
  DocumentPlanSchema,
  DocumentSelectionSchema,
  DocumentRevisionSchema,
  validateApprovedApplicationContext,
} from '@rovdo/shared';
import type {
  ApprovedApplicationContext,
  DocumentClaim,
  DocumentKind,
  DocumentPlan,
  DocumentRevision,
  DocumentSection,
  DocumentSelection,
} from '@rovdo/shared';
import { resolveSkill } from './taxonomy';

export const DOCUMENT_PLAN_VERSION = 'document-plan-v1';
const resumeSections: DocumentSection[] = [
  'identity',
  'experience',
  'education',
  'skills',
  'projects',
  'certifications',
];
const letterSections: DocumentSection[] = ['salutation', 'opening', 'qualifications', 'closing'];
const sectionTitles: Record<DocumentSection, string> = {
  identity: '',
  experience: 'Experience',
  education: 'Education',
  skills: 'Skills',
  projects: 'Projects',
  certifications: 'Certifications',
  salutation: '',
  opening: '',
  qualifications: '',
  closing: '',
};
const letterText: Partial<Record<DocumentSection, string[]>> = {
  salutation: ['Dear Hiring Team,'],
  opening: ['I would like to be considered for this opportunity.'],
  closing: ['Thank you for considering my application.'],
};
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
function dateText(value: string): string {
  const [year, month, day] = value.split('-');
  if (!month) return year!;
  return [months[Number(month) - 1], day ? String(Number(day)) + ',' : undefined, year]
    .filter(Boolean)
    .join(' ');
}
type CatalogEntry = { section: DocumentSection; claim: DocumentClaim };

export async function documentCatalog(input: ApprovedApplicationContext, kind: DocumentKind) {
  const context = await validateApprovedApplicationContext(input);
  const catalog: CatalogEntry[] = [];
  const omitted: DocumentPlan['omitted'] = [...context.omitted];
  const evidence = new Map(context.candidate.qualifications.evidence.map((e) => [e.id, e]));
  const bindings = new Map(context.claims.map((c) => [c.subject, c]));
  const sectionOrder = kind === 'resume' ? resumeSections : letterSections;
  function add(
    subject: string,
    section: DocumentSection,
    fields: [string, string | null | undefined, (string | undefined)?][],
  ) {
    const binding = bindings.get(subject);
    if (!binding) throw new Error('UNSUPPORTED_CLAIM');
    if (binding.evidenceIds.some((id) => !evidence.get(id)?.excerpt.trim())) {
      omitted.push({ id: subject, reason: 'missing-excerpt' });
      return;
    }
    const before = catalog.length;
    for (const [field, value, statement] of fields) {
      if (!value?.trim()) continue;
      catalog.push({
        section:
          kind === 'cover-letter'
            ? section === 'identity'
              ? 'closing'
              : 'qualifications'
            : section,
        claim: {
          subject,
          field,
          value,
          statement: statement ?? value,
          evidenceIds: [...binding.evidenceIds],
        },
      });
    }
    if (catalog.length === before) omitted.push({ id: subject, reason: 'no-renderable-fields' });
  }
  const relevant = new Set(
    context.requirements.items.flatMap((item) => (item.skillId ? [item.skillId] : [])),
  );
  const intel = context.candidate.qualifications;
  for (const skill of [...intel.skills].sort(
    (a, b) => Number(relevant.has(b.skillId)) - Number(relevant.has(a.skillId)),
  ))
    add('skills:' + skill.id, 'skills', [
      ['skillId', skill.skillId, resolveSkill(skill.skillId, 'skill')?.name ?? skill.skillId],
      ['version', skill.version, skill.version ? 'Version ' + skill.version : undefined],
    ]);
  for (const work of intel.experience)
    add('experience:' + work.id, 'experience', [
      ['title', work.title],
      ['organization', work.organization, 'Organization: ' + work.organization],
      ['start', work.start, work.start ? 'Started ' + dateText(work.start) : undefined],
      ['end', work.end, work.end ? 'Ended ' + dateText(work.end) : undefined],
    ]);
  for (const education of intel.education)
    add('education:' + education.id, 'education', [
      [
        'level',
        education.level,
        education.level[0]!.toUpperCase() +
          education.level.slice(1) +
          ' degree' +
          (education.status === 'completed' ? '' : ' studies'),
      ],
      ['field', education.field],
      ['institution', education.institution],
      ['status', education.status, 'Status: ' + education.status],
      [
        'graduation',
        education.graduation,
        education.graduation
          ? (education.status === 'completed' ? 'Graduated in ' : 'Graduation date: ') +
            dateText(education.graduation)
          : undefined,
      ],
    ]);
  for (const project of intel.projects)
    add('projects:' + project.id, 'projects', [
      ['name', project.name],
      ['description', project.description],
      ['start', project.start, project.start ? 'Started ' + dateText(project.start) : undefined],
      ['end', project.end, project.end ? 'Ended ' + dateText(project.end) : undefined],
    ]);
  for (const certification of intel.certifications)
    add('certifications:' + certification.id, 'certifications', [
      ['name', certification.name],
      ['issuer', certification.issuer, 'Issued by ' + certification.issuer],
      [
        'expires',
        certification.expires,
        certification.expires ? 'Expires ' + dateText(certification.expires) : undefined,
      ],
    ]);
  for (const fact of context.candidate.facts) {
    const section: DocumentSection =
      fact.field === 'skill'
        ? 'skills'
        : fact.field === 'experience'
          ? 'experience'
          : fact.field === 'project'
            ? 'projects'
            : ['education', 'degree', 'graduationYear', 'returnToSchool'].includes(fact.field)
              ? 'education'
              : 'identity';
    add('fact:' + fact.id, section, [['value', fact.value]]);
  }
  if (catalog.length > 5000 || canonicalJson(catalog).length > 500000)
    throw new Error('DOCUMENT_PLAN_LIMIT');
  return { claims: catalog, omitted, sectionOrder: [...sectionOrder] };
}

/** The same ordered selection contract is used by default generation, edits and suggestions. */
export async function buildDocumentPlan(
  context: ApprovedApplicationContext,
  kind: DocumentKind,
  proposed?: DocumentSelection,
): Promise<DocumentPlan> {
  const catalog = await documentCatalog(context, kind);
  if (!catalog.claims.length) throw new Error('UNSUPPORTED_CLAIM');
  if (!proposed && catalog.claims.length > 500) throw new Error('DOCUMENT_PLAN_LIMIT');
  const parsed = DocumentSelectionSchema.safeParse(
    proposed ?? { claims: catalog.claims.map((entry) => entry.claim) },
  );
  if (!parsed.success) throw new Error('UNSUPPORTED_CLAIM');
  const selection = parsed.data;
  const order = selection.sectionOrder ?? catalog.sectionOrder;
  if (
    new Set(order).size !== order.length ||
    order.some((section) => !catalog.sectionOrder.includes(section))
  )
    throw new Error('UNSUPPORTED_CLAIM');
  const byField = new Map(
    catalog.claims.map((entry) => [canonicalJson([entry.claim.subject, entry.claim.field]), entry]),
  );
  const chosen = new Map<string, CatalogEntry>();
  for (const claim of selection.claims) {
    const key = canonicalJson([claim.subject, claim.field]);
    const entry = byField.get(key);
    if (
      !entry ||
      chosen.has(key) ||
      !order.includes(entry.section) ||
      canonicalJson(entry.claim) !== canonicalJson(claim)
    )
      throw new Error('UNSUPPORTED_CLAIM');
    chosen.set(key, entry);
  }
  const sections = order
    .map((id) => ({
      id,
      title: sectionTitles[id],
      text: kind === 'cover-letter' ? (letterText[id] ?? []) : [],
      claims: [...chosen.values()]
        .filter((entry) => entry.section === id)
        .map((entry) => entry.claim),
    }))
    .filter((section) => section.claims.length || section.text.length);
  const body = {
    version: DOCUMENT_PLAN_VERSION,
    kind,
    contextSha256: context.hashes.context,
    template: context.template,
    sections,
    omitted: catalog.omitted,
  };
  if (canonicalJson(body).length > 128000) throw new Error('DOCUMENT_PLAN_LIMIT');
  return DocumentPlanSchema.parse({ ...body, contentSha256: await contentHash(body) });
}

export async function validateDocumentPlan(
  input: unknown,
  context: ApprovedApplicationContext,
): Promise<DocumentPlan> {
  const plan = DocumentPlanSchema.parse(input);
  const rebuilt = await buildDocumentPlan(context, plan.kind, {
    claims: plan.sections.flatMap((section) => section.claims),
    sectionOrder: plan.sections.map((section) => section.id),
  });
  if (canonicalJson(plan) !== canonicalJson(rebuilt))
    throw new Error('DOCUMENT_PLAN_HASH_MISMATCH');
  return plan;
}

export async function validateDocumentRevision(
  input: unknown,
  context: ApprovedApplicationContext,
): Promise<DocumentRevision> {
  const revision = DocumentRevisionSchema.parse(input);
  await validateDocumentPlan(revision.plan, context);
  const { revisionSha256, ...body } = revision;
  if ((await contentHash(body)) !== revisionSha256)
    throw new Error('DOCUMENT_REVISION_HASH_MISMATCH');
  return revision;
}
