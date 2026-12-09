/**
 * 真实浏览器轨迹导入的端到端规则测试（Node 环境，无浏览器）。
 * 覆盖：容错抢救、已确证/待证实判定、轮次隔离、领用资格、补齐回填、活动流水留痕。
 */
import assert from 'node:assert/strict'

import { salvageTrace } from '@/domain/trace-parser'
import { extractRun } from '@/domain/trace-extract'
import {
  claimWindow,
  completeTrace,
  importTrace,
  windowsOfRun,
} from '@/api/trace-service'
import { listRows, saveRows } from '@/data/local-store'
import { runAction } from '@/api/local-service'
import { SEED_ROWS } from '@/data/seed'
import {
  completedTrace,
  concurrentTrace,
  fullTrace,
  truncatedTrace,
  trickyStringTrace,
} from './fixtures/traces.mjs'

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    console.error(`  ✗ ${name}`)
    console.error(error)
    process.exitCode = 1
  }
}

function resetStore() {
  // 还原为初始播种数据，保证用例相互独立
  saveRows('traceimport', structuredClone(SEED_ROWS.traceimport ?? []))
  saveRows('tracewindow', structuredClone(SEED_ROWS.tracewindow ?? []))
  saveRows('traceclaim', structuredClone(SEED_ROWS.traceclaim ?? []))
  saveRows('traceactivity', structuredClone(SEED_ROWS.traceactivity ?? []))
}

console.log('容错解析 salvageTrace')

test('完整文件走快路径，事件全部保留', () => {
  const result = salvageTrace(JSON.stringify(fullTrace()))
  assert.equal(result.complete, true)
  assert.equal(result.truncatedFragments, 0)
  assert.equal(result.events.length, fullTrace().length)
})

test('尾部中断文件：普通 JSON.parse 失败，但能抢救出已写完的完整事件', () => {
  const text = truncatedTrace()
  assert.throws(() => JSON.parse(text), SyntaxError)
  const result = salvageTrace(text)
  assert.equal(result.complete, false)
  assert.ok(result.truncatedFragments >= 1)
  // 残片前的 9 个完整事件全部救回，残片本身不计入
  assert.equal(result.events.length, 9)
})

test('带包装对象的 traceEvents 中断文件同样可抢救', () => {
  const text = truncatedTrace()
  const wrapped = '{"traceEvents":' + text
  const result = salvageTrace(wrapped)
  assert.equal(result.complete, false)
  assert.equal(result.events.length, 9)
})

test('字符串里的引号和括号不会干扰括号配平', () => {
  const result = salvageTrace(JSON.stringify(trickyStringTrace()))
  assert.equal(result.complete, true)
  assert.equal(result.events.length, trickyStringTrace().length)
  const run = extractRun(result.events, false)
  assert.equal(run.navigations[0].url, 'https://gallery.example.com/cold-open?q=\\"weird}][{')
})

test('空文本与非 JSON 文本安全返回空结果而不是抛错', () => {
  assert.equal(salvageTrace('').events.length, 0)
  assert.equal(salvageTrace('not a trace at all').events.length, 0)
})

console.log('导航与证据抽取 extractRun')

test('完整记录的每个导航段都判为已确证', () => {
  const run = extractRun(fullTrace(), false)
  assert.equal(run.navigations.length, 2)
  assert.deepEqual(run.navigations.map((w) => w.evidenceStatus), ['已确证', '已确证'])
  assert.ok(run.navigations[0].resources.some((r) => r.isDocument && r.complete))
})

test('中断记录：第一段已确证，第二段（仅发送未响应）判为待证实', () => {
  const { events, complete } = salvageTrace(truncatedTrace())
  const run = extractRun(events, !complete)
  assert.equal(run.truncated, true)
  assert.equal(run.navigations.length, 2)
  assert.equal(run.navigations[0].evidenceStatus, '已确证')
  assert.equal(run.navigations[1].evidenceStatus, '待证实')
  assert.equal(run.navigations[1].finishedCount, 0)
  assert.ok(run.navigations[1].evidenceReason.includes('中断'))
})

test('内容指纹对同一轮稳定、对不同轮不同', () => {
  const runA = extractRun(fullTrace(), false)
  const runB = extractRun(concurrentTrace(), false)
  assert.equal(runA.fingerprint, extractRun(fullTrace(), false).fingerprint)
  assert.notEqual(runA.fingerprint, runB.fingerprint)
})

console.log('导入落库 importTrace')

test('中断文件导入成功并落“脚本复核待办”，只承认已确证前缀', () => {
  resetStore()
  const result = importTrace(
    { filename: 'gallery-cold-open-trace.json', text: truncatedTrace() },
    'zhangsan',
    'gallery-section-profile',
  )
  assert.equal(result.ok, true)
  assert.equal(result.truncated, true)
  assert.equal(result.provenCount, 1)
  assert.equal(result.unprovenCount, 1)
  const imports = listRows('traceimport')
  const created = imports.find((r) => r['采集轮次'] === result.runId)
  assert.equal(created.status, '脚本复核待办')
  assert.equal(created['文件完整性'], '尾部中断')
  assert.equal(created['脚本名称'], 'gallery-section-profile')

  const windows = windowsOfRun(result.runId)
  assert.equal(windows.length, 2)
  assert.equal(windows[0]['证据状态'], '已确证')
  assert.equal(windows[0].status, '已确认')
  assert.equal(windows[1]['证据状态'], '待证实')
  assert.equal(windows[1].status, '待确认')
})

test('导入即写活动流水，逐段保留“无证据”结论', () => {
  resetStore()
  const result = importTrace(
    { filename: 't.json', text: truncatedTrace() },
    'zhangsan',
  )
  const activities = listRows('traceactivity').filter((r) => r['所属轮次'] === result.runId)
  const noEvidence = activities.filter((r) => String(r['证据结论']).includes('无证据'))
  assert.ok(noEvidence.length >= 1, '应保留至少一条无证据活动记录')
  assert.ok(activities.some((r) => r['活动类型'] === '轨迹导入'))
})

test('没有导航或没有事件的文件被拒绝', () => {
  resetStore()
  const empty = importTrace({ filename: 'e.json', text: '[]' }, 'x')
  assert.equal(empty.ok, false)
  const noNav = importTrace(
    { filename: 'n.json', text: JSON.stringify([{ name: 'SomethingElse', ts: 1 }]) },
    'x',
  )
  assert.equal(noNav.ok, false)
})

console.log('轮次隔离（同名脚本并发）')

test('同名脚本两次导入产生不同 runId，尾段不会补给前一轮', () => {
  resetStore()
  const first = importTrace(
    { filename: 'gallery-cold-open-trace.json', text: truncatedTrace() },
    'zhangsan',
    'gallery-section-profile',
  )
  const second = importTrace(
    { filename: 'gallery-cold-open-trace.json', text: JSON.stringify(concurrentTrace()) },
    'zhangsan',
    'gallery-section-profile',
  )
  assert.notEqual(first.runId, second.runId)
  // 前一轮的待证实段依旧待证实，没有被并发轮的任何事件填补
  const firstWindows = windowsOfRun(first.runId)
  assert.equal(firstWindows[1]['证据状态'], '待证实')
  // 第二轮独立成段
  assert.equal(windowsOfRun(second.runId).length, 1)
  assert.equal(windowsOfRun(second.runId)[0]['证据状态'], '已确证')
})

console.log('领用与复测资格 claimWindow')

test('已确证段可领用并获得复测资格，附原时间段', () => {
  resetStore()
  const imported = importTrace(
    { filename: 't.json', text: truncatedTrace() },
    'zhangsan',
  )
  const [proven] = windowsOfRun(imported.runId)
  const claim = claimWindow(imported.runId, String(proven['时间段编号']), 'lisi')
  assert.equal(claim.ok, true)
  assert.equal(claim.eligibility, '允许按已确证段复测')
  const claims = listRows('traceclaim').filter((r) => r['所属轮次'] === imported.runId)
  assert.equal(claims.at(-1)['复测资格'], '允许按已确证段复测')
  assert.ok(String(claims.at(-1)['依据说明']).includes('实际复测'))
})

test('待证实段领用只登记并冻结资格，要求补齐完整文件', () => {
  resetStore()
  const imported = importTrace(
    { filename: 't.json', text: truncatedTrace() },
    'zhangsan',
  )
  const windows = windowsOfRun(imported.runId)
  const claim = claimWindow(imported.runId, String(windows[1]['时间段编号']), 'lisi')
  assert.equal(claim.ok, true)
  assert.equal(claim.eligibility, '须补齐完整文件后重取资格')
  const frozen = listRows('traceclaim')
    .filter((r) => r['所属轮次'] === imported.runId)
    .at(-1)
  assert.equal(frozen.abnormal, true)
})

test('领用不存在的时间段被拒绝', () => {
  resetStore()
  const claim = claimWindow('RUN-nope', 'WIND-9999', 'lisi')
  assert.equal(claim.ok, false)
})

console.log('补齐回填 completeTrace')

test('原轮补齐完整文件后，待证实段提升为已确证，且不触碰其它轮', () => {
  resetStore()
  const first = importTrace(
    { filename: 'gallery-cold-open-trace.json', text: truncatedTrace() },
    'zhangsan',
    'gallery-section-profile',
  )
  const second = importTrace(
    { filename: 'gallery-cold-open-trace.json', text: JSON.stringify(concurrentTrace()) },
    'zhangsan',
    'gallery-section-profile',
  )
  const before = windowsOfRun(first.runId)
  assert.equal(before[1]['证据状态'], '待证实')

  const completion = completeTrace(
    first.runId,
    { filename: 'gallery-cold-open-trace-full.json', text: JSON.stringify(completedTrace()) },
    'zhangsan',
  )
  assert.equal(completion.ok, true)
  assert.deepEqual(completion.promotedWindows, [String(before[1]['时间段编号'])])

  const after = windowsOfRun(first.runId)
  assert.equal(after[1]['证据状态'], '已确证')
  assert.equal(after[1].status, '已确认')
  const importRow = listRows('traceimport').find((r) => r['采集轮次'] === first.runId)
  assert.equal(importRow['文件完整性'], '完整')

  // 并发的另一轮完全不受影响
  assert.equal(windowsOfRun(second.runId).length, 1)
  assert.ok(listRows('traceactivity').some(
    (r) => r['所属轮次'] === first.runId && String(r['活动类型']).includes('补齐'),
  ))
})

test('向不存在的轮次补齐被拒绝', () => {
  resetStore()
  const result = completeTrace(
    'RUN-ghost',
    { filename: 'x.json', text: JSON.stringify(completedTrace()) },
    'zhangsan',
  )
  assert.equal(result.ok, false)
})

test('补齐文件仍无完整证据时，资格继续冻结并保留待证实', () => {
  resetStore()
  const imported = importTrace(
    { filename: 't.json', text: truncatedTrace() },
    'zhangsan',
  )
  // 用同样残缺的内容“补齐”，第二段依旧没有响应/结束
  const result = completeTrace(
    imported.runId,
    { filename: 't2.json', text: truncatedTrace() },
    'zhangsan',
  )
  assert.equal(result.ok, true)
  assert.equal(result.promotedWindows.length, 0)
  assert.ok(result.stillUnproven.length >= 1)
  assert.equal(windowsOfRun(imported.runId)[1]['证据状态'], '待证实')
})

console.log('编号与状态机规则')

test('连续多轮导入：行 id 唯一，时间段/领用编号与行 id 对齐且不撞号', () => {
  resetStore()
  importTrace({ filename: 'a.json', text: truncatedTrace() }, 'zhangsan')
  importTrace({ filename: 'b.json', text: JSON.stringify(fullTrace()) }, 'zhangsan')
  const windows = listRows('tracewindow')
  const windowIds = windows.map((r) => String(r['时间段编号']))
  assert.equal(new Set(windowIds).size, windowIds.length, '时间段编号不得重复')
  for (const row of windows) {
    assert.equal(row['时间段编号'], `WIND-${String(row.id).padStart(4, '0')}`)
  }
  const target = windows.find((r) => r['证据状态'] === '已确证')
  claimWindow(String(target['所属轮次']), String(target['时间段编号']), 'lisi')
  const claims = listRows('traceclaim')
  for (const row of claims) {
    assert.equal(row['领用编号'], `CLAI-${String(row.id).padStart(4, '0')}`)
  }
  assert.equal(new Set(claims.map((r) => r['领用编号'])).size, claims.length)
})

console.log('状态机 hold 规则')

test('轮次内仍有待证实时间段时，“复测通过”被拦截', () => {
  resetStore()
  const imported = importTrace(
    { filename: 't.json', text: truncatedTrace() },
    'zhangsan',
  )
  const importRow = listRows('traceimport').find((r) => r['采集轮次'] === imported.runId)
  const blocked = runAction('traceimport', Number(importRow.id), '复测通过')
  assert.equal(blocked.ok, false)
  assert.ok(blocked.message.includes('不能复测通过'))
})

test('全部时间段确证后，“复测通过”放行', () => {
  resetStore()
  const imported = importTrace(
    { filename: 't.json', text: truncatedTrace() },
    'zhangsan',
  )
  completeTrace(
    imported.runId,
    { filename: 'full.json', text: JSON.stringify(completedTrace()) },
    'zhangsan',
  )
  const importRow = listRows('traceimport').find((r) => r['采集轮次'] === imported.runId)
  const allowed = runAction('traceimport', Number(importRow.id), '复测通过')
  assert.equal(allowed.ok, true)
  assert.equal(importRow && listRows('traceimport').find((r) => r.id === importRow.id).status, '复测通过')
})

console.log(`\n${passed} 个用例通过`)
