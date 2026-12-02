import { memo } from 'react'
import { CardFrame } from '@/components/panels/CardFrame'
import type { PingQualityStat } from '@/api/metrics'
import { contentFs } from '@/utils/fontScale'

/**
 * NetworkQualityPanel — latency distribution, not just its mean.
 *
 * A mean hides the failure mode that actually hurts: a route averaging 46ms
 * with a 312ms p99 stutters badly, while a steady 50ms does not. Komari 1.2.6
 * computes p50/p99/stddev server-side, so the shape of the distribution is
 * finally free to show.
 *
 * `p99_p50_ratio` from the API is a RELATIVE EXCESS — (p99-p50)/p50 — not a
 * multiple. 0.004 means p99 sits 0.4% above p50 (rock steady); 1.0 means it is
 * double. Rendered as a percentage so the number cannot be misread as "×".
 */

/** Jitter bands, in relative excess of p99 over p50 (or max over avg in scalar mode). */
function jitterColor(ratio: number): string {
  if (ratio >= 1) return 'var(--signal-bad)' // p99/max at least 2× baseline
  if (ratio >= 0.3) return 'var(--signal-warn)'
  return 'var(--signal-good)'
}

function fmtMs(v?: number): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return v < 10 ? v.toFixed(1) : v.toFixed(0)
}

/** Bar width: full scale at 1.0 (2× baseline) — beyond that it pins. */
function jitterWidth(ratio: number): number {
  return Math.min(100, Math.max(2, ratio * 100))
}

function isFiniteNum(v?: number): v is number {
  return v != null && Number.isFinite(v)
}

function isStatDead(s: PingQualityStat): boolean {
  if ((s.loss ?? 0) >= 100) return true
  if (s.valid != null && s.valid <= 0) return true
  return !(
    isFiniteNum(s.p50) ||
    isFiniteNum(s.avg) ||
    isFiniteNum(s.latest) ||
    isFiniteNum(s.min) ||
    isFiniteNum(s.max)
  )
}

function statJitterRatio(s: PingQualityStat, hasPercentiles: boolean): number {
  if (hasPercentiles) {
    return Math.max(0, isFiniteNum(s.p99_p50_ratio) ? s.p99_p50_ratio : 0)
  }
  if (isFiniteNum(s.max) && isFiniteNum(s.avg) && s.max > s.avg) {
    return (s.max - s.avg) / Math.max(Math.min(s.avg, 50), 10)
  }
  return 0
}

function formatStatTooltip(s: PingQualityStat): string {
  const parts: string[] = []
  if (isFiniteNum(s.min)) parts.push(`min ${fmtMs(s.min)}ms`)
  if (isFiniteNum(s.avg)) parts.push(`avg ${fmtMs(s.avg)}ms`)
  if (isFiniteNum(s.max)) parts.push(`max ${fmtMs(s.max)}ms`)
  if (isFiniteNum(s.p50)) parts.push(`p50 ${fmtMs(s.p50)}ms`)
  if (isFiniteNum(s.p99)) parts.push(`p99 ${fmtMs(s.p99)}ms`)
  if (isFiniteNum(s.loss)) parts.push(`loss ${s.loss.toFixed(1)}%`)
  const prefix = s.name ?? (s.task_id != null ? `Task ${s.task_id}` : '')
  if (parts.length === 0) return prefix
  return prefix ? `${prefix} · ${parts.join(' · ')}` : parts.join(' · ')
}

function NetworkQualityPanel_({
  stats,
  code = 'NET · 09',
  windowLabel,
}: {
  stats: PingQualityStat[]
  code?: string
  windowLabel?: string
}) {
  // Komari's scalar telemetry store omits p50/p99/stddev and serves min/avg/max/latest.
  // Detect percentile availability so scalar routes don't get misread as 100% dead.
  const hasPercentiles = stats.some((s) => isFiniteNum(s.p50) && isFiniteNum(s.p99))
  const valid = stats.filter((s) =>
    hasPercentiles
      ? !isStatDead(s) && isFiniteNum(s.p50) && isFiniteNum(s.p99)
      : !isStatDead(s),
  )

  const worstRatio = valid.reduce((maxRatio, s) => {
    const r = statJitterRatio(s, hasPercentiles)
    return r > maxRatio ? r : maxRatio
  }, 0)

  const primaryLabel = hasPercentiles ? 'P50' : 'AVG'
  const secondaryLabel = hasPercentiles ? 'P99' : 'MAX'
  const jitterLabel = hasPercentiles ? '抖动' : '波动'

  const primaryValue = (() => {
    if (valid.length === 0) return undefined
    if (hasPercentiles) return Math.min(...valid.map((s) => s.p50 as number))
    const avgs = valid
      .map((s) => s.avg ?? s.latest ?? s.min)
      .filter(isFiniteNum)
    return avgs.length > 0 ? avgs.reduce((a, b) => a + b, 0) / avgs.length : undefined
  })()

  const secondaryValue = (() => {
    if (valid.length === 0) return undefined
    if (hasPercentiles) return Math.max(...valid.map((s) => s.p99 as number))
    const peaks = valid
      .map((s) => s.max ?? s.avg ?? s.latest)
      .filter(isFiniteNum)
    return peaks.length > 0 ? Math.max(...peaks) : undefined
  })()

  const readout = (label: string, value: string, unit?: string, color?: string) => (
    <div
      className="precision-inset"
      style={{ flex: 1, padding: '7px 9px', minWidth: 0 }}
    >
      <div
        style={{
          fontSize: contentFs(8),
          color: 'var(--fg-3)',
          letterSpacing: '0.1em',
          fontFamily: 'var(--font-mono)',
        }}
      >
        {label}
      </div>
      <div
        className="mono tnum"
        style={{
          fontSize: contentFs(15),
          fontWeight: 600,
          marginTop: 1,
          color: color ?? 'var(--fg-0)',
          whiteSpace: 'nowrap',
        }}
      >
        {value}
        {unit && (
          <span style={{ fontSize: contentFs(9), color: 'var(--fg-3)', marginLeft: 1 }}>{unit}</span>
        )}
      </div>
    </div>
  )

  return (
    <CardFrame title="Network Quality" code={code}>
      <div style={{ padding: '11px 12px 12px' }}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 11 }}>
          {readout(primaryLabel, fmtMs(primaryValue), 'ms')}
          {readout(
            secondaryLabel,
            fmtMs(secondaryValue),
            'ms',
            secondaryValue != null &&
              primaryValue != null &&
              primaryValue > 0 &&
              secondaryValue > primaryValue * 2
              ? 'var(--signal-warn)'
              : undefined,
          )}
          {readout(jitterLabel, `${(worstRatio * 100).toFixed(0)}%`, undefined, jitterColor(worstRatio))}
        </div>

        <div
          style={{
            fontSize: contentFs(9),
            color: 'var(--fg-3)',
            letterSpacing: '0.08em',
            marginBottom: 6,
            fontFamily: 'var(--font-mono)',
          }}
        >
          {hasPercentiles ? '按线路 · P99 超出 P50' : '按线路 · 峰值超出均值'}
          {windowLabel ? ` · ${windowLabel}` : ''}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {stats.map((s) => {
            const id = String(s.task_id ?? s.tags?.task_id ?? '')
            const dead = isStatDead(s)
            const ratio = statJitterRatio(s, hasPercentiles)
            const color = jitterColor(ratio)
            const tip = formatStatTooltip(s)
            return (
              <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 7 }} title={tip}>
                <span
                  style={{
                    fontSize: contentFs(10),
                    color: 'var(--fg-2)',
                    width: 92,
                    flexShrink: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {s.name ?? `Task ${id}`}
                </span>
                <div
                  className="precision-inset"
                  style={{ flex: 1, height: 9, position: 'relative', overflow: 'hidden' }}
                >
                  {dead ? (
                    // No valid samples — hatched, not a zero-width bar, so a
                    // dead link never reads as a perfectly stable one.
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background:
                          'repeating-linear-gradient(45deg, color-mix(in srgb, var(--signal-bad) 30%, transparent) 0 4px, transparent 4px 8px)',
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: `${jitterWidth(ratio)}%`,
                        height: '100%',
                        background: color,
                        boxShadow: 'inset 0 1px 0 var(--edge-bright)',
                      }}
                    />
                  )}
                </div>
                <span
                  className="mono tnum"
                  style={{
                    fontSize: contentFs(10),
                    color: dead ? 'var(--signal-bad)' : color,
                    minWidth: 44,
                    textAlign: 'right',
                    fontWeight: 600,
                    flexShrink: 0,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {dead ? '100%' : `${(ratio * 100).toFixed(0)}%`}
                </span>
              </div>
            )
          })}
        </div>

        {stats.some(isStatDead) && (
          <div style={{ marginTop: 9, fontSize: contentFs(8), color: 'var(--fg-3)' }}>
            斜纹 = 全丢包,无有效样本
          </div>
        )}
      </div>
    </CardFrame>
  )
}

export const NetworkQualityPanel = memo(NetworkQualityPanel_)
