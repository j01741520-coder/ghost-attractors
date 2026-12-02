---
inclusion: always
---

# 工程与界面约定

## 代码
- TypeScript strict；按层放文件：`core/`（数学）→ `simulation.ts` / `trail.ts`（运行时与轨迹缓冲）→ `skin/`（只管视觉）→ `ui/`（DOM 控件）→ `main.ts`（只做装配）。
- 皮肤常量（颜色、尺寸、数量、速度、透明度、位置）集中在 `src/skin/theme.ts`，实现文件不写死数值。界面 CSS 的颜色也从 theme.ts 注入成 CSS 变量，不在样式里另写色值。
- 决策写进代码注释并注明日期（如「2026-11-06 用户裁定」）；偏离 spec 的地方在注释里写清原值。
- spec 文件 `ghost-attractors-spec.md` 由用户维护，agent 不改；需要同步的偏离在汇报里列出。

## 界面
- 文案中英双语（中文在前），公式卡片统一三段：公式 / 人话 / 参数。
- 人话文案逐字照 `src/ui/cardContent.ts` 登记，不由生成代码代写。

## 验证与临时文件
- 视觉改动用 Playwright 假时钟截图核对（同一模拟时刻对比），看过图再汇报。
- 临时脚本放仓库外的 `../.scratch/`，用完删除；不往仓库里加一次性脚本。
