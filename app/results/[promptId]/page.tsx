import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import { prisma } from '@/lib/prisma'
import { getViewer, readablePromptWhere } from '@/lib/access'
import { getLabelsForProject } from '@/lib/projects'
import { Badge } from '@/components/ui/badge'
import { RunSessionPicker, SessionOption } from '@/components/run-session-picker'
import { PLATFORM_LABELS, PLATFORM_COLORS } from '@/lib/utils'
import { getDetectionContext } from '@/lib/detection-context'
import { splitMentions, citationPointsTo, type DetectionContext } from '@/lib/detection'
import { SentimentBreakdown } from '@/components/sentiment-breakdown'
import { ChevronLeft, ExternalLink, MapPin, Building2, Tag, Heart, Info } from 'lucide-react'

export const dynamic = 'force-dynamic'

async function getPromptData(promptId: string, sessionId: string | null) {
  return prisma.prompt.findUnique({
    where: { id: promptId },
    include: {
      batch: true,
      results: {
        where: sessionId ? { runSessionId: sessionId } : undefined,
        include: { citations: true },
        orderBy: { platform: 'asc' },
      },
    },
  })
}

interface DetectedBrand {
  competitorId: string
  brandName: string
  isMentioned: boolean
  isCited: boolean
  sentiment: string
}

// Fetched separately from the core prompt query (and always fails soft) so a
// not-yet-migrated CompetitorMention table can never break this page's core data.
async function getCompetitorMentionsByResult(resultIds: string[]): Promise<Map<string, DetectedBrand[]>> {
  const map = new Map<string, DetectedBrand[]>()
  if (resultIds.length === 0) return map
  try {
    const mentions = await prisma.competitorMention.findMany({
      where: { resultId: { in: resultIds } },
      include: { competitor: { select: { brandName: true } } },
    })
    for (const m of mentions) {
      const list = map.get(m.resultId) ?? []
      list.push({ competitorId: m.competitorId, brandName: m.competitor.brandName, isMentioned: m.isMentioned, isCited: m.isCited, sentiment: m.sentiment })
      map.set(m.resultId, list)
    }
  } catch { /* CompetitorMention table not migrated yet, or DB unreachable */ }
  return map
}

async function getSessionsForPrompt(promptId: string): Promise<SessionOption[]> {
  const sessions = await prisma.runSession.findMany({
    where: { results: { some: { promptId } } },
    orderBy: { startedAt: 'desc' },
    select: { id: true, startedAt: true, triggeredBy: true, _count: { select: { results: true } } },
  })
  return sessions.map((s) => ({
    id: s.id,
    startedAt: s.startedAt.toISOString(),
    triggeredBy: s.triggeredBy,
    resultCount: s._count.results,
  }))
}

const PLATFORM_ORDER = ['chatgpt', 'claude', 'perplexity', 'gemini', 'google_aio']
const EXCLUDED_PLATFORMS = new Set(['google_ai_mode'])

export default async function ResultsDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ promptId: string }>
  searchParams: Promise<{ session?: string }>
}) {
  const [{ promptId }, { session: sessionParam }] = await Promise.all([params, searchParams])

  const viewer = await getViewer().catch(() => null)
  if (!viewer) redirect(`/login?callbackUrl=/results/${promptId}`)
  const canRead = await prisma.prompt
    .count({ where: { id: promptId, ...readablePromptWhere(viewer) } })
    .catch(() => 0)
  if (!canRead) notFound()

  let sessions: SessionOption[] = []
  try { sessions = await getSessionsForPrompt(promptId) } catch { /* DB not configured */ }

  // Default to the most recent session; honour explicit ?session= param if valid
  const activeSessionId =
    sessionParam && sessions.find((s) => s.id === sessionParam)
      ? sessionParam
      : sessions[0]?.id ?? null

  let prompt: Awaited<ReturnType<typeof getPromptData>> = null
  try { prompt = await getPromptData(promptId, activeSessionId) } catch { /* DB not configured */ }
  if (!prompt) notFound()

  const sortedResults = [...prompt.results]
    .filter((r) => !EXCLUDED_PLATFORMS.has(r.platform))
    .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))

  const activeSession = sessions.find((s) => s.id === activeSessionId)

  // The same brand and competitors the prompt's runs were scored against, so
  // highlights and badges here always agree with the stored results.
  const ctx = await getDetectionContext(prompt)
  const labels = await getLabelsForProject(prompt.projectId ?? prompt.batch.projectId)
  const brand = ctx.brand
  const competitors = ctx.competitors

  const mentionsByResult = await getCompetitorMentionsByResult(sortedResults.map((r) => r.id))

  const brandSummary = [
    {
      id: 'you',
      brandName: brand.label,
      isYou: true,
      mentionedCount: sortedResults.filter((r) => r.isMentioned).length,
      citedCount: sortedResults.filter((r) => r.isCited).length,
    },
    ...competitors.map((c) => ({
      id: c.id,
      brandName: c.label,
      isYou: false,
      mentionedCount: sortedResults.filter((r) => (mentionsByResult.get(r.id) ?? []).some((m) => m.competitorId === c.id && m.isMentioned)).length,
      citedCount: sortedResults.filter((r) => (mentionsByResult.get(r.id) ?? []).some((m) => m.competitorId === c.id && m.isCited)).length,
    })),
  ]
  const platformCount = sortedResults.length

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2">
        <Link href="/dashboard" className="flex items-center gap-1 text-sm text-(--c-accent) hover:text-(--c-ink) font-medium transition-colors">
          <ChevronLeft className="h-4 w-4" />
          Dashboard
        </Link>
        <span className="text-(--c-faint)">/</span>
        <span className="text-sm text-(--c-muted)">Prompt Results</span>
      </div>

      {/* Description */}
      <div className="flex gap-3 p-4 bg-(--c-tint) border border-(--c-accent-faint) rounded-xl">
        <Info className="h-4 w-4 text-(--c-accent) flex-shrink-0 mt-0.5" />
        <div className="text-sm text-(--c-ink) leading-relaxed">
          <span className="font-semibold">AI Visibility Results — </span>
          This report shows how each AI platform responded to the prompt below. For each platform we record whether {brand.label} was <span className="font-semibold">mentioned</span> by name, whether a <span className="font-semibold">{brand.domains[0] ?? 'brand'} link was cited</span> in the response, the overall <span className="font-semibold">sentiment</span> of the response, and the source URLs involved — split into <span className="font-semibold">Citations</span> the platform explicitly referenced in its answer and sources <span className="font-semibold">also surfaced in search</span> that it retrieved but didn&apos;t directly cite.
        </div>
      </div>

      {/* Prompt metadata card */}
      <div className="bg-white rounded-xl border border-(--c-line) p-6">
        <div className="flex items-start justify-between gap-4 mb-5">
          <p className="text-base font-medium text-(--c-text) leading-relaxed flex-1">{prompt.promptText}</p>
          <Badge variant={prompt.promptType === 'brand' ? 'default' : 'secondary'} className="flex-shrink-0">
            {prompt.promptType}
          </Badge>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-(--c-line-soft)">
          <MetaItem icon={<Building2 className="h-4 w-4 text-(--c-subtle)" />} label={labels.entity} value={prompt.communityName} />
          <MetaItem icon={<MapPin className="h-4 w-4 text-(--c-subtle)" />} label="City / Market" value={prompt.city + (prompt.market ? ` · ${prompt.market}` : '')} />
          <MetaItem icon={<Tag className="h-4 w-4 text-(--c-subtle)" />} label="Category" value={prompt.category} />
          <MetaItem icon={<Heart className="h-4 w-4 text-(--c-subtle)" />} label={labels.levelOfCare} value={prompt.levelOfCare} />
        </div>
      </div>

      {/* Run session picker + date label */}
      {sessions.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <RunSessionPicker
            sessions={sessions}
            currentSessionId={activeSessionId ?? undefined}
            basePath={`/results/${promptId}`}
          />
          {activeSession && (
            <p className="text-xs text-(--c-subtle)">
              Showing results from{' '}
              <span className="font-medium text-(--c-muted)">
                {new Date(activeSession.startedAt).toLocaleDateString('en-US', {
                  month: 'long', day: 'numeric', year: 'numeric',
                })}{' '}
                at{' '}
                {new Date(activeSession.startedAt).toLocaleTimeString('en-US', {
                  hour: 'numeric', minute: '2-digit',
                })}
              </span>
            </p>
          )}
        </div>
      )}

      {/* Competitor summary strip */}
      {competitors.length > 0 && platformCount > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {brandSummary.map((b) => (
            <div
              key={b.id}
              className={
                b.isYou
                  ? 'bg-(--c-tint) border border-(--c-accent-faint) rounded-xl p-3.5'
                  : 'bg-white border border-(--c-line) rounded-xl p-3.5'
              }
            >
              <p className={`text-xs font-semibold mb-2 truncate ${b.isYou ? 'text-(--c-ink)' : 'text-(--c-text)'}`}>
                {b.brandName}{b.isYou && ' (You)'}
              </p>

              <div className="space-y-0.5 mb-1.5">
                <p className="text-[9px] font-semibold text-(--c-subtle) uppercase tracking-wider">Mentions</p>
                <p className="text-xl font-extrabold text-(--c-ink) leading-none">
                  {b.mentionedCount}<span className="text-xs font-semibold text-(--c-muted)"> / {platformCount} platforms</span>
                </p>
              </div>
              <div className="flex gap-1 mb-2.5">
                {sortedResults.map((r) => {
                  const filled = b.isYou ? r.isMentioned : (mentionsByResult.get(r.id) ?? []).some((m) => m.competitorId === b.id && m.isMentioned)
                  return (
                    <div
                      key={r.id}
                      className="h-1.5 flex-1 rounded-sm"
                      style={{ backgroundColor: filled ? (b.isYou ? 'var(--c-accent)' : 'var(--c-subtle)') : 'var(--c-line-soft)' }}
                    />
                  )
                })}
              </div>

              <div className="space-y-0.5 mb-1.5">
                <p className="text-[9px] font-semibold text-(--c-subtle) uppercase tracking-wider">Citations</p>
                <p className="text-base font-bold text-[#b45309] leading-none">
                  {b.citedCount}<span className="text-xs font-semibold text-(--c-muted)"> / {platformCount} platforms</span>
                </p>
              </div>
              <div className="flex gap-1">
                {sortedResults.map((r) => {
                  const filled = b.isYou ? r.isCited : (mentionsByResult.get(r.id) ?? []).some((m) => m.competitorId === b.id && m.isCited)
                  return (
                    <div
                      key={r.id}
                      className="h-1.5 flex-1 rounded-sm"
                      style={{ backgroundColor: filled ? '#d97706' : 'var(--c-line-soft)' }}
                    />
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Sentiment breakdown for this prompt's responses */}
      {sortedResults.length > 0 && <SentimentBreakdown results={sortedResults} title="Sentiment Across Platforms" />}

      {/* Platform results */}
      {sortedResults.length === 0 ? (
        <div className="bg-white rounded-xl border border-(--c-line) py-16 text-center">
          <p className="text-(--c-subtle) mb-3">No results yet for this prompt.</p>
          <Link href="/run" className="text-sm font-semibold text-(--c-accent) hover:text-(--c-ink) transition-colors">
            Run prompts →
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {sortedResults.map((result) => {
            const color = PLATFORM_COLORS[result.platform] || 'var(--c-ink)'
            const label = PLATFORM_LABELS[result.platform] || result.platform
            const isNoAIO = result.responseText?.startsWith('[No AI Overview]')
            return (
              <div key={result.id} className="bg-white rounded-xl border border-(--c-line) flex flex-col overflow-hidden">
                {/* Platform header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-(--c-line-soft)">
                  <div className="flex items-center gap-2.5">
                    <div className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
                    <span className="font-semibold text-(--c-ink) text-sm">{label}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {!isNoAIO && (result.isMentioned ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Mentioned
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-(--c-page) text-(--c-subtle)">
                        Not Mentioned
                      </span>
                    ))}
                    {!isNoAIO && result.isCited && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-(--c-tint) text-(--c-ink) border border-(--c-accent-faint)">
                        Cited
                      </span>
                    )}
                    {/* Sentiment only means something on a response that actually mentions the brand */}
                    {!isNoAIO && result.isMentioned && (result.sentiment === 'positive' ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Positive
                      </span>
                    ) : result.sentiment === 'negative' ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                        Negative
                      </span>
                    ) : result.sentiment ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-(--c-page) text-(--c-subtle)">
                        Neutral
                      </span>
                    ) : null)}
                  </div>
                </div>

                {/* Brands detected (yours + tracked competitors) */}
                {competitors.length > 0 && (() => {
                  const detected = [
                    ...(result.isMentioned ? [{ id: 'you', brandName: brand.label, isYou: true, sentiment: result.sentiment }] : []),
                    ...(mentionsByResult.get(result.id) ?? [])
                      .filter((m) => m.isMentioned)
                      .map((m) => ({ id: m.competitorId, brandName: m.brandName, isYou: false, sentiment: m.sentiment })),
                  ]
                  if (detected.length === 0) return null
                  return (
                    <div className="px-5 pt-4">
                      <p className="text-[10px] font-semibold text-(--c-subtle) uppercase tracking-wider mb-2">Brands Detected</p>
                      <div className="flex flex-wrap gap-1.5">
                        {detected.map((d) => {
                          const tone = d.sentiment === 'positive'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : d.sentiment === 'negative'
                            ? 'bg-rose-50 border-rose-200 text-rose-800'
                            : 'bg-(--c-surface) border-(--c-line-soft) text-(--c-muted)'
                          return (
                            <span
                              key={d.id}
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10.5px] font-semibold ${tone} ${d.isYou ? 'ring-1 ring-inset ring-(--c-accent)' : ''}`}
                            >
                              {d.brandName}{d.isYou && ' · You'}
                            </span>
                          )
                        })}
                      </div>
                    </div>
                  )
                })()}

                {/* Response text */}
                <div className="px-5 py-4 flex-1">
                  <p className="text-[10px] font-semibold text-(--c-subtle) uppercase tracking-wider mb-2">Response</p>
                  {isNoAIO ? (
                    <p className="text-xs text-(--c-subtle) italic">No AI Overview was served for this query.</p>
                  ) : (
                    <p className="text-xs text-(--c-text) leading-relaxed">{highlightTerms(result.responseText ?? '', ctx)}</p>
                  )}
                </div>

                {/* Fan-out queries: the searches the platform ran to build its answer */}
                {result.fanOutQueries.length > 0 && (
                  <div className="px-5 pb-4">
                    <p
                      className="text-[10px] font-semibold text-(--c-subtle) uppercase tracking-wider mb-2"
                      title="Fan-out queries: the web searches the platform ran behind the scenes to build this answer"
                    >
                      Searches Run ({result.fanOutQueries.length})
                    </p>
                    <ul className="flex flex-wrap gap-1.5">
                      {result.fanOutQueries.map((q) => (
                        <li
                          key={q}
                          className="rounded-md border border-(--c-line-soft) bg-(--c-surface) px-2 py-1 text-[11px] text-(--c-muted)"
                        >
                          {highlightTerms(q, ctx)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Citations */}
                {result.citations.length > 0 && (() => {
                  const explicitCitations = result.citations.filter((c) => c.isExplicitCitation)
                  const additionalSources = result.citations.filter((c) => !c.isExplicitCitation)
                  return (
                    <div className="px-5 pb-4 border-t border-(--c-line-soft) pt-3 space-y-3">
                      {explicitCitations.length > 0 && (
                        <div>
                          <p className="text-[10px] font-semibold text-(--c-subtle) uppercase tracking-wider mb-2">
                            Citations ({explicitCitations.length})
                          </p>
                          <div className="space-y-1.5">
                            {explicitCitations.map((citation) => (
                              <CitationLink key={citation.id} citation={citation} ctx={ctx} />
                            ))}
                          </div>
                        </div>
                      )}
                      {additionalSources.length > 0 && (
                        <div>
                          <p
                            className="text-[10px] font-semibold text-(--c-faint) uppercase tracking-wider mb-2"
                            title="Pages the platform's web search retrieved but did not directly cite in its answer"
                          >
                            Also Surfaced in Search ({additionalSources.length})
                          </p>
                          <div className="space-y-1.5 opacity-75">
                            {additionalSources.map((citation) => (
                              <CitationLink key={citation.id} citation={citation} ctx={ctx} />
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// Highlights your brand's names (and the prompt's own entity) in yellow and
// tracked competitors' names in blue, using detection's own whole-word
// matching, so a highlight here always agrees with the "Mentioned" badge.
function highlightTerms(text: string, ctx: DetectionContext): React.ReactNode {
  const segments = splitMentions(text, [
    { owner: { label: ctx.brand.label, isYou: true }, terms: [...ctx.brand.names, ctx.entityName ?? ''] },
    ...ctx.competitors.map((c) => ({ owner: { label: c.label, isYou: false }, terms: c.names })),
  ])
  return segments.map((seg, i) =>
    seg.owner ? (
      <mark
        key={i}
        title={seg.owner.isYou ? 'Your brand' : `Tracked competitor: ${seg.owner.label}`}
        className={seg.owner.isYou ? 'bg-yellow-100 text-yellow-900 rounded px-0.5' : 'bg-sky-100 text-sky-900 rounded px-0.5'}
      >
        {seg.text}
      </mark>
    ) : (
      seg.text
    )
  )
}

function CitationLink({
  citation,
  ctx,
}: {
  citation: { id: string; url: string; title: string; domain: string }
  ctx: DetectionContext
}) {
  const owner = citationPointsTo(citation, ctx.brand.domains)
    ? { label: ctx.brand.label, isYou: true }
    : (() => {
        const c = ctx.competitors.find((c) => citationPointsTo(citation, c.domains))
        return c ? { label: c.label, isYou: false } : null
      })()
  return (
    <a
      href={citation.url}
      target="_blank"
      rel="noopener noreferrer"
      className={`flex items-start gap-2 p-2 rounded-lg transition-colors group ${
        owner
          ? owner.isYou
            ? 'bg-(--c-tint) ring-1 ring-inset ring-(--c-accent) hover:bg-(--c-tint-strong)'
            : 'bg-sky-50 ring-1 ring-inset ring-sky-200 hover:bg-sky-100'
          : 'bg-(--c-surface) hover:bg-(--c-tint)'
      }`}
    >
      <ExternalLink className="h-3 w-3 text-(--c-subtle) mt-0.5 flex-shrink-0 group-hover:text-(--c-accent) transition-colors" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-(--c-ink) truncate">{citation.title}</p>
        <p className="text-[10px] text-(--c-subtle)">{citation.domain}</p>
      </div>
      {owner && (
        <span
          className={`flex-shrink-0 inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-bold ${
            owner.isYou ? 'bg-(--c-accent) text-white' : 'bg-sky-600 text-white'
          }`}
        >
          {owner.isYou ? 'You' : owner.label}
        </span>
      )}
    </a>
  )
}

function MetaItem({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2.5">
      {icon}
      <div>
        <p className="text-[10px] text-(--c-subtle) uppercase tracking-wide font-medium">{label}</p>
        <p className="text-sm font-medium text-(--c-ink)">{value || '—'}</p>
      </div>
    </div>
  )
}
