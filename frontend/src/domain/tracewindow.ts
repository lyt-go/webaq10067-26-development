import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'tracewindow'
export const ENTITY = '导航时间段'
export const NAME = '导航时间段'
export const OPERATION_TERM = '确认时间段'
export const FIELDS = [
  '时间段编号',
  '所属轮次',
  '导入编号',
  '导航序号',
  '页面URL',
  '起始相对毫秒',
  '结束相对毫秒',
  '证据状态',
  '资源条数',
  '完整资源数',
  '证据说明',
  '登记编号',
  '负责人',
  '附注',
]
export const REQUIRED_FIELDS = ['所属轮次', '页面URL', '证据状态']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  确认时间段: '已确认',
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
  if (values['证据状态'] && !['已确证', '待证实'].includes(values['证据状态'].trim())) {
    warnings.push('证据状态只能是“已确证”或“待证实”')
  }
  const windowId = (values['时间段编号'] || '').trim()
  if (windowId && !/^WIND-\d{4}$/.test(windowId)) {
    warnings.push('时间段编号格式应为WIND-XXXX')
  }
  const rows = listRows(MODULE)
  if (windowId && rows.some((row) => row['时间段编号'] === windowId)) {
    warnings.push(`时间段编号 ${windowId} 已被使用`)
  }
  return missing.length ? missing : warnings
}

export function aggregations(rows: EntryRow[]) {
  const proven = rows.filter((row) => String(row['证据状态']) === '已确证').length
  const unproven = rows.filter((row) => String(row['证据状态']) === '待证实').length
  return {
    totalWindows: rows.length,
    provenWindows: proven,
    unprovenWindows: unproven,
    confirmedProven: rows.filter(
      (row) => String(row['证据状态']) === '已确证' && row.status === '已确认',
    ).length,
  }
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  for (const row of rows) {
    if (String(row['证据状态']) === '待证实') {
      anomalies.push({
        rowId: Number(row.id),
        message: `轮次${row['所属轮次']}第 ${row['导航序号']} 个导航时间段无完整资源证据，复测资格需等完整文件`,
      })
    }
  }
  return anomalies
}
