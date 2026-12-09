<template>
  <section class="page" data-module="traceimport">
    <header class="page-head">
      <div>
        <h2>浏览器轨迹导入</h2>
        <p class="page-desc">
          导入真实 Chrome 性能记录，容忍尾部中断；从已确证导航抽取原时间段，导入即落脚本复核待办。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-import" type="button" @click="openImport">
          导入真实浏览器轨迹
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p v-if="message" :class="lastOk ? 'ok-text' : 'error-text'">{{ message }}</p>

    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th v-for="column in meta.fields" :key="column">{{ column }}</th>
            <th>当前状态</th>
            <th>可执行动作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in imports"
            :key="String(row.id)"
            :data-testid="`row-${row.id}`"
            :data-status="String(row.status)"
          >
            <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '-' }}</td>
            <td>{{ row.status }}</td>
            <td class="row-actions">
              <button class="link" type="button" :data-testid="`view-${row.id}`" @click="selectRun(row)">
                查看导航时间段
              </button>
              <button class="link" type="button" :data-testid="`complete-${row.id}`" @click="openComplete(row)">
                补齐完整文件
              </button>
              <button
                v-for="action in meta.actions"
                :key="action"
                class="link"
                type="button"
                :data-testid="`action-${row.id}-${action}`"
                @click="applyAction(action, row)"
              >
                {{ action }}
              </button>
            </td>
          </tr>
          <tr v-if="!imports.length">
            <td :colspan="meta.fields.length + 2" class="empty-state">暂无轨迹导入，先选择一份 Chrome 性能记录</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 导入弹窗 -->
    <div v-if="showImport" class="modal-backdrop" data-testid="import-modal">
      <form class="modal" @submit.prevent="submitImport">
        <h3>导入真实浏览器轨迹</h3>
        <label class="create-field">
          <span>轨迹文件（.json，支持尾部中断的不完整文件）</span>
          <input data-testid="trace-file" type="file" accept=".json,application/json" required @change="onFilePicked" />
        </label>
        <label class="create-field">
          <span>脚本名称（留空则取文件名）</span>
          <input v-model="importForm.scriptName" data-testid="trace-script" :placeholder="`如 gallery-section-profile`" />
        </label>
        <label class="create-field">
          <span>导入人</span>
          <input v-model="importForm.operator" data-testid="trace-operator" required placeholder="工号或姓名" />
        </label>
        <p class="page-desc">
          每次导入生成独立采集轮次；并发的同名脚本轮次互不拼接，尾段不会补给另一轮。
        </p>
        <div class="page-actions">
          <button class="btn" type="button" @click="showImport = false">取消</button>
          <button class="btn primary" data-testid="submit-import" type="submit" :disabled="!pickedFile || importing">
            {{ importing ? '解析中…' : '确认导入' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 补齐弹窗 -->
    <div v-if="showComplete" class="modal-backdrop" data-testid="complete-modal">
      <form class="modal" @submit.prevent="submitComplete">
        <h3>为轮次补齐完整文件</h3>
        <p class="page-desc">
          仅按采集轮次「{{ completeForm.runId }}」回填原轮，不与任何其它轮次拼接。
        </p>
        <label class="create-field">
          <span>补齐后的完整轨迹文件</span>
          <input data-testid="complete-file" type="file" accept=".json,application/json" required @change="onCompletePicked" />
        </label>
        <label class="create-field">
          <span>操作人</span>
          <input v-model="completeForm.operator" data-testid="complete-operator" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showComplete = false">取消</button>
          <button class="btn primary" data-testid="submit-complete" type="submit" :disabled="!completeFile">
            回填原轮
          </button>
        </div>
      </form>
    </div>

    <!-- 导航时间段抽屉 -->
    <div v-if="selectedRun" class="modal-backdrop" data-testid="windows-modal">
      <div class="modal modal-wide">
        <h3>轮次 {{ selectedRun['采集轮次'] }} 的导航时间段</h3>
        <p class="page-desc">
          复查人只能从“已确证”导航中选择原时间段实际复测；“待证实”段的领用会被冻结并要求补齐完整文件。
        </p>
        <table class="data-table">
          <thead>
            <tr>
              <th>时间段</th>
              <th>导航#</th>
              <th>页面URL</th>
              <th>原时间段(ms)</th>
              <th>证据状态</th>
              <th>资源(完整/总数)</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="window in runWindows" :key="String(window.id)" :data-testid="`window-${window.id}`">
              <td>{{ window['时间段编号'] }}</td>
              <td>{{ window['导航序号'] }}</td>
              <td>{{ window['页面URL'] }}</td>
              <td>{{ window['起始相对毫秒'] }} ~ {{ window['结束相对毫秒'] }}</td>
              <td :class="window['证据状态'] === '已确证' ? 'ok-text' : 'warn-text'">
                {{ window['证据状态'] }}
              </td>
              <td>{{ window['完整资源数'] }} / {{ window['资源条数'] }}</td>
              <td>
                <button class="link" type="button" :data-testid="`claim-${window.id}`" @click="openClaim(window)">
                  领用复测
                </button>
              </td>
            </tr>
          </tbody>
        </table>

        <h3 style="margin-top: 16px">该轮已有领用记录</h3>
        <table class="data-table">
          <thead>
            <tr><th>领用编号</th><th>时间段</th><th>复测人</th><th>复测资格</th><th>依据</th></tr>
          </thead>
          <tbody>
            <tr v-for="claim in runClaims" :key="String(claim.id)">
              <td>{{ claim['领用编号'] }}</td>
              <td>{{ claim['时间段编号'] }}</td>
              <td>{{ claim['复测人'] }}</td>
              <td :class="claim['复测资格'] === '允许按已确证段复测' ? 'ok-text' : 'warn-text'">
                {{ claim['复测资格'] }}
              </td>
              <td>{{ claim['依据说明'] }}</td>
            </tr>
            <tr v-if="!runClaims.length">
              <td colspan="5" class="empty-state">暂无领用记录</td>
            </tr>
          </tbody>
        </table>

        <div class="page-actions" style="margin-top: 14px">
          <button class="btn" type="button" data-testid="close-windows" @click="selectedRun = null">关闭</button>
        </div>
      </div>
    </div>

    <!-- 领用弹窗 -->
    <div v-if="claimTarget" class="modal-backdrop" data-testid="claim-modal">
      <form class="modal" @submit.prevent="submitClaim">
        <h3>领用时间段 {{ claimTarget['时间段编号'] }} 复测</h3>
        <p class="page-desc">{{ claimTarget['证据说明'] }}</p>
        <label class="create-field">
          <span>复测人</span>
          <input v-model="claimForm.reviewer" data-testid="claim-reviewer" required />
        </label>
        <p :class="claimTarget['证据状态'] === '已确证' ? 'ok-text' : 'warn-text'">
          {{
            claimTarget['证据状态'] === '已确证'
              ? '该段已确证，领用后可按原时间段实际复测。'
              : '该段无证据，领用只会登记并冻结复测资格，须确认完整文件后重新取得资格。'
          }}
        </p>
        <div class="page-actions">
          <button class="btn" type="button" @click="claimTarget = null">取消</button>
          <button class="btn primary" data-testid="submit-claim" type="submit">确认领用</button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ imports.length }} 轮轨迹导入，数据保存在本机浏览器 localStorage</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  claimWindow,
  completeTrace,
  importTrace,
  windowsOfRun,
} from '@/api/trace-service'
import { listEntries, runAction as applyActionService } from '@/api/local-service'
import { listRows } from '@/data/local-store'
import { moduleMeta } from '@/data/modules'
import type { EntryRow } from '@/data/types'

const meta = moduleMeta('traceimport')
const imports = ref<EntryRow[]>([])
const message = ref('')
const lastOk = ref(true)

const showImport = ref(false)
const importing = ref(false)
const pickedFile = ref<File | null>(null)
const importForm = ref({ scriptName: '', operator: '' })

const showComplete = ref(false)
const completeFile = ref<File | null>(null)
const completeForm = ref({ runId: '', operator: '' })

const selectedRun = ref<EntryRow | null>(null)
const runWindows = ref<EntryRow[]>([])
const runClaims = ref<EntryRow[]>([])

const claimTarget = ref<EntryRow | null>(null)
const claimForm = ref({ reviewer: '' })

const stats = computed(() => [
  { label: meta.metrics[0], value: imports.value.length },
  { label: meta.metrics[1], value: imports.value.filter((row) => row.status === '脚本复核待办').length },
  { label: meta.metrics[2], value: imports.value.filter((row) => row['文件完整性'] === '尾部中断').length },
])

function reload() {
  imports.value = listEntries('traceimport').items
  if (selectedRun.value) {
    refreshRunDetail(selectedRun.value)
  }
}

function refreshRunDetail(run: EntryRow) {
  const runId = String(run['采集轮次'])
  runWindows.value = windowsOfRun(runId)
  runClaims.value = listRows('traceclaim').filter((row) => String(row['所属轮次']) === runId)
}

function openImport() {
  pickedFile.value = null
  importForm.value = { scriptName: '', operator: '' }
  message.value = ''
  showImport.value = true
}

function onFilePicked(event: Event) {
  const input = event.target as HTMLInputElement
  pickedFile.value = input.files?.[0] ?? null
}

async function readFileText(file: File): Promise<string> {
  return file.text()
}

async function submitImport() {
  if (!pickedFile.value) return
  importing.value = true
  message.value = ''
  try {
    const text = await readFileText(pickedFile.value)
    const result = importTrace(
      { filename: pickedFile.value.name, text },
      importForm.value.operator,
      importForm.value.scriptName,
    )
    lastOk.value = result.ok
    message.value = result.ok
      ? `${result.message}（轮次 ${result.runId}）`
      : `导入失败：${result.message}`
    if (result.ok) showImport.value = false
    reload()
  } catch (error) {
    lastOk.value = false
    message.value = error instanceof Error ? error.message : '轨迹导入失败'
  } finally {
    importing.value = false
  }
}

function openComplete(run: EntryRow) {
  completeFile.value = null
  completeForm.value = { runId: String(run['采集轮次']), operator: '' }
  message.value = ''
  showComplete.value = true
}

function onCompletePicked(event: Event) {
  const input = event.target as HTMLInputElement
  completeFile.value = input.files?.[0] ?? null
}

async function submitComplete() {
  if (!completeFile.value) return
  try {
    const text = await completeFile.value.text()
    const result = completeTrace(
      completeForm.value.runId,
      { filename: completeFile.value.name, text },
      completeForm.value.operator,
    )
    lastOk.value = result.ok
    message.value = result.ok ? result.message : `补齐失败：${result.message}`
    if (result.ok) showComplete.value = false
    reload()
  } catch (error) {
    lastOk.value = false
    message.value = error instanceof Error ? error.message : '补齐失败'
  }
}

function selectRun(run: EntryRow) {
  selectedRun.value = run
  refreshRunDetail(run)
}

function openClaim(window: EntryRow) {
  claimTarget.value = window
  claimForm.value = { reviewer: '' }
}

function submitClaim() {
  if (!claimTarget.value || !selectedRun.value) return
  const result = claimWindow(
    String(selectedRun.value['采集轮次']),
    String(claimTarget.value['时间段编号']),
    claimForm.value.reviewer,
  )
  lastOk.value = result.ok
  message.value = result.message
  claimTarget.value = null
  reload()
}

async function applyAction(action: string, row: EntryRow) {
  const result = applyActionService('traceimport', Number(row.id), action)
  lastOk.value = result.ok
  message.value = result.message
  reload()
}

onMounted(reload)
</script>

<style scoped>
.modal-wide {
  width: min(960px, 100%);
}
.ok-text {
  color: #15803d;
}
.warn-text {
  color: #b45309;
}
.page-actions button {
  margin-right: 6px;
}
</style>
