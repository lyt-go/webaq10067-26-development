import type { EntryRow } from './types'

export const SEED_ROWS: Record<string, EntryRow[]> = {
  "profile": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "剖面名称": "首页首屏性能剖面", "采集时刻": "2025-11-20 09:30:00", "页面URL": "https://example.com/home", "登记编号": "PROF-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "首次采集基准" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "剖面名称": "商品详情页面试剖", "采集时刻": "2025-11-21 14:00:00", "页面URL": "https://example.com/product/123", "登记编号": "PROF-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "产品图大量加载" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "剖面名称": "搜索列表页剖面", "采集时刻": "2025-11-22 10:00:00", "页面URL": "https://example.com/search?q=phone", "登记编号": "PROF-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "含瀑布流懒加载" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "剖面名称": "用户中心剖面", "采集时刻": "2025-11-23 08:00:00", "页面URL": "https://example.com/profile", "登记编号": "PROF-0004", "负责人": "lisi", "生效版本": "1.3.0", "附注": "静态页面验证" },
  ],
  "bundle": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "捆包名称": "vendor-utils", "文件数量": 15, "总体积": "2.5MB", "登记编号": "BUND-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "公共工具库捆包" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "捆包名称": "product-detail", "文件数量": 45, "总体积": "8.2MB", "登记编号": "BUND-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "商品详情页捆包过大" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "捆包名称": "search-bundle", "文件数量": 22, "总体积": "3.1MB", "登记编号": "BUND-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索页捆包已优化" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "捆包名称": "common-shared", "文件数量": 30, "总体积": "5.0MB", "登记编号": "BUND-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "跨页面共享捆包" },
  ],
  "chunk": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "分片编号": "CHUN-0001", "所属捆包": "vendor-utils", "分片尺寸": "128KB", "登记编号": "CHUN-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "lodash子集分片" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "分片编号": "CHUN-0002", "所属捆包": "product-detail", "分片尺寸": "512KB", "登记编号": "CHUN-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "图片组件分片体积大" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "分片编号": "CHUN-0003", "所属捆包": "search-bundle", "分片尺寸": "64KB", "登记编号": "CHUN-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索结果分片" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "分片编号": "CHUN-0004", "所属捆包": "common-shared", "分片尺寸": "200KB", "登记编号": "CHUN-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "公共组件分片" },
  ],
  "waterfall": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "请求编号": "WATE-0001", "资源路径": "/api/home/config", "耗时毫秒": 350, "登记编号": "WATE-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "主配置接口" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "请求编号": "WATE-0002", "资源路径": "/static/product-gallery.js", "耗时毫秒": 8200, "登记编号": "WATE-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "长耗时脚本加载" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "请求编号": "WATE-0003", "资源路径": "/api/search/query", "耗时毫秒": 220, "登记编号": "WATE-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索API调用" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "请求编号": "WATE-0004", "资源路径": "/static/font-roboto.woff2", "耗时毫秒": 450, "登记编号": "WATE-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "字体资源加载" },
  ],
  "scriptcost": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "脚本路径": "/static/vendor.js", "解析耗时": 85, "执行耗时": 320, "登记编号": "SCRI-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "基础库脚本" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "脚本路径": "/static/product-detail.js", "解析耗时": 240, "执行耗时": 1560, "登记编号": "SCRI-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "详情页脚本耗时高" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "脚本路径": "/static/search.js", "解析耗时": 55, "执行耗时": 180, "登记编号": "SCRI-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索页脚本已优化" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "脚本路径": "https://cdn.thirdparty.com/analytics.js", "解析耗时": 30, "执行耗时": 45, "登记编号": "SCRI-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "三方统计脚本" },
  ],
  "layout": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "偏移分数": "0.02", "触发元素": ".header-banner", "记录时刻": "2025-11-20 09:30:05", "登记编号": "LAYO-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "横幅轻微抖动" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "偏移分数": "0.35", "触发元素": ".product-image", "记录时刻": "2025-11-21 14:00:02", "登记编号": "LAYO-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "商品图严重偏移" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "偏移分数": "0.01", "触发元素": ".search-result", "记录时刻": "2025-11-22 10:00:01", "登记编号": "LAYO-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索列表稳定" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "偏移分数": "0.05", "触发元素": ".sidebar-menu", "记录时刻": "2025-11-23 08:00:01", "登记编号": "LAYO-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "侧边栏小偏移" },
  ],
  "paint": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "事件类型": "FCP", "涉及元素": "#root", "发生时刻": "2025-11-20 09:30:02", "登记编号": "PAIN-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "首次内容绘制" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "事件类型": "LCP", "涉及元素": "img.product-hero", "发生时刻": "2025-11-21 14:00:03", "登记编号": "PAIN-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "最大内容绘制图片慢" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "事件类型": "FCP", "涉及元素": "#app", "发生时刻": "2025-11-22 10:00:01", "登记编号": "PAIN-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索页首绘合格" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "事件类型": "LCP", "涉及元素": "div.user-avatar", "发生时刻": "2025-11-23 08:00:03", "登记编号": "PAIN-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "用户页面LCP合格" },
  ],
  "cache": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "资源路径": "/static/vendor.js", "缓存命中": "hit", "过期策略": "max-age=31536000", "登记编号": "CACH-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "长缓存vendor" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "资源路径": "/api/product/info", "缓存命中": "miss", "过期策略": "no-cache", "登记编号": "CACH-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "商品API未缓存" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "资源路径": "/static/search.css", "缓存命中": "hit", "过期策略": "max-age=604800", "登记编号": "CACH-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索CSS缓存一周" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "资源路径": "/static/logo.png", "缓存命中": "hit", "过期策略": "immutable", "登记编号": "CACH-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "Logo永久缓存" },
  ],
  "prefetch": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "目标路径": "/static/product-list.js", "预载策略": "prefetch", "触发时机": "viewport", "登记编号": "PREF-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "列表页可见预取" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "目标路径": "/static/checkout.js", "预载策略": "preload", "触发时机": "click", "登记编号": "PREF-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "结算页点击预加载" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "目标路径": "/static/search-results.js", "预载策略": "dns-prefetch", "触发时机": "hover", "登记编号": "PREF-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索结果DNS预解析" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "目标路径": "https://api.example.com", "预载策略": "preconnect", "触发时机": "idle", "登记编号": "PREF-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "API域名空闲预连接" },
  ],
  "font": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "字体名称": "Roboto-Regular", "文件格式": "woff2", "加载耗时": 450, "登记编号": "FONT-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "主字体已优化" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "字体名称": "NotoSans-Bold", "文件格式": "ttf", "加载耗时": 3200, "登记编号": "FONT-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "TTF字体加载慢应转WOFF2" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "字体名称": "OpenSans-Regular", "文件格式": "woff2", "加载耗时": 280, "登记编号": "FONT-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "辅助字体快速加载" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "字体名称": "IconFont", "文件格式": "woff2", "加载耗时": 150, "登记编号": "FONT-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "图标字体加载快速" },
  ],
  "image": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "图片路径": "/static/banner.jpg", "原始尺寸": "1920x640", "压缩比": "0.65", "登记编号": "IMAG-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "首页横幅已压缩" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "图片路径": "/static/product-hero.png", "原始尺寸": "2400x1600", "压缩比": "0.92", "登记编号": "IMAG-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "主图几乎未压缩" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "图片路径": "/static/search-thumb.jpg", "原始尺寸": "400x300", "压缩比": "0.30", "登记编号": "IMAG-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索缩略图高压缩" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "图片路径": "/static/avatar.webp", "原始尺寸": "128x128", "压缩比": "0.45", "登记编号": "IMAG-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "头像WebP格式" },
  ],
  "thirdparty": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "脚本来源": "https://www.googletagmanager.com/gtm.js", "注入方式": "script", "加载后果": "async", "登记编号": "THIR-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "GTM异步加载" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "脚本来源": "https://cdn.ads.com/tracker.js", "注入方式": "eval", "加载后果": "blocking", "登记编号": "THIR-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "广告脚本eval注入阻塞" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "脚本来源": "https://platform.twitter.com/widgets.js", "注入方式": "script", "加载后果": "async", "登记编号": "THIR-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "社交组件异步" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "脚本来源": "https://cdn.sentry.io/sdk.js", "注入方式": "script", "加载后果": "monitored", "登记编号": "THIR-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "Sentry监控脚本" },
  ],
  "dom": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "节点标签": "div", "子节点数": 120, "渲染时刻": "2025-11-20 09:30:01", "登记编号": "DOM-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "主容器节点" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "节点标签": "ul", "子节点数": 600, "渲染时刻": "2025-11-21 14:00:01", "登记编号": "DOM-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "评论列表节点膨胀" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "节点标签": "section", "子节点数": 35, "渲染时刻": "2025-11-22 10:00:01", "登记编号": "DOM-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索结果区块" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "节点标签": "article", "子节点数": 25, "渲染时刻": "2025-11-23 08:00:01", "登记编号": "DOM-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "用户信息区域" },
  ],
  "lazy": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "组件路径": "components/InfiniteScroll.vue", "可见阈值": "0.2", "触发滚动": 300, "登记编号": "LAZY-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "无限滚动组件" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "组件路径": "components/ReviewsSection.vue", "可见阈值": "0.9", "触发滚动": 1500, "登记编号": "LAZY-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "评论组件加载过晚" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "组件路径": "components/ProductGallery.vue", "可见阈值": "0.1", "触发滚动": 500, "登记编号": "LAZY-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "图片画廊懒加载" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "组件路径": "components/UserPosts.vue", "可见阈值": "0.3", "触发滚动": 200, "登记编号": "LAZY-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "用户动态懒加载" },
  ],
  "tree": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "入口模块": "src/main.ts", "移除导出": 42, "回收体积": "128KB", "登记编号": "TREE-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "主入口摇树优化" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "入口模块": "src/pages/Product.ts", "移除导出": 85, "回收体积": "340KB", "登记编号": "TREE-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "商品页大量移除" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "入口模块": "src/pages/Search.ts", "移除导出": 18, "回收体积": "56KB", "登记编号": "TREE-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索页摇树结果" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "入口模块": "src/pages/User.ts", "移除导出": 65, "回收体积": "185KB", "登记编号": "TREE-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "用户页摇树优化" },
  ],
  "report": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "报告标题": "2025年11月性能月报", "覆盖版本": "1.2.x", "生成时刻": "2025-11-30", "登记编号": "REPO-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "月度汇总" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "报告标题": "商品详情页性能专项", "覆盖版本": "1.2.1", "生成时刻": "2025-11-25", "登记编号": "REPO-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "详情页异常分析" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "报告标题": "搜索功能性能优化报告", "覆盖版本": "1.3.0", "生成时刻": "2025-11-28", "登记编号": "REPO-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索优化对比" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "报告标题": "静态页面性能基线报告", "覆盖版本": "1.3.0", "生成时刻": "2025-12-01", "登记编号": "REPO-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "静态页基线建立" },
  ],
  "baseline": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "基线版本": "1.2.0", "测量指标": "FCP", "基线数值": "1500", "登记编号": "BASE-0001", "负责人": "zhangsan", "生效版本": "1.2.0", "附注": "FCP基线1500ms" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "基线版本": "1.2.1", "测量指标": "LCP", "基线数值": "6500", "登记编号": "BASE-0002", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "LCP过高需优化" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "基线版本": "1.3.0", "测量指标": "CLS", "基线数值": "0.05", "登记编号": "BASE-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "CLS基线合格" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "基线版本": "1.3.0", "测量指标": "TTI", "基线数值": "3200", "登记编号": "BASE-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "TTI基线可优化空间" },
  ],
  "compare": [
    { "id": 1, "status": "草稿", "pending": true, "abnormal": false, "基准剖面": "首页首屏性能剖面", "目标剖面": "商品详情页面试剖", "差异比率": "12.5", "登记编号": "COMP-0001", "负责人": "zhangsan", "生效版本": "1.2.1", "附注": "首页vs详情页" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "基准剖面": "首页首屏性能剖面", "目标剖面": "搜索列表页剖面", "差异比率": "-8.3", "登记编号": "COMP-0002", "负责人": "zhangsan", "生效版本": "1.3.0", "附注": "首页vs搜索" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "基准剖面": "搜索列表页剖面", "目标剖面": "用户中心剖面", "差异比率": "5.2", "登记编号": "COMP-0003", "负责人": "lisi", "生效版本": "1.3.0", "附注": "搜索vs用户" },
    { "id": 4, "status": "已确认", "pending": false, "abnormal": false, "基准剖面": "商品详情页面试剖", "目标剖面": "搜索列表页剖面", "差异比率": "15.8", "登记编号": "COMP-0004", "负责人": "wangwu", "生效版本": "1.3.0", "附注": "详情vs搜索" },
  ],
  "traceimport": [
    { "id": 1, "status": "脚本复核待办", "pending": true, "abnormal": true, "导入编号": "TRAC-0001", "脚本名称": "gallery-section-profile", "采集轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "来源文件名": "gallery-cold-open-trace.json", "导航条数": 2, "已确证时间段": 1, "待证实时间段": 1, "文件完整性": "尾部中断", "内容指纹": "7f3a9c21", "导入时刻": "2025-12-05 09:31:40", "负责人": "zhangsan", "附注": "生产图册冷打开后点击沿线剖面，关闭页面导致记录中断；仅前缀导航已确证" },
    { "id": 2, "status": "待复测", "pending": true, "abnormal": false, "导入编号": "TRAC-0002", "脚本名称": "gallery-section-profile", "采集轮次": "RUN-20251205-093105-gallery-sectio-d4e5f6", "来源文件名": "gallery-cold-open-trace.json", "导航条数": 1, "已确证时间段": 1, "待证实时间段": 0, "文件完整性": "完整", "内容指纹": "2b81e07d", "导入时刻": "2025-12-05 09:32:05", "负责人": "zhangsan", "附注": "并发的另一采集轮次，同名脚本；独立轮次，未与上一轮互相拼尾段" },
  ],
  "tracewindow": [
    { "id": 1, "status": "已确认", "pending": false, "abnormal": false, "时间段编号": "WIND-0001", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "导入编号": "TRAC-0001", "导航序号": 1, "页面URL": "https://gallery.example.com/cold-open", "起始相对毫秒": 0, "结束相对毫秒": 1840, "证据状态": "已确证", "资源条数": 14, "完整资源数": 14, "证据说明": "主文档资源具备完整的请求-响应-结束事件", "登记编号": "WIND-0001", "负责人": "zhangsan", "附注": "复查人可按此原时间段实际重测" },
    { "id": 2, "status": "待确认", "pending": true, "abnormal": true, "时间段编号": "WIND-0002", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "导入编号": "TRAC-0001", "导航序号": 2, "页面URL": "https://gallery.example.com/section-profile", "起始相对毫秒": 1860, "结束相对毫秒": 1860, "证据状态": "待证实", "资源条数": 1, "完整资源数": 0, "证据说明": "仅观察到导航，记录在资源响应/结束事件落地前中断，该时间段缺少可复核证据", "登记编号": "WIND-0002", "负责人": "zhangsan", "附注": "须等原轮完整文件补齐后才能取得复测资格" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": false, "时间段编号": "WIND-0003", "所属轮次": "RUN-20251205-093105-gallery-sectio-d4e5f6", "导入编号": "TRAC-0002", "导航序号": 1, "页面URL": "https://gallery.example.com/cold-open", "起始相对毫秒": 0, "结束相对毫秒": 1620, "证据状态": "已确证", "资源条数": 12, "完整资源数": 12, "证据说明": "导航后有 12 条资源完成完整请求生命周期", "登记编号": "WIND-0003", "负责人": "zhangsan", "附注": "另一并发轮次的独立观察" },
  ],
  "traceclaim": [
    { "id": 1, "status": "已确认", "pending": false, "abnormal": false, "领用编号": "CLAI-0001", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "导入编号": "TRAC-0001", "时间段编号": "WIND-0001", "脚本名称": "gallery-section-profile", "复测人": "lisi", "领用时刻": "2025-12-05 10:02:11", "复测资格": "允许按已确证段复测", "依据说明": "时间段WIND-0001具备完整资源生命周期证据，可按原时间段（0ms~1840ms）实际复测", "登记编号": "CLAI-0001", "负责人": "lisi", "附注": "已据领用记录确认前缀段仍可使用" },
    { "id": 2, "status": "已确认", "pending": false, "abnormal": true, "领用编号": "CLAI-0002", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "导入编号": "TRAC-0001", "时间段编号": "WIND-0002", "脚本名称": "gallery-section-profile", "复测人": "lisi", "领用时刻": "2025-12-05 10:05:47", "复测资格": "须补齐完整文件后重取资格", "依据说明": "时间段WIND-0002导入时无完整资源证据，不能据此复测；须确认完整文件后重新取得资格", "登记编号": "CLAI-0002", "负责人": "lisi", "附注": "禁止拿并发另一轮尾段补本轮" },
  ],
  "traceactivity": [
    { "id": 1, "status": "已确认", "pending": false, "abnormal": true, "记录编号": "ACTV-0001", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "活动类型": "轨迹导入", "活动时刻": "2025-12-05 09:31:40", "操作人": "zhangsan", "涉及时间段": "WIND-0001,WIND-0002", "证据结论": "1段已确证，1段无证据", "活动说明": "导入gallery-cold-open-trace.json（尾部中断），识别2次导航", "登记编号": "ACTV-0001", "负责人": "zhangsan", "附注": "" },
    { "id": 2, "status": "已确认", "pending": false, "abnormal": false, "记录编号": "ACTV-0002", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "活动类型": "导航证据登记", "活动时刻": "2025-12-05 09:31:40", "操作人": "zhangsan", "涉及时间段": "WIND-0001", "证据结论": "已确证", "活动说明": "导航#1 https://gallery.example.com/cold-open：主文档资源具备完整的请求-响应-结束事件", "登记编号": "ACTV-0002", "负责人": "zhangsan", "附注": "" },
    { "id": 3, "status": "已确认", "pending": false, "abnormal": true, "记录编号": "ACTV-0003", "所属轮次": "RUN-20251205-093012-gallery-sectio-a1b2c3", "活动类型": "导航证据登记", "活动时刻": "2025-12-05 09:31:40", "操作人": "zhangsan", "涉及时间段": "WIND-0002", "证据结论": "无证据", "活动说明": "导航#2 https://gallery.example.com/section-profile：仅观察到导航，记录在资源响应/结束事件落地前中断", "登记编号": "ACTV-0003", "负责人": "zhangsan", "附注": "旧活动记录，长期保留证据缺口" },
  ],
}