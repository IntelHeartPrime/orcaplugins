# todospace

> Orca 右侧栏的全局待办插件：默认不绑定项目与 Agent，随手记录、拖拽排序、归档分页，并能一键带入当前对话。

`todospace` 作为独立面板常驻 Orca 右侧栏。待办保存在插件自己的存储里，切换项目或 Agent 后仍显示同一份列表；需要时也可以为单条待办关联项目、工作区和 Agent。

## 界面预览

<table>
  <tr>
    <td align="center"><img src="docs/images/active-dark.png" width="300" alt="活动待办（深色主题）"><br><sub>活动待办 · 深色主题</sub></td>
    <td align="center"><img src="docs/images/active-light.png" width="300" alt="活动待办（浅色主题）"><br><sub>活动待办 · 浅色主题</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/draft-dark.png" width="300" alt="在列表底部新建待办"><br><sub>点击底部通栏「＋」在末尾新建待办</sub></td>
    <td align="center"><img src="docs/images/archive-dark.png" width="300" alt="归档列表与分页加载"><br><sub>归档列表 · 分页加载</sub></td>
  </tr>
</table>

## 功能特性

### 待办

- **在列表末尾新建**：活动列表最下方有一条通栏「＋ 添加待办」，点击后在列表最底部展开草稿卡片（快捷键 `N` 同效）。
- **自由关联**：新建待办默认不绑定项目、工作区和 Agent；草稿卡片里可按需选择，列表用彩色标签展示关联信息。
- **完成与编辑**：勾选 checkbox 标为完成，完成后仍留在列表，可随时取消勾选；标题支持行内编辑。
- **一键归档已完成**：面板底部固定「归档已完成 N」按钮，一次归档全部已完成待办（不受当前筛选影响）；数量为 0、编辑中或归档中时自动置灰，成功后可在「归档」中逐条恢复。
- **拖拽排序**：活动待办可拖拽调整顺序，完成项同样参与排序。
- **悬停操作**：悬停或聚焦某条待办时显示「加入对话 / 编辑 / 归档」。
- **加入当前对话**：
  - 当前是终端 Agent：把待办标题插入终端输入框，但不会自动发送；
  - 当前是聊天 Agent：无法直接写入输入框，会复制标题并提示粘贴。
- **多维筛选**：按项目、Agent 筛选活动待办；筛选条件同样作用于归档分页结果。
- **主题跟随**：面板只使用 Orca 注入的 `--orca-*` 颜色变量，自动适配浅色 / 深色主题。

### 归档

- 归档后的待办进入「归档」标签，按归档时间倒序展示。
- 归档列表分页加载：滚动到底自动加载，也可以点击「加载更多」；支持按项目和 Agent 筛选。
- 归档项可编辑、恢复为活动待办；归档列表不支持拖拽排序，也不显示底部添加栏。

### 多项目常驻

- 面板顶部显示当前聚焦的项目与 Agent，创建待办时不受它们限制。
- 数据保存在插件自有存储中，切换项目或 Agent 不会丢失列表。

## 架构设计

### 总体框架图

```mermaid
flowchart TB
  subgraph Orca["Orca Host"]
    HostAPI["Host API<br/>storage / terminals / projects & agents"]
  end

  subgraph Plugin["todospace 插件"]
    subgraph UI["面板 panel/ (HTML + CSS + JS)"]
      View["待办 / 归档 / 筛选 / 草稿<br/>虚拟列表 · 拖拽排序"]
    end

    subgraph Worker["Trusted Worker src/"]
      Protocol["protocol.ts<br/>请求与事件协议"]
      Store["store.ts<br/>状态与业务规则"]
      Persist["persist.ts<br/>热数据 / 冷分块"]
      Catalog["catalog.ts<br/>项目与 Agent 目录"]
      Chat["加入当前对话<br/>terminal.sendText / clipboard"]
    end

    subgraph Data["插件自有存储"]
      Hot[("todospace<br/>活动 + 最近 50 条归档")]
      Cold[("todospace:archive:*<br/>约 100 条/块")]
    end
  end

  View <-->|"orca.plugin.request / on"| Protocol
  Protocol --> Store
  Protocol --> Catalog
  Protocol --> Chat
  Store --> Persist
  Persist --> Hot
  Persist --> Cold
  Catalog --> HostAPI
  Chat --> HostAPI
  Persist --> HostAPI
  Store -. "space.delta / catalog.changed" .-> View
```

- **面板层**（`panel/`）：纯 HTML/CSS/JS，负责渲染虚拟列表、标签页、筛选、底部草稿和拖拽交互；通过 `orca.plugin.request` 调用 Worker，通过 `orca.plugin.on` 订阅增量事件。
- **Worker 层**（`src/worker.ts`）：插件入口，注册 `space.*` 请求处理器；所有写操作按队列串行执行，变更后生成 `SpaceDelta` 并通过 `orca.panels.post` 广播给面板。
- **业务规则层**（`src/store.ts`）：纯函数实现新增（顶部插入或按 `afterId` 插到指定待办之后）、编辑、完成、归档 / 恢复、拖拽排序、分页游标和分块元数据。
- **持久化层**（`src/persist.ts`）：维护热数据与冷归档分块，负责防抖落盘、分块读写和 v1 → v2 自动迁移。
- **目录层**（`src/catalog.ts`）：从 Orca Host 读取项目、工作区、Agent 列表与当前聚焦上下文，供面板筛选和草稿选择使用。
- **对话层**：终端 Agent 通过 `terminal.sendText` 写入输入框；聊天 Agent 无法写入时降级为剪贴板复制。

### 模块职责

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 面板 UI | `panel/index.html`、`panel/app.js`、`panel/styles.css` | 虚拟列表、标签页、筛选、草稿、拖拽、事件订阅与增量应用 |
| Worker 入口 | `src/worker.ts` | 注册 `space.*` 请求、串行化写操作、广播增量事件、调用 Host API |
| 协议与类型 | `src/protocol.ts`、`src/types.ts` | 声明 `PluginRequests` / `PluginPanelEvents` 以及 `Todo`、`TodoSpace` 等类型 |
| 业务规则 | `src/store.ts` | 待办增删改、排序、归档分页、分块元数据与筛选匹配 |
| 持久化 | `src/persist.ts` | 热数据防抖写入、冷分块读写、旧数据迁移 |
| 目录读取 | `src/catalog.ts` | 汇总项目、工作区、Agent 和当前上下文 |
| 剪贴板 | `src/clipboard.ts` | 跨平台复制文本，作为聊天 Agent 的降级方案 |
| 测试 | `src/store.test.ts`、`src/worker.test.ts` | 业务规则单测与 Worker 集成测试 |

### 请求接口

| 请求 | 输入 | 输出 / 事件 | 说明 |
| --- | --- | --- | --- |
| `space.get` | — | `{ todos, archiveTotal, catalog }` | 面板启动时获取活动待办、归档总数和目录 |
| `space.add` | `{ title, projectId?, agentKey?, afterId? }` | `SpaceDelta` | 新建待办；传 `afterId` 时插到该待办之后，用于列表末尾追加 |
| `space.update` | `{ id, title }` | `SpaceDelta` | 修改活动或归档待办标题 |
| `space.setDone` | `{ id, done }` | `SpaceDelta` | 标记完成 / 取消完成 |
| `space.archive` | `{ id }` | `SpaceDelta` | 归档活动待办，必要时溢出到冷分块 |
| `space.archiveCompleted` | — | `SpaceDelta` | 一次归档全部已完成活动待办，超出部分按块溢出；返回 `archivedCount` 并标记归档页需重载 |
| `space.restore` | `{ id }` | `SpaceDelta` | 从归档恢复为活动待办 |
| `space.reorder` | `{ archived?, ids }` | `SpaceDelta` | 重排活动待办；拒绝归档排序 |
| `space.archive.page` | `{ cursor?, limit?, projectId?, agentKey? }` | `{ items, nextCursor, hasMore, archiveTotal }` | 归档分页，按需读取冷分块 |
| `space.insertToChat` | `{ id }` | `{ copied? }` | 写入当前终端输入框，或在聊天 Agent 下降级为复制 |

Worker 主动推送给面板的事件：

- `space.delta`：携带 `activeUpsert`、`activeRemoveIds`、`activeOrder`、`archiveUpsert`、`archiveRemoveIds`、`archiveTotal`，面板据此局部更新列表。
- `catalog.changed`：项目 / 工作区 / Agent 目录变化时刷新筛选选项与当前上下文。

### 新增待办数据流

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant P as panel/app.js
  participant W as worker.ts
  participant S as store.ts
  participant D as persist.ts
  U->>P: 点击列表底部「＋ 添加待办」
  P->>P: 在列表末尾渲染草稿卡片
  U->>P: 输入标题并回车
  P->>W: space.add { title, projectId, agentKey, afterId }
  W->>S: addTodo(...)
  S-->>W: 新待办 + 新的 active 顺序
  W->>D: scheduleHot(space)
  W-->>P: SpaceDelta { activeUpsert, activeOrder }
  P->>P: applyDelta 更新虚拟列表
```

## 存储与性能

- **数据格式 v2**：活动待办与最近 50 条归档保存在热数据键 `todospace` 中；更早的归档按约 100 条 / 块写入 `todospace:archive:` 前缀的冷数据块，仅在翻页、编辑、恢复时按需读取。
- **自动迁移**：旧版 v1 数据在首次加载时自动拆分并迁移为 v2，活动与归档都会保留。
- **内存缓存**：Worker 在内存中缓存热数据与目录，界面通过 `space.delta` / `catalog.changed` 增量更新，目录变化不会重读待办存储。
- **写入策略**：热数据写入做 200ms 防抖（最长 1s），插件停用时立即落盘；分块写入与迁移立即落盘。
- **虚拟列表**：面板只渲染可视区域附近的行并缓存测量高度，待办或归档很多时也不会卡顿。
- **归档分页**：游标由分段号、偏移量和待办 id 组成；筛选时结合分块元数据跳过不匹配的分块。

## 快速开始

要求 Orca `>= 1.4.291`。

```sh
git clone https://github.com/IntelHeartPrime/orcaplugins.git
cd orcaplugins

orca plugin validate .
orca plugin dev load .
```

加载时按 Orca 提示确认权限并启用插件，然后在右侧活动栏打开 **todospace** 面板。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `storage:own` | 在插件自有存储中保存待办与归档数据 |
| `workspace:read` | 读取项目与工作区信息，用于筛选和关联 |
| `agent:read` | 读取 Agent 列表和当前对话上下文 |
| `terminal:send` | 把待办标题插入当前终端 Agent 的输入框 |
| `trusted-worker` | 在独立 Node.js Worker 进程中运行插件主逻辑 |

## 开发与测试

```sh
orca plugin validate .   # 校验插件目录与清单
orca plugin test .       # 运行 store / worker 测试
orca plugin check .      # 校验插件并检查可检查的面板
orca plugin dev load .   # 以开发模式加载
orca plugin dev reload . # 修改后重载开发插件
orca plugin shot .       # 截取 Orca 实际绘制的面板
```

## 项目结构

```text
orcaplugins/
├── orca-plugin.json        # 插件清单：面板、事件、权限声明
├── panel/
│   ├── index.html          # 面板骨架：标签页、筛选、列表、底部添加栏
│   ├── styles.css          # 基于 --orca-* 变量的主题样式
│   └── app.js              # 虚拟列表、草稿、筛选、拖拽与增量更新
├── src/
│   ├── worker.ts           # Worker 入口与请求处理器
│   ├── protocol.ts         # 请求 / 事件类型声明
│   ├── types.ts            # 待办与目录数据结构
│   ├── store.ts            # 纯函数业务规则
│   ├── persist.ts          # 热数据与冷分块持久化
│   ├── catalog.ts          # 项目 / 工作区 / Agent 目录
│   ├── clipboard.ts        # 剪贴板降级
│   ├── store.test.ts       # 业务规则测试
│   └── worker.test.ts      # Worker 集成测试
├── docs/images/            # README 界面截图
├── LICENSE                 # MIT 许可证
└── README.md
```
