const DEG = Math.PI / 180;
const clampUnit = (v) => Math.max(-1, Math.min(1, v));

export const STEER_FULL = 18;

function trayRead(axes, ref) {
  const rightEndZ = ref.sy * axes.y.z;
  return -Math.asin(clampUnit(rightEndZ)) / DEG - ref.bank0;
}

function captureTray(axes) {
  const vx = -axes.z.x;
  const vy = -axes.z.y;
  const magnitude = Math.hypot(vx, vy);
  const right = magnitude > 0.05
    ? { x: vy / magnitude, y: -vx / magnitude }
    : { x: 1, y: 0 };
  const sy = axes.y.x * right.x + axes.y.y * right.y >= 0 ? 1 : -1;
  const ref = { right, sy, bank0: 0 };
  ref.bank0 = trayRead(axes, ref);
  return ref;
}

function shapeSteer(bankDeg) {
  const deadzone = 2.5;
  const magnitude = Math.abs(bankDeg);
  if (magnitude <= deadzone) return 0;
  return Math.sign(bankDeg) * (magnitude - deadzone) * (STEER_FULL / (STEER_FULL - deadzone));
}

export class SteerFilter {
  constructor() {
    this.bias = 0;
    this.ageS = 0;
  }

  update(rawBank, dt) {
    this.ageS += dt;
    const corrected = rawBank - this.bias;
    if (Math.abs(corrected) < 4.5) {
      const tau = this.ageS < 2 ? 0.6 : 6;
      this.bias += Math.min(1, dt / tau) * (rawBank - this.bias);
    }
    return shapeSteer(corrected);
  }
}

export { captureTray, trayRead };
