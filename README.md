# Ghost Attractors

**A haunted 3D chaos laboratory in your browser: summon strange attractors, drag their parameters past the edge of order, and watch chaos bloom.**

**[Play it in your browser](https://j01741520-coder.github.io/ghost-attractors/)** · **[Watch the demo (2:28)](https://www.youtube.com/watch?v=hSshX_89wxU)** · Kiroween 2026 · Costume Contest

![The Lorenz attractor drawn by a glowing butterfly, with the summoning list, the formula card and the parameter sliders around it](docs/hero.jpg)

Ghost Attractors integrates five real dynamical systems in real time with fourth-order Runge–Kutta and draws each one as a trail of light. The costume is a haunted lab. The newest point of every trail wears a ghost, and every move the ghost makes is read from the equations.

![Lorenz, Rössler, Chen, Aizawa and the three-body figure-8](docs/five-systems.jpg)

## What you can do

- **Summon five systems:** Lorenz, Rössler, Chen, Aizawa and the three-body problem. Switching is a summoning: the old trail shatters into embers that sink into the fog, and the new one rises out of it.
- **Push Lorenz over the edge.** Drag ρ past the critical value ρc ≈ 24.74 and the trail stops spiralling into a fixed point and becomes the butterfly. The panel recomputes ρc as you move σ and β and says which regime you are in: ordered, near the threshold, or chaotic.
- **Watch the butterfly effect happen.** Twin Trails starts a second Lorenz trajectory 0.001 away from the first. The panel tracks their distance Δ and the simulation time t, and freezes t the moment Δ passes 1 (t ≈ 18.3 with the default parameters).
- **Watch three bodies chase each other.** *Figure-8* is the Chenciner–Montgomery choreography. *Breakup* starts from the same positions with every velocity ×1.4, and one star is flung out for good.
- **Export a poster:** a PNG at twice the canvas resolution, with the system's equation as a watermark.
- Drag to rotate, scroll to zoom, set the time flow in steps per second, and turn the glow on or off. The interface is bilingual: Chinese first, then English.

## The costume: every ghost is driven by the math

Each system's pen head (the newest point of its trail, which is the current RK4 state) wears a character, and each of its motions reads one real quantity from the equations.

| System | Ghost | What drives it |
|---|---|---|
| Lorenz | A glowing butterfly whose wings are Fay's butterfly curve | It flies along the velocity vector. Twin Trails gives you two butterflies. |
| Rössler | A fog snake | It opens its mouth when the trajectory shoots upward (vertical velocity) and flicks its tongue once per loop around the hole (winding angle). While the head moves faster than 1,200 px/s at 1080p, the time flow slows down so the leap stays visible. |
| Chen | A heart, orange on one side and purple on the other | It flips when the trajectory crosses from one scroll to the other. The same quantity colours the trail. |
| Aizawa | A jellyfish sealed in a glass orb | It pulses once per turn around the vertical axis (d = 3.5 fixes the turn at about 180 steps) and contracts hardest while rising. The orb does not glow; only the trail and the jellyfish light it. |
| Three-body | Three will-o'-wisps, one per star | When a star's energy relative to the other two turns positive and it keeps moving away, it can never come back. Its flame shrinks, sputters and goes out, and its trail fades. |

The rule behind the look: light comes only from the ghosts and the trails they draw. The trails burn from orange to purple like fire turning into smoke, each ghost lights the air and the stars around it (the jellyfish keeps its light inside the orb), and the fog stays in the bottom third of the screen. There are no clip-art pumpkins, bats or cobwebs.

## The real math

| System | Equations | Defaults | RK4 step |
|---|---|---|---|
| Lorenz | ẋ = σ(y − x), ẏ = x(ρ − z) − y, ż = xy − βz | σ = 10, ρ = 28, β = 8/3 | 0.005 |
| Rössler | ẋ = −y − z, ẏ = x + ay, ż = b + z(x − c) | a = 0.2, b = 0.2, c = 5.7 | 0.01 |
| Chen | ẋ = a(y − x), ẏ = (c − a)x − xz + cy, ż = xy − bz | a = 35, b = 3, c = 28 | 0.005 |
| Aizawa | ẋ = (z − b)x − dy, ẏ = dx + (z − b)y, ż = c + az − z³/3 − (x² + y²)(1 + ez) + fzx³ | a = 0.95, b = 0.7, c = 0.6, d = 3.5, e = 0.25, f = 0.1 | 0.01 |
| Three-body | r̈ᵢ = Σⱼ G mⱼ (rⱼ − rᵢ) / ‖rⱼ − rᵢ‖³, no softening | G = 1, m₁ = m₂ = m₃ = 1 | 0.005 |

- Classic RK4 with a fixed step that never depends on the frame rate: a time accumulator advances a set number of steps per second.
- The four attractors integrate 6,000 warm-up steps before anything is drawn. The three-body trails grow from t = 0.
- The visual layer only reads the trail buffers. It never changes the equations, parameters, step sizes or initial conditions.
- `npm run check` runs three numeric tests, and the deploy stops if any of them fails:
  1. Lorenz with ρ = 10 converges to the fixed point (±4.898979, ±4.898979, 9), which is (±√(β(ρ − 1)), ±√(β(ρ − 1)), ρ − 1).
  2. Lorenz with ρ = 28 stays bounded (|x| < 30, |z| < 55) and never settles.
  3. The figure-8 comes back to its starting positions after ten periods (largest position error 0.0011) with an energy drift of about 10⁻⁹.

## Run it locally

You need Node.js 20 or newer and a browser with WebGL2.

```bash
npm ci
npm run dev      # open the URL Vite prints (http://localhost:5173 by default)
npm run check    # the three numeric tests
npm run build    # type-check and build into dist/
```

Pushing to `main` builds the site and deploys it to GitHub Pages (`.github/workflows/deploy.yml`). If the frame rate stays below 30 fps, the glow switches itself off.

## How Kiro was used

The specs and steering files are written in Chinese.

- **A master spec first.** [`ghost-attractors-spec.md`](ghost-attractors-spec.md) fixed the scope, the equations and step sizes, the camera and scale for every system, the milestones and the submission checklist before the build started.
- **Feature specs for the costume.** [`.kiro/specs/`](.kiro/specs) holds four requirements → design → tasks sets. Each records dated decisions, measurements and every deviation from the master spec.
  - `haunted-skin-v2`: the haunted skin, piloted on Lorenz. The first version was judged "not stunning at all", and the diagnosis is written down.
  - `lorenz-butterfly`: the butterfly pen head.
  - `lorenz-eyes-ghost`: an eye-spot design that was built, verified, shown, rejected and fully reverted. The spec keeps the lesson.
  - `haunted-rollout`: the other four systems, built in twelve reviewed steps, from the snake to the lit background.
- **Steering that guards the math and the look.** [`.kiro/steering/`](.kiro/steering): `math-conventions.md` (RK4 only, a fixed step per system, warm-up rules, the NaN safety valve), `project-conventions.md` (file layering, every visual constant in `src/skin/theme.ts`, bilingual copy, dated decision comments) and `visual-direction.md` (the light rule, the fog line, no clip-art).
- **Hooks.** [`.kiro/hooks/selfcheck-on-math-save.json`](.kiro/hooks/selfcheck-on-math-save.json) makes the agent re-run the numeric tests after it saves a file in the math layer. The manual steering file [`.kiro/steering/presubmit.md`](.kiro/steering/presubmit.md) adds a `/presubmit` command that runs `npm run presubmit`, the part of the submission checklist a script can check.
- **Verified with pictures and numbers.** Each visual step was checked by rendering the same simulation instant before and after (Playwright with a fake clock), diffing the pixels and timing the GPU at 1080p. The self-check output is hashed, and the hash stayed byte-identical through every step, so the costume never changed the math.

## Credits

- [three.js](https://threejs.org/) (MIT) renders the scene; [Vite](https://vite.dev/) builds it.
- Title font: Grenze Gotisch by The Grenze Gotisch Project Authors ([Omnibus-Type](https://github.com/Omnibus-Type/Grenze-Gotisch)), SIL Open Font License 1.1, see [`public/fonts/OFL-GrenzeGotisch.txt`](public/fonts/OFL-GrenzeGotisch.txt).
- Butterfly wings: Temple H. Fay's butterfly curve (1989).
- Figure-8 orbit: found numerically by Cris Moore (1993) and proved by Alain Chenciner and Richard Montgomery (2000), with their published initial conditions.
- The attractors: Edward Lorenz (1963), Otto Rössler (1976), Guanrong Chen and Tetsushi Ueta (1999), Yoji Aizawa.

## License

MIT, see [LICENSE](LICENSE). The bundled font keeps its own SIL Open Font License.
