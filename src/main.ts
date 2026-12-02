import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CameraRig } from './cameraRig';
import { isMarkerInView } from './markers';
import { exportPoster, formatParams, timestamp } from './poster';
import { SYSTEM_ENTRIES, type SystemEntry } from './registry';
import { Simulation, STEPS_PER_SECOND } from './simulation';
import { HauntedSkin } from './skin/hauntedSkin';
import { flowOf, TIME_FLOW, TWIN_OPENING } from './skin/theme';
import { twinLegendColors } from './trail';
import { mountFormulaCard, validateCardContent } from './ui/formulaCard';
import { mountParamPanel } from './ui/paramSliders';
import { mountPresetPanel } from './ui/presetPanel';
import { formatReadout } from './ui/readout';
import { mountRenderPanel } from './ui/renderPanel';
import { mountSystemSwitcher } from './ui/systemSwitcher';
import { mountTwinPanel } from './ui/twinPanel';

/* 入口只做场景装配：积分与轨迹见 simulation.ts / trail.ts，登记值见 registry.ts，皮肤见 skin/。 */

function requireElement<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`#${id} 不存在`);
  return el;
}

const canvas = requireElement('app', HTMLCanvasElement);
const switcher = requireElement('systems', HTMLElement);
const cardBox = requireElement('card', HTMLElement);
const paramsBox = requireElement('params', HTMLElement);
const twinBox = requireElement('twin', HTMLElement);
const presetBox = requireElement('presets', HTMLElement);
const renderBox = requireElement('render', HTMLElement);
const posterButton = requireElement('poster', HTMLButtonElement);
const hint = requireElement('hint', HTMLElement);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.setClearColor(0x05070d, 1);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  52,
  window.innerWidth / window.innerHeight,
  0.1,
  500,
);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 5;
controls.maxDistance = 120;

const first = SYSTEM_ENTRIES[0];
const simulation = new Simulation(scene, first, renderer.getPixelRatio());
const rig = new CameraRig(camera, controls);
rig.jumpTo(first.camera);

/** 万圣节皮肤（只管视觉）：按系统登记开关；2026-11-06 样板验收后铺到其余四个系统 */
const skin = new HauntedSkin(scene, renderer, camera, controls);
skin.apply(first.skin);
// 拖参数清空轨迹之前，旧轨迹碎成余烬（皮肤关时什么也不做）
simulation.onBeforeClear = () => skin.shatterFrom(simulation.visibleTrails);

/**
 * 时间流速（2026-11-06，用户同意，主 spec 尚未同步）：幽灵皮肤下按渲染面板的滑杆推进，
 * 好让笔头蝴蝶看得清；普通皮肤保持主 spec 的 720 步/秒。只改每秒推进多少步，每一步的计算不变。
 * 默认值按系统登记（theme.ts 的 SYSTEM_SKIN）：各系统步长和形状不同，同一个速率走出来快慢不一样；
 * 切换系统时滑杆回到该系统的默认值；换初值预设时回到该预设的默认值（三体的混沌崩解慢放，theme.ts 的 presetFlow）。
 */
let timeFlow: number = flowOf(first.id, simulation.activePreset?.id ?? null);
function applyTimeFlow(): void {
  simulation.setStepsPerSecond(skin.enabled ? timeFlow : STEPS_PER_SECOND);
}
applyTimeFlow();

/**
 * 双生开场快进（2026-11-06 用户定，参数见 theme.ts 的 TWIN_OPENING）：开启双生后先按 TWIN_OPENING.rate 推进，
 * 两条轨迹的间距第一次超过 TWIN_OPENING.until 就在对数刻度上平滑回到 timeFlow。只改推进速率，不碰数值。
 * 关掉双生、换系统、换预设、拖时间流速滑杆都停止快进。普通皮肤本来就是 720 步/秒，不用快进。
 */
let twinOpening: { logRate: number; slowing: boolean } | null = null;
function stopTwinOpening(): void {
  if (!twinOpening) return;
  twinOpening = null;
  applyTimeFlow();
}
function updateTwinOpening(elapsed: number): void {
  if (!twinOpening) return;
  const d = simulation.divergence;
  if (!skin.enabled || !d) {
    stopTwinOpening();
    return;
  }
  if (d.distance > TWIN_OPENING.until) twinOpening.slowing = true;
  const target = Math.log(twinOpening.slowing ? timeFlow : TWIN_OPENING.rate);
  const k = 1 - Math.exp(-Math.min(Math.max(elapsed, 0), 0.1) / TWIN_OPENING.seconds);
  twinOpening.logRate += (target - twinOpening.logRate) * k;
  if (twinOpening.slowing && Math.abs(Math.exp(twinOpening.logRate) - timeFlow) < 0.5) {
    stopTwinOpening();
    return;
  }
  simulation.setStepsPerSecond(Math.exp(twinOpening.logRate));
}

/**
 * 慢放（罗斯勒，theme.ts 的 SystemSkin.pace，2026-11-06 用户说蛇头到最高点太快）：每帧推进之前，把推进速率压到皮肤给的上限以下。
 * 没登记 pace 的系统上限是 Infinity，速率与原来逐帧相同。只改每秒推进多少步，不碰数值。
 */
let paced = false;
function applyPace(): void {
  if (!skin.enabled) {
    paced = false;
    return;
  }
  const base = twinOpening ? Math.exp(twinOpening.logRate) : timeFlow;
  const cap = skin.stepRateCap;
  paced = cap < base;
  simulation.setStepsPerSecond(Math.min(base, cap));
}

/** 底部提示：幽灵皮肤下每 0.25 秒刷新实时读数，普通皮肤沿用原来的静态提示 */
let hintRefreshAt = 0;
function updateHint(entry: SystemEntry, now: number, force = false): void {
  if (!skin.enabled) {
    if (force) hint.textContent = `Ghost Attractors · ${entry.label} · RK4 dt=${entry.dt} · 拖拽旋转 / 滚轮缩放`;
    return;
  }
  if (!force && now < hintRefreshAt) return;
  hintRefreshAt = now + 250;
  hint.textContent = formatReadout(
    entry,
    simulation.currentParams,
    simulation.stepCount,
    simulation.stepsPerSecond,
    twinOpening ? '快进 fast-forward' : paced ? '慢放 slow-mo' : undefined,
  );
}
updateHint(first, 0, true);

validateCardContent(SYSTEM_ENTRIES);
const formulaCard = mountFormulaCard(cardBox);
formulaCard.show(first);

const paramPanel = mountParamPanel(paramsBox, (key, value) => simulation.setParam(key, value));
paramPanel.show(first);

/** 开启双生：默认参数、两条轨迹从初值重来、滑杆锁定；关闭：回到该系统的普通开场流程 */
const twinPanel = mountTwinPanel(
  twinBox,
  (on) => {
    const entry = simulation.active;
    stopTwinOpening();
    if (on) simulation.loadTwin(entry);
    else simulation.load(entry);
    // 开启双生：开场快进（见上面的 updateTwinOpening）
    if (simulation.twinActive && skin.enabled) {
      twinOpening = { logRate: Math.log(TWIN_OPENING.rate), slowing: false };
      simulation.setStepsPerSecond(TWIN_OPENING.rate);
    }
    paramPanel.show(entry);
    paramPanel.setEnabled(!simulation.twinActive);
    twinPanel.setActive(simulation.twinActive);
  },
  (entry) => twinLegendColors(entry.skin),
);
twinPanel.show(first);

/** 初值预设（三体：稳定八字 / 混沌崩解）：点任一预设都从该预设 t=0 重来，相机不动 */
const presetPanel = mountPresetPanel(presetBox, (id) => {
  if (!simulation.loadPreset(id)) return;
  stopTwinOpening();
  presetPanel.setActive(simulation.activePreset?.id ?? null);
  timeFlow = flowOf(simulation.active.id, simulation.activePreset?.id ?? null);
  renderPanel.setFlow(timeFlow);
  applyTimeFlow();
  updateHint(simulation.active, performance.now(), true);
});
presetPanel.show(first);

/** 渲染面板（幽灵皮肤）：辉光开关、时间流速；帧率持续偏低时皮肤自动关辉光，面板同步 */
const renderPanel = mountRenderPanel(
  renderBox,
  (on) => skin.setGlow(on),
  (rate) => {
    timeFlow = rate;
    // 拖时间流速滑杆就停止双生开场快进，速率交给用户
    twinOpening = null;
    applyTimeFlow();
    updateHint(simulation.active, performance.now(), true);
  },
  { min: TIME_FLOW.min, max: TIME_FLOW.max, initial: timeFlow },
);
skin.onGlowChange = (on, auto) => renderPanel.setGlow(on, auto);
renderPanel.show(skin.enabled);

mountSystemSwitcher(switcher, SYSTEM_ENTRIES, first.id, (entry) => {
  // 仪式：旧轨迹的点要在 load 清掉它之前取，沉成余烬；新轨迹随后从雾里浮现
  skin.summon(simulation.visibleTrails);
  twinOpening = null;
  simulation.load(entry);
  skin.apply(entry.skin);
  timeFlow = flowOf(entry.id, simulation.activePreset?.id ?? null);
  renderPanel.setFlow(timeFlow);
  applyTimeFlow();
  formulaCard.show(entry);
  paramPanel.show(entry);
  twinPanel.show(entry);
  presetPanel.show(entry);
  renderPanel.show(skin.enabled);
  rig.transitionTo(entry.camera);
  updateHint(entry, performance.now(), true);
});

/** 一键导出海报：当前画面 × 2 倍分辨率 PNG，图角带系统名、公式与当前参数水印 */
posterButton.addEventListener('click', async () => {
  if (posterButton.disabled) return;
  posterButton.disabled = true;
  const entry = simulation.active;
  const preset = simulation.activePreset;
  try {
    const result = await exportPoster(
      {
        renderer,
        scene,
        camera,
        onPixelRatio: (pr) => {
          simulation.setPixelRatio(pr);
          skin.setPixelRatio(pr);
        },
        render: () => skin.render(),
      },
      {
        title: preset ? `${entry.label} · ${preset.label}` : entry.label,
        formula: entry.formula,
        params: formatParams(simulation.currentParams, entry.sliders),
        fileName: `ghost-attractors-${entry.id}${preset ? `-${preset.id}` : ''}-${timestamp()}.png`,
      },
      skin.posterStyle ?? undefined,
    );
    const note = result.scale < 2 ? `（受尺寸上限压到 ${result.scale.toFixed(2)} 倍）` : '';
    console.info(
      `[Ghost Attractors] 海报已导出 ${result.width}×${result.height}${note}，水印在 ${result.corner}`,
      result.inkByCorner,
    );
  } catch (error) {
    console.error('[Ghost Attractors] 海报导出失败', error);
  } finally {
    posterButton.disabled = false;
  }
});

let lastFrameTime: number | null = null;

const markerInView = (x: number, y: number, z: number): boolean =>
  isMarkerInView(camera, canvas.clientWidth, canvas.clientHeight, x, y, z);

function animate(now: number): void {
  requestAnimationFrame(animate);
  const elapsed = lastFrameTime === null ? 0 : (now - lastFrameTime) / 1000;
  lastFrameTime = now;
  updateTwinOpening(elapsed);
  applyPace();
  simulation.advance(elapsed);
  simulation.flush();
  twinPanel.update(simulation.divergence);
  updateHint(simulation.active, now);
  rig.update(now);
  skin.update(
    now / 1000,
    elapsed,
    simulation.visibleTrails,
    !rig.transitioning,
    simulation.stepsPerSecond,
    simulation.stepPhase,
    simulation.active.id,
  );
  // 三体里被甩出去的那颗星熄灭时，它的轨迹和标记点跟着淡掉；标记点还随切换仪式的显现前沿亮起（只管画法）
  simulation.setBodyPresence(skin.bodyPresence, skin.markerPresence);
  controls.update();
  skin.render();
  // 离屏自动重开按刚渲染的这一帧判断；触发后下一帧即从当前预设 t=0 画起
  simulation.watchOffscreen(elapsed, markerInView);
}
requestAnimationFrame(animate);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  skin.resize();
});
