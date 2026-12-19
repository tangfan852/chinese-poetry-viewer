# 修改与版本演进记录 (Changelog)

本项目基于上游开源古诗词数据库 **[chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)**（MIT 许可证）进行应用化构建与二次开发。以下按时间与版本完整标注每一次功能迭代与数据清洗修改：

---

## [v1.7.2] - 2026-12-20 — 作者印章升级为 2×2 两行朱文方印

### 美化 (Design)
- **作者朱文印章升级为传统 2×2 四字满印方章 (`public/app.js`, `public/styles.css`)**：
  - 将原单行扁长条作者印章重构为统一尺寸（`28×28px`）的田字格两行方印：4 字姓名直接满印（如 `纳兰 / 性德`、`上官 / 婉儿`）、3 字补 `印`（如 `白居 / 易印`、`欧阳 / 修印`）、2 字补 `之印`（如 `李白 / 之印`、`苏轼 / 之印`）、单字补 `氏之印`、佚名或超长名显示 `古籍 / 雅印`。
  - 使用 `Array.from()` 正确处理罕见 Unicode 代理对汉字，并固定 `writing-mode: horizontal-tb` 确保横排与竖排古籍模式下均端正方正。
  - 版本号更新至 `1.7.2`（`versionCode = 10`）。

---

## [v1.7.1] - 2026-12-20 — 移除主页底部页脚栏，界面更纯净

### 修改 (Changed)
- **移除主页底部页脚横线及说明文字 (`public/index.html`, `public/styles.css`, `public/app.js`)**：
  - 删除 `<footer class="site-footer">`（含顶部分隔线、上游仓库文字、Releases 链接与重复的「检查更新」按钮）及其样式和事件绑定；顶部右上角「更新」按钮保留不变，上游开源仓库 `chinese-poetry/chinese-poetry`（MIT）署名继续完整保留在 `README.md`、`CHANGELOG.md` 与 GitHub Releases 说明中。
  - 版本号更新至 `1.7.1`（`versionCode = 9`）。

---

## [v1.0.7] - 2026-12-20 — 暴力压测与全栈 Bug 专项修复（防崩溃、防实体损坏、防竞态、纯词过滤、防溢出）

### 修复与加固 (Fixed & Hardened)
- **服务端安全与防崩溃 (`server.mjs`)**：
  - **[CRITICAL] 修复畸形 URL 直接击溃服务进程**：将 `new URL(...)` 与 `decodeURIComponent(url.pathname)` 移入 `try/catch`，拒绝 `\0` 空字节路径并返回 `400 Bad Request`（修复 `/%E0%A4%A` 抛出未捕获 `URIError` 导致进程退出的问题）。
  - **[HIGH] 修复静态目录前缀校验边界**：将 `!resolved.startsWith(PUBLIC_DIR)` 加固为 `resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)`，防止同前缀兄弟目录绕过。
  - **[LOW] 加固 `window.__BOOT__` 内联注入**：`htmlTpl.replace('</head>', () => ...)` 改为函数回调替换，杜绝 JSON 含 `$&` / `$$` 等特殊替换序列时损坏内联脚本。
- **检索、推荐与 Android SQLite 修复 (`server.mjs`, `PoetryApiServer.kt`, `MainActivity.kt`)**：
  - **[MEDIUM] 转义作者 `LIKE` 查询通配符**：双端对 `%`、`_`、`\` 使用 `ESCAPE '\'` 转义，修复搜索 `%` 或 `_` 误命中全库全部 13,786 位作者的问题。
  - **[MEDIUM] 修正「只荐宋词」误抽古诗**：`纳兰性德` 文集中混有 27 篇无词牌纯古诗（如《雄县观鱼》《古北口》），双端在 `genre=ci` 抽样时新增词牌校验 predicate，确保只推荐真正的词作。
  - **[MEDIUM] 修复 Android `offset` 32 位整数溢出**：`PoetryApiServer.kt` 中 `page` 钳制上限 `1_000_000` 并改用 `Long` 计算 `offset`，避免超大页码溢出成负数导致 SQLite 异常。
  - **[MEDIUM] 加固 `MainActivity.saveImageDataUrl`**：清洗文件名中的非法/控制字符，并在 `openOutputStream(uri)` 返回空或写入异常时自动删除 `MediaStore` pending 记录，防止手机相册残留 0 字节幽灵图片。
- **前端渲染、防误触与竞态修复 (`public/app.js`)**：
  - **[HIGH] 精细化弹窗「关闭优先」护盾**：修复 380 ms 全局屏蔽误吞「跳到作者」导航与顶部栏按钮点击的问题，改为关闭后仅拦截穿透到底层诗卡/作者卡/词牌/收藏按钮的幽灵点击，同时保证 `jumpToAuthor` 主动跳转不被拦截。
  - **[HIGH] 修复异步请求竞态与缺失错误捕获**：为推荐、检索、精读弹窗、作者目录引入请求序号（seq）守卫，快速连点切换时丢弃过期响应；并补齐 `try/catch` 友好提示。
  - **[MEDIUM] 修复 `highlightText` 破坏 HTML 实体**：改为先在原始纯文本上切分匹配片段再分别做 `escapeHtml`，彻底修复搜索 `amp`、`quot` 等时把 `&amp;`、`&quot;` 拆成 `&<mark>amp</mark>;` 乱码的问题。
  - **[MEDIUM] 加固超长诗雅笺导出与罕见字姓氏徽章**：`openPoemShareCard` 增加换行总数上限（22 行）与画布最大高度上限（2000 px）防止超长典籍（如《文字蒙求》3 万字）爆内存；`author-monogram` 改用 `Array.from(a.name)[0]` 正确提取 Unicode 代理对汉字；`renderRubyText` 补齐 `escapeHtml`。
- **CI 发布说明同步 (`.github/workflows/build-android.yml`)**：
  - 更新 GitHub Release 模板文案，同步四套传统色主题、宋刻美学、9,002 生僻字注音与雅笺导出特性。

---

## [v1.0.6] - 2026-12-20 — 全库 9,002 生僻字纯离线拼音注音（`<ruby>` 简繁双版适配）

### 新增 (Added)
- **纯离线古诗词生僻字带声调注音 (`public/rare-pinyin.js`, `public/app.js`, `public/styles.css`, `public/index.html`)**：
  - 扫描全库 389,696 篇古诗词的标题、作者、词牌与正文（含简体及 OpenCC 对应繁体），排除 GB2312 一级 3,755 个现代日常通用字及其繁体后，生成仅 **37.8 KB** 的超轻离线注音字典，覆盖 **9,002 个**生僻字与古诗词难认字（如 `雎 jū / 鸠 jiū / 窈 yǎo / 窕 tiǎo / 荇 xìng / 芼 mào / 酾 shī / 觳 hú / 觫 sù / 巉 chán / 霰 xiàn / 葳 wēi / 蕤 ruí / 舴 zé / 艋 měng / 鹧 zhè / 鸪 gū / 夔 kuí / 朓 tiǎo` 等），零联网依赖、首调懒解压耗时 `< 1 ms`。
  - 使用原生 HTML `<ruby>` 在「开卷雅荐」与「精读弹窗」中为生僻字自动标注声调拼音（横排居中居上、竖排古籍模式居右顺排，且对 `<rt>` 禁用选中，复制全文及手动划词均不夹带拼音）。
  - 在推荐控制栏与精读工具栏新增一键 **`注音`** 开关（默认开启，偏好持久化保存在本地），随时可按需关闭或开启。
- **Android 离线资源同步 (`scripts/prepare-android-assets.mjs`, `MainActivity.kt`)**：
  - 将 `rare-pinyin.js` 纳入安卓离线资源打包清单与内存级 `assetCache` 缓存，手机端完全断网秒级注音。

---

## [v1.0.5] - 2026-12-20 — 诗词正文视觉主体凸显与弹窗「关闭优先」防误触拦截

### 优化与修复 (Improved & Fixed)
- **凸显诗词正文主体，消除作者小传抢镜 (`public/app.js`, `public/styles.css`)**：
  - 为精读弹窗正文新增独立的宋笺双线焦点区（`.reader-poem-focus`），赋予充足上下留白、居中构图与更高对比度的诗句字重/行距，点开任意诗词时首屏视觉焦点直指题目与诗句本体。
  - 将「作者小传」「导读 / 赏析」「注释 / 评点」「同作者其他佳作」统一重构为默认收起的原生 `<details class="extra-fold">` 折叠条（支持平滑展开动画与竖排古籍模式适配），既完整保留所有鉴赏资料，又不再用大段人物传记淹没短诗。
- **弹窗「关闭优先」防点击穿透机制 (`public/app.js`)**：
  - 修复手机端点击精读弹窗外部区域关闭诗词时，松手后派发的 `click` 事件容易穿透到底层诗词卡片、瞬间误开另一首诗的问题。
  - 建立最高层弹窗优先关闭顺序（雅笺预览 > 更新弹窗 > 诗词精读）与全局捕获阶段拦截护盾（弹窗关闭后 380 ms 内拦截穿透到下层的幽灵点击，同时兼顾不支持原生 `closedby` 的浏览器回退逻辑），确保点击弹窗外区域只负责关闭当前弹窗，绝不误触底层诗句。

---

## [v1.0.4] - 2026-12-19 — 国风宋刻美学升级、四套中国传统色主题与高清「诗词书签雅笺」生成

### 视觉美学与交互升级 (Design & Added)
- **汲取 GitHub 经典开源古诗词项目美学精髓（《几枝 / jizhi》《京墨 / jingmo》《吟诗 / yinshi》）**：
  - **水墨远山层峦背景 (`public/index.html`, `public/styles.css`)**：零外部资源纯矢量 SVG 三重远山烟岚与远空飞鸿点景，随所选传统色主题实时流转色阶。
  - **四套中国传统色主题与系统栏联动 (`public/index.html`, `public/styles.css`, `public/app.js`, `MainActivity.kt`)**：在原有「宣纸（缟羽朱砂）」「竹青（宋瓷缥碧）」「夜读（玄墨松烟）」基础上新增第四套 **「黛蓝（潇湘远山）」** 传统色主题，并同步适配 Android 状态栏/导航栏底色与图标明暗。
  - **宋刻古籍书笺舞台与金石印章 (`public/index.html`, `public/styles.css`, `public/app.js`)**：为「开卷雅荐」舞台与精读视窗引入宋刻本四角回纹框（`.book-frame` / `.frame-corner`）、**二十四节气岁时栏头**（`#season-kicker` 自动按当日公历日期匹配立春至大寒二十四节气）、鱼尾纹分隔符（`.fishetail-divider`）、朱红金石体裁印章与作者闲章（`.seal` / `.rec-genre-seal` / `.author-seal`）、药丸式快速检索条、宋版纸签样式诗卡、名家首字印徽卡片与竹简风词牌卡片，同时去重冗余选本标签（`dedupPoemTags`）。
  - **高清「诗词书签雅笺」PNG 生成与保存 (`public/index.html`, `public/app.js`, `MainActivity.kt`)**：在开卷雅荐与精读弹窗新增 **`✦ 生成雅笺`** 按钮及预览弹窗（`<dialog id="card-dialog">`），基于 HTML5 Canvas 离线绘制 800px 高清宣纸/远山/双线宋框/朱文方印书签长图；桌面端一键下载 PNG，Android 端新增 `AndroidBridge.saveImageDataUrl()` 通过 `MediaStore` 直接保存至手机系统相册（`Pictures/中华古典诗词全库`）。

---

## [v1.0.3] - 2026-12-16 — 百倍级冷启动提速、全栈代码精简与内置检查更新/发布页直达

### 新增 (Added)
- **内置版本检查与一键跳转 GitHub Releases 发布页 (`public/index.html`, `public/app.js`, `MainActivity.kt`, `AndroidManifest.xml`)**：
  - 顶栏与页脚新增「更新」入口及原生 `<dialog id="update-dialog" closedby="any">` 更新弹窗：点击后在线请求 GitHub Latest Release 接口对比版本号；发现新版时提供 **`⬇ 直接下载新版 APK` 直链按钮**，同时常驻 **`↗ 打开 GitHub 发布界面`** 按钮（离线或弱网下亦可一键唤起系统浏览器直达仓库 Releases 页面，无需手动去 GitHub 查找）。
  - Android 端新增 `AndroidBridge.openExternalUrl()` 外部浏览器安全唤起桥接；诗词库与全文检索继续保持 100% 本地离线运行，网络仅在用户主动点击「更新」时按需触发。

### 性能飞跃与架构精简 (Performance & Refactoring)
- **冷启动速度提升逾百倍（消除全表/全索引扫描、遮罩延迟与首屏请求瀑布流）**：
  - **数据库零扫描瞬时初始化 (`PoetryApiServer.kt`, `server.mjs`)**：移除原启动期阻塞执行的 33.3 万行 `GROUP BY collection` 聚合扫描、3 次 `LENGTH(paragraphs_s)` 选本全行扫描及 2,238 项 JSON 数组解析，改为按需 `O(log N)` 双子查询 `idx_poems_collection` B-Tree 首尾寻址缓存与连续区间加权抽样，并在 Android SQLite 开启 256 MB 只读 `mmap`；实测数据库初始化耗时从 `22.23 ms`（冷闪存下数百毫秒）降至 **`0.17 ms`（提速 130 倍）**。
  - **OpenCC 字典按需懒加载 (`scripts/text-utils.mjs`)**：桌面服务端移除启动期同步构建繁简双向字典树，改为 `createRequire` 首次调用时懒加载，默认简体模式下启动零字典开销。
  - **安卓无遮罩并行直出与 `window.__BOOT__` 首屏预注水 (`MainActivity.kt`, `DatabaseInstaller.kt`, `server.mjs`, `public/app.js`)**：二次启动通过单次 `stat()` 快速放行，完全跳过启动遮罩层构建与 `240 ms` 淡出动画，并在后台线程初始化 SQLite 的同时在服务端向 `index.html` 内联注入 `window.__BOOT__`（含统计概览与首屏雅荐诗词），实现**首帧零 `/api/` 请求直出渲染**（安卓端前置阻塞开销消除超千倍）。
- **零功能缺失的大幅代码精简与界面细节打磨 (`public/styles.css`, `public/app.js`, `server.mjs`, `PoetryApiServer.kt`)**：
  - 合并精读弹窗与开卷雅荐重复的导读/注释/小传/相关作品渲染器、竖排古籍样式、卡片表面变量与全局事件委托，`public/styles.css` 精简约 **48%**、`public/app.js` 精简约 **45%**、`server.mjs` 与 `PoetryApiServer.kt` 精简约 **25%+**，同时修复窄屏竖排模式容器定高与弹窗背景滚动锁定（`overscroll-behavior: contain`）。

---

## [v1.0.2] - 2026-12-16 — 多分辨率自适应排版、消除诗句末字换行与移动端检索首屏直达

### 修复与优化 (Fixed & Improved)
- **修复手机端顶部导航与按钮文字被挤压成竖排、占用大量画面的问题 (`public/styles.css`, `public/index.html`)**：
  - 为导航标签（`开卷雅荐`、`典籍检索` 等）及所有分段切换按钮统一锁定单行不折行（`white-space: nowrap`），窄屏下将顶栏压缩为「标题 + 繁简/主题」与「单行五标签」两行紧凑布局（360px 视口下顶栏高度由约 250px 降至 `83px`），快速检索框保持单行横向排列。
- **修复不同分辨率下每句诗词末尾一两个字自动换行的问题 (`public/styles.css`, `public/app.js`)**：
  - 在「开卷雅荐」舞台与「精读弹窗」引入 CSS 容器查询流体字号（`container-type: inline-size` + `clamp(..., cqi, ...)`，含 `vw` 回退），使字号随卡片实际可用宽度自动缩放，确保五言（12 字）、七言（16 字）、楚辞及《诗经》四言两句（20 字）在 320px–1440px 任意分辨率下均完整单行显示。
  - 新增 `splitLongVerseSentences()` 与句读分句包裹（`.verse-seg` + `text-wrap: balance`）：对上游数据中因 `？` / `！` / `。` 合并的双联长句自动按句拆行，对 20 字以上的多分句长词句仅在逗号/顿号处均衡断行，彻底避免句尾单字孤行。
- **修复移动端检索时「随机赏读 / 朝代分期 / 典籍文库」占据数屏导致看结果需长距离滑动的问题 (`public/index.html`, `public/styles.css`, `public/app.js`)**：
  - 窄屏（`<= 900px`）下将左侧分类侧栏改造为默认收起的单行折叠抽屉（`#filter-drawer`，仅高 `41px`），展开后朝代与典籍改为多列紧凑网格，点选任一朝代/典籍或提交搜索后自动收起并显示已选计数角标；桌面宽屏（`> 900px`）保持双栏常驻展开且各分组可独立折叠。
  - 窄屏检索态下将「意象飞花」收为单行横向滑动条并在输入检索词后自动让位，同时隐藏重复的「今日一吟」占位卡片，360×800 手机视口下搜索结果首张卡片顶边上移至 `287px`，无需滑动即可在首屏直接看到前两条搜索结果。
- **GitHub 云端打包安装包文件名附带版本号 (`.github/workflows/build-android.yml`)**：
  - 将 Release 与 Actions Artifact 产物文件名由固定 `chinese-poetry-offline-full.apk` 改为 `chinese-poetry-offline-full-<版本号>.apk`（本版为 `chinese-poetry-offline-full-v1.0.2.apk`）。

---

## [v1.0.1] - 2026-12-15 — 修复 Android 首次解压 `sync failed` 崩溃并全面排查修复潜在缺陷

### 修复 (Fixed)
- **核心修复：Android 首次解压抛出 `SyncFailedException: sync failed` (`DatabaseInstaller.kt`)**：
  - 根因：`BufferedOutputStream(fos).use { ... }` 在块结束关闭 `bos` 时会连锁关闭底层 `FileOutputStream`（`fos`），导致随后调用 `fos.fd.sync()` 在已关闭的文件描述符上触发 `sync failed`。
  - 修复：改为单层 `FileOutputStream` + 256 KB 缓冲直写，在流未关闭前完成 `flush()` 与容错 `fd.sync()`，并写入 `.ready` 校验标记文件。
- **修复数据库 `WAL` 模式可能导致安卓端重复解压 (`scripts/build-db.mjs`)**：
  - 将 `poetry.db` 结束日志模式从 `WAL` 改为 `DELETE`（只读只分发单文件标准模式），防止在手机只读打开时生成 `-wal`/`-shm` 副文件或引起文件长度变动触发重解压。
- **修复 Android 15 / 16 / 17 强制 Edge-to-Edge 状态栏与导航栏遮挡 (`MainActivity.kt`)**：
  - 接入 `WindowCompat.setDecorFitsSystemWindows(window, false)` 与 `ViewCompat.setOnApplyWindowInsetsListener` 自动避让状态栏、挖孔区、底部手势条及软键盘（IME），并新增 `AndroidBridge.setThemeMode()` 使系统状态栏/导航栏底色与图标明暗随宣纸 / 竹青 / 夜读主题实时联动。
- **修复初始化错误提示误报与缺少恢复机制 (`DatabaseInstaller.kt`, `MainActivity.kt`)**：
  - 解压前使用 `StatFs` 精确校验可用空间，区分“空间不足”与普通 I/O 异常；错误页增加「重试初始化」按钮；数据库损坏时自动清理并重解压一次；为所有 UI 回调增加 `isFinishing || isDestroyed` 保护并修复 WebView 销毁及返回键异步回调竞态。
- **修复 Android 16/17 16 KB 页对齐与 321 MB 数据库误参与系统云备份 (`build.gradle.kts`, `AndroidManifest.xml`)**：
  - 显式设置 `packaging.jniLibs.useLegacyPackaging = false` 以保障 `.so` 16 KB 页对齐；将 `android:allowBackup` 设为 `false`，避免系统自动备份尝试上传 321 MB 离线库。
- **修复移动端竖排古籍左端滚动裁切与窄屏顶栏占位过大 (`public/styles.css`, `public/app.js`)**：
  - 将竖排容器从 `flex-direction: row-reverse` 改为 `display: block; direction: rtl;` 包裹 `writing-mode: vertical-rl`，解决 Chromium/WebView 下长篇竖排最左侧列滚不到的问题；窄屏下取消顶栏粘性吸顶释放阅读空间，并为 `<dialog>` 增加兼容回退。
- **修复 CI 固定签名密钥未注入环境变量 (`.github/workflows/build-android.yml`)**：
  - 补全 `env.ANDROID_KEYSTORE_BASE64` 映射并配置持久个人签名密钥，确保 `v1.0.1` 及后续所有云端构建 APK 证书一致，支持手机端直接覆盖升级保留本地收藏。

---

## [v1.0.0] - 2026-12-15 — 全量纯离线 Android 客户端与 GitHub Actions 云端打包

### 新增 (Added)
- **原生全量离线 Android 客户端 (`android/`)**：
  - 基于 `Kotlin` + `WebView` + Google 官方 `androidx.sqlite:sqlite-bundled`（内置编译开启 `FTS5` 全文检索引擎，消除不同安卓系统自带 SQLite 缺失 FTS5 模块的兼容问题）。
  - **纯离线零联网权限**：`AndroidManifest.xml` 不申请任何网络权限，39 万篇古诗词完全在手机本地毫秒级检索。
  - **首次启动流式解压与进度页 (`DatabaseInstaller.kt`, `MainActivity.kt`)**：将 321 MB 全量数据库 Gzip 压缩并切分为 16 MB `.gzpart` 分片内置于 APK `assets/db/`，首次打开 App 自动流式合并解压并实时显示进度百分比，解压完成后原子重命名，后续启动秒开。
  - **本地虚拟域名拦截服务 (`PoetryApiServer.kt`)**：在 WebView `shouldInterceptRequest` 中拦截 `/api/stats`、`/api/recommend`、`/api/search`、`/api/poems/:id`、`/api/random`、`/api/authors`，实现与桌面端 Node.js 完全一致的查询与相关性排序逻辑。
  - **手机端交互适配**：接入系统返回键/手势（优先关闭诗词精读弹窗、次级返回「开卷雅荐」首页），并桥接安卓系统剪贴板。
- **Android 资源打包脚本 (`scripts/prepare-android-assets.mjs`)**：
  - 自动压缩切分 `data/poetry.db`、生成 `manifest.json` 校验清单、拷贝前端资源与浏览器端 `opencc-js` 字典模块，并生成应用图标。
- **GitHub Actions 云端自动打包 (`.github/workflows/build-android.yml`)**：
  - 云端自动克隆上游 `chinese-poetry/chinese-poetry` 数据仓库、构建并校验 SQLite FTS5 数据库、打包分片资源、编译并签名可直接安装的 Release `.apk`，自动上传至 GitHub Actions Artifacts 与 GitHub Releases。

### 修改 (Changed)
- **前端离线繁简转换与上游署名 (`public/app.js`, `public/index.html`, `public/styles.css`)**：
  - 在 Android 离线环境下按需加载本地 `t2cn.js` / `cn2t.js`，支持离线繁体关键词检索与一键繁体阅读转换。
  - 在页面底部新增上游数据仓库 `chinese-poetry/chinese-poetry` 署名与许可证链接。

---

## [v0.2.0] - 2026-12-12 — 「开卷雅荐」自动推荐首页与默认简体策略

### 新增 (Added)
- **「开卷雅荐」默认首页 (`public/index.html`, `public/styles.css`, `public/app.js`)**：
  - 每次打开或刷新页面默认进入「开卷雅荐」，自动居中展示一首完整古诗或宋词（含朱红「诗 / 词」体裁印章、全文排版、导读赏析、词句注释、作者小传与同作者佳作）。
  - 支持「诗词皆可（诗/词 1:1 均衡抽选）/ 只荐古诗 / 只荐宋词/名词」与「名篇精选 / 全库偶遇」切换，支持快捷键 `R` 换一首、`/` 聚焦搜索。
  - 本地 `localStorage` 记录最近 30 首已推荐 ID 并传参排除，避免连续打开或刷新出现重复篇目。
- **智能推荐接口 `/api/recommend` (`server.mjs`)**：
  - 区分精选诗池（《唐诗三百首》《水墨唐诗》《曹操诗集》《诗经》）、精选词池（《宋词三百首》《南唐二主词》《纳兰性德》《花间集》）及全量《全唐诗》《全宋诗》《全宋词》随机游标池，并自动关联《水墨唐诗》导读赏析。

### 修复与清洗 (Fixed)
- **上游作者小传重复段落清洗 (`server.mjs` `dedupBioText`)**：
  - 修复上游 `authors.tang.json` 中部分诗人（如白居易）生平小传被重复拼接多遍的问题，自动按句段归一化去重（白居易小传由 1,413 字精简还原为 352 字）。
- **固定默认简体加载 (`public/app.js`)**：
  - 移除 `script` 状态的 `localStorage` 持久化覆盖，确保每次新打开或刷新页面始终自动以**简体中文**展示，仅在当前会话手动点击「繁」时临时切换繁体。

---

## [v0.1.0] - 2026-12-12 — 全量本地 SQLite + FTS5 检索引擎与古典阅读 Web 端

### 新增 (Added)
- **全量异构数据入库引擎 (`scripts/build-db.mjs`, `scripts/text-utils.mjs`)**：
  - 解析导入上游 [chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry) 全部 18 部核心文集（共 **389,696 条**作品记录，去重主库 **345,771 篇**，作者 **13,786 位**）：涵盖《全唐诗》《全宋诗》《全宋词》《唐诗三百首》《宋词三百首》《水墨唐诗》《御定全唐诗》《诗经》《楚辞》《花间集》《南唐二主词》《元曲》《曹操诗集》《纳兰性德》《论语》《四书五经》《幽梦影》及 11 部《蒙学经典》（含《古文观止》《千家诗》《声律启蒙》等）。
  - 跳过上游仓库中的爬虫错误日志（`全唐诗/error/`）、平仄格律表（`strains/`）与搜索排行缓存（`rank/`），并将选本标签（如 `唐诗三百首`、`五言律诗`）及《水墨唐诗》赏析预融合至主库对应条目，解决同名作品在检索结果中重复刷屏的问题。
  - 使用 `opencc-js` 在建库期统一转换为简体存入主表，并采用**汉字逐字空格切分 + SQLite FTS5 `unicode61` 无内容索引 (`content=''`)**，解决默认 `trigram` 分词器无法检索单字（如 `月`）与双字词（如 `明月`）的缺陷，实现 39 万篇全库毫秒级单字、短语及多词 `AND` 组合检索。
- **古典阅读前端与本地 HTTP 服务 (`server.mjs`, `public/*`, `start.bat`)**：
  - 零第三方后端框架（基于 Node.js 内置 `node:http` + `node:sqlite` 只读模式）。
  - 提供宣纸、竹青、夜读（暗色）三种古典配色，支持横排与传统右起左行竖排古籍模式（`writing-mode: vertical-rl`）、字号调节、关键词 `<mark>` 安全高亮、意象飞花令快捷检索、名家小传目录、词牌雅集与浏览器本地收藏夹。
- **自动化验证套件 (`scripts/verify.mjs`)**：
  - 覆盖全库统计、短语检索、繁体多词组合检索、单字高频检索性能、异构字段（纳兰性德 `para`、诗经 `content`、古文观止多层嵌套 `content`）与作者作品聚合校验。

### 修复与清洗 (Fixed)
- **异构作者名朝代前缀清洗**：清洗《古文观止》《千家诗》《文字蒙求》等文集中形如 `宋代：范仲淹`、`先秦：左丘明`、`（唐）孟浩然` 及附带生卒年简介的作者字段，统一归一为标准作者名并自动提取对应朝代。
