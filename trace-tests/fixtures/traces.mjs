/**
 * 测试夹具：构造 Chrome trace event 形态的真实浏览器记录。
 * 放在与被测代码不同的目录，作为“不可信外部数据”对待。
 */

const BASE = 1_000_000 // 微秒基准

function navEvent(ts, url, extras = {}) {
  return {
    name: 'NavigationTiming',
    cat: 'devtools.timeline',
    ph: 'R',
    ts,
    pid: 100,
    tid: 1,
    args: { data: { documentLoaderURL: url, ...extras } },
  }
}

function sendEvent(ts, requestId, url, resourceType, isMainFrame = false) {
  return {
    name: 'ResourceWillBeSent',
    cat: 'devtools.timeline',
    ph: 'I',
    ts,
    pid: 100,
    tid: 1,
    args: { data: { requestId, url, resourceType, isMainFrame } },
  }
}

function responseEvent(ts, requestId, url) {
  return {
    name: 'ResourceReceiveResponse',
    cat: 'devtools.timeline',
    ph: 'I',
    ts,
    pid: 100,
    tid: 1,
    args: { data: { requestId, url, statusCode: 200, mimeType: 'text/html' } },
  }
}

function finishEvent(ts, requestId) {
  return {
    name: 'ResourceFinish',
    cat: 'devtools.timeline',
    ph: 'I',
    ts,
    pid: 100,
    tid: 1,
    args: { data: { requestId } },
  }
}

/** 完整的一轮：两次导航，各自带完整资源生命周期。 */
export function fullTrace() {
  return [
    navEvent(BASE + 1000, 'https://gallery.example.com/cold-open'),
    sendEvent(BASE + 1100, 'req-1', 'https://gallery.example.com/cold-open', 'Document', true),
    responseEvent(BASE + 1400, 'req-1', 'https://gallery.example.com/cold-open'),
    finishEvent(BASE + 2000, 'req-1'),
    sendEvent(BASE + 2100, 'req-2', 'https://gallery.example.com/app.js', 'Script'),
    responseEvent(BASE + 2300, 'req-2', 'https://gallery.example.com/app.js'),
    finishEvent(BASE + 2600, 'req-2'),
    // 第二次导航：点击“沿线剖面”
    navEvent(BASE + 3000, 'https://gallery.example.com/section-profile'),
    sendEvent(BASE + 3100, 'req-3', 'https://gallery.example.com/section-profile', 'Document', true),
    responseEvent(BASE + 3400, 'req-3', 'https://gallery.example.com/section-profile'),
    finishEvent(BASE + 4000, 'req-3'),
    sendEvent(BASE + 4100, 'req-4', 'https://gallery.example.com/profile.js', 'Script'),
    responseEvent(BASE + 4300, 'req-4', 'https://gallery.example.com/profile.js'),
    finishEvent(BASE + 4600, 'req-4'),
  ]
}

/**
 * 尾部中断的一轮：第二次导航已写入，但其资源只发出请求、还没收到响应/结束，
 * 随后页面被关闭，文件停在半个 JSON 对象上。
 */
export function truncatedTrace() {
  const events = [
    navEvent(BASE + 1000, 'https://gallery.example.com/cold-open'),
    sendEvent(BASE + 1100, 'req-1', 'https://gallery.example.com/cold-open', 'Document', true),
    responseEvent(BASE + 1400, 'req-1', 'https://gallery.example.com/cold-open'),
    finishEvent(BASE + 2000, 'req-1'),
    sendEvent(BASE + 2100, 'req-2', 'https://gallery.example.com/app.js', 'Script'),
    responseEvent(BASE + 2300, 'req-2', 'https://gallery.example.com/app.js'),
    finishEvent(BASE + 2600, 'req-2'),
    navEvent(BASE + 3000, 'https://gallery.example.com/section-profile'),
    sendEvent(BASE + 3100, 'req-3', 'https://gallery.example.com/section-profile', 'Document', true),
  ]
  const completePart = JSON.stringify(events)
  // 末尾再拼一个永远不会闭合的残片对象，模拟写入中断。
  const fragment =
    ',{"name":"ResourceReceiveResponse","cat":"devtools.timeline","ph":"I","ts":' +
    String(BASE + 3400) +
    ',"pid":100,"tid":1,"args":{"data":{"requestId":"req-3","url":"https://gallery.example.com/section-'
  return '[' + completePart.slice(1, -1) + fragment
}

/** 与 truncatedTrace 同轮内容的“补齐后完整文件”（第二次导航的资源生命周期补全）。 */
export function completedTrace() {
  return [
    navEvent(BASE + 1000, 'https://gallery.example.com/cold-open'),
    sendEvent(BASE + 1100, 'req-1', 'https://gallery.example.com/cold-open', 'Document', true),
    responseEvent(BASE + 1400, 'req-1', 'https://gallery.example.com/cold-open'),
    finishEvent(BASE + 2000, 'req-1'),
    sendEvent(BASE + 2100, 'req-2', 'https://gallery.example.com/app.js', 'Script'),
    responseEvent(BASE + 2300, 'req-2', 'https://gallery.example.com/app.js'),
    finishEvent(BASE + 2600, 'req-2'),
    navEvent(BASE + 3000, 'https://gallery.example.com/section-profile'),
    sendEvent(BASE + 3100, 'req-3', 'https://gallery.example.com/section-profile', 'Document', true),
    responseEvent(BASE + 3450, 'req-3', 'https://gallery.example.com/section-profile'),
    finishEvent(BASE + 4050, 'req-3'),
    sendEvent(BASE + 4150, 'req-4', 'https://gallery.example.com/profile.js', 'Script'),
    responseEvent(BASE + 4350, 'req-4', 'https://gallery.example.com/profile.js'),
    finishEvent(BASE + 4650, 'req-4'),
  ]
}

/** 另一并发采集轮次：脚本同名但属于不同观察（不同 pid / 时间轴 / URL 片段）。 */
export function concurrentTrace() {
  const pid = 200
  return [
    { ...navEvent(BASE + 5000, 'https://gallery.example.com/cold-open?run=B'), pid },
    { ...sendEvent(BASE + 5100, 'req-b1', 'https://gallery.example.com/cold-open?run=B', 'Document', true), pid },
    { ...responseEvent(BASE + 5400, 'req-b1', 'https://gallery.example.com/cold-open?run=B'), pid },
    { ...finishEvent(BASE + 6000, 'req-b1'), pid },
  ]
}

/** 带转义引号和括号的字符串，验证扫描器不会被字符串内容里的括号误导。 */
export function trickyStringTrace() {
  return [
    navEvent(BASE + 1000, 'https://gallery.example.com/cold-open?q=\\"weird}][{'),
    sendEvent(BASE + 1100, 'req-1', 'https://gallery.example.com/doc', 'Document', true),
    responseEvent(BASE + 1400, 'req-1', 'https://gallery.example.com/doc'),
    finishEvent(BASE + 2000, 'req-1'),
  ]
}
