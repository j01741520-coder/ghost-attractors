# 设计文档：幽灵皮肤 v2（洛伦兹看样）

## 总览

v2 只改视觉层：`src/skin/`、`src/trail.ts` 的配色登记、`src/ui/` 的控件结构、`index.html` 的样式与骨架、`src/poster.ts` 的渲染入口与水印样式、`src/main.ts` 的装配。`src/core/` 不动；`src/simulation.ts` 只加三处只读或通知用的接口（见「与运行时的接口」），积分、参数生效与清空轨迹的时机都不变。

```mermaid
flowchart LR
  subgraph 每帧
    S[Simulation.advance / flush] --> T[TrailBuffer → GlowTrailLayers]
    K[HauntedSkin.update] --> F[雾：映亮中心]
    K --> D[星尘：从轨迹取点重生]
    K --> X[碎成余烬：推进时间]
    K --> C[镜头漂移]
    R{辉光开?} -- 是 --> P[EffectComposer：RenderPass → UnrealBloomPass → 高光压缩] --> 屏幕
    R -- 否 --> Q[renderer.render 直出] --> 屏幕
  end
  U[滑杆 input] --> SP[Simulation.setParam] -- 清空前回调 --> X
```

## 颜色管线

- 沿用 v1 口径：皮肤着色器按 sRGB 原值输出，不做线性化、不走 three 的色彩空间转换。
- 辉光开启时整帧先画进 HalfFloat 渲染目标（EffectComposer 默认），加色叠加可以超过 1。
- UnrealBloomPass 在这块 HDR 画面上取亮部做光晕。阈值高于底板与雾的最大亮度，所以只有轨迹、余烬、星尘发光。
- 最后一道 ShaderPass 做逐通道柔和高光压缩：拐点以下原样输出（底板、雾、界面看到的颜色与 v1 一致），拐点以上平滑压到 1；最亮通道过曝时把其余通道往它拉，重叠处变白热。直接写屏，不经 OutputPass。
- 辉光关闭时不走合成器；轨迹增益切回直出档，避免过曝。

## 模块

| 模块 | 职责 |
|---|---|
| `skin/postfx.ts`（新） | `HauntedPostFX`：合成器、Bloom、高光压缩；`render / setSize / setPixelRatio`。 |
| `skin/glowTrail.ts` | 线材质加：共享增益、火变烟线宽与亮度（按排位）、远近明暗与粗细（按视空间深度）、配色可替换（双生用）。 |
| `skin/ghostDust.ts`（新） | 星尘：GPU 按出生时刻算位置与透明度，CPU 只给到期的粒子重新取点。 |
| `skin/shatter.ts`（新） | 碎成余烬：清空前从旧轨迹分层取点写进粒子池，GPU 按时间推散、渐暗。 |
| `skin/cameraDrift.ts`（新） | 镜头漂移：每帧按正弦增量绕竖直轴转相机；用户操作时暂停，停手 6 秒后从 0 相位重新开始。 |
| `skin/fog.ts` | 加「映亮中心」：原点投影到屏幕后下移，按距离给雾提亮、偏暖。保留下三分之一遮罩。 |
| `skin/backdrop.ts` | 去掉剪贴画；深色渐变、光晕、两侧隐约的高窗剪影、地面渐暗、暗角。 |
| `skin/hauntedSkin.ts` | 装配以上各层；界面配色以 CSS 变量注入；辉光开关与自动降级；海报用的渲染入口与水印样式。 |
| `skin/theme.ts` | 所有新常量（BLOOM、TONE、TRAIL_GLOW v2、DUST、SHATTER、DRIFT、FOG.light、UI、POSTER_WATERMARK）。 |
| `ui/*` | 系统召唤列表（名称 + 公式预览）、滑杆填充、ρ 临界徽标、渲染面板、双生图例按皮肤取色。 |
| `index.html` | 标题骨架、渲染面板、`body[data-skin='haunted']` 下的整套样式、Grenze Gotisch 字体。 |

## 线材质（GlowLineMaterial）改动

- `void main()` 开头先算本端点的 `behind / age / rank`（原来在末尾算），供线宽使用。
- 锚点 `offset *= linewidth;` 改为乘「火变烟线宽 × 远近线宽」。远近按视空间深度：以相机到原点的距离为中心、±10 场景单位（约等于吸引子半径）映射到「近 1 … 远 0」。
- 片元颜色 = 渐变色 × 共享增益 × 火变烟亮度 × 远近亮度；透明度仍是年龄渐隐 × 尾端淡出 × 横截面。
- 柔光层与亮芯各有一套「新 → 旧」线宽与亮度。
- 配色（亮头、橙、紫）改为构造参数并可更新，双生两条各用单色。

## 与运行时的接口（simulation.ts / trail.ts）

- `TrailBuffer.pointBehind(behind, out)`、`TrailBuffer.length`：只读环形缓冲里已画的点。
- `Simulation.visibleTrails`：当前在用的轨迹缓冲（只读用）。
- `Simulation.onBeforeClear`：`setParam` 清空轨迹之前同步回调一次（碎成余烬用）。系统切换、预设、安全阀重置不回调。
- `Simulation.stepCount`：本次运行已积分的步数（底部读数用）。
- `CameraRig.transitioning`：视角过渡是否进行中（漂移让路）。

## 界面

- `HauntedSkin.apply` 在 `<body>` 上设 `data-skin`，并把 theme.ts 的 UI 颜色、字体写成 CSS 变量；v2 样式全部写在 `body[data-skin='haunted']` 之下，切回普通皮肤即回到原样。
- 系统按钮内容改为「名称 + 一行公式预览」，普通皮肤下只显示名称。形态描述需要新文案，按约定不由生成代码代写，先不放。
- ρ 临界值 ρc = σ(σ+β+3)/(σ−β−1)，σ ≤ β+1 时没有这个临界点。状态：ρ < ρc − 1 有序；|ρ − ρc| ≤ 1 临界附近；ρ > ρc + 1 混沌。只是显示，不影响积分。

## 海报

- `PosterTarget` 增加可选的 `render()`；幽灵皮肤下走合成器。`onPixelRatio` 同时更新合成器尺寸并按新帧缓冲重画底板（底板纹理边长上限提到 4096）。
- 水印样式作为参数传入：幽灵皮肤用 Grenze Gotisch 标题与淡紫正文；导出前等字体加载完。

## 性能

- Bloom 从半分辨率开始做 mip；星尘 1500 粒，CPU 每帧只重写到期粒子；碎开粒子池 9000，只在碎开那一帧上传。
- 自动降级：幽灵皮肤且辉光开启时按 1 秒窗口统计帧率，页面加载 3 秒后起算；连续 3 个窗口低于 30 fps 关辉光。这是 spec 第 3 节降级链的第一级（spec 原链：减点数 → 减子步 → 关余烬 → 关雾，其余几级不在本 spec 内）。

## 验证

- `npm run typecheck`、`npm run check`，自检输出与改动前逐字节相同。
- 假时钟截图：v1（`snapshots/haunted-v1-build`）与 v2 在同一模拟时刻对比；v2 填满状态；碎开瞬间；双生；切到罗斯勒确认原样。
- 雾上沿测量（多视角 + 海报 2 倍）；帧率与 GPU 时间；海报按钮实导一张检查水印与清晰度。
- 假时钟逐帧录一段 15 秒左右的演示（开场 → ρ 拖到 10 → 拖回 28），ffmpeg 编码 MP4。
