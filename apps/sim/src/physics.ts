/**
 * Quad flight model. Pure maths, no renderer, no DOM — so it can be unit tested
 * in Node and ported to Rust later without touching the renderer.
 *
 * Frame conventions (three.js):
 *   world: +X right, +Y up, +Z toward the pilot (back)
 *   body : +X right, +Y up, +Z back  ->  forward is -Z
 *   omega: body rates, +X = nose up, +Y = nose left, +Z = roll left
 *
 * Physical notes:
 *   - thrust per motor scales with throttle^2 (thrust ~ rpm^2), which is why a
 *     5" quad hovers near 35% and why throttle feels soft at the bottom.
 *   - motors lag (first order), so flicks are not instant.
 *   - the mixer feeds the *actual* motor thrusts into the torque equation, so
 *     saturation at full throttle reproduces real "it won't roll at full punch".
 */

export interface Inputs {
  throttle: number; // 0..1
  roll: number; // -1..1, + = right
  pitch: number; // -1..1, + = nose up
  yaw: number; // -1..1, + = right
  armed: boolean;
  angle: boolean;
}

export interface QuadParams {
  mass: number;
  arm: number; // motor to centre, metres
  inertia: [number, number, number];
  maxThrustPerMotor: number; // newtons at full throttle
  motorTau: number; // seconds
  dragLin: number;
  dragQuad: number;
  angDrag: number;
  yawCoef: number; // prop drag torque per newton
  rateMax: [number, number, number]; // deg/s: pitch, yaw, roll
  pid: { p: number; i: number; d: number };
  angle: { kp: number; rate: number; tau: number; maxLean: number }; // angle-mode response
  mixAuth: number; // differential-thrust authority at the mixer
  sagVolts: number;
  packVolts: number;
  turbulence: number; // 0..1
  /** Actual-style rates: centre sensitivity (deg/s per full stick at centre)
   *  per pitch/yaw/roll, shaped by expo toward rateMax at full stick. */
  rates: { center: [number, number, number]; expo: number };
  /** Betaflight-style throttle curve. expo 0 + mid 0.5 is the identity. */
  throttleCurve: { expo: number; mid: number };
  /** Air mode: keep idle motors + full attitude authority at zero throttle. */
  airMode: boolean;
  idleThrottle: number; // 0..1 motor idle when armed in air mode
  /** Steady wind the air mass moves at, plus gustiness 0..1. Direction is
   *  where the wind blows toward: 0 = -Z (down the strip), 90 = +X. */
  windSpeed: number; // m/s
  windDirectionDeg: number;
  windGust: number; // 0..1
  /** Extra lift in the last prop-diameter above a surface. */
  groundEffect: { strength: number; height: number };
  /** Usable pack size and the current draw at full thrust, for drain/mAh. */
  packCapacityMah: number;
  maxCurrentA: number;
}

export const DEFAULT_PARAMS: QuadParams = {
  mass: 0.65,
  arm: 0.115,
  inertia: [0.004, 0.008, 0.004],
  maxThrustPerMotor: 12.5,
  // A 5" freestyle quad spools almost instantly. 30 ms made the first beat of
  // a punch or a flip feel soft; 20 ms is closer to a modern 6S build.
  motorTau: 0.02,
  dragLin: 0.05,
  dragQuad: 0.012,
  angDrag: 0.03,
  // More prop-drag yaw torque than the first pass; yaw was the slowest axis.
  yawCoef: 0.024,
  // Freestyle rates, not cinematic rates. 800 deg/s is still flyable on the
  // course but gives the sticks real authority.
  rateMax: [800, 500, 800],
  pid: { p: 0.095, i: 0.55, d: 0.0018 },
  // ANGLE is for cruising, not for feeling dead: 45 deg of lean and a faster
  // attitude loop. Yaw stays capped below the lean rate so the horizon is safe.
  angle: { kp: 4, rate: 260, tau: 0.05, maxLean: (45 * Math.PI) / 180 },
  mixAuth: 0.65,
  sagVolts: 2.4,
  packVolts: 25.2,
  turbulence: 0.35,
  // Soft around centre for precise lines, full 800 deg/s at the stops.
  rates: { center: [220, 200, 220], expo: 0.55 },
  throttleCurve: { expo: 0, mid: 0.5 },
  airMode: true,
  idleThrottle: 0.055,
  windSpeed: 0,
  windDirectionDeg: 35,
  windGust: 0.45,
  groundEffect: { strength: 0.12, height: 0.18 },
  packCapacityMah: 1300,
  maxCurrentA: 110,
};

/**
 * Actual-style rate curve: the slope at centre stick is `center` deg/s, full
 * stick is exactly `max` deg/s, and expo decides how late the rate arrives.
 */
export function actualRateDeg(stick: number, center: number, max: number, expo: number): number {
  const x = clamp(stick, -1, 1);
  const a = Math.abs(x);
  const shaped = center * a + (max - center) * Math.pow(a, 1 + 2 * clamp(expo, 0, 1));
  return Math.sign(x) * shaped;
}

/** Throttle curve through (0,0), (0.5, mid) and (1,1), softened by expo. */
export function throttleCurveValue(throttle: number, expo: number, mid: number): number {
  const t = clamp(throttle, 0, 1);
  const m = clamp(mid, 0.05, 0.95);
  // Power curve pinned so half stick lands exactly on `mid`.
  const gamma = Math.log(m) / Math.log(0.5);
  const pinned = Math.pow(t, gamma);
  const e = clamp(expo, 0, 1);
  return clamp((1 - e) * pinned + e * pinned * pinned * pinned, 0, 1);
}

/**
 * Resting (no-load) pack voltage for a state of charge 0..1, scaled from a
 * 6S curve: 25.2 V full, ~22.8 V at half, 19.8 V empty.
 */
export function restingVoltage(soc: number, packVolts: number): number {
  const pts: Array<[number, number]> = [
    [0, 19.8],
    [0.1, 21.0],
    [0.25, 21.9],
    [0.5, 22.8],
    [0.8, 24.0],
    [1, 25.2],
  ];
  const x = clamp(soc, 0, 1);
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    if (x <= x1) {
      const [x0, y0] = pts[i - 1]!;
      return ((y0 + ((y1 - y0) * (x - x0)) / (x1 - x0)) / 25.2) * packVolts;
    }
  }
  return packVolts;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface QuadState {
  pos: Vec3;
  vel: Vec3;
  quat: Quat;
  omega: Vec3; // body rates, rad/s
  motors: [number, number, number, number]; // 0..1 commanded
  thrust: [number, number, number, number]; // newtons, actual
  voltage: number;
  /** Instantaneous current draw and charge used since the pack was fresh. */
  currentA: number;
  chargeMah: number;
  /** State of charge 0..1 and the low-pack warning the OSD flashes. */
  soc: number;
  lowBattery: boolean;
  /** Current wind vector (m/s, gusts included) and ground-effect lift factor. */
  wind: Vec3;
  groundEffect: number;
  armedTime: number;
  crashed: boolean;
  time: number;
  /**
   * Monotonic event counters. The renderer polls these once per frame to play
   * contact audio without the physics having to know about the audio graph.
   */
  bumps: number;
  bumpSpeed: number;
  landings: number;
  landingImpact: number;
}

export interface Collider {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

/**
 * A flat, landable surface above the ground. The matching visual slab is added
 * by the map builder; physics only needs the footprint and the top height.
 */
export interface Platform {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  top: number;
}

/**
 * A solid ramp / bank. The surface rises linearly from yAtMin to yAtMax along
 * the chosen axis. The mesh is a solid wedge down to y = 0, so the route can
 * use it as a floor and low props can use it as a skate bank.
 */
export interface Ramp {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  axis: 'x' | 'z';
  yAtMin: number;
  yAtMax: number;
}

function rampHeight(r: Ramp, x: number, z: number): number {
  const t =
    r.axis === 'z'
      ? (z - r.minZ) / Math.max(1e-6, r.maxZ - r.minZ)
      : (x - r.minX) / Math.max(1e-6, r.maxX - r.minX);
  return r.yAtMin + (r.yAtMax - r.yAtMin) * clamp(t, 0, 1);
}

const MOTOR_POS: Array<{ x: number; z: number; s: number }> = [
  { x: 1, z: -1, s: 1 }, // 0 front right, CCW
  { x: -1, z: -1, s: -1 }, // 1 front left, CW
  { x: 1, z: 1, s: -1 }, // 2 rear right, CW
  { x: -1, z: 1, s: 1 }, // 3 rear left, CCW
];

const DEG = Math.PI / 180;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Deterministic noise in -1..1 for prop wash / air disturbance. */
function noise(seed: number): number {
  const s = Math.sin(seed * 12.9898) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
}

export class QuadSim {
  params: QuadParams;
  state: QuadState;
  colliders: Collider[] = [];
  platforms: Platform[] = [];
  ramps: Ramp[] = [];
  /** Reset position. Maps move this before calling reset(). */
  spawn: Vec3 = { x: 0, y: 0.06, z: 0 };

  private integral: Vec3 = { x: 0, y: 0, z: 0 };
  private prevOmega: Vec3 = { x: 0, y: 0, z: 0 };
  private angleTargetPitch = 0;
  private angleTargetRoll = 0;
  private steps = 0;

  constructor(params: QuadParams = DEFAULT_PARAMS) {
    this.params = {
      ...params,
      pid: { ...params.pid },
      angle: { ...params.angle },
      rates: { ...params.rates, center: [...params.rates.center] },
      throttleCurve: { ...params.throttleCurve },
      groundEffect: { ...params.groundEffect },
    };
    this.state = this.initialState();
  }

  private initialState(): QuadState {
    return {
      pos: { x: this.spawn.x, y: this.spawn.y, z: this.spawn.z },
      vel: { x: 0, y: 0, z: 0 },
      quat: { x: 0, y: 0, z: 0, w: 1 },
      omega: { x: 0, y: 0, z: 0 },
      motors: [0, 0, 0, 0],
      thrust: [0, 0, 0, 0],
      voltage: this.params.packVolts,
      currentA: 0,
      chargeMah: 0,
      soc: 1,
      lowBattery: false,
      wind: { x: 0, y: 0, z: 0 },
      groundEffect: 1,
      armedTime: 0,
      crashed: false,
      time: 0,
      bumps: 0,
      bumpSpeed: 0,
      landings: 0,
      landingImpact: 0,
    };
  }

  reset(): void {
    this.integral = { x: 0, y: 0, z: 0 };
    this.prevOmega = { x: 0, y: 0, z: 0 };
    this.angleTargetPitch = 0;
    this.angleTargetRoll = 0;
    this.state = this.initialState();
  }

  /**
   * Highest landable surface under the quad, if that surface is at or just
   * below the probe height. A small tolerance lets a landing snap cleanly
   * instead of falling through a thin slab at high tick rates.
   */
  private surfaceAt(x: number, z: number, probeY: number): number | null {
    let best: number | null = null;

    for (const p of this.platforms) {
      if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
      if (p.top > probeY + 0.05) continue;
      if (best === null || p.top > best) best = p.top;
    }

    for (const r of this.ramps) {
      if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
      const h = rampHeight(r, x, z);
      if (h > probeY + 0.05) continue;
      if (best === null || h > best) best = h;
    }

    return best;
  }

  private landOnSurfaces(prevY: number): void {
    const s = this.state;
    if (s.vel.y > 0.25) return;

    const top = this.surfaceAt(s.pos.x, s.pos.z, s.pos.y);
    if (top === null || s.pos.y > top + 0.03) return;
    // Only land on a deck we were already at or above: flying into the side of
    // a mezzanine must not snap the quad on top of it.
    if (prevY < top - 0.06) return;

    const impact = Math.max(0, -s.vel.y);
    s.pos.y = top + 0.02;
    s.vel.y = 0;
    if (impact > 1.2) {
      s.landings++;
      s.landingImpact = impact;
    }
    if (impact > 2) {
      s.vel.x *= 0.75;
      s.vel.z *= 0.75;
    }
    const w = s.omega;
    w.x = 0;
    w.y = 0;
    w.z = 0;

    if (impact > 15 || Math.abs(this.tilt()) > 1.45) {
      s.crashed = true;
      s.motors = [0, 0, 0, 0];
      s.thrust = [0, 0, 0, 0];
      s.vel.x = 0;
      s.vel.y = 0;
      s.vel.z = 0;
    }
  }

  /** Throttle that holds altitude in still air (0..1), including pack sag
   *  and whatever charge is left in the pack right now. */
  hoverThrottle(): number {
    const p = this.params;
    const weight = p.mass * 9.81;
    const resting = restingVoltage(this.state.soc, p.packVolts);
    let fraction = weight / (4 * p.maxThrustPerMotor);
    for (let i = 0; i < 4; i++) {
      const volts = resting - p.sagVolts * clamp(fraction, 0, 1);
      const scale = (volts / p.packVolts) ** 2;
      fraction = weight / (4 * p.maxThrustPerMotor * scale);
    }
    const stick = Math.sqrt(clamp(fraction, 0, 1));
    // Invert the throttle curve so the answer is a stick position.
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (throttleCurveValue(mid, p.throttleCurve.expo, p.throttleCurve.mid) < stick) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Wind vector for this tick: steady flow plus slow deterministic gusts. */
  private windVector(): Vec3 {
    const p = this.params;
    const t = this.state.time;
    const gust =
      1 +
      p.windGust *
        (0.32 * Math.sin(t * 0.7) + 0.22 * Math.sin(t * 1.7 + 1.3) + 0.14 * Math.sin(t * 3.1 + 4));
    const speed = Math.max(0, p.windSpeed * gust);
    const dir = p.windDirectionDeg * DEG;
    return {
      x: Math.sin(dir) * speed,
      y: p.windGust * p.windSpeed * 0.07 * Math.sin(t * 1.3 + 0.6),
      z: -Math.cos(dir) * speed,
    };
  }

  step(dt: number, input: Inputs): void {
    const p = this.params;
    const s = this.state;
    s.wind = this.windVector();
    if (s.crashed) {
      // Dead quad: no motors, no control. Let it drop and settle instead of
      // freezing in mid-air where it hit something. Drag acts on the air
      // relative velocity, so a wreck still drifts downwind as it falls.
      const rvx = s.vel.x - s.wind.x;
      const rvy = s.vel.y - s.wind.y;
      const rvz = s.vel.z - s.wind.z;
      const deadSpeed = Math.hypot(rvx, rvy, rvz);
      const deadDrag = (p.dragLin + p.dragQuad * deadSpeed) / p.mass;
      s.vel.x -= deadDrag * rvx * dt;
      s.vel.y += (-9.81 - deadDrag * rvy) * dt;
      s.vel.z -= deadDrag * rvz * dt;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;
      s.pos.z += s.vel.z * dt;

      // A dead quad still settles on ramps and mezzanine decks rather than
      // falling through them to the ground plane.
      const surface = this.surfaceAt(s.pos.x, s.pos.z, s.pos.y);
      const restY = surface === null ? 0.02 : surface + 0.02;
      if (s.pos.y <= restY) {
        s.pos.y = restY;
        s.vel.x = 0;
        s.vel.y = 0;
        s.vel.z = 0;
      }
      s.time += dt;
      return;
    }

    // ---- rate setpoints -------------------------------------------------
    let setPitch = clamp(input.angle ? input.pitch * p.angle.maxLean : input.pitch, -1, 1);
    let setRoll = clamp(input.angle ? input.roll * p.angle.maxLean : input.roll, -1, 1);

    let targetPitch: number;
    let targetYaw: number;
    let targetRoll: number;

    if (input.angle) {
      // Angle mode: the stick is a lean angle relative to the current heading.
      // Do NOT use euler().x/z here: those are world-referenced, so a yaw
      // command while pitched would make the controller fight the turn and
      // tumble. Project the up vector onto the heading frame instead, then
      // rate-limit the correction hard so it eases in without overshoot.
      const f = this.forwardVector();
      const u = this.upVector();
      const heading = Math.atan2(-f.x, -f.z);
      const fx = -Math.sin(heading);
      const fz = -Math.cos(heading);
      const rx = Math.cos(heading);
      const rz = -Math.sin(heading);
      const pitchRel = -Math.asin(clamp(u.x * fx + u.z * fz, -1, 1));
      const rollRel = -Math.asin(clamp(u.x * rx + u.z * rz, -1, 1));

      // Smooth the target angle (not the measured one) so touch-screen steps
      // and finger tremor don't show up as attitude jerks, while the attitude
      // loop itself stays fast enough to feel connected.
      const kTarget = 1 - Math.exp(-dt / p.angle.tau);
      this.angleTargetPitch += (setPitch - this.angleTargetPitch) * kTarget;
      this.angleTargetRoll += (setRoll - this.angleTargetRoll) * kTarget;

      const angleRate = Math.min(p.angle.rate, p.rateMax[0]) * DEG;
      targetPitch = clamp((this.angleTargetPitch - pitchRel) * p.angle.kp, -1, 1) * angleRate;
      targetRoll = clamp((-this.angleTargetRoll - rollRel) * p.angle.kp, -1, 1) * angleRate;
      // In angle mode a full-rate yaw would outrun the attitude correction
      // (yawing while pitched redistributes pitch into roll), so cap it.
      targetYaw = -input.yaw * Math.min(250, p.rateMax[1]) * DEG;
    } else {
      // Actual-style rates: gentle centre, full rate only at the stops.
      targetPitch = actualRateDeg(setPitch, p.rates.center[0], p.rateMax[0], p.rates.expo) * DEG;
      targetYaw = -actualRateDeg(input.yaw, p.rates.center[1], p.rateMax[1], p.rates.expo) * DEG;
      targetRoll = -actualRateDeg(setRoll, p.rates.center[2], p.rateMax[2], p.rates.expo) * DEG;
    }

    // ---- rate PID -------------------------------------------------------
    const err = {
      x: targetPitch - s.omega.x,
      y: targetYaw - s.omega.y,
      z: targetRoll - s.omega.z,
    };

    this.integral.x = clamp(this.integral.x + err.x * dt, -2, 2);
    this.integral.y = clamp(this.integral.y + err.y * dt, -2, 2);
    this.integral.z = clamp(this.integral.z + err.z * dt, -2, 2);

    const dTerm = {
      x: -(s.omega.x - this.prevOmega.x) / dt,
      y: -(s.omega.y - this.prevOmega.y) / dt,
      z: -(s.omega.z - this.prevOmega.z) / dt,
    };
    this.prevOmega = { ...s.omega };

    const pid = p.pid;
    const uPitch = clamp(pid.p * err.x + pid.i * this.integral.x + pid.d * dTerm.x, -1, 1);
    const uRoll = clamp(pid.p * err.z + pid.i * this.integral.z + pid.d * dTerm.z, -1, 1);
    const uYaw = clamp(pid.p * 1.6 * err.y + pid.i * 1.4 * this.integral.y + pid.d * dTerm.y, -1, 1);

    // ---- mixer (torque domain) -----------------------------------------
    // uPitch + = nose up, uRoll + = roll left, uYaw + = nose left, matching tau.
    const thr = input.armed
      ? throttleCurveValue(input.throttle, p.throttleCurve.expo, p.throttleCurve.mid)
      : 0;
    const idle = p.idleThrottle * p.idleThrottle; // idle in thrust-fraction terms
    const base = input.armed && p.airMode ? Math.max(thr * thr, idle) : thr * thr;
    // Without air mode, attitude authority dies with the throttle: at zero
    // stick the motors stop and the quad just falls, like a real one with
    // air mode switched off. Air mode keeps full authority in a dive.
    const authority = !input.armed ? 0 : p.airMode ? 1 : clamp(thr / 0.08, 0, 1);
    const AUTH = p.mixAuth * authority;
    const diff = [
      AUTH * (uPitch + uRoll - uYaw), // 0 FR (CCW)
      AUTH * (uPitch - uRoll + uYaw), // 1 FL (CW)
      AUTH * (-uPitch + uRoll + uYaw), // 2 RR (CW)
      AUTH * (-uPitch - uRoll - uYaw), // 3 RL (CCW)
    ];
    let mix = diff.map((d) => base + d);
    if (input.armed && p.airMode) {
      // Betaflight air-mode mixing: shift/scale the whole mix so no motor
      // drops below idle or saturates, preserving the attitude differentials
      // instead of letting rotation at zero throttle add a thrust jump.
      const lo = Math.min(...mix);
      const hi = Math.max(...mix);
      if (hi - lo > 1 - idle) {
        const scale = (1 - idle) / (hi - lo);
        mix = mix.map((m) => base + (m - base) * scale);
      }
      const lo2 = Math.min(...mix);
      const hi2 = Math.max(...mix);
      if (lo2 < idle) mix = mix.map((m) => m + (idle - lo2));
      else if (hi2 > 1) mix = mix.map((m) => m - (hi2 - 1));
    }

    // ---- motors: lag + battery + prop wash -------------------------------
    // The pack drains: resting voltage falls with charge used, sag grows as
    // the pack empties, and thrust fades with it. A fresh pack comes with
    // every reset, the way swapping batteries at the field does.
    s.soc = clamp(1 - s.chargeMah / Math.max(1, p.packCapacityMah), 0, 1);
    const resting = restingVoltage(s.soc, p.packVolts);
    const prevTotal =
      s.thrust[0]! + s.thrust[1]! + s.thrust[2]! + s.thrust[3]!;
    const load = clamp(prevTotal / (4 * p.maxThrustPerMotor), 0, 1);
    const voltage = resting - p.sagVolts * (1 + (1 - s.soc) * 0.8) * load;
    const voltScale = (voltage / p.packVolts) ** 2;

    // Vortex ring state: descending fast into your own downwash with little
    // forward speed. Pitching forward out of it (horizontal speed) clears it;
    // just adding throttle mostly makes the shaking worse.
    const horizSpeed = Math.hypot(s.vel.x, s.vel.z);
    const vrs =
      clamp((-s.vel.y - 2) / 6, 0, 1) * clamp(1 - horizSpeed / 8, 0, 1);
    const wash = p.turbulence * vrs;
    const alpha = 1 - Math.exp(-dt / Math.max(p.motorTau, 1e-4));

    for (let i = 0; i < 4; i++) {
      const cmd = clamp(mix[i]!, 0, 1);
      s.motors[i] = (s.motors[i] ?? 0) + (cmd - (s.motors[i] ?? 0)) * alpha;
      const jitter = 1 + wash * noise(this.steps * 0.37 + i * 2.1) * 0.3;
      s.thrust[i] = s.motors[i]! * p.maxThrustPerMotor * voltScale * jitter;
    }
    s.voltage += (voltage - s.voltage) * Math.min(1, dt * 8);
    // Current draw follows thrust; charge integrates while armed.
    const thrustLoad = clamp(
      (s.thrust[0]! + s.thrust[1]! + s.thrust[2]! + s.thrust[3]!) /
        (4 * p.maxThrustPerMotor),
      0,
      1,
    );
    s.currentA = input.armed ? 0.4 + p.maxCurrentA * Math.pow(thrustLoad, 1.25) : 0;
    if (input.armed) {
      s.chargeMah += (s.currentA * dt) / 3.6; // A·s -> mAh
      s.armedTime += dt;
    }
    s.lowBattery = s.soc < 0.2 || (input.armed && s.voltage < (21.6 / 25.2) * p.packVolts);
    s.time += dt;
    this.steps++;

    // ---- forces / torques ----------------------------------------------
    const t = s.thrust;
    const tauX = p.arm * (t[0]! + t[1]! - t[2]! - t[3]!); // front - rear, + = nose up
    const tauZ = p.arm * (t[0]! + t[2]! - t[1]! - t[3]!); // right - left, + = roll left
    const spinSum =
      MOTOR_POS[0]!.s * t[0]! +
      MOTOR_POS[1]!.s * t[1]! +
      MOTOR_POS[2]!.s * t[2]! +
      MOTOR_POS[3]!.s * t[3]!;
    const tauY = -p.yawCoef * spinSum; // + = nose left

    const thrustTotal = t[0]! + t[1]! + t[2]! + t[3]!;

    // Ground effect: in the last prop-diameter above a surface the downwash
    // has nowhere to go, so the same throttle lifts harder and the quad
    // floats/skates on the cushion instead of settling cleanly.
    const surface = this.surfaceAt(s.pos.x, s.pos.z, s.pos.y);
    const heightAbove = Math.max(0, s.pos.y - (surface ?? 0));
    s.groundEffect = input.armed
      ? 1 + p.groundEffect.strength * Math.exp(-heightAbove / Math.max(0.01, p.groundEffect.height))
      : 1;
    const effectiveThrust = thrustTotal * s.groundEffect * (1 - 0.18 * vrs);

    // ---- integrate linear ------------------------------------------------
    // Drag acts on velocity relative to the moving air mass (wind), and it
    // is anisotropic: falling flat on the prop disc drags far more than
    // sliding edge-on, which is why a flat drop feels braked and a dive
    // knife-edge does not.
    const up = this.upVector();
    const rvx = s.vel.x - s.wind.x;
    const rvy = s.vel.y - s.wind.y;
    const rvz = s.vel.z - s.wind.z;
    const relSpeed = Math.hypot(rvx, rvy, rvz);
    const dragScale = p.dragLin + p.dragQuad * relSpeed;
    const vUp = rvx * up.x + rvy * up.y + rvz * up.z;
    const dragX = dragScale * (0.88 * (rvx - vUp * up.x) + 1.18 * vUp * up.x);
    const dragY = dragScale * (0.88 * (rvy - vUp * up.y) + 1.18 * vUp * up.y);
    const dragZ = dragScale * (0.88 * (rvz - vUp * up.z) + 1.18 * vUp * up.z);
    const ax = (up.x * effectiveThrust - dragX) / p.mass;
    const ay = (up.y * effectiveThrust - dragY) / p.mass - 9.81;
    const az = (up.z * effectiveThrust - dragZ) / p.mass;

    const prevY = s.pos.y;
    s.vel.x += ax * dt;
    s.vel.y += ay * dt;
    s.vel.z += az * dt;
    s.pos.x += s.vel.x * dt;
    s.pos.y += s.vel.y * dt;
    s.pos.z += s.vel.z * dt;

    // ---- integrate angular ----------------------------------------------
    const w = s.omega;
    const ix = p.inertia[0];
    const iy = p.inertia[1];
    const iz = p.inertia[2];

    // gyroscopic term: omega x (I omega)
    const gx = w.y * iz * w.z - w.z * iy * w.y;
    const gy = w.z * ix * w.x - w.x * iz * w.z;
    const gz = w.x * iy * w.y - w.y * ix * w.x;

    // Gusts also shove the airframe around, not just translate it. The
    // disturbance fades near the ground, where the air is calmer.
    const gustiness =
      input.armed && heightAbove > 0.15
        ? clamp(p.windSpeed / 10, 0, 1) * p.windGust
        : 0;
    const gt = s.time;
    const dwx = (tauX - p.angDrag * w.x - gx) / ix + gustiness * 0.35 * Math.sin(gt * 2.1);
    const dwy = (tauY - p.angDrag * w.y - gy) / iy + gustiness * 0.2 * Math.sin(gt * 1.6 + 2);
    const dwz = (tauZ - p.angDrag * w.z - gz) / iz + gustiness * 0.35 * Math.sin(gt * 2.4 + 4);

    w.x += dwx * dt;
    w.y += dwy * dt;
    w.z += dwz * dt;

    // quaternion integration: q' = 0.5 * q * (0, w)
    const q = s.quat;
    const qx = q.x;
    const qy = q.y;
    const qz = q.z;
    const qw = q.w;
    const halfX = 0.5 * w.x * dt;
    const halfY = 0.5 * w.y * dt;
    const halfZ = 0.5 * w.z * dt;
    q.x += qw * halfX + qy * halfZ - qz * halfY;
    q.y += qw * halfY + qz * halfX - qx * halfZ;
    q.z += qw * halfZ + qx * halfY - qy * halfX;
    q.w += -qx * halfX - qy * halfY - qz * halfZ;
    const qlen = Math.hypot(q.x, q.y, q.z, q.w) || 1;
    q.x /= qlen;
    q.y /= qlen;
    q.z /= qlen;
    q.w /= qlen;

    // ---- ramps / raised decks -------------------------------------------
    // These are landable surfaces, checked before box colliders so a quad
    // descending onto a mezzanine does not get pushed around by the slab's
    // collider. Slabs are deliberately modelled a little below the deck top.
    if (!s.crashed) this.landOnSurfaces(prevY);

    // ---- obstacles -------------------------------------------------------
    // A bump only ends the run if you really smack something. Light contact
    // pushes the quad out of the box and bounces it, so clipping a prop on a
    // container or a barrier doesn't wipe the attempt.
    if (!s.crashed && this.colliders.length) {
      const r = 0.09;
      for (const c of this.colliders) {
        const minX = c.min.x - r;
        const maxX = c.max.x + r;
        const minY = c.min.y - r;
        const maxY = c.max.y + r;
        const minZ = c.min.z - r;
        const maxZ = c.max.z + r;
        if (
          s.pos.x > minX &&
          s.pos.x < maxX &&
          s.pos.y > minY &&
          s.pos.y < maxY &&
          s.pos.z > minZ &&
          s.pos.z < maxZ
        ) {
          // shallowest exit = the face we actually touched
          const exits = [
            { d: maxX - s.pos.x, axis: 'x' as const, sign: 1 },
            { d: s.pos.x - minX, axis: 'x' as const, sign: -1 },
            { d: maxY - s.pos.y, axis: 'y' as const, sign: 1 },
            { d: s.pos.y - minY, axis: 'y' as const, sign: -1 },
            { d: maxZ - s.pos.z, axis: 'z' as const, sign: 1 },
            { d: s.pos.z - minZ, axis: 'z' as const, sign: -1 },
          ];
          const e = exits.reduce((a, b) => (b.d < a.d ? b : a));

          if (e.axis === 'x') s.pos.x = e.sign > 0 ? maxX : minX;
          else if (e.axis === 'y') s.pos.y = e.sign > 0 ? maxY : minY;
          else s.pos.z = e.sign > 0 ? maxZ : minZ;

          const v = e.axis === 'x' ? s.vel.x : e.axis === 'y' ? s.vel.y : s.vel.z;
          const hitSpeed = Math.max(0, -v * e.sign);

          if (hitSpeed > 5.0) {
            s.crashed = true;
            s.motors = [0, 0, 0, 0];
            s.thrust = [0, 0, 0, 0];
            s.vel.x = 0;
            s.vel.y = 0;
            s.vel.z = 0;
            w.x = 0;
            w.y = 0;
            w.z = 0;
          } else {
            // soft bounce: kill the into-the-face speed, keep most of the slide
            s.bumps++;
            s.bumpSpeed = hitSpeed;
            if (e.axis === 'x') {
              s.vel.x = -v * 0.25;
              s.vel.y *= 0.85;
              s.vel.z *= 0.85;
            } else if (e.axis === 'y') {
              s.vel.y = -v * 0.25;
              s.vel.x *= 0.85;
              s.vel.z *= 0.85;
            } else {
              s.vel.z = -v * 0.25;
              s.vel.x *= 0.85;
              s.vel.y *= 0.85;
            }
          }
          break;
        }
      }
    }

    // ---- ground ----------------------------------------------------------
    if (s.pos.y <= 0.02) {
      s.pos.y = 0.02;
      const down = -s.vel.y; // how hard it comes down
      if (down > 1.2) {
        s.landings++;
        s.landingImpact = down;
      }
      const horiz = Math.hypot(s.vel.x, s.vel.z);
      s.vel.x = 0;
      s.vel.z = 0;
      s.vel.y = 0;
      w.x = 0;
      w.y = 0;
      w.z = 0;
      // Forgiving touchdown: sliding along the runway or a small drop is a
      // landing. Only a real slam, a fast ground strike, or ending up nearly
      // upside down ends the attempt.
      if (down > 15.0 || horiz > 15 || Math.abs(this.tilt()) > 1.45) {
        s.crashed = true;
        s.motors = [0, 0, 0, 0];
        s.thrust = [0, 0, 0, 0];
      }
    }
  }

  upVector(): Vec3 {
    const q = this.state.quat;
    return {
      x: 2 * (q.x * q.y - q.w * q.z),
      y: 1 - 2 * (q.x * q.x + q.z * q.z),
      z: 2 * (q.y * q.z + q.w * q.x),
    };
  }

  forwardVector(): Vec3 {
    const q = this.state.quat;
    return {
      x: -(2 * (q.x * q.z + q.w * q.y)),
      y: -(2 * (q.y * q.z - q.w * q.x)),
      z: -(1 - 2 * (q.x * q.x + q.y * q.y)),
    };
  }

  /** roll (x), pitch (z) in radians for angle mode. */
  euler(): { x: number; y: number; z: number } {
    const u = this.upVector();
    const pitch = Math.asin(clamp(u.z, -1, 1));
    const roll = Math.atan2(-u.x, u.y);
    const f = this.forwardVector();
    const yaw = Math.atan2(-f.x, -f.z);
    return { x: pitch, y: yaw, z: roll };
  }

  /** Absolute tilt from vertical, radians. */
  tilt(): number {
    return Math.acos(clamp(this.upVector().y, -1, 1));
  }

  altitude(): number {
    return this.state.pos.y;
  }

  speed(): number {
    const v = this.state.vel;
    return Math.hypot(v.x, v.y, v.z);
  }
}
