import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'traceclaim'
export const ENTITY = '复测领用记录'
export const NAME = '复测领用记录'
export const OPERATION_TERM = '登记领用'
export const FIELDS = [
  '领用编号',
  '所属轮次',
  '导入编号',
  '时间段编号',
  '脚本名称',
  '复测人',
  '领用时刻',
  '复测资格',
  '依据说明',
  '登记编号',
  '负责人',
  '附注',
]
export const REQUIRED_FIELDS = ['所属轮次', '时间段编号', '复测人']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  登记领用: '已确认',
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
  const claimId = (values['领用编号'] || '').trim()
  if (claimId && !/^CLAI-\d{4}$/.test(claimId)) {
    warnings.push('领用编号格式应为CLAI-XXXX')
  }
  if (values['复测资格'] && !['允许按已确证段复测', '须补齐完整文件后重取资格'].includes(values['复测资格'].trim())) {
    warnings.push('复测资格取值不合法')
  }
  const rows = listRows(MODULE)
  if (claimId && rows.some((row) => row['领用编号'] === claimId)) {
    warnings.push(`领用编号 ${claimId} 已被使用`)
  }
  return missing.length ? missing : warnings
}

export function aggregations(rows: EntryRow[]) {
  const allowed = rows.filter((row) => String(row['复测资格']) === '允许按已确证段复测').length
  const blocked = rows.filter((row) => String(row['复测资格']) === '须补齐完整文件后重取资格').length
  return {
    totalClaims: rows.length,
    allowedRetest: allowed,
    blockedRetest: blocked,
    confirmedClaims: rows.filter((row) => row.status === '已确认').length,
  }
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  for (const row of rows) {
    if (String(row['复测资格']) === '须补齐完整文件后重取资格') {
      anomalies.push({
        rowId: Number(row.id),
        message: `轮次${row['所属轮次']}的领用${row['领用编号']}暂不具备复测资格，需确认完整文件`,
      })
    }
  }
  return anomalies
}
