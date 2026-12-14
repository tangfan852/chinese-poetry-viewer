# 中华古典诗词全库 · 本地全量检索馆 & 全量离线 Android 客户端

基于开源古典文集数据库 **[chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)** 构建的**全量本地毫秒级检索与古典阅读应用**，同时提供 **桌面端本地 Web 服务** 与 **Android 全量纯离线客户端（云端自动打包 APK）**。

---

## 数据来源与上游致谢 (Upstream Attribution)

本软件所检索、推荐与展示的全部古典诗词、经史蒙学及作者小传原始 JSON 数据，均源自以下上游开源项目：

- **上游内容仓库**：[https://github.com/chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)
- **开源许可证**：[MIT License](https://github.com/chinese-poetry/chinese-poetry/blob/master/LICENSE)
- **上游维护者与贡献者**：JackeyGao 及 `chinese-poetry` 社区全体贡献者（当前验证基准提交：`b8594f8`）

> 本仓库仅包含检索建库脚本、Web 阅读器前端、Android 原生离线客户端代码与云端打包配置，不在 Git 仓库中直接重复存储数百 MB 的原始 JSON 数据；云端构建与本地初始化时均直接从上游 `chinese-poetry/chinese-poetry` 仓库拉取构建。

---

## 收录典籍规模（18 部文集 · 39 万条记录）

- **全集巨编**：《全唐诗》（5.7 万首）、《全宋诗》（25.4 万首）、《全宋词》（2.1 万首）、《元曲》、《御定全唐诗》
- **经典选本**：《唐诗三百首》、《宋词三百首》、《水墨唐诗》（含导读赏析）、《诗经》、《楚辞》、《花间集》（含详注）、《南唐二主词》（含详注）、《曹操诗集》、《纳兰性德诗集》、《幽梦影》（含清人评点）
- **经史蒙学**：《论语》、《四书五经》（大学 / 中庸 / 孟子）、《蒙学经典》（三字经、百家姓、千字文、弟子规、千家诗、古文观止、声律启蒙、文字蒙求、幼学琼林、增广贤文、朱子家训）
- **名家小传**：聚合唐宋诗人、两宋词人及五代词人共 **13,786 位** 作者作品统计与生平简介

---

## 核心功能特点

1. **开卷自动推荐（「开卷雅荐」首页）**
   每次打开或刷新应用，自动呈献一首精选古诗或宋词（本地自动记录最近 30 首推荐历史，连续刷新不重样）；支持切换「诗词皆可 / 只荐古诗 / 只荐宋词/名词」与「名篇精选 / 全库偶遇」。
2. **39 万篇毫秒级全文检索**
   采用**汉字逐字切分 + SQLite FTS5 `unicode61` 无内容索引**，彻底解决传统 `trigram` 索引无法匹配单字（如 `月`）与双字词（如 `明月`）的问题；支持单字、双字、整句及多关键词空格组合检索（如 `李白 明月`、`长安 秋风`）。
3. **繁简通搜与默认简体策略**
   建库期与检索期均通过 `opencc-js` 做繁简归一，无论输入繁体还是简体均可精准命中；每次打开默认固定以**简体中文**加载，并支持按需临时切换繁体阅读。
4. **古典阅读美学**
   提供 **宣纸 / 竹青 / 夜读（暗色）** 三套主题，支持 **横排** 与 **右起左行竖排古籍模式（`writing-mode: vertical-rl`）**、字号缩放、意象飞花令速查、全文复制与纯本地收藏夹。
5. **Android 全量纯离线客户端（零网络权限）**
   使用 `Kotlin` + `WebView` + Google 官方 `androidx.sqlite:sqlite-bundled`（自带编译启用 FTS5 的原生 SQLite 引擎），将 321 MB 全量检索库压缩切分为 `.gzpart` 分片打入 APK（安装包约 125 MB）。手机首次启动自动流式解压并展示进度条，之后**完全断网可用、秒开秒搜**。

---

## 修改与版本演进标注 (Modification History)

每次功能开发、数据清洗与平台适配均已详细记录于 [**CHANGELOG.md**](./CHANGELOG.md) 及 Git 提交历史中，核心演进概览如下：

| 版本 | 日期 | 主要修改内容标注 |
| :--- | :--- | :--- |
| **v0.1.0** | 2026-12-12 | **全量检索引擎与古典 Web 阅读器**：解析上游 18 部异构 JSON 典籍入库（345,771 主库去重篇目 / 389,696 总条目）；实现逐字 FTS5 索引与 `opencc-js` 繁简通搜；融合选本标签与《水墨唐诗》导读；清洗《古文观止》《千家诗》等异构作者朝代前缀（如 `宋代：范仲淹`）；构建宣纸/竹青/夜读主题与横竖排古籍界面。 |
| **v0.2.0** | 2026-12-12 | **开卷自动推荐诗词与体验优化**：新增 `/api/recommend` 与默认首页「开卷雅荐」，每次打开自动推荐不重样诗/词；新增上游作者小传重复段落自动去重（如白居易小传五重段落清洗）；固定每次打开默认加载简体中文。 |
| **v1.0.0** | 2026-12-15 | **全量纯离线 Android 客户端与云端打包**：新增 `android/` 原生离线客户端（`BundledSQLiteDriver` FTS5 + 零联网权限 + 首次启动流式解压进度页 + 返回键与剪贴板桥接）；新增前端离线繁简转换适配与底部上游仓库署名；配置 GitHub Actions 云端自动构建签名 APK 工作流。 |
| **v1.0.1** | 2026-12-15 | **真机缺陷修复与 Android 15–17 全面加固**：修复 `DatabaseInstaller` 解压关闭流后调用 `fd.sync()` 引发的 `sync failed` 崩溃；数据库改为 `DELETE` 日志模式避免 WAL 副文件；适配 Android 15/16/17 强制 Edge-to-Edge 状态栏/软键盘避让与主题栏色同步；修复竖排古籍 Chromium 滚动裁切、禁用 321 MB 数据库系统备份、启用 `useLegacyPackaging=false` 16 KB 页对齐，并配置持久化签名密钥支持覆盖升级。 |

---

## 获取与使用方式

### 方式一：下载云端打包的 Android 全量离线 APK

1. 前往本仓库顶部的 **Releases** 页面（或 **Actions → Build Full Offline Android APK** 最新构建记录底部的 `Artifacts`）。
2. 下载已签名的 `chinese-poetry-offline-full.apk`（约 125 MB）传至安卓手机安装（支持 Android 7.0 / API 24 及以上）。
3. 首次打开会花数秒解压约 321 MB 全量离线数据库至手机应用私有存储，完成后即可永久离线使用。

### 方式二：电脑本地运行 Web 版

环境要求：**Node.js 22.13+**（推荐 Node.js 24+，使用内置 `node:sqlite`）。

```bash
# 1. 安装依赖
npm install

# 2. 克隆上游 chinese-poetry 数据仓库至 raw/chinese-poetry
git clone --depth 1 https://github.com/chinese-poetry/chinese-poetry.git raw/chinese-poetry

# 3. 构建本地 SQLite + FTS5 全文检索数据库 (data/poetry.db)
npm run build-db

# 4. 启动本地服务（Windows 下也可直接双击 start.bat）
npm start
```

浏览器打开：`http://127.0.0.1:3456`

---

## 开源许可

本项目代码采用 [MIT License](./LICENSE) 开源；上游古典诗词数据归属 [chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)（MIT License）。
