import { defineConfig } from 'vite';

/**
 * 构建配置（2026-11-06 提交准备）：base 用相对路径。
 * GitHub Pages 把站点放在 https://<用户名>.github.io/<仓库名>/ 下，默认的绝对路径 / 会指到域名根上、找不到文件；
 * 相对路径换仓库名、换托管都不用改。本项目没有前端路由，相对路径没有副作用。
 */
export default defineConfig({
  base: './',
});
