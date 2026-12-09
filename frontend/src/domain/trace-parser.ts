/**
 * Chrome 性能记录（trace event 格式）容错解析。
 *
 * 真实采集轮次可能在文件还在写时因关闭页面而中断：末尾 JSON 不完整，
 * 普通 JSON.parse 直接抛错。这里不用 JSON.parse，而是用括号配平的扫描器，
 * 把根数组里已经完整写完的事件对象一个个抢救出来，最后一个不完整的对象丢弃。
 */

export type RawTraceEvent = {
  name?: string
  cat?: string
  ph?: string
  ts?: number
  dur?: number
  pid?: number
  tid?: number
  args?: Record<string, unknown>
  [key: string]: unknown
}

export type SalvagedTrace = {
  /** 抢救出的完整事件数（不含末尾被截断的半个对象） */
  events: RawTraceEvent[]
  /** 原文件是否能整体 JSON.parse；false 表示尾部中断、走了抢救逻辑 */
  complete: boolean
  /** 解析过程中跳过的不完整片段数（通常是末尾那一个） */
  truncatedFragments: number
  /** 原始文本字节长度，用于判断“空文件 / 非 JSON” */
  rawLength: number
}

const WHITE_SPACE = new Set([' ', '\t', '\n', '\r'])

/**
 * 容错解析 Chrome trace。完整文件走 JSON.parse 快路径；
 * 截断文件退化为括号配平扫描，只回收已闭合的根级事件对象。
 */
export function salvageTrace(text: string): SalvagedTrace {
  const trimmed = text.trim()
  if (!trimmed) {
    return { events: [], complete: false, truncatedFragments: 0, rawLength: text.length }
  }

  // 快路径：完整文件（含常见的 {traceEvents:[...]} 包装）直接解析。
  try {
    const parsed = JSON.parse(trimmed) as unknown
    const events = normalizeTraceContainer(parsed)
    if (events) {
      return { events, complete: true, truncatedFragments: 0, rawLength: text.length }
    }
  } catch {
    // 落到下面的抢救逻辑
  }

  return scanTopLevelEvents(text)
}

function normalizeTraceContainer(parsed: unknown): RawTraceEvent[] | null {
  if (Array.isArray(parsed)) return parsed as RawTraceEvent[]
  if (parsed && typeof parsed === 'object') {
    const wrapped = (parsed as { traceEvents?: unknown }).traceEvents
    if (Array.isArray(wrapped)) return wrapped as RawTraceEvent[]
  }
  return null
}

/**
 * 扫描根级事件数组。兼容两种起始形态：
 *   [{...},{...}]            直接是数组
 *   {"traceEvents":[{...}]}  DevTools 导出包装
 * 扫描过程中按字符串转义正确处理引号与括号，只回收完整闭合的对象。
 */
function scanTopLevelEvents(text: string): SalvagedTrace {
  const events: RawTraceEvent[] = []
  let truncatedFragments = 0
  const length = text.length
  let i = 0

  const skipWs = () => {
    while (i < length && WHITE_SPACE.has(text[i])) i += 1
  }

  skipWs()
  // 跳过包装对象的前缀，定位到事件数组的 '['。
  if (text[i] === '{') {
    const marker = '"traceEvents"'
    const markerAt = text.indexOf(marker, i)
    if (markerAt >= 0) {
      i = markerAt + marker.length
      skipWs()
      if (text[i] === ':') i += 1
      skipWs()
    }
  }
  skipWs()
  if (text[i] !== '[') {
    // 既不是完整 JSON，也找不到事件数组起点，无法抢救。
    return { events, complete: false, truncatedFragments: 0, rawLength: length }
  }
  i += 1

  while (i < length) {
    skipWs()
    if (text[i] === ']') break
    if (text[i] === ',') {
      i += 1
      continue
    }
    if (text[i] !== '{') {
      // 数组里出现意料之外的字符（多半是截断造成的残片），停止。
      truncatedFragments += 1
      break
    }

    const start = i
    const closed = skipBalancedObject(text, i)
    if (closed < 0) {
      // 这个对象没有闭合——正是“文件末尾还在写就中断”的那半个事件。
      truncatedFragments += 1
      i = length
      break
    }
    i = closed + 1
    const sliceText = text.slice(start, i)
    try {
      const event = JSON.parse(sliceText) as RawTraceEvent
      if (event && typeof event === 'object') events.push(event)
    } catch {
      // 括号配平了但内容仍非法，跳过该片段而不是整体失败。
      truncatedFragments += 1
    }
  }

  return { events, complete: false, truncatedFragments, rawLength: length }
}

/**
 * 从对象起始 '{' 出发，正确跳过字符串与转义，返回与之配对的 '}' 下标；
 * 中途到达文本末尾仍未闭合则返回 -1（截断）。
 */
function skipBalancedObject(text: string, openIndex: number): number {
  const length = text.length
  let depth = 0
  let i = openIndex
  let inString = false
  let escaped = false

  while (i < length) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      i += 1
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{' || ch === '[') {
      depth += 1
    } else if (ch === '}' || ch === ']') {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return -1
}
