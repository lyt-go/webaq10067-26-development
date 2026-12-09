# 性能剖析分析台

登记性能剖析剖面，核对操作前后的资源传输时间序列及脚本加载差异。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 剖析剖面 | `profile` | 剖析剖面 | 剖面名称、采集时刻、页面URL |
| 资源捆包 | `bundle` | 资源捆包 | 捆包名称、文件数量、总体积 |
| 拆包分片 | `chunk` | 拆包分片 | 分片编号、所属捆包、分片尺寸 |
| 加载时序 | `waterfall` | 加载时序 | 请求编号、资源路径、耗时毫秒 |
| 脚本开销 | `scriptcost` | 脚本开销 | 脚本路径、解析耗时、执行耗时 |
| 布局偏移 | `layout` | 布局偏移 | 偏移分数、触发元素、记录时刻 |
| 绘制事件 | `paint` | 绘制事件 | 事件类型、涉及元素、发生时刻 |
| 缓存策略 | `cache` | 缓存策略 | 资源路径、缓存命中、过期策略 |
| 预加载项 | `prefetch` | 预加载项 | 目标路径、预载策略、触发时机 |
| 字体加载 | `font` | 字体加载 | 字体名称、文件格式、加载耗时 |
| 图片加载 | `image` | 图片加载 | 图片路径、原始尺寸、压缩比 |
| 三方脚本 | `thirdparty` | 三方脚本 | 脚本来源、注入方式、加载后果 |
| DOM节点 | `dom` | DOM节点 | 节点标签、子节点数、渲染时刻 |
| 懒加载项 | `lazy` | 懒加载项 | 组件路径、可见阈值、触发滚动 |
| 摇树结果 | `tree` | 摇树结果 | 入口模块、移除导出、回收体积 |
| 性能报告 | `report` | 性能报告 | 报告标题、覆盖版本、生成时刻 |
| 性能基线 | `baseline` | 性能基线 | 基线版本、测量指标、基线数值 |
| 对比分析 | `compare` | 对比分析 | 基准剖面、目标剖面、差异比率 |
| 浏览器轨迹导入 | `traceimport` | 浏览器轨迹导入 | 脚本名称、采集轮次、文件完整性、内容指纹 |
| 导航时间段 | `tracewindow` | 导航时间段 | 所属轮次、页面URL、原时间段、证据状态 |
| 复测领用记录 | `traceclaim` | 复测领用记录 | 所属轮次、时间段编号、复测资格、复测人 |
| 轨迹活动记录 | `traceactivity` | 轨迹活动记录 | 所属轮次、活动类型、证据结论、活动说明 |

## 真实浏览器轨迹导入

剖析剖面过去只能人工登记。`浏览器轨迹导入`（路由 `/traceimport`）支持直接导入
Chrome 性能记录（trace event 格式，含真实导航与资源事件），把一轮浏览器运行抽取成可复核数据：

- **容忍尾部中断**：记录在文件末尾仍在写时因关闭页面而中断、普通 `JSON.parse` 读不出来时，
  `src/domain/trace-parser.ts` 用括号配平扫描器抢救已写完的完整事件，丢弃末尾半个对象，
  导入仍可成功并标注「尾部中断」。
- **导航与证据**：`src/domain/trace-extract.ts` 识别导航并按导航切分原时间段；
  只有同时具备 `ResourceWillBeSent → ResourceReceiveResponse → ResourceFinish`
  完整生命周期的段才判「已确证」，仅看到导航的段判「待证实」。
- **导入即落待办**：导入记录直接进入「脚本复核待办」，已确证段生成可领用的导航时间段，
  复查人从已确证导航中选择原时间段实际复测；待证实段领用会被冻结并要求补齐完整文件。
- **轮次隔离**：每次导入生成独立采集轮次 `runId`。两个并发轮次即便脚本同名也互不拼接，
  绝不用另一轮尾段补前一轮；同一轮只能通过「补齐完整文件」按 `runId` 回填，
  回填只提升原轮待证实段，不改动任何既有活动流水。
- **留痕可溯**：`轨迹活动记录` 是只追加的事实流水，逐段保留导入当时「无证据」的结论，
  旧记录日后仍能指出当时哪些实际时间段没有证据。

解析与导入规则的测试在仓库外的 `trace-tests/`（夹具按不可信数据对待）：

```bash
cd trace-tests
node run.mjs
```

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `perf-profile-desk:entries` 这一项，或调用 `resetModule(模块)`。
