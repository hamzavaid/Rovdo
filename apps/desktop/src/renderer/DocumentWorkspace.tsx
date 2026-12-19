import { useEffect, useRef, useState } from 'react';
import { intelligenceOf } from '@rovdo/career';
import { canonicalJson } from '@rovdo/shared';
import type {
  ApprovedApplicationContext,
  CandidateProfile,
  DocumentApproval,
  DocumentArtifactManifest,
  DocumentClaim,
  DocumentKind,
  DocumentRevision,
  DocumentRenderResult,
  Job,
  RankingProfile,
} from '@rovdo/shared';
import { ProfileDialog } from './ProfileDialog';
import { useActionState } from './action-state';

type Preview = { reviewId: string; context: ApprovedApplicationContext };
type History = Extract<DocumentRenderResult, { kind: 'history' }>['revisions'];

function PagePreview({
  png,
  page,
  onPresented,
}: {
  png: string;
  page: number;
  onPresented: (page: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const presented = useRef(onPresented);
  presented.current = onPresented;
  useEffect(() => {
    let canceled = false;
    setFailed(false);
    const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
    void createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      .then((bitmap) => {
        if (!canceled) {
          const context = canvas.current?.getContext('2d');
          if (!context) setFailed(true);
          else {
            context.drawImage(bitmap, 0, 0);
            presented.current(page);
          }
        }
        bitmap.close();
      })
      .catch(() => {
        if (!canceled) setFailed(true);
      });
    return () => {
      canceled = true;
    };
  }, [png, page]);
  return failed ? (
    <p role="alert">Page preview could not be displayed.</p>
  ) : (
    <canvas
      ref={canvas}
      width={612}
      height={792}
      style={{ maxWidth: '100%', height: 'auto' }}
      role="img"
      aria-label={`Rendered page ${page}`}
    />
  );
}

export function DocumentWorkspace({
  job,
  profile,
  rankings,
  rankingId,
  onClose,
}: {
  job: Job;
  profile: CandidateProfile | null;
  rankings: RankingProfile[];
  rankingId: string;
  onClose: () => void;
}) {
  const api = window.rovdo!;
  const [kind, setKind] = useState<DocumentKind>('resume');
  const [ranking, setRanking] = useState(rankingId);
  const [facts, setFacts] = useState<string[]>([]);
  const [qualifications, setQualifications] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [snapshotId, setSnapshotId] = useState('');
  const [context, setContext] = useState<ApprovedApplicationContext>();
  const [revision, setRevision] = useState<DocumentRevision>();
  const [parent, setParent] = useState<DocumentRevision>();
  const [catalog, setCatalog] = useState<DocumentClaim[]>([]);
  const [selected, setSelected] = useState<DocumentClaim[]>([]);
  const [history, setHistory] = useState<History>([]);
  const [manifest, setManifest] = useState<DocumentArtifactManifest>();
  const [approval, setApproval] = useState<DocumentApproval | null>(null);
  const [stale, setStale] = useState(false);
  const [page, setPage] = useState(1);
  const [png, setPng] = useState('');
  const [reviewedPages, setReviewedPages] = useState<number[]>([]);
  const [citation, setCitation] = useState('');
  const citationRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (citation) citationRef.current?.focus();
  }, [citation]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const action = useActionState();
  const intel = profile ? intelligenceOf(profile) : undefined;
  const options = intel
    ? [
        ...intel.skills.map((q) => ({ id: 'skills:' + q.id, label: q.displayName ?? q.skillId })),
        ...intel.experience.map((q) => ({
          id: 'experience:' + q.id,
          label: q.title + ' — ' + q.organization,
        })),
        ...intel.education.map((q) => ({
          id: 'education:' + q.id,
          label: q.field + ' — ' + q.institution,
        })),
        ...intel.projects.map((q) => ({ id: 'projects:' + q.id, label: q.name })),
        ...intel.certifications.map((q) => ({ id: 'certifications:' + q.id, label: q.name })),
      ]
    : [];
  const key = (claim: DocumentClaim) => canonicalJson(claim);
  const claims = revision?.plan.sections.flatMap((s) => s.claims) ?? [];
  const before = parent?.plan.sections.flatMap((s) => s.claims) ?? [];
  const removed = before.filter((c) => !claims.some((next) => key(next) === key(c)));
  const added = claims.filter((c) => !before.some((previous) => key(previous) === key(c)));
  const changed = canonicalJson(selected) !== canonicalJson(claims);
  const act = (label: string, work: () => Promise<void>) => {
    void action.run(label, async () => {
      setError('');
      setStatus('');
      try {
        await work();
      } catch (e) {
        const code = e instanceof Error ? e.message : 'INTERNAL_ERROR';
        setError(
          code === 'DOCUMENT_EXPORT_AUDIT_PENDING'
            ? 'Document saved, but the local export audit is pending.'
            : code.replaceAll('_', ' '),
        );
        if (code === 'DOCUMENT_INPUTS_STALE') setStale(true);
      }
    });
  };
  async function refreshHistory() {
    const result = await api.documentRender({ op: 'history', jobId: job.id });
    if (result.ok && result.kind === 'history') setHistory(result.revisions);
  }
  useEffect(() => {
    void api
      .documentRender({ op: 'history', jobId: job.id })
      .then((result) => {
        if (result.ok && result.kind === 'history') setHistory(result.revisions);
      })
      .catch(() => setError('Unable to load document history.'));
  }, [api, job.id]);
  function toggle(ids: string[], id: string) {
    return ids.includes(id) ? ids.filter((value) => value !== id) : [...ids, id];
  }
  async function showPage(m: DocumentArtifactManifest, number: number) {
    const result = await api.documentRender({
      op: 'preview',
      revisionId: m.revisionId,
      page: number,
    });
    if (!result.ok) throw new Error(result.code);
    if (result.kind !== 'preview' || result.pdfSha256 !== m.pdf.sha256)
      throw new Error('DOCUMENT_ARTIFACT_CORRUPT');
    setPage(number);
    setPng(result.pngBase64);
  }
  async function openRevision(value: DocumentRevision, isStale: boolean) {
    setRevision(value);
    setSnapshotId(value.snapshotId);
    setKind(value.plan.kind);
    setStale(isStale);
    setPreview(undefined);
    setParent(undefined);
    setManifest(undefined);
    setApproval(null);
    setPng('');
    setReviewedPages([]);
    setCitation('');
    setContext(undefined);
    setSelected(value.plan.sections.flatMap((s) => s.claims));
    setCatalog(value.plan.sections.flatMap((s) => s.claims));
    const result = await api.documentRender({ op: 'context', revisionId: value.id });
    if (!result.ok) throw new Error(result.code);
    if (result.kind === 'context') setContext(result.context);
    if (value.parentId) {
      const prior = await api.documentDrafts({ op: 'get', revisionId: value.parentId });
      if (prior.ok && prior.kind === 'revision') setParent(prior.revision);
    }
    if (!isStale) {
      const allowed = await api.documentDrafts({ op: 'catalog', snapshotId: value.snapshotId });
      if (allowed.ok && allowed.kind === 'catalog') setCatalog(allowed.claims.map((c) => c.claim));
    }
    const artifact = await api.documentRender({ op: 'get', revisionId: value.id });
    if (artifact.ok && artifact.kind === 'artifact') {
      setManifest(artifact.manifest);
      setStale(artifact.stale);
      const approved = await api.documentRender({ op: 'approval', revisionId: value.id });
      if (approved.ok && approved.kind === 'approval') setApproval(approved.approval);
      await showPage(artifact.manifest, 1);
    } else if (!artifact.ok && artifact.code !== 'DOCUMENT_ARTIFACT_NOT_FOUND')
      throw new Error(artifact.code);
  }
  async function createDraft(id: string) {
    const result = await api.documentDrafts({ op: 'create', snapshotId: id });
    if (!result.ok) throw new Error(result.code);
    if (result.kind === 'revision') await openRevision(result.revision, result.stale);
    await refreshHistory();
  }
  function startOver() {
    setRevision(undefined);
    setSnapshotId('');
    setPreview(undefined);
    setContext(undefined);
    setManifest(undefined);
    setApproval(null);
    setParent(undefined);
    setStale(false);
    setPng('');
  }
  return (
    <ProfileDialog
      title={`Application documents — ${job.title}`}
      closeLabel="Close documents"
      onClose={() => {
        if (!action.pending) onClose();
      }}
      className="document-workspace"
    >
      {history.length > 0 && (
        <label>
          Saved revisions
          <select
            value={revision?.id ?? ''}
            disabled={action.pending}
            onChange={(e) => {
              const id = e.target.value;
              if (id)
                act('Loading revision', async () => {
                  const result = await api.documentDrafts({ op: 'get', revisionId: id });
                  if (!result.ok) throw new Error(result.code);
                  if (result.kind === 'revision') await openRevision(result.revision, result.stale);
                });
            }}
          >
            <option value="">Choose a revision</option>
            {history.map((item) => (
              <option key={item.id} value={item.id}>
                {item.kind} — {new Date(item.createdAt).toLocaleString()} — {item.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      {(revision || snapshotId || preview) && (
        <button disabled={action.pending} onClick={startOver}>
          Start new document
        </button>
      )}
      {!revision && !snapshotId && !preview && (
        <>
          <label>
            Document kind{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value as DocumentKind)}>
              <option value="resume">Resume</option>
              <option value="cover-letter">Cover letter</option>
            </select>
          </label>
          <label>
            Ranking configuration{' '}
            <select value={ranking} onChange={(e) => setRanking(e.target.value)}>
              {rankings.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <fieldset disabled={action.pending}>
            <legend>Select candidate evidence to include</legend>
            {profile?.facts.map((f) => (
              <label key={f.id}>
                <input
                  type="checkbox"
                  checked={facts.includes(f.id)}
                  onChange={() => setFacts(toggle(facts, f.id))}
                />
                {f.field}: {f.value} ({f.verified ? 'verified' : 'unverified'})
              </label>
            ))}
            {options.map((q) => (
              <label key={q.id}>
                <input
                  type="checkbox"
                  checked={qualifications.includes(q.id)}
                  onChange={() => setQualifications(toggle(qualifications, q.id))}
                />
                {q.label}
              </label>
            ))}
          </fieldset>
          <button
            disabled={action.pending || !ranking || (!facts.length && !qualifications.length)}
            onClick={() =>
              act('Checking evidence', async () => {
                const result = await api.documentInputs({
                  op: 'preview',
                  jobId: job.id,
                  rankingId: ranking,
                  kind,
                  factIds: facts,
                  qualificationIds: qualifications,
                });
                if (!result.ok) throw new Error(result.code);
                if (result.kind === 'preview') setPreview(result);
              })
            }
          >
            Review selected evidence
          </button>
        </>
      )}
      {preview && !snapshotId && (
        <>
          <h3>Approved input preview</h3>
          {preview.context.claims.map((c) => (
            <p key={c.subject}>
              {c.subject} — {c.evidenceIds.join(', ')}
            </p>
          ))}
          {preview.context.candidate.qualifications.evidence.map((e) => (
            <p key={e.id}>
              {e.id} — {e.excerpt}
            </p>
          ))}
          {preview.context.omitted.map((o) => (
            <p key={o.id}>
              Omitted {o.id}: {o.reason}
            </p>
          ))}
          <button
            disabled={action.pending}
            onClick={() =>
              act('Confirming evidence', async () => {
                const result = await api.documentInputs({
                  op: 'confirm',
                  reviewId: preview.reviewId,
                  expectedContextSha256: preview.context.hashes.context,
                });
                if (!result.ok) throw new Error(result.code);
                if (result.kind === 'confirmed') {
                  setSnapshotId(result.snapshotId);
                  await createDraft(result.snapshotId);
                }
              })
            }
          >
            Confirm evidence and create draft
          </button>
        </>
      )}
      {snapshotId && !revision && (
        <button
          disabled={action.pending}
          onClick={() => act('Creating draft', () => createDraft(snapshotId))}
        >
          Retry draft creation
        </button>
      )}
      {revision && (
        <>
          <h3>{revision.plan.kind === 'resume' ? 'Resume' : 'Cover letter'} revision</h3>
          {stale && (
            <p role="alert">Inputs have changed. Review new evidence to create a fresh document.</p>
          )}
          {revision.plan.sections.map((section) => (
            <section key={section.id}>
              <h4>{section.title || section.id}</h4>
              {section.text.map((text) => (
                <p key={text}>{text}</p>
              ))}
              {section.claims.map((claim) => (
                <p key={key(claim)}>
                  {claim.statement}{' '}
                  {claim.evidenceIds.map((id) => (
                    <button
                      key={id}
                      onClick={() => {
                        setCitation(id);
                        citationRef.current?.focus();
                      }}
                    >
                      Evidence {id}
                    </button>
                  ))}
                </p>
              ))}
            </section>
          ))}
          {citation && (
            <section ref={citationRef} aria-label="Selected evidence" tabIndex={-1}>
              <strong>{citation}</strong>
              <p>
                {context?.candidate.qualifications.evidence.find((e) => e.id === citation)?.excerpt}
              </p>
            </section>
          )}
          {revision.plan.omitted.map((o) => (
            <p key={o.id}>
              Omitted {o.id}: {o.reason}
            </p>
          ))}
          <details open>
            <summary>Changes from {parent ? 'previous revision' : 'starting draft'}</summary>
            {parent ? (
              <>
                <ul>
                  {removed.map((c) => (
                    <li key={key(c)}>Removed: {c.statement}</li>
                  ))}
                  {added.map((c) => (
                    <li key={key(c)}>Added: {c.statement}</li>
                  ))}
                </ul>
                <p>
                  Previous section order:{' '}
                  {parent.plan.sections.map((section) => section.title || section.id).join(' / ')}
                </p>
                <p>
                  Current section order:{' '}
                  {revision.plan.sections.map((section) => section.title || section.id).join(' / ')}
                </p>
                <p>
                  {canonicalJson(parent.plan.sections) === canonicalJson(revision.plan.sections)
                    ? 'No content changes'
                    : 'Content or ordering changed'}
                </p>
              </>
            ) : (
              <p>Initial deterministic draft</p>
            )}
          </details>
          {!stale && (
            <fieldset disabled={action.pending}>
              <legend>Edit included claims</legend>
              {catalog.map((c) => (
                <label key={key(c)}>
                  <input
                    type="checkbox"
                    checked={selected.some((s) => key(s) === key(c))}
                    onChange={() =>
                      setSelected((old) =>
                        old.some((s) => key(s) === key(c))
                          ? old.filter((s) => key(s) !== key(c))
                          : [...old, c],
                      )
                    }
                  />
                  {c.statement}
                </label>
              ))}
              <button
                disabled={!changed || !selected.length}
                onClick={() =>
                  act('Saving edited revision', async () => {
                    const result = await api.documentDrafts({
                      op: 'edit',
                      revisionId: revision.id,
                      selection: { claims: selected },
                    });
                    if (!result.ok) throw new Error(result.code);
                    if (result.kind === 'revision')
                      await openRevision(result.revision, result.stale);
                    await refreshHistory();
                  })
                }
              >
                Save edited revision
              </button>
            </fieldset>
          )}
          <button
            disabled={action.pending || stale || changed}
            onClick={() =>
              act('Rendering document', async () => {
                const result = await api.documentRender({ op: 'render', revisionId: revision.id });
                if (!result.ok) throw new Error(result.code);
                if (result.kind === 'artifact') {
                  setManifest(result.manifest);
                  setReviewedPages([]);
                  await showPage(result.manifest, 1);
                }
              })
            }
          >
            Render document
          </button>
          {manifest && (
            <section aria-label="Rendered document preview">
              <p>
                Page {page} of {manifest.pages.length}
              </p>
              {png && (
                <PagePreview
                  png={png}
                  page={page}
                  onPresented={(number) => {
                    setReviewedPages((old) => (old.includes(number) ? old : [...old, number]));
                  }}
                />
              )}
              <div className="button-row">
                <button
                  disabled={action.pending || page === 1}
                  onClick={() => act('Loading preview', () => showPage(manifest, page - 1))}
                >
                  Previous page
                </button>
                <button
                  disabled={action.pending || page === manifest.pages.length}
                  onClick={() => act('Loading preview', () => showPage(manifest, page + 1))}
                >
                  Next page
                </button>
              </div>
              {approval ? (
                <p role="status">Approved revision {approval.id.slice(0, 8)}</p>
              ) : (
                <button
                  disabled={
                    action.pending ||
                    stale ||
                    changed ||
                    reviewedPages.length !== manifest.pages.length
                  }
                  onClick={() =>
                    act('Approving revision', async () => {
                      const result = await api.documentRender({
                        op: 'approve',
                        revisionId: revision.id,
                        manifestSha256: manifest.manifestSha256,
                      });
                      if (!result.ok) throw new Error(result.code);
                      if (result.kind === 'approval') setApproval(result.approval);
                    })
                  }
                >
                  Approve exact rendered revision
                </button>
              )}
              {approval &&
                (['docx', 'pdf'] as const).map((format) => (
                  <button
                    key={format}
                    disabled={action.pending || stale || changed}
                    onClick={() =>
                      act('Exporting document', async () => {
                        const result = await api.documentRender({
                          op: 'export',
                          revisionId: revision.id,
                          approvalId: approval.id,
                          format,
                        });
                        if (!result.ok) throw new Error(result.code);
                        setStatus(
                          result.kind === 'exported' ? 'Document saved locally.' : 'Save canceled.',
                        );
                      })
                    }
                  >
                    Export {format.toUpperCase()}
                  </button>
                ))}
            </section>
          )}
        </>
      )}
      {action.label && <p role="status">{action.label}…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </ProfileDialog>
  );
}
