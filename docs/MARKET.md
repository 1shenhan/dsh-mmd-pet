# 进 DSH 插件市场（community market）

DSH 的“发现”页读的是一份 **market index JSON**。当前这台机器配置的来源是
`realguan/dsh-plugin-market`，而那份索引又**每天从 `awesome-dsh-plugin` 的
`data/plugins/*.yml` 重新生成**。所以“能被市场下载”的唯一现实路径：

> 给 `awesome-dsh-plugin` 提一个**只加一个 YAML** 的 PR → 合并 → 索引下次重建 → 市场里出现。

## 1. 硬性条件核对（2026-12-04 02:20）

| 条件 | 状态 |
|---|---|
| `package.json` 声明 `dsh.bundle.patch` | ✅ `./cordis.patch.yml` |
| 仓库根有 `cordis.patch.yml` | ✅ |
| 已发布 npm（评审会拿 registry 核对） | ✅ `dsh-mmd-pet@0.1.3`，`latest` 指向它（0.1.3 覆盖 2D/PMD/VPD/背景/物理烘焙等全部本地功能） |
| 仓库有真实代码、非占位 | ✅ |
| 仓库 topic 含 `dsh-plugin` | ❌ 目前 topics 是 `deepseek-harness, desktop-pet, dsh, mmd, plugin, pmx, threejs, vmd`，**要加 `dsh-plugin`** |
| 仓库满 1 天 | ⏳ `created_at=2026-12-03T15:25:55Z`，即 **2026-12-04 23:25（北京时间）之后**才满 24h |
| 描述准确、单行、以句号结尾 | ✅ 见 `docs/market-entry.yml` |
| 可选图标（GitHub 托管位图，不收矢量） | ✅ `docs/icon-180.png`（180×180 PNG，从 `icon.svg` 渲染） |

> CI 会按 UTC `created_at` 严格算 24h，所以今晚 23:25 前提交会被自动打回（不是质量问题）。
> 建议 **23:30 之后**再开 PR。

## 2. PR 内容

新增一个文件：`data/plugins/1shenhan__dsh-mmd-pet.yml`

```yaml
url: https://github.com/1shenhan/dsh-mmd-pet
name: 1shenhan/dsh-mmd-pet
category: fun
description:
  en: Docks an MMD (PMX) character in the DSH right sidebar with spring-bone hair, per-model expressions and VMD dances, and edits the model in a built-in PMX studio that saves losslessly.
  zh: 把 MMD（PMX）人物停进 DSH 右侧栏当陪伴角色：弹簧骨头发裙摆、按模型解析的表情、VMD 舞蹈，并能在内置制作台里无损编辑和保存模型。
icon: https://raw.githubusercontent.com/1shenhan/dsh-mmd-pet/main/docs/icon-180.png
```

同仓库里的 `docs/market-entry.yml` 就是这份内容，复制即可。

- `category`：`fun`（桌宠/MMD；维护者觉得不准会自己改，不会打回）。
- 描述别带营销词、别夸大数字；评审会拿代码核对。
- 文件名必须由 url 推出：`owner__repo.yml`。
- monorepo 才用 `#subname` 与子目录 url；我们不是。

## 3. 操作步骤（二选一）

### A. 用 GitHub token（最快，我做）

需要一个有 `repo` 权限的 GitHub classic PAT（之前的已经失效/被吊销）：

1. fork `awesome-dsh-plugin/awesome-dsh-plugin` 到 `1shenhan`
2. 在 fork 的 `main` 上新增 `data/plugins/1shenhan__dsh-mmd-pet.yml`
3. 向上游开 PR：标题 `Add 1shenhan/dsh-mmd-pet (MMD companion + PMX studio)`

另外还要用同一个 token 给本仓库补 topic：`dsh-plugin`。

### B. 网页操作（3 分钟）

1. 本仓库 → About 齿轮 → Topics 加 `dsh-plugin`
2. 打开 <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin> → Fork
3. 在 fork 里进 `data/plugins/` → Add file → Create new file → 文件名
   `1shenhan__dsh-mmd-pet.yml`，粘贴 `docs/market-entry.yml` 的内容 → Commit
4. 回上游仓库 → New pull request → compare across forks → 选你的分支 → 创建

## 4. 合并之后多久出现？

- 索引由 GitHub Actions **每天 03:17 UTC（北京 11:17）** 重建，也可手动触发；
- GitHub Pages 镜像约 **10 分钟**更新；jsDelivr 最长 **12 小时**缓存；
- 市场里显示 npm 的哪个版本，由索引探测 registry 决定（我们已发布 `0.1.3`）。

也就是说：**PR 合并后的下一次重建**，市场里就能搜到并安装；不用重新发 npm。

## 5. 顺便建议

- 仓库 description 改成带制作台的最新一句（可选，评审会看）。
- 如果以后想“当天立刻出现”，可以自建一个 market index JSON（format 1）挂在
  GitHub Pages 上，再在 DSH 里“添加索引源”；但那是另一个来源，不等于社区市场。
