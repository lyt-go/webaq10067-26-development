import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'traceimport'
export const ENTITY = '浏览器轨迹导入'
export const NAME = '浏览器轨迹导入'
export const OPERATION_TERM = '提交复核'
export const FIELDS = [
  '导入编号',
  '脚本名称',
  '采集轮次',
  '来源文件名',
  '导航条数',
  '已确证时间段',
  '待证实时间段',
  '文件完整性',
  '内容指纹',
  '导入时刻',
  '负责人',
  '附注',
]
export const REQUIRED_FIELDS = ['脚本名称', '采集轮次', '来源文件名']
export const STATUS_ORDER = ['脚本复核待办', '待复测', '复测通过', '复测驳回', '已作废']
export const ACTION_RULES: Record<string, string> = {
  提交复核: '脚本复核待办',
  领用复测: '待复测',
  复测通过: '复测通过',
  复测驳回: '复测驳回',
  作废: '已作废',
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function validateCrossModule(): string[] {
  return []
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []
  const importId = (values['导入编号'] || '').trim()
  if (importId && !/^TRAC-\d{4}$/.test(importId)) {
    warnings.push('导入编号格式应为TRAC-XXXX')
  }
  const fingerprint = (values['内容指纹'] || '').trim()
  const rows = listRows(MODULE)
  const runId = (values['采集轮次'] || '').trim()
  if (runId && rows.some((row) => String(row['采集轮次']) === runId && row.status !== '已作废')) {
    warnings.push(`采集轮次 ${runId} 已存在导入记录，重复导入应走“补齐文件”而不是新建轮次`)
  }
  if (fingerprint && rows.some((row) => String(row['内容指纹']) === fingerprint && row.status !== '已作废')) {
    warnings.push(`内容指纹 ${fingerprint} 与已有导入相同，可能是同一文件重复导入`)
  }
  return missing.length ? missing : warnings
}

export function aggregations(rows: EntryRow[]) {
  const total = rows.length
  const pendingReview = rows.filter((row) => row.status === '脚本复核待办').length
  const awaitingRetest = rows.filter((row) => row.status === '待复测').length
  const truncated = rows.filter((row) => String(row['文件完整性']) === '尾部中断').length
  const proven = rows.reduce(
    (sum, row) => sum + (parseInt(String(row['已确证时间段'] || '0'), 10) || 0),
    0,
  )
  const unproven = rows.reduce(
    (sum, row) => sum + (parseInt(String(row['待证实时间段'] || '0'), 10) || 0),
    0,
  )
  return {
    totalImports: total,
    pendingReview,
    awaitingRetest,
    truncatedImports: truncated,
    provenWindows: proven,
    unprovenWindows: unproven,
  }
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  for (const row of rows) {
    const unproven = parseInt(String(row['待证实时间段'] || '0'), 10)
    if (Number.isFinite(unproven) && unproven > 0) {
      anomalies.push({
        rowId: Number(row.id),
        message: `轮次${row['采集轮次']}有 ${unproven} 个导航时间段缺少完整资源证据，不能据此复测`,
      })
    }
    if (String(row['文件完整性']) === '尾部中断') {
      anomalies.push({
        rowId: Number(row.id),
        message: `轮次${row['采集轮次']}来源文件尾部中断，结论仅覆盖已确证的前缀时间段`,
      })
    }
  }
  return anomalies
}
