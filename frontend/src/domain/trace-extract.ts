/**
 * 从抢救出的 Chrome trace 事件中抽取“一轮浏览器运行”：
 * 识别真实导航、按导航切分时间段，并依据资源事件的完整生命周期判定证据。
 *
 * 证据口径（对应业务约定）：
 * - 已确证：该时间段内至少存在一条资源同时具备
 *   ResourceWillBeSent（发出）→ ResourceReceiveResponse（收到响应）→ ResourceFinish（结束），
 *   即导航之后有真实资源事件完整落地。
 * - 待证实：导航能看到，但记录在任何资源完成前就中断，时间段没有可复核的证据。
 *
 * 时间一律以微秒时间戳（trace 的 ts 单位）处理，展示时再换算相对毫秒。
 */

import type { RawTraceEvent } from './trace-parser'

export type ResourceObservation = {
  requestId: string
  url: string
  startTs: number
  responseTs: number | null
  finishTs: number | null
  resourceType: string
  isDocument: boolean
  complete: boolean
}

export type EvidenceStatus = '已确证' | '待证实'

export type NavigationWindow = {
  /** 该轮运行内的导航序号，从 1 开始 */
  index: number
  url: string
  startTs: number
  endTs: number
  evidenceStatus: EvidenceStatus
  evidenceReason: string
  resourceCount: number
  finishedCount: number
  resources: ResourceObservation[]
}

export type ExtractedRun = {
  navigations: NavigationWindow[]
  eventCount: number
  /** 最早事件 ts，作为相对时间轴原点 */
  timeOriginTs: number
  truncated: boolean
  /** 内容指纹：同一份文件重复导入应稳定，不同轮次不同 */
  fingerprint: string
}

type NavSignal = {
  ts: number
  url: string
  kind: string
}

const NAV_EVENT_NAMES = new Set(['NavigationTiming', 'navigation', 'FrameCommittedInstant'])
const SEND_EVENT = 'ResourceWillBeSent'
const RESPONSE_EVENT = 'ResourceReceiveResponse'
const FINISH_EVENT = 'ResourceFinish'
/** 同一导航的不同标记事件间隔通常在百毫秒内，给 2 秒合并窗口足够稳妥。 */
const NAV_MERGE_WINDOW_US = 2_000_000

export function extractRun(events: RawTraceEvent[], truncated: boolean): ExtractedRun {
  const timeOriginTs = events.reduce(
    (min, event) => (typeof event.ts === 'number' && event.ts < min ? event.ts : min),
    events.length ? Number.POSITIVE_INFINITY : 0,
  )
  const safeOrigin = Number.isFinite(timeOriginTs) ? timeOriginTs : 0

  const navSignals = collectNavigationSignals(events)
  const resources = collectResources(events)

  const navigations = buildWindows(navSignals, resources)
  const fingerprint = buildFingerprint(events, navSignals, resources)

  return {
    navigations,
    eventCount: events.length,
    timeOriginTs: safeOrigin,
    truncated,
    fingerprint,
  }
}

function eventData(event: RawTraceEvent): Record<string, unknown> {
  const args = event.args
  if (args && typeof args === 'object' && args.data && typeof args.data === 'object') {
    return args.data as Record<string, unknown>
  }
  return {}
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function collectNavigationSignals(events: RawTraceEvent[]): NavSignal[] {
  const signals: NavSignal[] = []
  for (const event of events) {
    if (typeof event.ts !== 'number') continue
    const data = eventData(event)
    if (NAV_EVENT_NAMES.has(asText(event.name))) {
      const url = asText(data.documentLoaderURL) || asText(data.url) || asText(data.documentURL)
      if (url) signals.push({ ts: event.ts, url, kind: asText(event.name) || 'navigation' })
      continue
    }
    // 兜底：主框架 Document 资源的发送事件本身就是一次导航提交。
    if (event.name === SEND_EVENT && data.requestId) {
      const isMainFrame = data.isMainFrame === true
      const resourceType = asText(data.resourceType)
      if (isMainFrame && (resourceType === 'Document' || resourceType === '')) {
        const url = asText(data.url)
        if (url) signals.push({ ts: event.ts, url, kind: 'main-frame-document' })
      }
    }
  }
  signals.sort((a, b) => a.ts - b.ts)
  return dedupeSignals(signals)
}

/**
 * 同一次导航可能被多个事件标记（NavigationTiming、主框架 Document 发送等），
 * 按 URL 相同且时间相邻（同一导航窗口内）合并为一个信号，避免重复切段。
 */
function dedupeSignals(signals: NavSignal[]): NavSignal[] {
  const result: NavSignal[] = []
  for (const signal of signals) {
    const last = result[result.length - 1]
    if (last && last.url === signal.url && signal.ts - last.ts < NAV_MERGE_WINDOW_US) {
      // 保留更早的时刻作为导航起点，记录里保留更“正式”的事件类型
      if (signal.ts < last.ts) last.ts = signal.ts
      if (last.kind === 'main-frame-document' && signal.kind !== 'main-frame-document') {
        last.kind = signal.kind
      }
      continue
    }
    result.push({ ...signal })
  }
  return result
}

function collectResources(events: RawTraceEvent[]): ResourceObservation[] {
  const byId = new Map<string, ResourceObservation>()
  const ensure = (requestId: string): ResourceObservation => {
    let item = byId.get(requestId)
    if (!item) {
      item = {
        requestId,
        url: '',
        startTs: Number.POSITIVE_INFINITY,
        responseTs: null,
        finishTs: null,
        resourceType: '',
        isDocument: false,
        complete: false,
      }
      byId.set(requestId, item)
    }
    return item
  }

  for (const event of events) {
    if (typeof event.ts !== 'number') continue
    const data = eventData(event)
    const requestId = asText(data.requestId)
    if (!requestId) continue
    const item = ensure(requestId)

    if (event.name === SEND_EVENT) {
      item.url = item.url || asText(data.url)
      item.startTs = Math.min(item.startTs, event.ts)
      item.resourceType = item.resourceType || asText(data.resourceType)
      item.isDocument = item.isDocument || asText(data.resourceType) === 'Document'
    } else if (event.name === RESPONSE_EVENT) {
      item.responseTs = item.responseTs === null ? event.ts : Math.min(item.responseTs, event.ts)
      if (!item.url) item.url = asText(data.url)
      if (data.mimeType && !item.resourceType) item.resourceType = asText(data.mimeType)
      if (data.statusCode !== undefined) {
        // 状态码只用于判据之外的展示，存在 args 里即可；这里不扩字段，靠 finish 判完整。
      }
    } else if (event.name === FINISH_EVENT) {
      item.finishTs = item.finishTs === null ? event.ts : Math.min(item.finishTs, event.ts)
    }
  }

  const result = [...byId.values()].filter((item) => Number.isFinite(item.startTs) && item.url)
  for (const item of result) {
    item.complete = item.responseTs !== null && item.finishTs !== null
  }
  result.sort((a, b) => a.startTs - b.startTs)
  return result
}

function buildWindows(signals: NavSignal[], resources: ResourceObservation[]): NavigationWindow[] {
  if (!signals.length) return []
  const windows: NavigationWindow[] = []

  signals.forEach((signal, index) => {
    const nextStart = index + 1 < signals.length ? signals[index + 1].ts : Number.POSITIVE_INFINITY
    const inWindow = resources.filter(
      (resource) => resource.startTs >= signal.ts && resource.startTs < nextStart,
    )
    const finished = inWindow.filter((resource) => resource.complete)
    const hasDocument = inWindow.some((resource) => resource.isDocument && resource.complete)

    let evidenceStatus: EvidenceStatus
    let evidenceReason: string
    if (hasDocument) {
      evidenceStatus = '已确证'
      evidenceReason = '主文档资源具备完整的请求-响应-结束事件'
    } else if (finished.length > 0) {
      evidenceStatus = '已确证'
      evidenceReason = `导航后有 ${finished.length} 条资源完成完整请求生命周期`
    } else {
      evidenceStatus = '待证实'
      evidenceReason = '仅观察到导航，记录在资源响应/结束事件落地前中断，该时间段缺少可复核证据'
    }

    const endTs = computeWindowEnd(signal, inWindow)
    windows.push({
      index: index + 1,
      url: signal.url,
      startTs: signal.ts,
      endTs,
      evidenceStatus,
      evidenceReason,
      resourceCount: inWindow.length,
      finishedCount: finished.length,
      resources: inWindow,
    })
  })

  return windows
}

function computeWindowEnd(signal: NavSignal, resources: ResourceObservation[]): number {
  let end = signal.ts
  for (const resource of resources) {
    const last = resource.finishTs ?? resource.responseTs ?? resource.startTs
    if (Number.isFinite(last) && last > end) end = last
  }
  return end
}

/** trace 微秒时间戳 → 相对时间轴原点的毫秒数，用于界面展示。 */
export function relativeMs(ts: number, originTs: number): number {
  return Math.round((ts - originTs) / 1000)
}

export function formatClock(ts: number, originTs: number): string {
  return `+${relativeMs(ts, originTs)}ms`
}

/**
 * 内容指纹：把进程、首个导航、资源 URL 序列等稳定特征做 FNV-1a 散列。
 * 同一份（或补齐后的同一轮）文件指纹稳定；并发的另一轮即便脚本同名也不同。
 */
function buildFingerprint(
  events: RawTraceEvent[],
  signals: NavSignal[],
  resources: ResourceObservation[],
): string {
  const pids = [...new Set(events.map((event) => Number(event.pid)).filter((n) => Number.isFinite(n)))].sort(
    (a, b) => a - b,
  )
  const parts = [
    `pids:${pids.join(',')}`,
    `nav0:${signals[0]?.url ?? ''}@${signals[0]?.ts ?? 0}`,
    `navCount:${signals.length}`,
    `resources:${resources.map((resource) => resource.url).slice(0, 50).join('|')}`,
  ]
  return fnv1a(parts.join('\n'))
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
