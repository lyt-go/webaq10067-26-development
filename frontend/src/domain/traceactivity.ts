import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'traceactivity'
export const ENTITY = '轨迹活动记录'
export const NAME = '轨迹活动记录'
export const OPERATION_TERM = '归档记录'
export const FIELDS = [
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
]
export const REQUIRED_FIELDS = ['所属轮次', '活动类型', '活动时刻']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  归档记录: '已确认',
  提交确认: '待确认',
  撤回记录: '已撤回',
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
  const recordId = (values['记录编号'] || '').trim()
  if (recordId && !/^ACTV-\d{4}$/.test(recordId)) {
    warnings.push('记录编号格式应为ACTV-XXXX')
  }
  const rows = listRows(MODULE)
  if (recordId && rows.some((row) => row['记录编号'] === recordId)) {
    warnings.push(`记录编号 ${recordId} 已被使用`)
  }
  return missing.length ? missing : warnings
}

export function aggregations(rows: EntryRow[]) {
  return {
    totalActivities: rows.length,
    importActivities: rows.filter((row) => String(row['活动类型']) === '轨迹导入').length,
    claimActivities: rows.filter((row) => String(row['活动类型']).includes('领用')).length,
    completionActivities: rows.filter((row) => String(row['活动类型']).includes('补齐')).length,
  }
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  // 活动记录本身是事实流水，不判业务异常；证据缺口通过证据结论字段保留可查。
  return rows
    .filter((row) => String(row['证据结论']).includes('无证据'))
    .map((row) => ({
      rowId: Number(row.id),
      message: `轮次${row['所属轮次']}：${row['活动说明']}`,
    }))
}
