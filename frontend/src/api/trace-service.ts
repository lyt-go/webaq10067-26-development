/**
 * 真实浏览器轨迹导入服务。
 *
 * 关键业务规则：
 * 1. 容忍尾部中断：解析器抢救已写完的事件，导入照常落“脚本复核待办”，
 *    只承认“已确证”的导航段，待证实段显式标证据缺口，绝不拿残片补结论。
 * 2. 轮次隔离：每次导入生成独立采集轮次 runId；并发的另一轮即便脚本同名，
 *    也不会把尾段补给前一轮。同一轮只能通过“补齐文件”按 runId 回填。
 * 3. 领用与资格：复查人只能从已确证导航中选原时间段领用复测；
 *    待证实段的领用记录标“须补齐完整文件后重取资格”。
 * 4. 活动流水只追加不改写：旧记录永远保留当时“哪些时间段没有证据”。
 */

import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { extractRun, relativeMs, type ExtractedRun, type NavigationWindow } from '@/domain/trace-extract'
import { salvageTrace } from '@/domain/trace-parser'

export type ImportSummary = {
  ok: boolean
  message: string
  runId: string
  importId: string
  importRowId: number
  windowIds: string[]
  provenCount: number
  unprovenCount: number
  truncated: boolean
  fingerprint: string
}

export type CompletionSummary = {
  ok: boolean
  message: string
  runId: string
  promotedWindows: string[]
  stillUnproven: string[]
}

export type ClaimSummary = {
  ok: boolean
  message: string
  claimId: string
  eligibility: '允许按已确证段复测' | '须补齐完整文件后重取资格'
}

type ParsedFile = {
  filename: string
  text: string
}

const TRACE_IMPORT_MODULE = 'traceimport'
const WINDOW_MODULE = 'tracewindow'
const CLAIM_MODULE = 'traceclaim'
const ACTIVITY_MODULE = 'traceactivity'

function nextId(moduleKey: string): number {
  const rows = listRows(moduleKey)
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function nowText(): string {
  return new Date().toISOString().slice(0, 19).replace('T', ' ')
}

/** 从文件名推断脚本名：去扩展名；可被调用方显式覆盖。 */
function scriptNameFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename
  return base.replace(/\.[^.]+$/, '')
}

/**
 * 生成采集轮次标识。时间戳 + 短随机，保证两个并发采集轮次即便脚本同名也不撞号，
 * 从源头杜绝“把另一轮尾段补给前一轮”。
 */
function makeRunId(scriptName: string): string {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const suffix = Math.random().toString(36).slice(2, 8)
  const safeName = scriptName.replace(/\W+/g, '-').slice(0, 24) || 'script'
  return `RUN-${stamp}-${safeName}-${suffix}`
}

function appendActivity(values: Record<string, string>): void {
  const id = nextId(ACTIVITY_MODULE)
  const row: EntryRow = {
    id,
    ...Object.fromEntries(
      [
        '记录编号',
        '所属轮次',
        '活动类型',
        '活动时刻',
        '操作人',
        '涉及时间段',
        '证据结论',
        '活动说明',
        '登记编号',
        '负责人',
        '附注',
      ].map((field) => [field, values[field] ?? '']),
    ),
    status: '已确认',
    pending: false,
    abnormal: String(values['证据结论']).includes('无证据'),
  }
  if (!row['记录编号']) row['记录编号'] = `ACTV-${String(id).padStart(4, '0')}`
  saveRows(ACTIVITY_MODULE, [...listRows(ACTIVITY_MODULE), row])
}

/**
 * 导入一份浏览器轨迹文件。
 * @param operator 导入人
 * @param scriptName 脚本名；为空时取文件名
 */
export function importTrace(file: ParsedFile, operator: string, scriptName = ''): ImportSummary {
  const salvaged = salvageTrace(file.text)
  if (!salvaged.events.length) {
    return {
      ok: false,
      message: '文件中没有抢救出任何完整 trace 事件（空文件或内容不是 Chrome 性能记录）',
      runId: '',
      importId: '',
      importRowId: 0,
      windowIds: [],
      provenCount: 0,
      unprovenCount: 0,
      truncated: !salvaged.complete,
      fingerprint: '',
    }
  }

  const run: ExtractedRun = extractRun(salvaged.events, !salvaged.complete)
  if (!run.navigations.length) {
    return {
      ok: false,
      message: '轨迹里没有识别到导航事件，无法确定浏览器运行的原时间段',
      runId: '',
      importId: '',
      importRowId: 0,
      windowIds: [],
      provenCount: 0,
      unprovenCount: 0,
      truncated: run.truncated,
      fingerprint: run.fingerprint,
    }
  }

  const name = scriptName.trim() || scriptNameFromFilename(file.filename)
  const runId = makeRunId(name)
  const importRowId = nextId(TRACE_IMPORT_MODULE)
  const importId = `TRAC-${String(importRowId).padStart(4, '0')}`
  const proven = run.navigations.filter((window) => window.evidenceStatus === '已确证')
  const unproven = run.navigations.filter((window) => window.evidenceStatus === '待证实')

  const windowIds = persistWindows(run, runId, importId, operator)

  const importRow: EntryRow = {
    id: importRowId,
    导入编号: importId,
    脚本名称: name,
    采集轮次: runId,
    来源文件名: file.filename,
    导航条数: run.navigations.length,
    已确证时间段: proven.length,
    待证实时间段: unproven.length,
    文件完整性: run.truncated ? '尾部中断' : '完整',
    内容指纹: run.fingerprint,
    导入时刻: nowText(),
    负责人: operator,
    附注: run.truncated
      ? `文件尾部中断，抢救${salvaged.events.length}个完整事件、跳过${salvaged.truncatedFragments}个残片；结论仅覆盖已确证前缀`
      : `解析${salvaged.events.length}个事件，文件结构完整`,
    // 导入即落“脚本复核待办”
    status: '脚本复核待办',
    pending: true,
    abnormal: unproven.length > 0 || run.truncated,
  }
  saveRows(TRACE_IMPORT_MODULE, [...listRows(TRACE_IMPORT_MODULE), importRow])

  // 活动流水：整体导入事实
  appendActivity({
    所属轮次: runId,
    活动类型: '轨迹导入',
    活动时刻: nowText(),
    操作人: operator,
    涉及时间段: windowIds.join(','),
    证据结论: unproven.length
      ? `${proven.length}段已确证，${unproven.length}段无证据`
      : `${proven.length}段全部已确证`,
    活动说明: `导入${file.filename}（${run.truncated ? '尾部中断' : '完整'}），识别${run.navigations.length}次导航`,
    负责人: operator,
  })

  // 活动流水：逐段保留当时的证据结论，旧记录日后仍可指出哪些时间段没有证据
  run.navigations.forEach((window) => {
    appendActivity({
      所属轮次: runId,
      活动类型: '导航证据登记',
      活动时刻: nowText(),
      操作人: operator,
      涉及时间段: windowIds[window.index - 1],
      证据结论: window.evidenceStatus === '已确证' ? '已确证' : '无证据',
      活动说明: `导航#${window.index} ${window.url}：${window.evidenceReason}`,
      负责人: operator,
    })
  })

  return {
    ok: true,
    message: run.truncated
      ? `文件尾部中断仍成功导入：抢救${salvaged.events.length}个事件，${proven.length}个导航段已确证、${unproven.length}个待证实`
      : `导入成功：${proven.length}个导航段已确证、${unproven.length}个待证实`,
    runId,
    importId,
    importRowId,
    windowIds,
    provenCount: proven.length,
    unprovenCount: unproven.length,
    truncated: run.truncated,
    fingerprint: run.fingerprint,
  }
}

function persistWindows(
  run: ExtractedRun,
  runId: string,
  importId: string,
  operator: string,
): string[] {
  const existing = listRows(WINDOW_MODULE)
  const added: EntryRow[] = []
  const ids: string[] = []
  let nextRowId = nextId(WINDOW_MODULE)

  run.navigations.forEach((window) => {
    const id = nextRowId
    nextRowId += 1
    const windowId = `WIND-${String(id).padStart(4, '0')}`
    ids.push(windowId)
    const row: EntryRow = {
      id,
      时间段编号: windowId,
      所属轮次: runId,
      导入编号: importId,
      导航序号: window.index,
      页面URL: window.url,
      起始相对毫秒: relativeMs(window.startTs, run.timeOriginTs),
      结束相对毫秒: relativeMs(window.endTs, run.timeOriginTs),
      证据状态: window.evidenceStatus,
      资源条数: window.resourceCount,
      完整资源数: window.finishedCount,
      证据说明: window.evidenceReason,
      登记编号: windowId,
      负责人: operator,
      附注: '',
      // 已确证段直接可被复查人选取；待证实段保持待确认，不产生复测资格
      status: window.evidenceStatus === '已确证' ? '已确认' : '待确认',
      pending: window.evidenceStatus !== '已确证',
      abnormal: window.evidenceStatus !== '已确证',
    }
    added.push(row)
  })

  saveRows(WINDOW_MODULE, [...existing, ...added])
  return ids
}

/**
 * 同一轮补齐完整文件。只按 runId 回填原轮，绝不跨轮拼接：
 * - 重新解析后，原“待证实”段若已具备完整资源证据，提升为已确证；
 * - 仍无证据的段保持待证实，资格继续冻结；
 * - 不改动任何已存在的活动流水，只追加补齐事实。
 */
export function completeTrace(
  runId: string,
  file: ParsedFile,
  operator: string,
): CompletionSummary {
  const imports = listRows(TRACE_IMPORT_MODULE)
  const target = imports.find((row) => String(row['采集轮次']) === runId)
  if (!target) {
    return { ok: false, message: `没有找到采集轮次 ${runId}，补齐文件必须对应已导入的原轮`, runId, promotedWindows: [], stillUnproven: [] }
  }

  const salvaged = salvageTrace(file.text)
  if (!salvaged.events.length) {
    return { ok: false, message: '补齐文件中没有抢救出任何完整事件', runId, promotedWindows: [], stillUnproven: [] }
  }
  const run = extractRun(salvaged.events, !salvaged.complete)

  const windows = listRows(WINDOW_MODULE)
  const promoted: string[] = []
  const stillUnproven: string[] = []

  const updated = windows.map((row) => {
    if (String(row['所属轮次']) !== runId) return row
    const seq = Number(row['导航序号'])
    const fresh = run.navigations.find((window) => window.index === seq)
    if (!fresh) return row
    if (String(row['证据状态']) === '待证实' && fresh.evidenceStatus === '已确证') {
      promoted.push(String(row['时间段编号']))
      return {
        ...row,
        证据状态: '已确证',
        证据说明: fresh.evidenceReason,
        资源条数: fresh.resourceCount,
        完整资源数: fresh.finishedCount,
        起始相对毫秒: relativeMs(fresh.startTs, run.timeOriginTs),
        结束相对毫秒: relativeMs(fresh.endTs, run.timeOriginTs),
        status: '已确认',
        pending: false,
        abnormal: false,
      }
    }
    if (String(row['证据状态']) === '待证实') {
      stillUnproven.push(String(row['时间段编号']))
    }
    return row
  })
  saveRows(WINDOW_MODULE, updated)

  const importIndex = imports.findIndex((row) => String(row['采集轮次']) === runId)
  const nextImports = [...imports]
  const provenNow = updated.filter((row) => String(row['所属轮次']) === runId && row['证据状态'] === '已确证').length
  const unprovenNow = updated.filter((row) => String(row['所属轮次']) === runId && row['证据状态'] === '待证实').length
  nextImports[importIndex] = {
    ...target,
    文件完整性: salvaged.complete ? '完整' : '尾部中断',
    已确证时间段: provenNow,
    待证实时间段: unprovenNow,
    内容指纹: run.fingerprint,
    附注: `原轮已用补齐文件回填（${file.filename}）；活动流水保留导入当时的证据结论`,
    abnormal: unprovenNow > 0 || !salvaged.complete,
  }
  saveRows(TRACE_IMPORT_MODULE, nextImports)

  appendActivity({
    所属轮次: runId,
    活动类型: '补齐文件',
    活动时刻: nowText(),
    操作人: operator,
    涉及时间段: [...promoted, ...stillUnproven].join(','),
    证据结论: promoted.length
      ? `${promoted.length}段补证成功${stillUnproven.length ? `，${stillUnproven.length}段仍无证据` : ''}`
      : (stillUnproven.length ? '仍无段获得完整证据' : '无待证实段需要回填'),
    活动说明: `按原轮次回填${file.filename}，未与任何其它轮次拼接`,
    负责人: operator,
  })

  return {
    ok: true,
    message: promoted.length
      ? `轮次${runId}补齐完成：${promoted.length}段提升为已确证${stillUnproven.length ? `，${stillUnproven.length}段仍待证实` : ''}`
      : `轮次${runId}已回填，但没有新的时间段获得完整证据`,
    runId,
    promotedWindows: promoted,
    stillUnproven,
  }
}

/**
 * 复查人领用一个导航时间段做实际复测。
 * 资格口径：只能从“已确证”导航中选择原时间段；待证实段一律冻结资格，
 * 并在领用记录里写明须确认完整文件后重新取得复测资格。
 */
export function claimWindow(
  runId: string,
  windowId: string,
  reviewer: string,
): ClaimSummary {
  const windows = listRows(WINDOW_MODULE)
  const windowRow = windows.find(
    (row) => String(row['时间段编号']) === windowId && String(row['所属轮次']) === runId,
  )
  if (!windowRow) {
    return { ok: false, message: `轮次${runId}下没有时间段 ${windowId}`, claimId: '', eligibility: '须补齐完整文件后重取资格' }
  }

  const proven = String(windowRow['证据状态']) === '已确证'
  const eligibility = proven ? '允许按已确证段复测' : '须补齐完整文件后重取资格'
  const imports = listRows(TRACE_IMPORT_MODULE)
  const importRow = imports.find((row) => String(row['采集轮次']) === runId)
  const scriptName = String(importRow?.['脚本名称'] ?? '')

  const claimRowId = nextId(CLAIM_MODULE)
  const claimId = `CLAI-${String(claimRowId).padStart(4, '0')}`
  const row: EntryRow = {
    id: claimRowId,
    领用编号: claimId,
    所属轮次: runId,
    导入编号: String(windowRow['导入编号'] ?? ''),
    时间段编号: windowId,
    脚本名称: scriptName,
    复测人: reviewer,
    领用时刻: nowText(),
    复测资格: eligibility,
    依据说明: proven
      ? `时间段${windowId}具备完整资源生命周期证据，可按原时间段（${windowRow['起始相对毫秒']}ms~${windowRow['结束相对毫秒']}ms）实际复测`
      : `时间段${windowId}导入时无完整资源证据，不能据此复测；须确认完整文件后重新取得资格`,
    登记编号: claimId,
    负责人: reviewer,
    附注: '',
    status: '已确认',
    pending: false,
    abnormal: !proven,
  }
  saveRows(CLAIM_MODULE, [...listRows(CLAIM_MODULE), row])

  appendActivity({
    所属轮次: runId,
    活动类型: proven ? '领用复测' : '领用被冻结',
    活动时刻: nowText(),
    操作人: reviewer,
    涉及时间段: windowId,
    证据结论: proven ? '已确证' : '无证据',
    活动说明: proven
      ? `${reviewer} 领用${windowId}进行实际复测`
      : `${reviewer} 申请领用${windowId}，因证据缺口冻结复测资格`,
    负责人: reviewer,
  })

  return {
    ok: true,
    message: proven
      ? `领用成功：${windowId} 已确证，可按原时间段实际复测`
      : `已登记领用但资格冻结：${windowId} 无证据，须补齐完整文件后重取资格`,
    claimId,
    eligibility,
  }
}

/** 供界面读取某轮次下可领用的已确证导航段。 */
export function provenWindowsOfRun(runId: string): EntryRow[] {
  return listRows(WINDOW_MODULE).filter(
    (row) => String(row['所属轮次']) === runId && String(row['证据状态']) === '已确证',
  )
}

export function windowsOfRun(runId: string): EntryRow[] {
  return listRows(WINDOW_MODULE)
    .filter((row) => String(row['所属轮次']) === runId)
    .sort((a, b) => Number(a['导航序号']) - Number(b['导航序号']))
}

export type { NavigationWindow }
