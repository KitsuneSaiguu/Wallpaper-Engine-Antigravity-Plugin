# Antigravity Wallpaper Engine Suite

将本地 **Steam Wallpaper Engine**（Scene / Web / Video / 图片幻灯片项目）以及自定义上传图片/视频无缝带入 **Antigravity 2.0** 桌面客户端，并提供可独立启停的 **液态玻璃（Liquid Glass）** 子包与 **全局字体排版引擎**。不向模型注入提示文本或工具，**零额外 Token 开销**。

---

## 核心特性

### 1. 多格式壁纸实时渲染与无缝切换
- **Scene（场景壁纸）**：内置 `webwallgl` WebGL 实时渲染引擎，支持粒子、脚本、视差与音频，动态解析 `project.json` 中的 `userProperties`（滑块、开关、下拉、颜色、文本、文件）；支持实时开关与帧率控制（15 / 30 / 60 fps），渲染异常时优雅回退。
- **Web（网页壁纸）**：安全沙箱挂载，自动注入 Wallpaper Engine API shim（`wallpaperPropertyListener`、`wallpaperRegisterAudioListener`、`window.__weSeedProps` 等），支持属性实时热更新与鼠标交互透传。
- **Video（视频壁纸）**：原生 `<video>` 播放、HTTP `206 Range` 断点续传流式加载、音量/静音控制，失焦或隐藏时自动暂停释放解码器。
- **Image / Preset（图片与幻灯片项目）**：支持单图及 WE `preset` 幻灯片项目按设定间隔平滑交叉淡化轮播。
- **本地上传与自定义目录**：支持拖拽/文件选择或原生系统选择器导入 JPG / PNG / WebP / GIF / AVIF / MP4 / WebM / MOV / MKV（带严格 Magic-Byte 文件头校验），并支持添加自定义 WE 项目目录。
- **无缝交叉淡入（Crossfade）**：切换壁纸时保留旧画面承接，待新壁纸画面或封面就绪后再平滑淡入并清理旧资源，避免黑屏闪断。
- **双向明暗调整与滤镜**：支持 `-85% ~ +85%` 双向明暗调节（提供「光学压暗」与「遮罩」双模式）及多种色彩滤镜。

### 2. 独立液态玻璃子包（`wallpaper-engine-glass`）
- **独立启停与零残留卸载**：作为独立插件行运行在 Antigravity 插件管理器中，**可随时单独禁用或重新启用，即时生效，不影响壁纸与字体功能**；禁用后彻底清除 `<style id="ag-we-glass-css">`、`data-we-glass-*` 属性、`#ag-we-framed-glass-surround` 及 `--we-glass-*` / `--we-readability-*` 变量，**100% 还原原生外观**。
- **双窗口视觉模式**：
  - **全窗通透（`fullbleed`）**：传统全屏通透画布，搭配悬浮液态玻璃侧边栏与卡片。
  - **对话窗透明（`framed`）**：仅中央对话窗口保持无遮挡透明圆角视窗，四周由无缝毛玻璃框包裹；支持**四周毛玻璃独立参数调节**（透明度、模糊、独立色调、视窗圆角与留白间距）及**对话窗纯文字微弱可读性光晕保护**。
- **全界面细粒度覆写**：遵循 WCAG 正文可读性地板（浅色 `0.45`、深色 `0.59`、`weClampSurfaceColor` 亮度钳制 + 保真度回退），覆盖 **设置窗口**、**对话画布 / 气泡 / 输入框 / 卡片 / 代码块**、**插件页（Customizations 卡片与纯透明顶栏）**、**左侧栏 / 右侧辅助栏（支持四角独立圆角）**，以及右上角 **Overview 面板 / 更多菜单 / 模型选择嵌套子菜单**（含 Chromium Backdrop Root 穿透处理）。
- **壁纸自适应釉色（Auto-Tint）**：基于零依赖 Canvas 2D 自动采样当前壁纸主色，派生和谐的深/浅主题玻璃釉色，且不覆盖用户手动保存的颜色配置。
- **Browser Hole 避让护栏**：检测到 `data-has-browser-hole="true"` / `data-has-drawer-browser-hole="true"` 时自动避让，保证内置浏览器画面不被遮挡。

### 3. 快捷交互、主题方案与单壁纸记忆
- **多入口与右键快捷菜单**：提供 **设置 → Appearance 快捷卡片**、**设置左侧导航栏「壁纸引擎」入口** 与 **右下角悬浮球**；**右键点击悬浮球**可弹出液态玻璃快捷菜单，一键暂停/下一张/切换窗口模式/开关壁纸或切换已保存方案。
- **全局快捷键（可开关）**：
  - `Ctrl+Alt+P`：暂停 / 继续壁纸
  - `Ctrl+Alt+N`：切换下一张壁纸
  - `Ctrl+Alt+M`：切换全窗通透 ↔ 对话窗透明模式
  - `Ctrl+Alt+W`：暂时关闭 / 开启壁纸
- **命名主题方案与配置导入导出**：可将当前整套壁纸、玻璃与字体参数保存为命名方案，支持一键应用、覆盖、删除以及导出/导入 JSON 配置文件。
- **按壁纸记住专属调参**：开启后自动记录并随切换恢复每张壁纸专属的透明度、模糊、明暗模式、滤镜与文字光晕强度。

### 4. 独立全局字体引擎
- 与液态玻璃完全解耦，支持内置字体栈与本地操作系统已安装字体枚举（Windows UTF-8 `InstalledFontCollection`、macOS、Linux），可独立调节 UI 字体、代码字体、字号、字重、行高与字距。

### 5. 智能节能与底层性能优化
- **智能电池节能与空闲暂停**：通过 `navigator.getBattery()` 感知电池供电状态，支持拔电自动降帧（15 fps）或暂停动画；支持设置无操作空闲自动暂停（3 / 5 / 10 分钟或 1–60 分钟自定义），键鼠操作即刻恢复。
- **高性能本地服务与运行时**：本地媒体服务对 `/preview/:id` 提供强缓存（`Cache-Control` / `ETag` / `304 Not Modified`）与进程内 LRU 内存缓存；壁纸库采用异步并行扫描与 `project.json` mtime 缓存；后台守护进程对已挂载窗口采用轻量 CDP 探针，零冗余脚本重解析；客户端监听过滤对话流式输出，避免无谓重排与合成层重绘。

---

## 目录结构

```text
├── assets/logo.png                         # 插件图标
├── client/                                 # 浏览器侧注入脚本源码
│   ├── auto-tint.mjs                       # 零依赖 Canvas 2D 壁纸主色与釉色提取
│   ├── core-css.mjs                        # 壁纸层、交叉淡入、右键菜单与 Studio 基础样式
│   ├── wallpaper-layer.mjs                 # Scene/Web/Video/Image 渲染、交叉淡入与智能节能
│   ├── font-engine.mjs                     # 独立字体引擎
│   ├── rotation-controller.mjs             # 筛选与自动轮播控制器
│   ├── settings-ui.mjs                     # 纯 DOM 设置入口、右键快捷菜单与 4-Tab Studio 弹窗
│   └── runtime-entry.mjs                   # 客户端总入口、快捷键、方案/单壁纸记忆与玻璃状态同步
├── packages/wallpaper-engine-glass/        # 独立液态玻璃子包
│   ├── plugin.json                         # 子包清单（name: wallpaper-engine-glass）
│   ├── sidecars/glass/                     # 零依赖状态与 bundle 服务 sidecar
│   └── src/                                # glass-css.mjs + glass-runtime.mjs
├── plugins/wallpaper-engine/               # 主插件包清单与 CDP daemon sidecar
├── server/                                 # 本地媒体（LRU/强缓存）、并行扫描、上传、系统字体与桥接服务
│   └── webwallgl/                          # WebWallGL 实时渲染宿主页面
├── shared/                                 # 前后端共享 Schema 与 CDP 客户端
├── scripts/
│   ├── build.mjs                           # 编译 dist/client-bundle.js 与 dist/glass-bundle.js
│   └── install-plugins.mjs                 # 自包含双插件安装/卸载脚本
└── test/                                   # 零依赖全链路自动化验证套件
```

---

## 构建与安装

### 环境前置

- **Node.js >= 22**（使用内置 `fetch` 与 `WebSocket`，运行期零第三方 npm 依赖；仅 `webwallgl` 用于前端 Scene 渲染）
- **Antigravity 2.0**（已开启 CDP / `DevToolsActivePort`）

### 1. 安装依赖与构建产物

```sh
npm install
npm run build
```

该命令会生成：
- `dist/client-bundle.js`（主插件客户端运行时）
- `dist/glass-bundle.js`（独立液态玻璃子包运行时）

### 2. 安装自包含双插件到 Antigravity

```sh
npm run install:plugins
```

脚本会自动清理旧版残留文件，并将两个完全自包含的插件安装到 `~/.gemini/config/plugins/`（不会修改 `~/.gemini/config/config.json`）：
- `~/.gemini/config/plugins/wallpaper-engine`（包含 `plugin.json`、`sidecars/daemon/`、`server/`、`shared/`、`dist/client-bundle.js`、`package.json` 与 `node_modules/`）
- `~/.gemini/config/plugins/wallpaper-engine-glass`（包含 `plugin.json`、`sidecars/glass/`、`dist/glass-bundle.js`）

如需重建后安装，或卸载已安装插件：

```sh
node scripts/install-plugins.mjs --build
node scripts/install-plugins.mjs --uninstall
```

---

## 使用说明

1. 安装后重启或刷新 Antigravity，确保 **Plugins Manager** 中同时启用 `Wallpaper Engine` 与（按需）`Wallpaper Engine · Liquid Glass`。
2. 可通过 **右下角「壁纸引擎」悬浮球**（左键打开工作室，右键打开快捷菜单）、**设置左侧导航栏「壁纸引擎」** 或 **设置 → Appearance 卡片** 快速管理壁纸与外观。
3. 在 **壁纸库** 中浏览自动发现的 Steam Workshop / 内置 / 自定义目录 / 上传壁纸；点击卡片即可无缝交叉淡入切换，支持调节不透明度、模糊、双向明暗调整（光学压暗 / 遮罩）、填充模式、滤镜、Scene 帧率、WE `userProperties`、智能电池/空闲节能以及「按壁纸记住专属调参」。
4. 在 **外观与玻璃** 中切换 **全窗通透 / 对话窗透明（`framed`）** 窗口模式，调整全局玻璃预设、浅色/深色釉色或开启 **壁纸自适应釉色（Auto-Tint）**，支持保存/导入导出主题方案，并可对 **设置窗 / 对话框 / 对话气泡 / 插件页 / 左右侧栏（含四角独立圆角）** 独立微调。
5. 如需暂时关闭液态玻璃，直接在 Antigravity **Plugins Manager** 中关闭 `Wallpaper Engine · Liquid Glass` 即可即时生效；壁纸与字体均继续正常工作。

---

## 自动化验证

执行完整验证套件（自动构建并运行核心模块、玻璃子包隔离与端到端 DOM 集成测试）：

```sh
npm run verify
```

或单独运行测试：

```sh
npm test
```

包含以下 3 个独立验证脚本（全程使用隔离临时 `AGY_WE_DATA_DIR`，不污染本地用户配置）：
- `test/verify-core.mjs`：验证配置 Schema（含方案、单壁纸记忆与节能字段）、`auto-tint` 像素取色、Steam/自定义目录容错扫描、上传 Magic-Byte 安全拦截、系统字体 UTF-8 枚举、本地缩略图强缓存/`304` 协商、HTTP Range / WebWallGL / 目录穿越隔离围栏与 WE API Shim 注入。
- `test/verify-glass-subpackage.mjs`：验证玻璃子包 sidecar 启停与 Beacon 清理、`glass-bridge` 断连检测、全窗/对话窗透明双模式与各表面变量，以及 `disposeGlassLayer()` 对样式/属性/变量的无残留回收（同时确保壁纸与字体状态 100% 不受影响）。
- `test/verify-e2e-browser.mjs`：在完整 DOM 仿真环境中验证设置入口与 4-Tab Studio 面板（零 `innerHTML`）、Scene/Web/Video/Image 切换、筛选与轮播、独立字体引擎、Browser Hole 自动隐藏、玻璃子包实时开关与 `destroy()` 全量卸载。
