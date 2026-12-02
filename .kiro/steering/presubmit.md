---
inclusion: manual
---
# 提交前自查（/presubmit）

spec 第 4.3 节规划的「提交前自查」是手动触发的 hook。Kiro IDE 1.x 的 hook 不能手动触发，官方给的替代做法是手动引用的 steering：在对话里输入 `/presubmit` 时才加载这份文档（2026-11-06 提交准备时加）。

## 做法
1. 在仓库根目录运行 `npm run presubmit`，再运行 `npm run check`。
2. 每一条 FAIL 原样列给用户，说明还差什么。不要为了让检查通过去改代码或文档，先问用户。
3. 自动检查管不到的，按 spec 第 7 节逐条问用户做了没有：
   - GitHub 仓库是公开的，首页 About 区认得出 MIT 许可证；
   - 应用链接（GitHub Pages）不登录就能打开、能玩；
   - Devpost 类别选的是 Costume Contest；
   - 演示视频在 YouTube 公开、3 分钟以内、没有第三方版权音乐或商标素材；
   - Kiro 使用说明写好了；
   - 提交后把确认页截图存档。

## `npm run presubmit` 查什么
- `.kiro` 的 specs、steering、hooks 都有内容，而且没被 `.gitignore` 忽略（用 `git check-ignore` 查）；
- `LICENSE` 是 MIT，有版权行；
- `README.md` 没有 `TODO`，有在线试玩（github.io）和 YouTube 链接，仓库内的链接都指得到文件；
- 有 GitHub Pages 部署工作流 `.github/workflows/deploy.yml`，`vite.config.ts` 用相对路径 `base: './'`。
